import { existsSync, readdirSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";

import { ID_PREFIXES, isPrefixedId, type ProjectId } from "@tutti/shared/ids";

import {
  createRuntimeEndpointProbe,
  type FetchLike,
  type HostRuntimeEndpointProbe,
} from "./host-runtime-endpoint.js";
import { readHostLocalLaunchStatus } from "./local-control-client.js";
import {
  readMachineProjectBinding,
  readMachineRuntimeEndpoint,
  type MachineProjectBindingRecord,
  type MachineRuntimeEndpointRecord,
} from "./machine-local.js";
import { readProjectDisplayName, readProjectIdentity } from "./project-identity.js";

export type MachineProjectBindingInspection =
  | { kind: "valid"; record: MachineProjectBindingRecord }
  | { kind: "missing" }
  | { kind: "invalid"; reason_code: "invalid_binding" };

export type MachineProjectEndpointInspection =
  | { kind: "valid"; record: MachineRuntimeEndpointRecord }
  | { kind: "missing" }
  | { kind: "invalid"; reason_code: "invalid_endpoint" };

export type MachineProjectWorkspaceInspection =
  | { kind: "matching"; display_name?: string }
  | { kind: "missing" }
  | { kind: "replaced"; actual_project_id: ProjectId }
  | { kind: "not_a_tutti_project" }
  | { kind: "unreadable"; reason_code: "workspace_root_unavailable" | "identity_read_failed" };

export type MachineProjectHostInspection =
  | { kind: "stopped" }
  | { kind: "stale"; reason_code: "invalid_endpoint" | "unreachable" | "local_control_unavailable" }
  | {
      kind: "running";
      identity_verified: boolean;
      version?: string;
      relay_readiness?: "connected" | "not_connected";
      relay_connection_status?:
        | "connecting"
        | "connected"
        | "reconnecting"
        | "unavailable"
        | "stopped";
    }
  | { kind: "identity_mismatch"; actual_project_id: ProjectId };

export type MachineProjectRelayInspection =
  | "connected"
  | "connecting"
  | "reconnecting"
  | "unavailable"
  | "unknown";

export type MachineProjectInventoryInspection = {
  project_id: ProjectId;
  binding: MachineProjectBindingInspection;
  endpoint: MachineProjectEndpointInspection;
  workspace: MachineProjectWorkspaceInspection;
  workspace_root?: string;
  normalized_workspace_root?: string;
  display_name: string;
};

export type MachineProjectInspection = MachineProjectInventoryInspection & {
  host: MachineProjectHostInspection;
  relay: MachineProjectRelayInspection;
};

export type MachineProjectManagementClassification =
  | { kind: "managed_running" }
  | { kind: "managed_stopped" }
  | { kind: "managed_unverified" }
  | {
      kind: "excluded_unavailable";
      project_status: "invalid" | "workspace-missing" | "workspace-replaced";
    };

export type MachineProjectInspectorOptions = {
  tuttiHome: string;
  fetchImpl?: FetchLike;
  probeRuntimeEndpoint?: HostRuntimeEndpointProbe;
};

export type MachineProjectInspectionIndex = {
  by_project_id: ReadonlyMap<ProjectId, MachineProjectInventoryInspection>;
  by_normalized_workspace_root: ReadonlyMap<string, readonly MachineProjectInventoryInspection[]>;
  by_alias: ReadonlyMap<string, readonly MachineProjectInventoryInspection[]>;
};

export function classifyMachineProjectManagement(
  inspection: MachineProjectInspection,
): MachineProjectManagementClassification {
  if (inspection.binding.kind !== "valid" || inspection.endpoint.kind === "invalid") {
    return { kind: "excluded_unavailable", project_status: "invalid" };
  }
  if (inspection.workspace.kind === "missing") {
    return { kind: "excluded_unavailable", project_status: "workspace-missing" };
  }
  if (inspection.workspace.kind !== "matching" || inspection.host.kind === "identity_mismatch") {
    return { kind: "excluded_unavailable", project_status: "workspace-replaced" };
  }
  if (inspection.host.kind === "stopped" && inspection.endpoint.kind === "missing") {
    return { kind: "managed_stopped" };
  }
  if (
    inspection.host.kind === "running" &&
    inspection.host.identity_verified &&
    inspection.endpoint.kind === "valid"
  ) {
    return { kind: "managed_running" };
  }
  return { kind: "managed_unverified" };
}

export function listMachineProjectIds(tuttiHome: string): ProjectId[] {
  const projectsRoot = join(tuttiHome, "projects");
  if (!existsSync(projectsRoot)) {
    return [];
  }

  return readdirSync(projectsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && isPrefixedId(entry.name, ID_PREFIXES.project))
    .map((entry) => entry.name as ProjectId)
    .sort();
}

export function normalizeMachineWorkspacePath(workspaceRoot: string): string {
  try {
    return realpathSync.native(workspaceRoot);
  } catch {
    return resolve(workspaceRoot);
  }
}

function normalizeMachineProjectAlias(value: string): string {
  return value.trim().toLowerCase();
}

export function createMachineProjectInspectionIndex(
  inspections: readonly MachineProjectInventoryInspection[],
): MachineProjectInspectionIndex {
  const byProjectId = new Map<ProjectId, MachineProjectInventoryInspection>();
  const byWorkspace = new Map<string, MachineProjectInventoryInspection[]>();
  const byAlias = new Map<string, MachineProjectInventoryInspection[]>();

  for (const inspection of inspections) {
    byProjectId.set(inspection.project_id, inspection);
    if (inspection.normalized_workspace_root !== undefined) {
      const matches = byWorkspace.get(inspection.normalized_workspace_root) ?? [];
      matches.push(inspection);
      byWorkspace.set(inspection.normalized_workspace_root, matches);
    }
    if (inspection.workspace.kind !== "matching") {
      continue;
    }

    const workspaceName =
      inspection.workspace_root === undefined ? undefined : basename(inspection.workspace_root);
    const aliases = new Set(
      [inspection.display_name, workspaceName]
        .filter((alias): alias is string => alias !== undefined && alias.trim() !== "")
        .map(normalizeMachineProjectAlias),
    );
    for (const alias of aliases) {
      const matches = byAlias.get(alias) ?? [];
      matches.push(inspection);
      byAlias.set(alias, matches);
    }
  }

  return {
    by_project_id: byProjectId,
    by_normalized_workspace_root: byWorkspace,
    by_alias: byAlias,
  };
}

function inspectBinding(tuttiHome: string, projectId: ProjectId): MachineProjectBindingInspection {
  try {
    const record = readMachineProjectBinding(tuttiHome, projectId);
    return record === null ? { kind: "missing" } : { kind: "valid", record };
  } catch {
    return { kind: "invalid", reason_code: "invalid_binding" };
  }
}

function inspectEndpoint(
  tuttiHome: string,
  projectId: ProjectId,
): MachineProjectEndpointInspection {
  try {
    const record = readMachineRuntimeEndpoint(tuttiHome, projectId);
    return record === null ? { kind: "missing" } : { kind: "valid", record };
  } catch {
    return { kind: "invalid", reason_code: "invalid_endpoint" };
  }
}

function inspectWorkspace(
  workspaceRoot: string | undefined,
  projectId: ProjectId,
): MachineProjectWorkspaceInspection {
  if (workspaceRoot === undefined) {
    return { kind: "unreadable", reason_code: "workspace_root_unavailable" };
  }
  if (!existsSync(workspaceRoot)) {
    return { kind: "missing" };
  }

  try {
    const identity = readProjectIdentity(workspaceRoot);
    if (identity.kind === "missing") {
      return { kind: "not_a_tutti_project" };
    }
    if (identity.project_id !== projectId) {
      return { kind: "replaced", actual_project_id: identity.project_id };
    }

    const displayName = readProjectDisplayName(workspaceRoot);
    return displayName === null
      ? { kind: "matching" }
      : { kind: "matching", display_name: displayName };
  } catch {
    return { kind: "unreadable", reason_code: "identity_read_failed" };
  }
}

function relayInspectionFromHost(
  host: MachineProjectHostInspection,
): MachineProjectRelayInspection {
  if (host.kind !== "running") {
    return "unknown";
  }
  if (host.relay_connection_status === "connected") {
    return "connected";
  }
  if (host.relay_connection_status === "connecting") {
    return "connecting";
  }
  if (host.relay_connection_status === "reconnecting") {
    return "reconnecting";
  }
  if (
    host.relay_connection_status === "unavailable" ||
    host.relay_connection_status === "stopped"
  ) {
    return "unavailable";
  }
  if (host.relay_readiness === "connected") {
    return "connected";
  }
  if (host.relay_readiness === "not_connected") {
    return "unavailable";
  }
  return "unknown";
}

async function inspectHost(options: {
  projectId: ProjectId;
  endpoint: MachineProjectEndpointInspection;
  probeRuntimeEndpoint: HostRuntimeEndpointProbe;
  fetchImpl?: FetchLike;
}): Promise<MachineProjectHostInspection> {
  if (options.endpoint.kind === "missing") {
    return { kind: "stopped" };
  }
  if (options.endpoint.kind === "invalid") {
    return { kind: "stale", reason_code: "invalid_endpoint" };
  }

  const probe = await options.probeRuntimeEndpoint(options.endpoint.record);
  if (probe.kind === "stale") {
    return { kind: "stale", reason_code: "unreachable" };
  }

  try {
    const status = await readHostLocalLaunchStatus({
      endpoint: options.endpoint.record,
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    });
    if (status.project_id !== undefined && status.project_id !== options.projectId) {
      return { kind: "identity_mismatch", actual_project_id: status.project_id };
    }

    return {
      kind: "running",
      identity_verified: status.project_id === options.projectId,
      ...(probe.version === undefined ? {} : { version: probe.version }),
      ...(probe.readiness?.relay === undefined ? {} : { relay_readiness: probe.readiness.relay }),
      ...(status.relay_connection?.status === undefined
        ? {}
        : { relay_connection_status: status.relay_connection.status }),
    };
  } catch {
    return { kind: "stale", reason_code: "local_control_unavailable" };
  }
}

export async function inspectMachineProject(
  projectId: ProjectId,
  options: MachineProjectInspectorOptions,
): Promise<MachineProjectInspection> {
  const inventory = inspectMachineProjectInventory(projectId, options.tuttiHome);
  const probeRuntimeEndpoint =
    options.probeRuntimeEndpoint ?? createRuntimeEndpointProbe(options.fetchImpl ?? fetch);
  const host = await inspectHost({
    projectId,
    endpoint: inventory.endpoint,
    probeRuntimeEndpoint,
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
  });

  return {
    ...inventory,
    host,
    relay: relayInspectionFromHost(host),
  };
}

export function inspectMachineProjectInventory(
  projectId: ProjectId,
  tuttiHome: string,
): MachineProjectInventoryInspection {
  const binding = inspectBinding(tuttiHome, projectId);
  const endpoint = inspectEndpoint(tuttiHome, projectId);
  const workspaceRoot =
    binding.kind === "valid"
      ? binding.record.workspace_root
      : endpoint.kind === "valid"
        ? endpoint.record.workspace_root
        : undefined;
  const workspace = inspectWorkspace(workspaceRoot, projectId);
  const snapshotName = binding.kind === "valid" ? binding.record.display_name_snapshot : undefined;
  const workspaceName = workspaceRoot === undefined ? undefined : basename(workspaceRoot);
  const matchingDisplayName = workspace.kind === "matching" ? workspace.display_name : undefined;

  return {
    project_id: projectId,
    binding,
    endpoint,
    workspace,
    ...(workspaceRoot === undefined
      ? {}
      : {
          workspace_root: workspaceRoot,
          normalized_workspace_root: normalizeMachineWorkspacePath(workspaceRoot),
        }),
    display_name: matchingDisplayName ?? snapshotName ?? workspaceName ?? projectId,
  };
}

export function inspectMachineProjectInventories(
  tuttiHome: string,
): MachineProjectInventoryInspection[] {
  return listMachineProjectIds(tuttiHome).map((projectId) =>
    inspectMachineProjectInventory(projectId, tuttiHome),
  );
}

export async function inspectMachineProjects(
  options: MachineProjectInspectorOptions,
): Promise<MachineProjectInspection[]> {
  return await Promise.all(
    listMachineProjectIds(options.tuttiHome).map((projectId) =>
      inspectMachineProject(projectId, options),
    ),
  );
}
