import { closeSync, fsyncSync, openSync } from "node:fs";
import { dirname } from "node:path";
import {
  configureProjectOpenAiProvider,
  type ConfigureProjectOpenAiProviderOptions,
} from "../../providers/openai/provider-setup.js";
import { getProjectProviderConfigPath } from "../../providers/openai/provider-config.js";
import { resolveOpenAiCredentialPath } from "../../providers/openai/credential-store.js";
import { retireProjectCodexSessions } from "../../providers/openai/app-server/session-store.js";
import { readMachineProjectBinding } from "../cli/machine-local.js";
import { findNativeManagedProject } from "./state.js";
import { readExistingManagedTarget } from "./existing-project.js";
import { acquireManagedWorkspaceLease } from "./workspace.js";
import { ManagedLocalStateError } from "./private-store.js";
import { NativeManagedRuntime } from "./runtime.js";

function syncFile(path: string) {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Native-only, stopped Host; the final pointer write is the mode commit. */
export async function switchManagedProjectToByok(
  options: ConfigureProjectOpenAiProviderOptions & { expectedRequestRef?: string },
) {
  const binding = readMachineProjectBinding(options.tuttiHome, options.projectId);
  if (!binding?.relay_url) throw new ManagedLocalStateError("managed_existing_project_mismatch");
  const release = acquireManagedWorkspaceLease(options.tuttiHome, binding.workspace_root);
  try {
    const managed = findNativeManagedProject({ ...options, relayUrl: binding.relay_url });
    if (
      !managed ||
      (options.expectedRequestRef && managed.journal.request_ref !== options.expectedRequestRef)
    )
      throw new ManagedLocalStateError("model_access_changed");
    const target = readExistingManagedTarget({
      tuttiHome: options.tuttiHome,
      relayOrigin: managed.state.origin,
      projectId: options.projectId,
      workspaceRoot: binding.workspace_root,
      surface: binding.surface_profile.kind,
    });
    if (target.hostSecret !== managed.journal.host_registration_secret)
      throw new ManagedLocalStateError("managed_existing_project_mismatch");
    const result = await configureProjectOpenAiProvider(options);
    if (result.kind !== "configured") return result;
    // Configuration must survive a crash before we stop selecting managed access.
    const configPath = getProjectProviderConfigPath(options.tuttiHome, options.projectId);
    syncFile(resolveOpenAiCredentialPath(options.tuttiHome, options.projectId));
    syncFile(configPath);
    new NativeManagedRuntime({
      tuttiHome: options.tuttiHome,
      relayUrl: binding.relay_url,
      projectId: options.projectId,
    }).retireLocalCredentialCopies();
    retireProjectCodexSessions(options.tuttiHome, options.projectId);
    syncFile(dirname(configPath));
    managed.state.disableProject(options.projectId, managed.journal.request_ref);
    return result;
  } finally {
    release();
  }
}
