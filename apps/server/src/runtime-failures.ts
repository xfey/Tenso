import { providerFailureCode } from "./providers/failure-classification.js";

const STABLE_FAILURE_CODE = /^[a-z][a-z0-9_]{0,63}$/u;

export function stableRuntimeFailureCode(error: unknown, fallback: string): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    STABLE_FAILURE_CODE.test(error.code)
  ) {
    return error.code;
  }
  return fallback;
}

export function safeRuntimeFailureSummary(
  subject: "Procedure" | "Run",
  error: unknown,
  fallbackCode: "procedure_failed" | "run_failed",
): string {
  const code = stableRuntimeFailureCode(error, fallbackCode);
  if (code === "process_lifecycle_failed" || code === "process_tree_not_terminated") {
    return `${subject} stopped because the provider process could not close safely. Restart the Host before retrying. (${code})`;
  }
  if (code === "admission_unavailable" || code === "admission_closed") {
    return `${subject} stopped because provider execution is unavailable while the Host is closing. Retry after the Host is ready. (${code})`;
  }
  if (code === "reference_authorization_required") {
    return `${subject} needs document access. Authorize using the group card, then review the task or request before continuing. (${code})`;
  }
  const providerCode = providerFailureCode(error);
  if (
    providerCode === "provider_auth_invalid" ||
    providerCode === "provider_quota_or_billing_required" ||
    providerCode === "provider_model_unavailable" ||
    providerCode === "provider_not_configured"
  ) {
    return `${subject} could not use model access. Ask the project owner to check the provider or account, then review available recovery actions. (${providerCode})`;
  }
  if (providerCode === "provider_rate_limited") {
    return `${subject} stopped because the model service is busy. Wait, then review available recovery actions. (${providerCode})`;
  }
  if (providerCode === "provider_timeout")
    return `${subject} stopped because the model did not finish in time. Check the existing task result before continuing. (${providerCode})`;
  if (providerCode === "provider_network_error")
    return `${subject} could not reach the model service. Check the existing task result when the connection returns. (${providerCode})`;
  if (providerCode === "provider_output_invalid")
    return `${subject} could not interpret the model result. Existing project changes may remain; review available recovery actions. (${providerCode})`;
  if (providerCode === "provider_request_rejected")
    return `${subject} stopped because the model service rejected a request. Existing project changes may remain; contact support to check compatibility. (${providerCode})`;
  if (providerCode === "provider_request_too_large")
    return `${subject} stopped because the model request exceeded the service's size limit. Existing project changes may remain; contact support before retrying the same content. (${providerCode})`;
  return `${subject} could not complete. Review its status and available recovery actions before continuing. (${code})`;
}
