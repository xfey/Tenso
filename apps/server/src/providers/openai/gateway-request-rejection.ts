/**
 * Narrow retry policy for observed gateway rejections. This does not establish
 * that every occurrence is transient, or make other HTTP 400s retryable.
 * Inspect a structured error only; never search arbitrary provider prose.
 */
const RECOVERABLE_MESSAGES = new Set([
  "The request is invalid: the request was rejected by an internal MaaS component. Please check the request body, required fields, and request format.",
  "The request is invalid: read body failed. Please check the request body, required fields, and request format.",
]);

export function isRecoverableGatewayRejection(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const error = value as { code?: unknown; type?: unknown; message?: unknown; param?: unknown };
  return (
    (error.code === "400001" || error.code === 400001) &&
    error.type === "invalid_request_error" &&
    (error.param === undefined || error.param === null || error.param === "") &&
    typeof error.message === "string" &&
    RECOVERABLE_MESSAGES.has(error.message.trim())
  );
}
