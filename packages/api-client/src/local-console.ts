import { requestJson, type ApiClientTransport } from "./http.js";
import type { ProjectSurface, ProjectSurfaceProfile } from "@tutti/shared/domain";
import type { FeishuSetupProjection } from "@tutti/shared/schemas/internal";
import type { ManagedProjectDraftInput, ManagedProjectPreparation } from "./managed-projects.js";
import { ManagedAccountUsageSchema, type ManagedAccountUsage } from "@tutti/shared/schemas/api";
import { Value } from "@sinclair/typebox/value";

export type LocalConsoleFeishuSetup = FeishuSetupProjection;

export type LocalConsoleProjectStatus =
  | "online"
  | "reconnecting"
  | "relay-unavailable"
  | "stale"
  | "stopped"
  | "workspace-missing"
  | "workspace-replaced"
  | "invalid";

export type LocalConsoleProject = {
  project_id: string;
  surface_profile: ProjectSurfaceProfile;
  display_name: string;
  workspace_path: string;
  status: LocalConsoleProjectStatus;
  provider_status: "configured" | "not_configured" | "invalid" | "managed";
  provider_model?: string;
  relay_project_ref?: string;
  relay_origin?: string;
  open_url?: string;
  relay_connection_status?: string;
  created_at?: string;
  activity_at?: string;
  host_version?: string;
  update_required?: boolean;
  hidden?: boolean;
  /** Present only while this project is queued for or undergoing desktop restoration. */
  restore_state?: "queued" | "restoring";
};

export type LocalConsoleBootstrap = {
  capabilities?: string[];
  account_gate?: { status: "required" } | { status: "ready"; account?: { display_name: string } };
  csrf_token: string;
  default_projects_directory?: string;
  version: string;
  invocation: { source: "terminal"; current_directory: string } | { source: "desktop" };
  platform: string;
  folder_picker: "macos" | "zenity" | "kdialog" | "unavailable";
  package_update_completion?: {
    source_version: string;
    target_version: string;
    restart_failure_count: number;
  };
};

export type LocalConsolePackageUpdateReason =
  | "installation_not_global"
  | "custom_home"
  | "npm_unavailable"
  | "npm_global_root_mismatch"
  | "npm_version_unsupported"
  | "registry_unavailable"
  | "global_prefix_read_only"
  | "console_busy"
  | "host_busy"
  | "host_identity_unverified"
  | "update_in_progress"
  | "update_recovery_required"
  | "npm_install_failed"
  | "post_install_validation_failed"
  | "completion_start_failed"
  | "completion_failed"
  | "worker_crashed"
  | "host_restore_failed";

export type LocalConsolePackageUpdateStatus = {
  current_version: string;
  latest_version?: string;
  status: "up_to_date" | "ready" | "blocked" | "updating" | "failed";
  can_update: boolean;
  reason_code?: LocalConsolePackageUpdateReason;
  phase?: "preparing" | "stopping_hosts" | "installing" | "restarting";
};

export type LocalConsoleProviderInput = {
  base_url: string;
  api_key: string;
  model: string;
};

