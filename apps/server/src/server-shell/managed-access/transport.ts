import { readNativeCreationAuthority, validateNativeCreationAuthority } from "@tutti/relay-client";
import { ManagedLocalStateError } from "./private-store.js";
import type { NativeManagedState } from "./state.js";

// The browser never supplies a trusted receipt or account identity to the native journal.
export async function reconcileNativePreparation(options: {
  state: NativeManagedState;
  requestRef: string;
  fetchImpl?: typeof fetch;
  now?: Date;
  signal?: AbortSignal;
}) {
  const result = await readNativeCreationAuthority({
    relayUrl: options.state.origin,
    body: options.state.proof(options.requestRef),
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  if (result.creation.state === "expired" || result.creation.state === "revoked")
    throw new ManagedLocalStateError(`managed_preparation_${result.creation.state}`);
  options.state.prepared(options.requestRef, result.creation, options.now ?? new Date());
  if (result.authority !== undefined)
    options.state.registered(options.requestRef, result.authority);
  return result;
}

export async function validateNativePreparation(options: {
  state: NativeManagedState;
  requestRef: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}) {
  const result = await validateNativeCreationAuthority({
    relayUrl: options.state.origin,
    body: options.state.proof(options.requestRef),
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  const row = options.state.read(options.requestRef);
  if (
    !("creation_ref" in row) ||
    row.creation_ref !== result.creation_ref ||
    row.project_id !== result.project_id ||
    row.installation_ref !== result.installation_ref
  )
    throw new ManagedLocalStateError("managed_validation_mismatch");
  if (result.state === "succeeded") options.state.validation(options.requestRef, "validated");
  else if (result.state === "unknown" || result.state === "started")
    options.state.validation(options.requestRef, "validation_unknown");
  else options.state.validation(options.requestRef, "validation_failed");
  return result;
}
