import { basename, resolve } from "node:path";

import type { ProjectSurface } from "@tutti/shared/domain";
import { createProjectId, type ProjectId } from "@tutti/shared/ids";
import type { ProviderConfigProjection } from "@tutti/shared/schemas/api";
import { resolveTuttiHome } from "../../providers/openai/index.js";
import { readProjectModelAccess } from "../managed-access/project-provider.js";
import { LaunchError } from "./errors.js";
import {
  assertSafeProjectRoot,
  ensureGitBootstrap,
  type GitBootstrapResult,
  type LaunchConfirmationHandler,
} from "./git-bootstrap.js";
import {
  assertReservedMachineProjectIdentity,
  ensureMachineProjectBinding,
  type MachineProjectBindingResult,
} from "./machine-local.js";
import {
  readProjectIdentity,
  readProjectDisplayName,
  writeProjectDescription,
  writeProjectDisplayName,
  writeProjectIdentity,
  type ProjectIdentityReadResult,
} from "./project-identity.js";

export type LaunchPreparationOptions = {
  workspacePath: string;
  yes?: boolean;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  now?: () => Date;
  confirm?: LaunchConfirmationHandler;
  allowWorkspaceRootTakeover?: boolean;
  projectDisplayName?: string;
  projectDescription?: string;
  projectSurface?: ProjectSurface;
  // Set only by native managed creation after independent Relay validation.
  reservedIdentity?: { projectId: ProjectId; hostRegistrationSecret: string };
};

export type LaunchProviderStatus = ProviderConfigProjection["status"];

export type LaunchPreparationResult = {
  status: "prepared";
  workspace_root: string;
  tutti_home: string;
  project_id: ProjectId;
  branch: "tutti/mainline";
  relay_url: string;
  local_diagnostic_endpoint: string;
  provider_status: LaunchProviderStatus;
  provider_config: ProviderConfigProjection;
  project_identity_created: boolean;
  git: GitBootstrapResult;
  machine_local: MachineProjectBindingResult;
};

const DEFAULT_RELAY_URL = "https://tenso.work";
const DEFAULT_HOST_ENDPOINT_HOST = "127.0.0.1";
const AUTO_HOST_ENDPOINT_PORT = 0;

export type LaunchLocalDiagnosticEndpoint = {
  host: string;
  port: number;
  base_url: string;
};

export type LaunchLocalContext = {
  workspace_root: string;
  tutti_home: string;
  relay_url: string;
  local_diagnostic_endpoint: LaunchLocalDiagnosticEndpoint;
  existing_identity: ProjectIdentityReadResult;
};

export function resolveRelayUrl(env: NodeJS.ProcessEnv = process.env): string {
  return env.TUTTI_RELAY_URL ?? DEFAULT_RELAY_URL;
}

function readOptionalPort(value: string | undefined): number {
  if (value === undefined || value.trim() === "") {
    return AUTO_HOST_ENDPOINT_PORT;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
    throw new LaunchError(
      "port_unavailable",
      `Invalid TUTTI_HOST_ENDPOINT_PORT: ${value}`,
      "Use an integer port between 1 and 65535.",
    );
  }

  return parsed;
}

function resolveLocalDiagnosticEndpoint(env: NodeJS.ProcessEnv): LaunchLocalDiagnosticEndpoint {
  const host = env.TUTTI_HOST_ENDPOINT_HOST ?? DEFAULT_HOST_ENDPOINT_HOST;
  const port = readOptionalPort(env.TUTTI_HOST_ENDPOINT_PORT);
  return {
    host,
    port,
    base_url: `http://${host}:${port}`,
  };
}

export function resolveLaunchLocalContext(
  options: Pick<LaunchPreparationOptions, "workspacePath" | "env" | "cwd">,
): LaunchLocalContext {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const workspaceRoot = resolve(cwd, options.workspacePath);
  assertSafeProjectRoot(workspaceRoot);

  return {
    workspace_root: workspaceRoot,
    tutti_home: resolveTuttiHome(env.TUTTI_HOME, cwd),
    relay_url: resolveRelayUrl(env),
    local_diagnostic_endpoint: resolveLocalDiagnosticEndpoint(env),
    existing_identity: readProjectIdentity(workspaceRoot),
  };
}

