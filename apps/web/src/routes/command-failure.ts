import { createUiTranslator, type UiTranslator } from "@tutti/shared/i18n";
import { TuttiApiError } from "@tutti/api-client";
import type { FailureLocale } from "@tutti/shared/utils";

export function commandWasRejected(error: unknown): boolean {
  return (
    error instanceof TuttiApiError && [400, 401, 403, 404, 409, 422, 429].includes(error.statusCode)
  );
}

/** Transport feedback cannot decide that a task failed. Never echo raw response bodies. */
export function commandFailureNotice(
  error: unknown,
  locale: FailureLocale,
  t: UiTranslator = createUiTranslator(locale),
) {
  const rejected = commandWasRejected(error);
  const status = error instanceof TuttiApiError ? error.statusCode : undefined;
  const titleSource = rejected ? "Request was not accepted" : "Request acceptance not confirmed";
  const messageSource = !rejected
    ? "The request may have been accepted. Refresh the project status before trying again."
    : status === 401
      ? "Your session has expired. Sign in again to continue."
      : status === 403
        ? "This account cannot perform this action. Ask the project owner to check access."
        : status === 429
          ? "Too many requests. Wait a moment before trying again."
          : "The project state or submitted content has changed. Refresh and review it before continuing.";
  return {
    title: t(titleSource),
    message: t(messageSource),
    titleCopy: { source: titleSource },
    messageCopy: { source: messageSource },
  };
}
