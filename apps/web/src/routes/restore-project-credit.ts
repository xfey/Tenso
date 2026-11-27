import {
  TuttiApiError,
  type LocalConsoleApiClient,
  type LocalConsoleProject,
  type ManagedProjectDraftInput,
  type ManagedProjectPreparation,
} from "@tutti/api-client";
import { validateManagedPreparation } from "./managed-project-entry.js";
import { startManagedProject } from "./managed-project-start.js";

export type CreditRestoreRequest = { input: ManagedProjectDraftInput; prepared: boolean };

/** One explicit click, one chain. Retain the request on response loss for explicit continuation. */
export async function restoreProjectCredit(options: {
  client: LocalConsoleApiClient;
  request: CreditRestoreRequest;
  project: LocalConsoleProject;
  signal: AbortSignal;
  onPrepared: (value: ManagedProjectPreparation) => void;
}) {
  const { client, request, project, signal } = options;
  const prepared = request.prepared
    ? await client.readManagedProject(
        request.input.request_ref,
        AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
      )
    : await client.prepareManagedProject(
        request.input,
        AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
      );
  validateManagedPreparation(prepared);
  if (
    prepared.draft.project_id !== project.project_id ||
    prepared.draft.existing_project_id !== project.project_id ||
    prepared.draft.surface !== project.surface_profile.kind ||
    prepared.relay_origin !== project.relay_origin ||
    prepared.preparation.existing_relay_project_ref !== project.relay_project_ref ||
    prepared.draft.request_ref !== request.input.request_ref
  )
    throw new TuttiApiError({
      code: "managed_preparation_mismatch",
      statusCode: 409,
      message: "managed_preparation_mismatch",
      retryable: false,
    });
  signal.throwIfAborted();
  request.prepared = true;
  options.onPrepared(prepared);
  if (prepared.draft.state === "awaiting_authorization")
    await client.authorizeManagedProject(
      prepared.draft.request_ref,
      AbortSignal.any([signal, AbortSignal.timeout(90_000)]),
    );
  return startManagedProject({
    client,
    prepared,
    signal,
    onRead: options.onPrepared,
    onStage: () => {},
  });
}

/** Only definitive refusals permit a new draft on the next explicit click. */
export function creditRestoreRequestEnded(error: unknown): boolean {
  return (
    error instanceof TuttiApiError &&
    [
      "managed_validation_failed",
      "managed_preparation_expired",
      "managed_preparation_revoked",
    ].includes(error.code)
  );
}
