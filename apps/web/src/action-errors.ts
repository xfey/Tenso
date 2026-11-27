import { TuttiApiError } from "@tutti/api-client";
import {
  actionFailurePresentation,
  resolveFailureLocale,
  type ActionFailureContext,
  type ActionFailureFacts,
} from "@tutti/shared/utils";
import { readUserLanguage } from "./user-language.js";

/** Local UI failures use a stable code, never user/remote text as presentation. */
export class UserActionError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "UserActionError";
  }
}

export function actionFailureFacts(error: unknown): ActionFailureFacts {
  const record =
    error !== null && typeof error === "object"
      ? (error as {
          code?: unknown;
          statusCode?: unknown;
          requestId?: unknown;
          details?: unknown;
          name?: unknown;
        })
      : {};
  const details =
    error instanceof TuttiApiError && record.details && typeof record.details === "object"
      ? (record.details as { reason_code?: unknown })
      : {};
  const candidates = [details.reason_code, record.code];
  const code = candidates.find(
    (value): value is string =>
      typeof value === "string" && /^[a-zA-Z][a-zA-Z0-9_]{0,95}$/u.test(value),
  );
  const id =
    typeof record.requestId === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(record.requestId)
      ? record.requestId
      : undefined;
  return {
    ...(code ? { code } : record.name === "AbortError" ? { code: "request_aborted" } : {}),
    ...(error instanceof TuttiApiError && Number.isInteger(error.statusCode)
      ? { status: error.statusCode }
      : {}),
    ...(id ? { diagnosticId: id } : {}),
  };
}

export function readableActionError(
  error: unknown,
  context: ActionFailureContext = "request",
): string {
  const locale = resolveFailureLocale(
    readUserLanguage(),
    typeof navigator === "undefined" ? [] : navigator.languages,
  );
  return actionFailurePresentation(actionFailureFacts(error), locale, context);
}

export function actionFailureDetails(error: unknown, context: ActionFailureContext = "request") {
  return { facts: actionFailureFacts(error), context };
}