export type LocalConsoleLaunchResult = {
  project: LocalConsoleProject;
  project_created: boolean;
  join_url?: string;
  join_token_expires_at?: string;
  feishu_setup?: LocalConsoleFeishuSetup;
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

export type LocalConsoleApiClient = {
  readAccountUsage: (signal?: AbortSignal) => Promise<ManagedAccountUsage>;
  authorizeManagedProject: (
    requestRef: string,
    signal?: AbortSignal,
  ) => Promise<ManagedProjectPreparation>;
  prepareManagedProject: (
    input: ManagedProjectDraftInput,
    signal?: AbortSignal,
  ) => Promise<ManagedProjectPreparation>;
  readManagedProject: (
    requestRef: string,
    signal?: AbortSignal,
  ) => Promise<ManagedProjectPreparation>;
  reconcileManagedProject: (
    requestRef: string,
    signal?: AbortSignal,
  ) => Promise<ManagedProjectPreparation>;
  validateManagedProject: (
    requestRef: string,
    signal?: AbortSignal,
  ) => Promise<ManagedProjectPreparation>;
  launchManagedProject: (
    requestRef: string,
    signal?: AbortSignal,
  ) => Promise<LocalConsoleLaunchResult>;
  exchangeSession: (
    accessToken: string,
    accountDisplayName?: string,
  ) => Promise<{
    csrf_token: string;
    context_token: string;
    expires_at: string;
  }>;
  getBootstrap: () => Promise<LocalConsoleBootstrap>;
  createAccountContinuation: () => Promise<{
    access_token: string;
    expires_at: string;
  }>;
  heartbeat: () => Promise<{ status: "ok" }>;
  getProjects: (signal?: AbortSignal) => Promise<{
    projects: LocalConsoleProject[];
    /** Absent on older Hosts. Only true while the desktop restore operation is active. */
    restoring?: boolean;
  }>;
  getFeishuSetup: (projectId: string) => Promise<LocalConsoleFeishuSetup>;
  getPackageUpdate: (options?: {
    refresh?: boolean;
    signal?: AbortSignal;
  }) => Promise<LocalConsolePackageUpdateStatus>;
  startPackageUpdate: () => Promise<LocalConsolePackageUpdateStatus>;
  createProjectFolder: (
    input: { request_ref: string; display_name: string; parent_directory?: string },
    signal?: AbortSignal,
  ) => Promise<{ workspace_path: string }>;
  pickFolder: () => Promise<
    | { kind: "selected"; path: string }
    | { kind: "cancelled" }
    | { kind: "unavailable"; message: string }
  >;
  discoverModels: (input: {
    base_url: string;
    api_key: string;
  }) => Promise<{ kind: "ok"; models: string[] } | { kind: "unavailable"; reason: string }>;
  launchProject: (input: {
    workspace_path: string;
    project?: {
      display_name: string;
      description?: string;
    };
    provider?: LocalConsoleProviderInput;
    surface?: ProjectSurface;
  }) => Promise<LocalConsoleLaunchResult>;
  openProject: (projectId: string) => Promise<LocalConsoleOpenResult>;
  prioritizeProjectRestore: (projectId: string) => Promise<{ status: "ok" }>;
  refreshInvite: (projectId: string) => Promise<{ join_url: string; expires_at?: string }>;
  setProjectHidden: (projectId: string, hidden: boolean) => Promise<{ status: "ok" }>;
  relocateProject: (
    projectId: string,
    workspacePath: string,
    expectedPath: string,
  ) => Promise<{ status: "ok" }>;
  stopProject: (projectId: string) => Promise<{ message: string }>;
  switchToCustomEndpoint: (
    projectId: string,
    input: LocalConsoleProviderInput,
  ) => Promise<{
    status: "configured";
    restart: "not_needed" | "restarted" | "failed";
  }>;
};

export function createLocalConsoleApiClient(options: {
  baseUrl: string;
  csrfToken?: () => string | undefined;
  contextToken?: () => string | undefined;
  fetch?: ApiClientTransport["fetch"];
}): LocalConsoleApiClient {
  const transport: ApiClientTransport = {
    baseUrl: options.baseUrl,
    credentials: "include",
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  };
  const contextHeaders = () => {
    const contextToken = options.contextToken?.();
    return contextToken === undefined ? {} : { "x-local-console-context": contextToken };
  };
  const mutationHeaders = () => {
    const csrfToken = options.csrfToken?.();
    return {
      ...contextHeaders(),
      ...(csrfToken === undefined ? {} : { "x-local-console-csrf": csrfToken }),
    };
  };

  return {
    readAccountUsage: async (signal) => {
      const result = await requestJson(transport, "/local-console/v1/account/managed-usage", {
        method: "POST",
        headers: mutationHeaders(),
        body: {},
        ...(signal === undefined ? {} : { signal }),
      });
      if (!Value.Check(ManagedAccountUsageSchema, result))
        throw new Error("managed_usage_invalid_response");
      return result;
    },
    authorizeManagedProject: (requestRef, signal) =>
      requestJson(transport, "/local-console/v1/managed-projects/authorize", {
        method: "POST",
        headers: mutationHeaders(),
        body: { request_ref: requestRef, trial_consent: "trial-project-v1" },
        ...(signal === undefined ? {} : { signal }),
      }),
    prepareManagedProject: (input, signal) =>
      requestJson(transport, "/local-console/v1/managed-projects/prepare", {
        method: "POST",
        headers: mutationHeaders(),
        body: input,
        ...(signal === undefined ? {} : { signal }),
      }),
    readManagedProject: (requestRef, signal) =>
      requestJson(transport, "/local-console/v1/managed-projects/read", {
        method: "POST",
        headers: mutationHeaders(),
        body: { request_ref: requestRef },
        ...(signal === undefined ? {} : { signal }),
      }),
    reconcileManagedProject: (requestRef, signal) =>
      requestJson(transport, "/local-console/v1/managed-projects/reconcile", {
        method: "POST",
        headers: mutationHeaders(),
        body: { request_ref: requestRef },
        ...(signal === undefined ? {} : { signal }),
      }),
    validateManagedProject: (requestRef, signal) =>
      requestJson(transport, "/local-console/v1/managed-projects/validate", {
        method: "POST",
        headers: mutationHeaders(),
        body: { request_ref: requestRef },
        ...(signal === undefined ? {} : { signal }),
      }),
    launchManagedProject: (requestRef, signal) =>
      requestJson(transport, "/local-console/v1/managed-projects/launch", {
        method: "POST",
        headers: mutationHeaders(),
        body: { request_ref: requestRef },
        ...(signal === undefined ? {} : { signal }),
      }),
    exchangeSession: (accessToken, accountDisplayName) =>
      requestJson(transport, "/local-console/v1/session", {
        method: "POST",
        body: {
          access_token: accessToken,
          ...(accountDisplayName === undefined ? {} : { account_display_name: accountDisplayName }),
        },
      }),
    getBootstrap: () =>
      requestJson(transport, "/local-console/v1/bootstrap", { headers: contextHeaders() }),
    createAccountContinuation: () =>
      requestJson(transport, "/local-console/v1/account-continuations", {
        method: "POST",
        headers: mutationHeaders(),
      }),
    heartbeat: () =>
      requestJson(transport, "/local-console/v1/heartbeat", { headers: contextHeaders() }),
    getProjects: (signal) =>
      requestJson(transport, "/local-console/v1/projects", {
        headers: contextHeaders(),
        ...(signal ? { signal } : {}),
      }),
    getFeishuSetup: (projectId) =>
      requestJson(
        transport,
        `/local-console/v1/projects/${encodeURIComponent(projectId)}/feishu-setup`,
        { headers: contextHeaders() },
      ),
    getPackageUpdate: (input = {}) =>
      requestJson(transport, "/local-console/v1/package-update", {
        headers: contextHeaders(),
        ...(input.refresh === true ? { query: { refresh: "true" } } : {}),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      }),
    startPackageUpdate: () =>
      requestJson(transport, "/local-console/v1/package-update", {
        method: "POST",
        headers: mutationHeaders(),
      }),
    createProjectFolder: (input, signal) =>
      requestJson(transport, "/local-console/v1/folders/create", {
        method: "POST",
        headers: mutationHeaders(),
        body: input,
        ...(signal === undefined ? {} : { signal }),
      }),
    pickFolder: () =>
      requestJson(transport, "/local-console/v1/folders/pick", {
        method: "POST",
        headers: mutationHeaders(),
        body: {},
      }),
    discoverModels: (input) =>
      requestJson(transport, "/local-console/v1/providers/models", {
        method: "POST",
        headers: mutationHeaders(),
        body: input,
      }),
    launchProject: (input) =>
      requestJson(transport, "/local-console/v1/projects/launch", {
        method: "POST",
        headers: mutationHeaders(),
        body: input,
      }),
    openProject: (projectId) =>
      requestJson(transport, `/local-console/v1/projects/${encodeURIComponent(projectId)}/open`, {
        method: "POST",
        headers: mutationHeaders(),
        body: {},
      }),
    prioritizeProjectRestore: (projectId) =>
      requestJson(
        transport,
        `/local-console/v1/projects/${encodeURIComponent(projectId)}/restore-priority`,
        {
          method: "POST",
          headers: mutationHeaders(),
          body: {},
        },
      ),
    refreshInvite: (projectId) =>
      requestJson(transport, `/local-console/v1/projects/${encodeURIComponent(projectId)}/invite`, {
        method: "POST",
        headers: mutationHeaders(),
        body: {},
      }),
    setProjectHidden: (projectId, hidden) =>
      requestJson(
        transport,
        `/local-console/v1/projects/${encodeURIComponent(projectId)}/visibility`,
        { method: "POST", headers: mutationHeaders(), body: { hidden } },
      ),
    relocateProject: (projectId, workspacePath, expectedPath) =>
      requestJson(
        transport,
        `/local-console/v1/projects/${encodeURIComponent(projectId)}/relocate`,
        {
          method: "POST",
          headers: mutationHeaders(),
          body: { workspace_path: workspacePath, expected_path: expectedPath },
        },
      ),
    stopProject: (projectId) =>
      requestJson(transport, `/local-console/v1/projects/${encodeURIComponent(projectId)}/stop`, {
        method: "POST",
        headers: mutationHeaders(),
        body: {},
      }),
    switchToCustomEndpoint: (projectId, input) =>
      requestJson(
        transport,
        `/local-console/v1/projects/${encodeURIComponent(projectId)}/custom-endpoint`,
        { method: "POST", headers: mutationHeaders(), body: input },
      ),
  };
}
