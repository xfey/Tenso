import { readProjectIdentity } from "../cli/project-identity.js";
import { listMachineProjectIds } from "../cli/machine-project-inspector.js";
import { projectHidden, setProjectHidden, relocateProject } from "./project-maintenance.js";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";

import { readRelayProjectMembershipState } from "@tutti/relay-client";
import {
  createProjectSurfaceProfile,
  type ProjectSurface,
  type ProjectSurfaceProfile,
} from "@tutti/shared/domain";
import { relayProjectRouteSegment, type ProjectId, type RelayProjectRef } from "@tutti/shared/ids";
import type { FeishuSetupProjection } from "@tutti/shared/schemas/internal";
import type { ProviderConfigProjection } from "@tutti/shared/schemas/api";
import {
  hasProjectModelConfiguration,
  readProjectModelAccess,
} from "../managed-access/project-provider.js";
import { readExistingManagedTarget } from "../managed-access/existing-project.js";
import { materializeManagedWorkspace } from "../managed-access/workspace.js";
import type { NativeManagedState } from "../managed-access/state.js";
import { findNativeManagedProject } from "../managed-access/state.js";
import { switchManagedProjectToByok } from "../managed-access/provider-switch.js";
import { ManagedLocalStateError } from "../managed-access/private-store.js";

import {
  configureProjectOpenAiProvider,
  discoverOpenAiModels,
  isOpenAiApiKey,
  validateOpenAiCredential,
  type ConfigureProjectOpenAiProviderResult,
  type OpenAiCredentialValidationResult,
  type OpenAiProviderCredentialValidator,
} from "../../providers/openai/index.js";
import { formatCliErrorReason, LaunchError } from "../cli/errors.js";
import {
  createRuntimeEndpointProbe,
  type FetchLike,
  waitForHostShutdown,
} from "../cli/host-runtime-endpoint.js";
import { prepareLaunchProject, resolveLaunchLocalContext, resolveRelayUrl } from "../cli/launch.js";
import {
  readHostLocalLaunchStatus,
  requestHostLocalIdleShutdown,
  rotateHostLocalInvite,
} from "../cli/local-control-client.js";
import { readFreshVisibleJoinUrl } from "../cli/join-url.js";
import {
  readHostRegistrationSecret,
  readMachineProjectBinding,
  readMachineRuntimeEndpoint,
  type MachineProjectBindingRecord,
  type MachineRuntimeEndpointRecord,
  writeFeishuOwnerAccountHandoff,
} from "../cli/machine-local.js";
import { spawnDetachedHost, waitForManagedHostReady } from "../cli/managed-host.js";
import { relayStatusFromLocalStatus } from "../cli/host-relay-status.js";
import type { HostLaunchRelaySummary } from "../cli/relay-registration.js";
import { resolveManagedProjectContext } from "../cli/project-resolver.js";
import {
  listRuntimeProjects,
  runStopCommand,
  type RuntimeProjectRow,
} from "../cli/runtime-commands.js";
import { readCliVersion } from "../cli/version.js";
import {
  createLocalConsoleOperationEnvironment,
  type LocalConsoleInvocationContext,
} from "./invocation-context.js";
import {
  LocalConsoleOperationConflictError,
  LocalConsoleOperationCoordinator,
} from "./operation-coordinator.js";

const OPEN_UPDATE_SHUTDOWN_WAIT_MS = 15_000;
const STOP_SHUTDOWN_WAIT_MS = 15_000;

export type LocalConsoleProject = {
  project_id: ProjectId;
  surface_profile: ProjectSurfaceProfile;
  display_name: string;
  workspace_path: string;
  status: RuntimeProjectRow["status"];
  provider_status: ProviderConfigProjection["status"];
  provider_model?: string;
  relay_project_ref?: RelayProjectRef;
  relay_origin?: string;
  open_url?: string;
  relay_connection_status?: string;
  created_at?: string;
  activity_at?: string;
  host_version?: string;
  update_required?: boolean;
  hidden?: boolean;
};

export type LocalConsoleProviderInput = {
  base_url: string;
  api_key: string;
  model: string;
};

export type LocalConsoleProjectMetadataInput = {
  display_name: string;
  description?: string;
};

export type LocalConsoleLaunchResult = {
  project: LocalConsoleProject;
  project_created: boolean;
  join_url?: string;
  join_token_expires_at?: string;
  feishu_setup?: HostLaunchRelaySummary["feishu_setup"];
};

export type LocalConsoleAccountHandoff = {
  token: string;
  expires_at: string;
};

export type LocalConsoleOpenResult = {
  project: LocalConsoleProject;
  handoff: { kind: "project_open"; url: string } | { kind: "project_join"; url: string };
  host_update:
    | "not_needed"
    | "updated"
    | "deferred_busy"
    | "deferred_unsupported"
    | "deferred_unavailable";
};

export class LocalConsoleProjectError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode = 422,
  ) {
    super(message);
    this.name = "LocalConsoleProjectError";
  }
}

type LocalConsoleProviderValidationFailure = Extract<
  ConfigureProjectOpenAiProviderResult,
  { kind: "validation_failed" }
>;

