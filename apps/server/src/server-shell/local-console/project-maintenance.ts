import { randomUUID } from "node:crypto";
import {
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { join, isAbsolute } from "node:path";
import { ID_PREFIXES, isPrefixedId, type ProjectId } from "@tutti/shared/ids";
import {
  getProjectLocalStoreRoot,
  getMachineProjectBindingPath,
  readMachineProjectBinding,
  readMachineRuntimeEndpoint,
} from "../cli/machine-local.js";
import { readProjectIdentity } from "../cli/project-identity.js";

export class ProjectMaintenanceError extends Error {
  readonly statusCode = 409;
  constructor(readonly code: string) {
    super(code);
  }
}

export function projectHidden(tuttiHome: string, projectId: ProjectId): boolean {
  try {
    const value: unknown = JSON.parse(
      readFileSync(
        join(getProjectLocalStoreRoot(tuttiHome, projectId), "list-preferences.json"),
        "utf8",
      ),
    );
    return (
      typeof value === "object" && value !== null && "hidden" in value && value.hidden === true
    );
  } catch {
    return false;
  }
}

function writeAtomic(path: string, value: unknown) {
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(value) + "\n", { mode: 0o600, flag: "wx" });
  try {
    renameSync(temp, path);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

function bindingFor(tuttiHome: string, projectId: string) {
  if (!isPrefixedId(projectId, ID_PREFIXES.project))
    throw new ProjectMaintenanceError("project_not_found");
  const binding = readMachineProjectBinding(tuttiHome, projectId);
  if (!binding) throw new ProjectMaintenanceError("project_not_found");
  return binding;
}

/** A failed HTTP probe never proves that a Host process has stopped. */
function assertStopped(tuttiHome: string, projectId: ProjectId) {
  const endpoint = readMachineRuntimeEndpoint(tuttiHome, projectId);
  if (!endpoint) return;
  try {
    process.kill(endpoint.pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
  }
  throw new ProjectMaintenanceError("project_must_be_stopped");
}

export function setProjectHidden(tuttiHome: string, projectId: string, hidden: boolean) {
  const binding = bindingFor(tuttiHome, projectId);
  if (hidden) assertStopped(tuttiHome, binding.project_id);
  writeAtomic(
    join(getProjectLocalStoreRoot(tuttiHome, binding.project_id), "list-preferences.json"),
    { hidden },
  );
}

/** Only changes the local pointer. Never moves files, rewrites identity or registers a Host. */
export function relocateProject(
  tuttiHome: string,
  projectId: string,
  workspacePath: string,
  expectedPath: string,
) {
  const binding = bindingFor(tuttiHome, projectId);
  assertStopped(tuttiHome, binding.project_id);
  if (!isAbsolute(workspacePath) || workspacePath.includes("\0"))
    throw new ProjectMaintenanceError("project_folder_mismatch");
  let target: string;
  try {
    target = realpathSync(workspacePath);
    const identity = readProjectIdentity(target);
    if (identity.kind !== "present" || identity.project_id !== projectId) throw new Error();
  } catch {
    throw new ProjectMaintenanceError("project_folder_mismatch");
  }
  // Response-loss retries are readbacks; another tab cannot silently replace a newer pointer.
  if (binding.workspace_root === target) return;
  if (binding.workspace_root !== expectedPath) throw new ProjectMaintenanceError("state_changed");
  if (existsSync(binding.workspace_root)) {
    try {
      if (
        realpathSync(binding.workspace_root) !== target &&
        (() => {
          const identity = readProjectIdentity(binding.workspace_root);
          return identity.kind === "present" && identity.project_id === projectId;
        })()
      )
        throw new ProjectMaintenanceError("project_folder_still_present");
    } catch (error) {
      if (error instanceof ProjectMaintenanceError) throw error;
    }
  }
  assertStopped(tuttiHome, binding.project_id);
  writeAtomic(getMachineProjectBindingPath(tuttiHome, binding.project_id), {
    ...binding,
    workspace_root: target,
    updated_at: new Date().toISOString(),
  });
}
