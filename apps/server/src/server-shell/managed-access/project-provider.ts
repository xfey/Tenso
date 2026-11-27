import type { ProjectId } from "@tutti/shared/ids";
import { realpathSync } from "node:fs";
import type { ProviderConfigProjection } from "@tutti/shared/schemas/api";
import { readOpenAiProviderConfigProjection } from "../../providers/openai/provider-config.js";
import { findNativeManagedProject } from "./state.js";
import { readHostRegistrationSecret } from "../cli/machine-local.js";
import { ManagedLocalStateError } from "./private-store.js";
import { NativeManagedRuntime, type ManagedRuntimeObservation } from "./runtime.js";

// A mode projection, not a promise that current remote authority or quota is
// available. Every actual managed invocation independently verifies both.
export function readProjectModelAccess(options: {
  tuttiHome: string;
  relayUrl: string;
  projectId: ProjectId;
}): ProviderConfigProjection {
  const native = findNativeManagedProject(options);
  if (native !== null) {
    return { status: "managed", funding_kind: "trial" };
  }
  return readOpenAiProviderConfigProjection(options);
}

export function hasProjectModelConfiguration(projection: ProviderConfigProjection): boolean {
  return projection.status === "configured" || projection.status === "managed";
}

export function createNativeManagedHostRuntime(options: {
  tuttiHome: string;
  relayUrl: string;
  projectId: ProjectId;
  workspaceRoot: string;
  surface: "standalone" | "feishu";
  observe?: (event: ManagedRuntimeObservation) => void;
}) {
  const managed = findNativeManagedProject(options);
  if (managed === null) return null;
  if (
    managed.journal.workspace_root !== realpathSync(options.workspaceRoot) ||
    managed.journal.surface !== options.surface ||
    managed.journal.host_registration_secret !==
      readHostRegistrationSecret(options.tuttiHome, options.projectId).secret
  )
    throw new ManagedLocalStateError("managed_registration_mismatch");
  return new NativeManagedRuntime(options);
}
