import type { OperationFailure } from "@tutti/shared/schemas/api";

const aliases = {
  managed_balance_exhausted: "provider_quota_or_billing_required",
  managed_trial_not_enabled: "provider_auth_invalid",
  credit_pricing_drift: "provider_service_unavailable",
  credit_pricing_version_conflict: "provider_service_unavailable",
  credit_route_mode_mismatch: "provider_not_configured",
  provider_not_configured: "provider_not_configured",
  provider_auth_invalid: "provider_auth_invalid",
  provider_quota_or_billing_required: "provider_quota_or_billing_required",
  provider_rate_limited: "provider_rate_limited",
  provider_model_unavailable: "provider_model_unavailable",
  provider_network_error: "provider_network_error",
  provider_service_unavailable: "provider_service_unavailable",
  auth_failed: "provider_auth_invalid",
  host_delegation_revoked: "provider_auth_invalid",
  authority_invalid: "provider_auth_invalid",
  gateway_rate_limited: "provider_rate_limited",
  control_queue_full: "provider_rate_limited",
  provider_timeout: "provider_timeout",
  provider_output_invalid: "provider_output_invalid",
  provider_invalid_response: "provider_output_invalid",
  provider_response_refused: "provider_response_refused",
  provider_request_rejected: "provider_request_rejected",
  provider_request_too_large: "provider_request_too_large",
  provider_lifecycle_failed: "provider_lifecycle_failed",
  turn_timeout: "provider_timeout",
  output_parse_failed: "provider_output_invalid",
  output_validation_failed: "provider_output_invalid",
  process_lifecycle_failed: "provider_lifecycle_failed",
  process_tree_not_terminated: "provider_lifecycle_failed",
} as const;

export type ProviderFailureCode = (typeof aliases)[keyof typeof aliases];
export const PROVIDER_FAILURE_CODES: readonly ProviderFailureCode[] = [
  ...new Set(Object.values(aliases)),
];

/** Facts only, never a retry policy. Do not parse provider prose or raw stderr. */
export function providerFailureCode(error: unknown): ProviderFailureCode | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const value = error as { code?: unknown; reason?: unknown; details?: unknown };
  const code = typeof value.code === "string" ? value.code : value.reason;
  if (typeof code === "string" && Object.hasOwn(aliases, code))
    return aliases[code as keyof typeof aliases];
  if (code !== "turn_failed" || typeof value.details !== "object" || value.details === null)
    return undefined;
  const details = value.details as { turn_error_code?: unknown; turn_error_http_status?: unknown };
  // Quota can also carry HTTP 429; the specific bounded code takes precedence.
  if (
    details.turn_error_code === "insufficient_quota" ||
    details.turn_error_code === "usageLimitExceeded"
  )
    return "provider_quota_or_billing_required";
  if (details.turn_error_code === "invalid_api_key") return "provider_auth_invalid";
  if (details.turn_error_code === "model_not_found") return "provider_model_unavailable";
  if (details.turn_error_http_status === 413) return "provider_request_too_large";
  if (details.turn_error_code === "rate_limit_exceeded" || details.turn_error_http_status === 429)
    return "provider_rate_limited";
  if (details.turn_error_http_status === 401) return "provider_auth_invalid";
  if ([404, 500, 502, 503, 504].includes(Number(details.turn_error_http_status)))
    return "provider_service_unavailable";
  if (details.turn_error_code === "invalid_request_error" || details.turn_error_http_status === 400)
    return "provider_request_rejected";
  return undefined;
}

export function providerFailureMetadata(
  code: string,
): Pick<OperationFailure, "category" | "recovery"> {
  if (code === "provider_not_configured" || code === "provider_model_unavailable")
    return { category: "configuration", recovery: "check_provider" };
  if (code === "provider_auth_invalid" || code === "provider_quota_or_billing_required")
    return { category: "access", recovery: "check_provider" };
  if (code === "provider_rate_limited") return { category: "capacity", recovery: "none" };
  if (code === "provider_request_too_large")
    return { category: "capacity", recovery: "contact_support" };
  if (
    [
      "provider_service_unavailable",
      "provider_network_error",
      "provider_timeout",
      "provider_output_invalid",
      "provider_response_refused",
      "provider_request_rejected",
    ].includes(code)
  )
    return { category: "dependency", recovery: "none" };
  if (code === "provider_lifecycle_failed")
    return { category: "internal", recovery: "restart_host" };
  return { category: "internal", recovery: "contact_support" };
}
