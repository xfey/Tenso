import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { prepareLaunchProject, resolveLaunchLocalContext } from "../cli/launch.js";
import type { NativeManagedState } from "./state.js";
import { readExistingManagedTarget } from "./existing-project.js";
import {
  ensureManagedPrivateRoot,
  ManagedLocalStateError,
  ManagedPrivateStore,
} from "./private-store.js";

// A workspace can be selected by different drafts and Relay origins. Serialize by
// canonical folder in a machine-wide namespace, not by project or creation ID.
export function acquireManagedWorkspaceLease(tuttiHome: string, workspaceRoot: string) {
  const files = new ManagedPrivateStore(
    ensureManagedPrivateRoot(
      tuttiHome,
      createHash("sha256").update("tutti-managed-workspace-locks-v1").digest("hex"),
    ),
  );
  return files.acquireExecutionLease(
    `workspace-${createHash("sha256").update(realpathSync(workspaceRoot)).digest("hex")}`,
  );
}

// Native-only materialization after verified validation. Does not start a Host or
// write a placeholder BYOK credential. Resuming the same draft reuses its identity.
export async function materializeManagedWorkspace(options: {
  state: NativeManagedState;
  requestRef: string;
  tuttiHome: string;
  environment: NodeJS.ProcessEnv;
  now?: () => Date;
}) {
  const now = options.now ?? (() => new Date());
  options.state.bootstrap(options.requestRef, now());
  const row = options.state.read(options.requestRef);
  const unlock = acquireManagedWorkspaceLease(options.tuttiHome, row.workspace_root);
  try {
    let workspacePath = row.workspace_root;
    if (row.existing_relay_project_ref !== undefined) {
      const target = readExistingManagedTarget({
        tuttiHome: options.tuttiHome,
        relayOrigin: options.state.origin,
        projectId: row.project_id,
        workspaceRoot: row.workspace_root,
        surface: row.surface,
        requireStopped: row.state !== "registered",
      });
      if (
        target.relayProjectRef !== row.existing_relay_project_ref ||
        target.hostSecret !== row.host_registration_secret
      )
        throw new ManagedLocalStateError("managed_existing_project_mismatch");
      workspacePath = target.workspacePath;
    }
    const environment = {
      ...options.environment,
      TUTTI_HOME: options.tuttiHome,
      TUTTI_RELAY_URL: options.state.origin,
    };
    const local = resolveLaunchLocalContext({
      workspacePath,
      env: environment,
    });
    if (
      realpathSync(local.workspace_root) !== row.workspace_root ||
      (local.existing_identity.kind === "present" &&
        local.existing_identity.project_id !== row.project_id)
    )
      throw new ManagedLocalStateError("managed_workspace_identity_changed");
    // Persist the recovery pointer before Git/binding mutation. A crash never leaves
    // an apparently-BYOK project where the managed creation reservation was lost.
    options.state.attachProject(options.requestRef, now());
    return await prepareLaunchProject({
      workspacePath,
      env: environment,
      yes: true,
      projectDisplayName: row.display_name,
      ...(row.description === undefined ? {} : { projectDescription: row.description }),
      projectSurface: row.surface,
      reservedIdentity: {
        projectId: row.project_id,
        hostRegistrationSecret: row.host_registration_secret,
      },
      now,
    });
  } finally {
    unlock();
  }
}
