import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";

import { ID_PREFIXES, isPrefixedId, type ProjectId } from "@tutti/shared/ids";

import { readProjectOpenAiProviderConfig, resolveTuttiHome } from "../../providers/openai/index.js";
import type { ProviderConfigProjection } from "@tutti/shared/schemas/api";
import { readProjectModelAccess } from "../managed-access/project-provider.js";
import { LaunchError } from "./errors.js";
import { assertSafeProjectRoot } from "./git-bootstrap.js";
import {
  inspectMachineProjectInventory,
  inspectMachineProjectInventories,
  type MachineProjectInventoryInspection,
} from "./machine-project-inspector.js";
import {
  readMachineProjectBinding,
  readMachineRuntimeEndpoint,
  type MachineProjectBindingRecord,
  type MachineRuntimeEndpointRecord,
} from "./machine-local.js";
import { readProjectDisplayName, readProjectIdentity } from "./project-identity.js";

export type ExistingProjectContext = {
  workspace_root: string;
  tutti_home: string;
  project_id: ProjectId;
  display_name: string;
  binding: MachineProjectBindingRecord | null;
  runtime_endpoint: MachineRuntimeEndpointRecord | null;
  provider_config: ProviderConfigProjection;
  provider_base_url?: string;
};

export type ManagedProjectContext = ExistingProjectContext & {
  workspace_exists: boolean;
};

type ProjectTargetEntry = {
  project_id: ProjectId;
  workspace_root: string;
  display_name: string;
  aliases: string[];
  workspace_state: MachineProjectInventoryInspection["workspace"]["kind"];
};

function readRuntimeEndpoint(
  tuttiHome: string,
  projectId: ProjectId,
): MachineRuntimeEndpointRecord | null {
  try {
    return readMachineRuntimeEndpoint(tuttiHome, projectId);
  } catch {
    return null;
  }
}

function readBinding(tuttiHome: string, projectId: ProjectId): MachineProjectBindingRecord | null {
  try {
    return readMachineProjectBinding(tuttiHome, projectId);
  } catch {
    return null;
  }
}

function projectTargetEntryFromInspection(
  inspection: MachineProjectInventoryInspection,
): ProjectTargetEntry | null {
  const workspaceRoot = inspection.workspace_root;
  if (workspaceRoot === undefined) {
    return null;
  }

  const workspaceName = basename(workspaceRoot) || inspection.project_id;
  const aliases =
    inspection.workspace.kind === "matching"
      ? Array.from(
          new Set([inspection.display_name, workspaceName].filter((alias) => alias.trim() !== "")),
        )
      : [];

  return {
    project_id: inspection.project_id,
    workspace_root: workspaceRoot,
    display_name: inspection.display_name,
    aliases,
    workspace_state: inspection.workspace.kind,
  };
}

function listProjectTargetEntries(tuttiHome: string): ProjectTargetEntry[] {
  return inspectMachineProjectInventories(tuttiHome)
    .map(projectTargetEntryFromInspection)
    .filter((entry): entry is ProjectTargetEntry => entry !== null);
}

function normalizeTargetName(value: string): string {
  return value.trim().toLowerCase();
}

function formatTargetMatch(entry: ProjectTargetEntry): string {
  return `${entry.project_id}  ${entry.workspace_state}  ${entry.display_name}`;
}

function resolveSingleTargetMatch(
  target: string,
  matches: ProjectTargetEntry[],
): ProjectTargetEntry {
  if (matches.length === 1) {
    return matches[0] as ProjectTargetEntry;
  }

  if (matches.length > 1) {
    throw new LaunchError(
      "project_target_ambiguous",
      `Project target is ambiguous: ${target}`,
      "Use the unique project ID prefix shown by `tenso ps`, or the full project ID from this error.",
      { matches: matches.map(formatTargetMatch) },
    );
  }

  throw new LaunchError(
    "project_target_not_found",
    `Project target was not found: ${target}`,
    "Run `tenso ps` to list known projects, or pass a project workspace path.",
  );
}

function resolveProjectTargetWorkspaceRoot(options: {
  target: string;
  cwd: string;
  tuttiHome: string;
}): string {
  return resolveProjectTargetEntry(options).workspace_root;
}

function resolveProjectTargetEntry(options: {
  target: string;
  cwd: string;
  tuttiHome: string;
}): ProjectTargetEntry {
  const target = options.target.trim();
  if (target === "") {
    return readProjectTargetEntryFromWorkspace(resolve(options.cwd, "."));
  }

  const pathCandidate = resolve(options.cwd, target);
  if (existsSync(pathCandidate)) {
    return readProjectTargetEntryFromWorkspace(pathCandidate);
  }

  if (isPrefixedId(target, ID_PREFIXES.project)) {
    const exactEntry = projectTargetEntryFromInspection(
      inspectMachineProjectInventory(target, options.tuttiHome),
    );
    if (exactEntry !== null) {
      return exactEntry;
    }
  }

  const entries = listProjectTargetEntries(options.tuttiHome);
  if (target.startsWith(ID_PREFIXES.project)) {
    const idPrefix = entries.filter((entry) => entry.project_id.startsWith(target));
    if (idPrefix.length > 0) {
      return resolveSingleTargetMatch(target, idPrefix);
    }
  }

  const normalizedTarget = normalizeTargetName(target);
  const nameMatches = entries.filter((entry) =>
    entry.aliases.some((alias) => normalizeTargetName(alias) === normalizedTarget),
  );
  return resolveSingleTargetMatch(target, nameMatches);
}

