import {
  TuttiApiError,
  type LocalConsoleApiClient,
  type ManagedProjectPreparation,
} from "@tutti/api-client";

export type ManagedStartStage = "checking" | "validating" | "launching";

function failure(code: string) {
  return new TuttiApiError({ code, statusCode: 409, message: code, retryable: false });
}

// Only an independent native proof readback may advance this sequence.
// Final setup confirmation occurs in Console; no popup or implicit launch retry.
export async function startManagedProject(options: {
  client: Pick<
    LocalConsoleApiClient,
    "reconcileManagedProject" | "validateManagedProject" | "launchManagedProject"
  >;
  prepared: ManagedProjectPreparation;
  signal: AbortSignal;
  onStage: (stage: ManagedStartStage) => void;
  onRead: (value: ManagedProjectPreparation) => void;
}) {
  const { client, prepared, signal } = options;
  const requestRef = prepared.draft.request_ref;
  const accept = (value: ManagedProjectPreparation) => {
    signal.throwIfAborted();
    if (
      value.draft.request_ref !== requestRef ||
      value.draft.project_id !== prepared.draft.project_id ||
      value.draft.surface !== prepared.draft.surface ||
      value.relay_origin !== prepared.relay_origin ||
      value.preparation.installation_ref !== prepared.preparation.installation_ref
    )
      throw failure("managed_preparation_mismatch");
    options.onRead(value);
    return value;
  };
  options.onStage("checking");
  let current = accept(
    await client.reconcileManagedProject(
      requestRef,
      AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    ),
  );
  if (current.draft.state === "awaiting_authorization") throw failure("authority_target_not_found");
  if (current.draft.state === "validation_unknown" || current.draft.state === "validation_failed")
    throw failure(`managed_${current.draft.state}`);
  if (current.draft.state === "prepared") {
    options.onStage("validating");
    current = accept(
      await client.validateManagedProject(
        requestRef,
        AbortSignal.any([signal, AbortSignal.timeout(480_000)]),
      ),
    );
  }
  if (current.draft.state !== "validated" && current.draft.state !== "registered")
    throw failure(`managed_${current.draft.state}`);
  signal.throwIfAborted();
  options.onStage("launching");
  // No retry. A lost response must return to native recovery on explicit Continue.
  const result = await client.launchManagedProject(
    requestRef,
    AbortSignal.any([signal, AbortSignal.timeout(600_000)]),
  );
  signal.throwIfAborted();
  return result;
}