export async function prepareLaunchProject(
  options: LaunchPreparationOptions,
): Promise<LaunchPreparationResult> {
  const context = resolveLaunchLocalContext(options);
  const workspaceRoot = context.workspace_root;
  const tuttiHome = context.tutti_home;
  const relayUrl = context.relay_url;
  const localDiagnosticEndpoint = context.local_diagnostic_endpoint.base_url;
  const existingIdentity = context.existing_identity;
  const projectId =
    existingIdentity.kind === "present"
      ? existingIdentity.project_id
      : (options.reservedIdentity?.projectId ?? createProjectId());
  if (options.reservedIdentity !== undefined) {
    if (projectId !== options.reservedIdentity.projectId)
      throw new LaunchError(
        "project_identity_conflict",
        "This directory belongs to a different project",
        "Use the directory approved in the native creation request.",
      );
    assertReservedMachineProjectIdentity({
      tuttiHome,
      projectId,
      workspaceRoot,
      relayUrl,
      surface: options.projectSurface ?? "standalone",
      hostSecret: options.reservedIdentity.hostRegistrationSecret,
    });
  }
  const projectIdentityCreated = existingIdentity.kind === "missing";
  const gitOptions: Parameters<typeof ensureGitBootstrap>[0] = {
    workspaceRoot,
    projectId,
    projectSetup: projectIdentityCreated ? "create" : "resume",
    ...(projectIdentityCreated
      ? { prepareBootstrapFiles: () => writeProjectIdentity(workspaceRoot, projectId) }
      : {}),
  };
  if (options.yes !== undefined) {
    gitOptions.assumeYes = options.yes;
  }
  if (options.confirm !== undefined) {
    gitOptions.confirm = options.confirm;
  }

  const git = await ensureGitBootstrap(gitOptions);
  if (projectIdentityCreated && options.projectDisplayName !== undefined) {
    writeProjectDisplayName(workspaceRoot, options.projectDisplayName);
  }
  if (projectIdentityCreated && options.projectDescription !== undefined) {
    writeProjectDescription(workspaceRoot, options.projectDescription);
  }
  const bindingOptions: Parameters<typeof ensureMachineProjectBinding>[0] = {
    tuttiHome,
    projectId,
    workspaceRoot,
    relayUrl,
    displayNameSnapshot:
      readProjectDisplayName(workspaceRoot) ?? (basename(workspaceRoot) || projectId),
  };
  if (options.allowWorkspaceRootTakeover !== undefined) {
    bindingOptions.allowWorkspaceRootTakeover = options.allowWorkspaceRootTakeover;
  }
  if (options.now !== undefined) {
    bindingOptions.now = options.now;
  }
  if (options.projectSurface !== undefined) {
    bindingOptions.surface = options.projectSurface;
  }
  if (options.reservedIdentity !== undefined) {
    bindingOptions.reservedHostSecret = options.reservedIdentity.hostRegistrationSecret;
  }

  const machineLocal = ensureMachineProjectBinding(bindingOptions);
  const providerConfig = readProjectModelAccess({
    tuttiHome,
    projectId,
    relayUrl,
  });

  return {
    status: "prepared",
    workspace_root: workspaceRoot,
    tutti_home: tuttiHome,
    project_id: projectId,
    branch: git.branch,
    relay_url: relayUrl,
    local_diagnostic_endpoint: localDiagnosticEndpoint,
    provider_status: providerConfig.status,
    provider_config: providerConfig,
    project_identity_created: projectIdentityCreated,
    git,
    machine_local: machineLocal,
  };
}

export function formatLaunchPreparation(result: LaunchPreparationResult): string {
  const localDiagnosticEndpoint = result.local_diagnostic_endpoint.endsWith(":0")
    ? result.local_diagnostic_endpoint.replace(/:0$/u, ":<auto>")
    : result.local_diagnostic_endpoint;
  const fields = [
    "Tenso launch prerequisites are ready",
    "",
    "Status: prepared",
    `Branch: ${result.branch}`,
    `Relay: ${result.relay_url}`,
    `Provider: ${result.provider_status}`,
    `Local diagnostic endpoint: ${localDiagnosticEndpoint}`,
    "",
    "Next: Relay host-control registration and visible-once join URL output are the next roadmap slice.",
  ];

  return fields.join("\n");
}