function readProjectTargetEntryFromWorkspace(workspaceRoot: string): ProjectTargetEntry {
  assertSafeProjectRoot(workspaceRoot);
  const identity = readProjectIdentity(workspaceRoot);
  if (identity.kind !== "present") {
    throw new LaunchError(
      "project_identity_conflict",
      "Current directory is not a Tenso project",
      "Run `tenso launch` from a project root first.",
    );
  }

  const workspaceName = basename(workspaceRoot) || identity.project_id;
  const displayName = readProjectDisplayName(workspaceRoot) ?? workspaceName;
  return {
    project_id: identity.project_id,
    workspace_root: workspaceRoot,
    display_name: displayName,
    aliases: Array.from(
      new Set([displayName, workspaceName].filter((alias) => alias.trim() !== "")),
    ),
    workspace_state: "matching",
  };
}

export function resolveLaunchWorkspacePath(options: {
  target?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}): string {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const target = options.target;
  if (target === undefined) {
    return resolve(cwd, ".");
  }

  const pathCandidate = resolve(cwd, target);
  if (existsSync(pathCandidate)) {
    return pathCandidate;
  }

  try {
    return resolveProjectTargetWorkspaceRoot({
      target,
      cwd,
      tuttiHome: resolveTuttiHome(env.TUTTI_HOME, cwd),
    });
  } catch (error) {
    if (
      error instanceof LaunchError &&
      error.code === "project_target_not_found" &&
      !target.startsWith(ID_PREFIXES.project)
    ) {
      return pathCandidate;
    }

    throw error;
  }
}

export function resolveExistingProjectContext(options: {
  target?: string;
  workspacePath?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}): ExistingProjectContext {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const tuttiHome = resolveTuttiHome(env.TUTTI_HOME, cwd);
  const workspaceRoot =
    options.workspacePath === undefined
      ? resolveProjectTargetWorkspaceRoot({
          target: options.target ?? ".",
          cwd,
          tuttiHome,
        })
      : resolve(cwd, options.workspacePath);
  assertSafeProjectRoot(workspaceRoot);

  const identity = readProjectIdentity(workspaceRoot);
  if (identity.kind !== "present") {
    throw new LaunchError(
      "project_identity_conflict",
      "Current directory is not a Tenso project",
      "Run `tenso launch` from a project root first.",
    );
  }

  const binding = readMachineProjectBinding(tuttiHome, identity.project_id);
  const projectConfig = readProjectOpenAiProviderConfig(tuttiHome, identity.project_id);

  return {
    workspace_root: workspaceRoot,
    tutti_home: tuttiHome,
    project_id: identity.project_id,
    display_name: readProjectDisplayName(workspaceRoot) ?? identity.project_id,
    binding,
    runtime_endpoint: readMachineRuntimeEndpoint(tuttiHome, identity.project_id),
    provider_config: readProjectModelAccess({
      tuttiHome,
      projectId: identity.project_id,
      relayUrl: binding?.relay_url ?? env.TUTTI_RELAY_URL ?? "https://tenso.work",
    }),
    ...(projectConfig.kind === "ok" && projectConfig.config.api_base_url !== undefined
      ? { provider_base_url: projectConfig.config.api_base_url }
      : {}),
  };
}

export function resolveManagedProjectContext(options: {
  target?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}): ManagedProjectContext {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const tuttiHome = resolveTuttiHome(env.TUTTI_HOME, cwd);
  if (options.target === undefined || existsSync(resolve(cwd, options.target))) {
    const existing = resolveExistingProjectContext({
      ...(options.target === undefined ? {} : { target: options.target }),
      cwd,
      env,
    });
    return {
      ...existing,
      workspace_exists: true,
    };
  }

  const entry = resolveProjectTargetEntry({
    target: options.target,
    cwd,
    tuttiHome,
  });
  const binding = readBinding(tuttiHome, entry.project_id);
  const runtimeEndpoint = readRuntimeEndpoint(tuttiHome, entry.project_id);
  const projectConfig = readProjectOpenAiProviderConfig(tuttiHome, entry.project_id);

  return {
    workspace_root: entry.workspace_root,
    workspace_exists: existsSync(entry.workspace_root),
    tutti_home: tuttiHome,
    project_id: entry.project_id,
    display_name: entry.display_name,
    binding,
    runtime_endpoint: runtimeEndpoint,
    provider_config: readProjectModelAccess({
      tuttiHome,
      projectId: entry.project_id,
      relayUrl: binding?.relay_url ?? env.TUTTI_RELAY_URL ?? "https://tenso.work",
    }),
    ...(projectConfig.kind === "ok" && projectConfig.config.api_base_url !== undefined
      ? { provider_base_url: projectConfig.config.api_base_url }
      : {}),
  };
}