type ValidatedLocalConsoleProvider = {
  input: LocalConsoleProviderInput;
  validation: Extract<OpenAiCredentialValidationResult, { kind: "ok" }>;
};

export function localConsoleProviderValidationMessage(
  result: LocalConsoleProviderValidationFailure,
): string {
  switch (result.reason) {
    case "provider_auth_invalid":
      return "The API key was rejected. Enter the raw bearer token and try again.";
    case "provider_model_unavailable":
      return "The selected model is not available through this Responses API endpoint.";
    case "provider_quota_or_billing_required":
      return "This Provider account does not have available quota or billing access.";
    case "provider_rate_limited":
      return "The Provider is rate limited. Wait a moment, then try again.";
    case "provider_request_rejected":
      return "The model service rejected this request. Contact support if this happens again.";
    case "provider_network_error":
      if (result.diagnostic?.http_status === 404 || result.diagnostic?.http_status === 405) {
        return "This Base URL does not expose an OpenAI-compatible POST /responses endpoint.";
      }
      return "Could not validate the OpenAI Responses API endpoint. Check the Base URL and try again.";
  }
}

function validateWorkspacePath(value: string): string {
  const path = resolve(value.trim());
  if (value.trim() === "" || !existsSync(path) || !statSync(path).isDirectory()) {
    throw new LocalConsoleProjectError(
      "project_folder_invalid",
      "Choose an existing project folder before launching.",
    );
  }
  return path;
}

function validateProvider(input: LocalConsoleProviderInput): LocalConsoleProviderInput {
  const provider = {
    base_url: input.base_url.trim(),
    api_key: input.api_key.trim(),
    model: input.model.trim(),
  };
  if (provider.base_url === "" || provider.api_key === "" || provider.model === "") {
    throw new LocalConsoleProjectError(
      "provider_configuration_required",
      "Base URL, API key, and model are required for a new Provider configuration.",
    );
  }
  try {
    const url = new URL(provider.base_url);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("unsupported protocol");
    }
  } catch {
    throw new LocalConsoleProjectError(
      "provider_base_url_invalid",
      "Enter a valid HTTP or HTTPS Provider Base URL.",
    );
  }
  return provider;
}

function validateProjectMetadata(
  input: LocalConsoleProjectMetadataInput,
): LocalConsoleProjectMetadataInput {
  const displayName = input.display_name.trim();
  const description = input.description?.trim();
  if (displayName === "" || displayName.length > 80) {
    throw new LocalConsoleProjectError(
      "project_display_name_invalid",
      "Project name must be between 1 and 80 characters.",
    );
  }
  if (description !== undefined && description.length > 160) {
    throw new LocalConsoleProjectError(
      "project_description_invalid",
      "Project description cannot exceed 160 characters.",
    );
  }
  return {
    display_name: displayName,
    ...(description === undefined || description === "" ? {} : { description }),
  };
}

function projectFromRuntimeRow(
  row: RuntimeProjectRow,
  providerStatus: LocalConsoleProject["provider_status"],
  providerModel: string | undefined,
  metadata: {
    activityAt?: string;
    createdAt?: string;
    relayUrl?: string;
    surfaceProfile: ProjectSurfaceProfile;
  },
): LocalConsoleProject {
  const currentVersion = readCliVersion();
  const relayOrigin = safeRelayOrigin(metadata.relayUrl);
  const openUrl =
    metadata.surfaceProfile.kind === "standalone"
      ? projectOpenUrl(metadata.relayUrl, row.relay_project_ref)
      : undefined;
  return {
    project_id: row.project_id,
    surface_profile: metadata.surfaceProfile,
    display_name: row.display_name,
    workspace_path: row.workspace_root,
    status: row.status,
    provider_status: providerStatus,
    ...(providerModel === undefined ? {} : { provider_model: providerModel }),
    ...(row.relay_project_ref === undefined ? {} : { relay_project_ref: row.relay_project_ref }),
    ...(relayOrigin === undefined ? {} : { relay_origin: relayOrigin }),
    ...(openUrl === undefined ? {} : { open_url: openUrl }),
    ...(row.relay_connection_status === undefined
      ? {}
      : { relay_connection_status: row.relay_connection_status }),
    ...(metadata.activityAt === undefined ? {} : { activity_at: metadata.activityAt }),
    ...(metadata.createdAt === undefined ? {} : { created_at: metadata.createdAt }),
    ...(row.host_version === undefined ? {} : { host_version: row.host_version }),
    ...(row.host_version === undefined || row.host_version === currentVersion
      ? {}
      : { update_required: true }),
  };
}

