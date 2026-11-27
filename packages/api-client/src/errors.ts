import type { ApiErrorResponse } from "@tutti/shared/schemas/api";

type ApiErrorInput = {
  message: string;
  statusCode: number;
  code: string;
  retryable: boolean;
  details?: unknown;
  requestId?: string;
};

export class TuttiApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly retryable: boolean;
  readonly details?: unknown;
  readonly requestId?: string;

  constructor(input: ApiErrorInput) {
    super(input.message);
    this.name = "TuttiApiError";
    this.statusCode = input.statusCode;
    this.code = input.code;
    this.retryable = input.retryable;
    if (input.requestId !== undefined) this.requestId = input.requestId;
    if (input.details !== undefined) {
      this.details = input.details;
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseApiError(statusCode: number, value: unknown): TuttiApiError {
  if (isRecord(value) && isRecord(value.error)) {
    const error = value.error as Partial<ApiErrorResponse["error"]>;
    return new TuttiApiError({
      message: typeof error.message === "string" ? error.message : "Request failed",
      statusCode,
      code: typeof error.code === "string" ? error.code : "internal_error",
      retryable: typeof error.retryable === "boolean" ? error.retryable : statusCode >= 500,
      ...(error.details === undefined ? {} : { details: error.details }),
      ...(typeof value.error.request_id === "string" &&
      /^[A-Za-z0-9_-]{1,128}$/u.test(value.error.request_id)
        ? { requestId: value.error.request_id }
        : {}),
    });
  }

  return new TuttiApiError({
    message: `Request failed with HTTP ${statusCode}`,
    statusCode,
    code: statusCode === 401 ? "unauthorized" : "internal_error",
    retryable: statusCode >= 500,
  });
}

export function isApiError(error: unknown, code?: string): error is TuttiApiError {
  return error instanceof TuttiApiError && (code === undefined || error.code === code);
}

export function isUnauthorized(error: unknown): boolean {
  return (
    error instanceof TuttiApiError &&
    (error.statusCode === 401 ||
      error.code === "unauthorized" ||
      error.code === "relay_session_invalid")
  );
}

export function isCommandReplayMismatch(error: unknown): boolean {
  return error instanceof TuttiApiError && error.code === "command_replay_mismatch";
}
