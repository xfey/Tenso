import { realpathSync } from "node:fs";
import type { ProjectId } from "@tutti/shared/ids";
import {
  readHostRegistrationSecret,
  readMachineProjectBinding,
  readMachineRuntimeEndpoint,
} from "../cli/machine-local.js";
import { readProjectIdentity } from "../cli/project-identity.js";
import { ManagedLocalStateError } from "./private-store.js";
import { managedRelayOrigin } from "./state.js";

// A provider cutover must never mutate the authority used by a live Host. A
// process we cannot prove stopped is rejected; network health failure is not proof.
export function requireStoppedManagedTarget(tuttiHome: string, projectId: ProjectId) {
  const endpoint = readMachineRuntimeEndpoint(tuttiHome, projectId);
  if (endpoint === null) return;
  try {
    process.kill(endpoint.pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
  }
  throw new ManagedLocalStateError("managed_project_must_be_stopped");
}

export function readExistingManagedTarget(options: {
  tuttiHome: string;
  relayOrigin: string;
  projectId: ProjectId;
  workspaceRoot: string;
  surface: "standalone" | "feishu";
  requireStopped?: boolean;
}) {
  if (options.requireStopped !== false)
    requireStoppedManagedTarget(options.tuttiHome, options.projectId);
  const binding = readMachineProjectBinding(options.tuttiHome, options.projectId);
  const identity = readProjectIdentity(options.workspaceRoot);
  if (
    binding === null ||
    binding.relay_project_ref === undefined ||
    binding.relay_url === undefined ||
    managedRelayOrigin(binding.relay_url) !== options.relayOrigin ||
    realpathSync(binding.workspace_root) !== realpathSync(options.workspaceRoot) ||
    binding.surface_profile.kind !== options.surface ||
    identity.kind !== "present" ||
    identity.project_id !== options.projectId
  )
    throw new ManagedLocalStateError("managed_existing_project_mismatch");
  return {
    relayProjectRef: binding.relay_project_ref,
    workspacePath: binding.workspace_root,
    hostSecret: readHostRegistrationSecret(options.tuttiHome, options.projectId).secret,
  };
}