function safeRelayOrigin(value: string | undefined): string | undefined {
  try {
    const url = new URL(value ?? "");
    return !url.username && !url.password && (url.protocol === "https:" || url.protocol === "http:")
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
}

function projectOpenUrl(
  relayUrl: string | undefined,
  relayProjectRef: RelayProjectRef | undefined,
): string | undefined {
  if (relayUrl === undefined || relayProjectRef === undefined) {
    return undefined;
  }

  try {
    const url = new URL(
      `/projects?open=${encodeURIComponent(relayProjectRouteSegment(relayProjectRef))}`,
      relayUrl,
    );
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

function readProjectActivityAt(
  tuttiHome: string,
  row: RuntimeProjectRow,
  binding: MachineProjectBindingRecord | null,
): string | undefined {
  if (row.last_connected_at !== undefined) {
    return row.last_connected_at;
  }

  try {
    const endpoint = readMachineRuntimeEndpoint(tuttiHome, row.project_id);
    if (endpoint !== null) {
      return endpoint.updated_at;
    }
  } catch {
    // Invalid endpoint state is already represented by the project status.
  }

  try {
    return binding?.updated_at;
  } catch {
    return undefined;
  }
}

function relayUrlFromJoinUrl(joinUrl: string | undefined): string | undefined {
  if (joinUrl === undefined) {
    return undefined;
  }
  try {
    return new URL(joinUrl).origin;
  } catch {
    return undefined;
  }
}

export class LocalConsoleProjectService {
  readonly #tuttiHome: string;
  readonly #serviceEnvironment: NodeJS.ProcessEnv;
  readonly #fetchImpl: FetchLike;
  readonly #validateProviderCredential: OpenAiProviderCredentialValidator;
  readonly #operations: LocalConsoleOperationCoordinator;
  readonly #now: () => Date;
  readonly #launches = new Map<string, Promise<LocalConsoleLaunchResult>>();

  constructor(options: {
    tuttiHome: string;
    serviceEnvironment?: NodeJS.ProcessEnv;
    fetchImpl?: FetchLike;
    validateProviderCredential?: OpenAiProviderCredentialValidator;
    operations?: LocalConsoleOperationCoordinator;
    now?: () => Date;
  }) {
    this.#tuttiHome = resolve(options.tuttiHome);
    this.#serviceEnvironment = options.serviceEnvironment ?? process.env;
    this.#fetchImpl = options.fetchImpl ?? fetch;
    this.#operations = options.operations ?? new LocalConsoleOperationCoordinator();
    this.#now = options.now ?? (() => new Date());
    this.#validateProviderCredential =
      options.validateProviderCredential ?? validateOpenAiCredential;
  }

  #operationOptions(context: LocalConsoleInvocationContext): {
    cwd: string;
    env: NodeJS.ProcessEnv;
  } {
    return {
      cwd: context.source === "terminal" ? context.currentDirectory : this.#tuttiHome,
      env: createLocalConsoleOperationEnvironment({
        serviceEnvironment: this.#serviceEnvironment,
        invocationEnvironment: context.environment,
        tuttiHome: this.#tuttiHome,
      }),
    };
  }

  async listProjects(
    context: LocalConsoleInvocationContext,
    projectId?: ProjectId,
  ): Promise<LocalConsoleProject[]> {
    const operation = this.#operationOptions(context);
    const rows = await listRuntimeProjects({
      all: true,
      ...(projectId === undefined ? {} : { projectId }),
      fetchImpl: this.#fetchImpl,
      ...operation,
    });
    return rows.map((row) => {
      let binding: MachineProjectBindingRecord | null = null;
      try {
        binding = readMachineProjectBinding(this.#tuttiHome, row.project_id);
      } catch {
        // Invalid binding state is already represented by the project status.
      }
      let createdAt = binding?.created_at;
      if (createdAt === undefined) {
        try {
          createdAt = readHostRegistrationSecret(this.#tuttiHome, row.project_id).created_at;
        } catch {
          // Damaged legacy metadata remains visible without an invented creation date.
        }
      }
      const provider = readProjectModelAccess({
        tuttiHome: this.#tuttiHome,
        projectId: row.project_id,
        relayUrl: binding?.relay_url ?? resolveRelayUrl(operation.env),
      });
      const providerModel =
        provider.status === "not_configured"
          ? undefined
          : provider.status === "managed"
            ? "Tenso"
            : provider.default_model;
      const activityAt = readProjectActivityAt(this.#tuttiHome, row, binding);
      return {
        hidden: projectHidden(this.#tuttiHome, row.project_id),
        ...projectFromRuntimeRow(row, provider.status, providerModel, {
          ...(activityAt === undefined ? {} : { activityAt }),
          ...(createdAt === undefined ? {} : { createdAt }),
          relayUrl:
            binding?.relay_url ??
            relayUrlFromJoinUrl(row.join_url) ??
            resolveRelayUrl(operation.env),
          surfaceProfile: binding?.surface_profile ?? createProjectSurfaceProfile(),
        }),
      };
    });
  }

  async setVisibility(projectId: string, hidden: boolean) {
    return this.#operations.runProjectOperation(() => {
      setProjectHidden(this.#tuttiHome, projectId, hidden);
      return { status: "ok" as const };
    }, projectId);
  }

  async relocate(projectId: string, workspacePath: string, expectedPath: string) {
    return this.#operations.runProjectOperation(() => {
      relocateProject(this.#tuttiHome, projectId, workspacePath, expectedPath);
      return { status: "ok" as const };
    }, projectId);
  }

  async #readProject(
    projectId: string,
    context: LocalConsoleInvocationContext,
  ): Promise<LocalConsoleProject> {
    // Validate against local inventory before touching paths; don't probe unrelated Hosts.
    const id = listMachineProjectIds(this.#tuttiHome).find((candidate) => candidate === projectId);
    const project = id === undefined ? undefined : (await this.listProjects(context, id))[0];
    if (project === undefined) {
      throw new LocalConsoleProjectError(
        "project_not_found",
        "The project could not be read from the machine project list.",
        404,
      );
    }
    return project;
  }

  async readFeishuSetup(
    projectId: string,
    context: LocalConsoleInvocationContext,
  ): Promise<FeishuSetupProjection> {
    const project = await this.#readProject(projectId, context);
    if (project.surface_profile.kind !== "feishu") {
      throw new LocalConsoleProjectError(
        "project_surface_mismatch",
        "Tenso Workspace projects do not use a Feishu connection.",
      );
    }

    let endpoint: MachineRuntimeEndpointRecord | null;
    try {
      endpoint = resolveManagedProjectContext({
        target: projectId,
        ...this.#operationOptions(context),
      }).runtime_endpoint;
    } catch {
      throw new LocalConsoleProjectError(
        "feishu_setup_unavailable",
        "The Feishu connection state is temporarily unavailable.",
        503,
      );
    }
    if (endpoint === null) {
      throw new LocalConsoleProjectError(
        "host_not_running",
        "Resume this project before viewing its Feishu connection.",
        409,
      );
    }

    let status: Awaited<ReturnType<typeof readHostLocalLaunchStatus>>;
    try {
      status = await readHostLocalLaunchStatus({ endpoint, fetchImpl: this.#fetchImpl });
    } catch {
      throw new LocalConsoleProjectError(
        "feishu_setup_unavailable",
        "The running Host did not return its Feishu connection state.",
        503,
      );
    }
    if (status.project_id !== project.project_id || status.relay?.feishu_setup === undefined) {
      throw new LocalConsoleProjectError(
        "feishu_setup_unavailable",
        "The running Host did not return its Feishu connection state.",
        503,
      );
    }

    const setup = status.relay.feishu_setup;
    if (setup.state === "pairing_required" && setup.visibility === "visible_once") {
      const expiresAt = Date.parse(setup.expires_at);
      if (!Number.isFinite(expiresAt) || expiresAt <= this.#now().getTime()) {
        return { state: "pairing_required", visibility: "not_recoverable" };
      }
    }
    return setup;
  }

  async #startManagedHost(options: {
    workspaceRoot: string;
    tuttiHome: string;
    projectId: ProjectId;
    env: NodeJS.ProcessEnv;
    inviteMode?: "required" | "preserve";
  }) {
    const startup = spawnDetachedHost({
      tuttiHome: options.tuttiHome,
      projectId: options.projectId,
      workspaceRoot: options.workspaceRoot,
      env: options.env,
      inheritProcessEnv: false,
    });
    return await waitForManagedHostReady({
      tuttiHome: options.tuttiHome,
      projectId: options.projectId,
      workspaceRoot: options.workspaceRoot,
      fetchImpl: this.#fetchImpl,
      startupAttemptRef: startup.startup_attempt_ref,
      ...(options.inviteMode === undefined ? {} : { inviteMode: options.inviteMode }),
    });
  }

  async discoverModels(input: {
    baseUrl: string;
    apiKey: string;
  }): Promise<{ kind: "ok"; models: string[] } | { kind: "unavailable"; reason: string }> {
    const provider = validateProvider({
      base_url: input.baseUrl,
      api_key: input.apiKey,
      model: "model-discovery",
    });
    return await discoverOpenAiModels({
      apiBaseUrl: provider.base_url,
      apiKey: provider.api_key,
    });
  }

  async switchToCustomEndpoint(
    projectId: string,
    input: LocalConsoleProviderInput,
    context: LocalConsoleInvocationContext,
  ) {
    return this.#operations.runProjectOperation(async () => {
      try {
        const project = resolveManagedProjectContext({
          target: projectId,
          ...this.#operationOptions(context),
        });
        const relayUrl = project.binding?.relay_url;
        const managed = relayUrl
          ? findNativeManagedProject({
              tuttiHome: this.#tuttiHome,
              projectId: project.project_id,
              relayUrl,
            })
          : null;
        if (!managed)
          throw new LocalConsoleProjectError(
            "model_access_changed",
            "Model access has changed. Refresh the project.",
            409,
          );
        // Validate before stopping the Host or touching any project configuration.
        const provider = await this.#validateLaunchProvider(validateProvider(input));
        const restart = await this.#stopIdleModelAccessHost(project.project_id);
        const configured = await switchManagedProjectToByok({
          tuttiHome: this.#tuttiHome,
          projectId: project.project_id,
          expectedRequestRef: managed.journal.request_ref,
          apiKey: provider.input.api_key,
          apiBaseUrl: provider.input.base_url,
          defaultModel: provider.input.model,
          validateCredential: () => Promise.resolve(provider.validation),
        });
        if (configured.kind !== "configured")
          throw new LocalConsoleProjectError(
            configured.reason,
            localConsoleProviderValidationMessage(configured),
          );
        let restartStatus: "not_needed" | "restarted" | "failed" = "not_needed";
        if (restart) {
          try {
            await this.#startManagedHost({
              workspaceRoot: project.workspace_root,
              tuttiHome: this.#tuttiHome,
              projectId: project.project_id,
              env: { ...this.#operationOptions(context).env, TUTTI_RELAY_URL: relayUrl! },
              inviteMode: "preserve",
            });
            restartStatus = "restarted";
          } catch {
            restartStatus = "failed";
          }
        }
        return { status: "configured" as const, restart: restartStatus };
      } catch (error) {
        if (error instanceof ManagedLocalStateError)
          throw new LocalConsoleProjectError(
            error.code,
            "Model access could not be changed. Refresh the project and try again.",
            409,
          );
        throw this.#normalizeError(error);
      }
    }, projectId);
  }

  async #stopIdleModelAccessHost(projectId: ProjectId): Promise<boolean> {
    const endpoint = readMachineRuntimeEndpoint(this.#tuttiHome, projectId);
    let restart = false;
    if (endpoint) {
      let live = true;
      try {
        process.kill(endpoint.pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") live = false;
      }
      if (live) {
        const stopped = await requestHostLocalIdleShutdown({
          endpoint,
          fetchImpl: this.#fetchImpl,
        });
        if (stopped !== "accepted")
          throw new LocalConsoleProjectError(
            "model_access_busy",
            "Wait for this project's work to finish, then try again.",
            409,
          );
        await waitForHostShutdown({
          endpoint,
          probeRuntimeEndpoint: (current) => {
            try {
              process.kill(current.pid, 0);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === "ESRCH")
                return Promise.resolve({ kind: "stale" as const, reason: "process exited" });
            }
            return Promise.resolve({ kind: "alive" as const });
          },
          shutdownWaitMs: STOP_SHUTDOWN_WAIT_MS,
        });
        restart = true;
      }
    }
    return restart;
  }

  async #validateLaunchProvider(
    input: LocalConsoleProviderInput,
  ): Promise<ValidatedLocalConsoleProvider> {
    let validation: OpenAiCredentialValidationResult;
    try {
      validation = isOpenAiApiKey(input.api_key)
        ? await this.#validateProviderCredential({
            apiKey: input.api_key,
            apiBaseUrl: input.base_url,
            defaultModel: input.model,
          })
        : {
            kind: "failed",
            reason: "provider_auth_invalid",
            retryable: false,
          };
    } catch (error) {
      throw this.#normalizeError(error);
    }

    if (validation.kind === "failed") {
      const failure: LocalConsoleProviderValidationFailure = {
        kind: "validation_failed",
        reason: validation.reason,
        retryable: validation.retryable,
        ...(validation.diagnostic === undefined ? {} : { diagnostic: validation.diagnostic }),
      };
      throw new LocalConsoleProjectError(
        failure.reason,
        localConsoleProviderValidationMessage(failure),
      );
    }

    return { input, validation };
  }

  #requireStoredLaunchProvider(
    workspacePath: string,
    operation: { cwd: string; env: NodeJS.ProcessEnv },
  ): void {
    const context = resolveLaunchLocalContext({ workspacePath, ...operation });
    const provider =
      context.existing_identity.kind === "present"
        ? readProjectModelAccess({
            tuttiHome: context.tutti_home,
            projectId: context.existing_identity.project_id,
            relayUrl:
              readMachineProjectBinding(context.tutti_home, context.existing_identity.project_id)
                ?.relay_url ?? resolveRelayUrl(operation.env),
          })
        : { status: "not_configured" as const };
    if (!hasProjectModelConfiguration(provider)) {
      throw new LocalConsoleProjectError(
        "provider_configuration_required",
        "This project does not have a valid saved Provider. Configure it in the launch form.",
      );
    }
  }

  async launchProject(
    input: {
      workspacePath: string;
      project?: LocalConsoleProjectMetadataInput;
      provider?: LocalConsoleProviderInput;
      surface?: ProjectSurface;
    },
    context: LocalConsoleInvocationContext,
    accountHandoff?: LocalConsoleAccountHandoff,
  ): Promise<LocalConsoleLaunchResult> {
    const workspacePath = validateWorkspacePath(input.workspacePath);
    const active = this.#launches.get(workspacePath);
    if (active !== undefined) {
      return await active;
    }

    const identity = readProjectIdentity(workspacePath);
    const launch = this.#operations
      .runProjectOperation(
        async () =>
          await this.#launchProject(
            {
              workspacePath,
              ...(input.project === undefined
                ? {}
                : { project: validateProjectMetadata(input.project) }),
              ...(input.provider === undefined
                ? {}
                : { provider: validateProvider(input.provider) }),
              ...(input.surface === undefined ? {} : { surface: input.surface }),
            },
            context,
            accountHandoff,
          ),
        identity.kind === "present" ? identity.project_id : `new:${workspacePath}`,
      )
      .finally(() => {
        this.#launches.delete(workspacePath);
      });
    this.#launches.set(workspacePath, launch);
    return await launch;
  }

  async #launchProject(
    input: {
      workspacePath: string;
      project?: LocalConsoleProjectMetadataInput;
      provider?: LocalConsoleProviderInput;
      surface?: ProjectSurface;
    },
    context: LocalConsoleInvocationContext,
    accountHandoff?: LocalConsoleAccountHandoff,
  ): Promise<LocalConsoleLaunchResult> {
    const operation = this.#operationOptions(context);
    if (input.provider !== undefined) {
      const local = resolveLaunchLocalContext({ workspacePath: input.workspacePath, ...operation });
      if (
        local.existing_identity.kind === "present" &&
        readProjectModelAccess({
          tuttiHome: local.tutti_home,
          projectId: local.existing_identity.project_id,
          relayUrl:
            readMachineProjectBinding(local.tutti_home, local.existing_identity.project_id)
              ?.relay_url ?? resolveRelayUrl(operation.env),
        }).status === "managed"
      ) {
        throw new LocalConsoleProjectError(
          "managed_model_fixed",
          "Managed projects cannot be changed through BYOK setup.",
          409,
        );
      }
    }
    if (input.provider === undefined) {
      try {
        this.#requireStoredLaunchProvider(input.workspacePath, operation);
      } catch (error) {
        throw this.#normalizeError(error);
      }
    }
    const provider =
      input.provider === undefined ? undefined : await this.#validateLaunchProvider(input.provider);

    let preparation: Awaited<ReturnType<typeof prepareLaunchProject>>;
    try {
      preparation = await prepareLaunchProject({
        workspacePath: input.workspacePath,
        yes: true,
        ...(input.project === undefined
          ? {}
          : {
              projectDisplayName: input.project.display_name,
              ...(input.project.description === undefined
                ? {}
                : { projectDescription: input.project.description }),
            }),
        ...(input.surface === undefined ? {} : { projectSurface: input.surface }),
        ...operation,
      });
    } catch (error) {
      throw this.#normalizeError(error);
    }

    if (provider !== undefined && preparation.provider_status === "managed") {
      throw new LocalConsoleProjectError(
        "managed_model_fixed",
        "Managed projects cannot be changed through BYOK setup.",
        409,
      );
    }
    if (provider !== undefined) {
      const configured = await configureProjectOpenAiProvider({
        tuttiHome: preparation.tutti_home,
        projectId: preparation.project_id,
        apiBaseUrl: provider.input.base_url,
        apiKey: provider.input.api_key,
        defaultModel: provider.input.model,
        validateCredential: () => Promise.resolve(provider.validation),
      });
      if (configured.kind === "validation_failed") {
        throw new LocalConsoleProjectError(
          configured.reason,
          localConsoleProviderValidationMessage(configured),
        );
      }
    } else if (!hasProjectModelConfiguration(preparation.provider_config)) {
      throw new LocalConsoleProjectError(
        "provider_configuration_required",
        "This project does not have a valid saved Provider. Configure it in the launch form.",
      );
    }

    if (
      preparation.machine_local.binding.surface_profile.kind === "feishu" &&
      preparation.provider_status !== "managed" &&
      accountHandoff !== undefined
    ) {
      writeFeishuOwnerAccountHandoff({
        tuttiHome: preparation.tutti_home,
        projectId: preparation.project_id,
        token: accountHandoff.token,
        expiresAt: accountHandoff.expires_at,
        now: this.#now(),
      });
    }

    return this.#finishLaunch(preparation, context, operation.env);
  }

  // Called only by the native authority service while holding the Console operation
  // guard. It accepts a private, verified journal, never a browser-provided receipt.
  async launchAuthorizedProject(
    state: NativeManagedState,
    requestRef: string,
    context: LocalConsoleInvocationContext,
  ): Promise<LocalConsoleLaunchResult> {
    const operation = this.#operationOptions(context);
    state.bootstrap(requestRef, this.#now());
    const row = state.read(requestRef);
    if (row.existing_relay_project_ref !== undefined && row.state !== "registered") {
      const target = readExistingManagedTarget({
        tuttiHome: this.#tuttiHome,
        relayOrigin: state.origin,
        projectId: row.project_id,
        workspaceRoot: row.workspace_root,
        surface: row.surface,
        requireStopped: false,
      });
      if (
        target.relayProjectRef !== row.existing_relay_project_ref ||
        target.hostSecret !== row.host_registration_secret
      )
        throw new ManagedLocalStateError("managed_existing_project_mismatch");
      const pointer = state.projectPointer(row.project_id);
      if (
        (pointer?.disabled && pointer.request_ref === requestRef) ||
        (pointer &&
          pointer.request_ref !== requestRef &&
          pointer.request_ref !== row.previous_request_ref)
      )
        throw new ManagedLocalStateError("managed_project_binding_conflict");
      // Owner consent and validation precede this idle-only shutdown. Materialization
      // independently rechecks identity, stopped state and pointer under its lease.
      await this.#stopIdleModelAccessHost(row.project_id);
    }
    const preparation = await materializeManagedWorkspace({
      state,
      requestRef,
      tuttiHome: this.#tuttiHome,
      environment: operation.env,
      now: this.#now,
    });
    return this.#finishLaunch(preparation, context, {
      ...operation.env,
      TUTTI_RELAY_URL: state.origin,
    });
  }

  async #finishLaunch(
    preparation: Awaited<ReturnType<typeof prepareLaunchProject>>,
    context: LocalConsoleInvocationContext,
    environment: NodeJS.ProcessEnv,
  ): Promise<LocalConsoleLaunchResult> {
    try {
      const ready = await this.#startManagedHost({
        workspaceRoot: preparation.workspace_root,
        tuttiHome: preparation.tutti_home,
        projectId: preparation.project_id,
        env: environment,
      });
      if (
        preparation.machine_local.binding.surface_profile.kind === "standalone" &&
        ready.join_url === undefined
      ) {
        throw new LocalConsoleProjectError(
          "relay_registration_failed",
          "The host started, but Relay did not return a visible join link.",
        );
      }

      setProjectHidden(this.#tuttiHome, preparation.project_id, false);
      const projects = await this.listProjects(context);
      const project = projects.find((item) => item.project_id === preparation.project_id);
      if (project === undefined) {
        throw new LocalConsoleProjectError(
          "project_not_found",
          "The launched project could not be read from the machine project list.",
        );
      }
      return {
        project,
        project_created: preparation.project_identity_created,
        ...(ready.join_url === undefined ? {} : { join_url: ready.join_url }),
        ...(ready.join_token_expires_at === undefined
          ? {}
          : { join_token_expires_at: ready.join_token_expires_at }),
        ...(ready.feishu_setup === undefined ? {} : { feishu_setup: ready.feishu_setup }),
      };
    } catch (error) {
      throw this.#normalizeError(error);
    }
  }

  async openProject(
    projectId: string,
    context: LocalConsoleInvocationContext,
  ): Promise<LocalConsoleOpenResult> {
    return await this.#operations.runProjectOperation(async () => {
      const current = await this.#readProject(projectId, context);
      if (current.surface_profile.kind !== "standalone") {
        throw new LocalConsoleProjectError(
          "project_surface_mismatch",
          "Feishu collaboration projects do not use the Standalone workspace entry.",
        );
      }
      if (current.open_url === undefined) {
        throw new LocalConsoleProjectError(
          "project_open_unavailable",
          "This project does not have a Relay destination yet.",
        );
      }

      const updated = await this.#updateHostForOpen(current, projectId, context);
      if (updated.project.open_url === undefined) {
        throw new LocalConsoleProjectError(
          "project_open_unavailable",
          "This project does not have a Relay destination yet.",
        );
      }
      return {
        project: updated.project,
        handoff: await this.#resolveOpenHandoff(
          updated.project,
          updated.project.open_url,
          projectId,
          context,
        ),
        host_update: updated.hostUpdate,
      };
    }, projectId);
  }

  async #updateHostForOpen(
    current: LocalConsoleProject,
    projectId: string,
    context: LocalConsoleInvocationContext,
  ): Promise<{
    project: LocalConsoleProject;
    hostUpdate: LocalConsoleOpenResult["host_update"];
  }> {
    if (current.update_required !== true) {
      return { project: current, hostUpdate: "not_needed" };
    }

    let managed;
    try {
      managed = resolveManagedProjectContext({
        target: projectId,
        ...this.#operationOptions(context),
      });
    } catch (error) {
      throw this.#normalizeError(error);
    }
    if (
      !managed.workspace_exists ||
      managed.runtime_endpoint === null ||
      !hasProjectModelConfiguration(managed.provider_config)
    ) {
      return { project: current, hostUpdate: "deferred_unavailable" };
    }

    let shutdownDisposition;
    try {
      shutdownDisposition = await requestHostLocalIdleShutdown({
        endpoint: managed.runtime_endpoint,
        fetchImpl: this.#fetchImpl,
      });
    } catch {
      return { project: current, hostUpdate: "deferred_unavailable" };
    }
    if (shutdownDisposition !== "accepted") {
      return {
        project: current,
        hostUpdate: shutdownDisposition === "busy" ? "deferred_busy" : "deferred_unsupported",
      };
    }

    try {
      await waitForHostShutdown({
        endpoint: managed.runtime_endpoint,
        probeRuntimeEndpoint: createRuntimeEndpointProbe(this.#fetchImpl),
        shutdownWaitMs: OPEN_UPDATE_SHUTDOWN_WAIT_MS,
      });
      await this.#startManagedHost({
        workspaceRoot: managed.workspace_root,
        tuttiHome: managed.tutti_home,
        projectId: managed.project_id,
        env: this.#operationOptions(context).env,
        inviteMode: "preserve",
      });
      const project = await this.#readProject(projectId, context);
      if (project.open_url === undefined) {
        throw new LocalConsoleProjectError(
          "project_open_unavailable",
          "The updated project does not have a Relay destination.",
        );
      }
      return { project, hostUpdate: "updated" };
    } catch (error) {
      throw this.#normalizeError(error);
    }
  }

  async #resolveOpenHandoff(
    project: LocalConsoleProject,
    openUrl: string,
    projectId: string,
    context: LocalConsoleInvocationContext,
  ): Promise<LocalConsoleOpenResult["handoff"]> {
    const projectOpen = (): LocalConsoleOpenResult["handoff"] => ({
      kind: "project_open",
      url: openUrl,
    });

    let runtimeEndpoint: MachineRuntimeEndpointRecord;
    let relay: HostLaunchRelaySummary;
    try {
      const managed = resolveManagedProjectContext({
        target: projectId,
        ...this.#operationOptions(context),
      });
      if (managed.runtime_endpoint === null || project.relay_project_ref === undefined) {
        return projectOpen();
      }

      const status = await readHostLocalLaunchStatus({
        endpoint: managed.runtime_endpoint,
        fetchImpl: this.#fetchImpl,
      });
      const resolvedRelay = relayStatusFromLocalStatus(status);
      if (
        resolvedRelay === undefined ||
        resolvedRelay.relay_project_ref !== project.relay_project_ref
      ) {
        return projectOpen();
      }
      const relayUrl = managed.binding?.relay_url ?? relayUrlFromJoinUrl(openUrl);
      if (relayUrl === undefined) {
        return projectOpen();
      }

      const credential = readHostRegistrationSecret(managed.tutti_home, managed.project_id);
      const membership = await readRelayProjectMembershipState({
        relayUrl,
        projectId: managed.project_id,
        relayProjectRef: resolvedRelay.relay_project_ref,
        hostConnectionRef: resolvedRelay.host_connection_ref,
        hostRegistrationSecret: credential.secret,
        fetch: this.#fetchImpl,
      });
      if (membership.membership_state === "established") {
        return projectOpen();
      }
      runtimeEndpoint = managed.runtime_endpoint;
      relay = resolvedRelay;
    } catch {
      return projectOpen();
    }

    try {
      const currentJoinUrl = readFreshVisibleJoinUrl(relay, this.#now());
      if (currentJoinUrl !== undefined) {
        return { kind: "project_join", url: currentJoinUrl };
      }

      const refreshed = await rotateHostLocalInvite({
        endpoint: runtimeEndpoint,
        fetchImpl: this.#fetchImpl,
      });
      const refreshedRelay = relayStatusFromLocalStatus(refreshed);
      const refreshedJoinUrl =
        refreshedRelay === undefined
          ? undefined
          : readFreshVisibleJoinUrl(refreshedRelay, this.#now());
      if (refreshedJoinUrl === undefined) {
        throw new LocalConsoleProjectError(
          "project_join_unavailable",
          "This project still needs its first member, but a fresh invitation could not be created.",
        );
      }
      return { kind: "project_join", url: refreshedJoinUrl };
    } catch (error) {
      throw this.#normalizeError(error);
    }
  }

  async refreshInvite(
    projectId: string,
    context: LocalConsoleInvocationContext,
  ): Promise<{ join_url: string; expires_at?: string }> {
    return await this.#operations.runProjectOperation(async () => {
      const project = resolveManagedProjectContext({
        target: projectId,
        ...this.#operationOptions(context),
      });
      if (project.binding?.surface_profile.kind !== "standalone") {
        throw new LocalConsoleProjectError(
          "project_surface_mismatch",
          "Feishu collaboration projects do not use Standalone invite links.",
        );
      }
      if (project.runtime_endpoint === null) {
        throw new LocalConsoleProjectError(
          "host_not_running",
          "Launch this project before creating an invite link.",
        );
      }
      try {
        const status = await rotateHostLocalInvite({
          endpoint: project.runtime_endpoint,
          fetchImpl: this.#fetchImpl,
        });
        const joinUrl = status.relay?.join_url;
        if (joinUrl === undefined) {
          throw new LocalConsoleProjectError(
            "relay_registration_failed",
            "Relay did not return a visible invite link.",
          );
        }
        return {
          join_url: joinUrl,
          ...(status.relay?.join_token_expires_at === undefined
            ? {}
            : { expires_at: status.relay.join_token_expires_at }),
        };
      } catch (error) {
        throw this.#normalizeError(error);
      }
    }, projectId);
  }

  async stopProject(
    projectId: string,
    context: LocalConsoleInvocationContext,
  ): Promise<{ message: string }> {
    this.#operations.skipBackgroundRestore(projectId);
    return await this.#operations.runProjectOperation(async () => {
      try {
        return {
          message: await runStopCommand(projectId, {
            ...this.#operationOptions(context),
            fetchImpl: this.#fetchImpl,
            shutdownWaitMs: STOP_SHUTDOWN_WAIT_MS,
          }),
        };
      } catch (error) {
        throw this.#normalizeError(error);
      }
    }, projectId);
  }

  #normalizeError(error: unknown): LocalConsoleProjectError {
    if (error instanceof LocalConsoleProjectError) {
      return error;
    }
    if (error instanceof LocalConsoleOperationConflictError) {
      return new LocalConsoleProjectError(error.code, error.message, error.statusCode);
    }
    if (error instanceof LaunchError) {
      return new LocalConsoleProjectError(
        error.code,
        error.message,
        ["relay_unavailable", "existing_server_unhealthy", "relay_registration_failed"].includes(
          error.code,
        )
          ? 503
          : 422,
      );
    }
    return new LocalConsoleProjectError("local_console_failed", formatCliErrorReason(error), 500);
  }
}
