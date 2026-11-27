import { createEventRef } from "@tutti/shared/ids";
import type { OperationFailure } from "@tutti/shared/schemas/api";
import { providerFailureCode } from "../providers/failure-classification.js";
import { noticeLocale } from "../communication-language/notice-locale.js";
import { chatFailureCopy } from "./failure-messages.js";

const failures = {
  reference_authorization_required: ["access", "none"],
  chat_queue_full: ["capacity", "resend_request"],
  chat_context_unavailable: ["interrupted", "none"],
  host_restarted: ["interrupted", "resend_request"],
  provider_not_configured: ["configuration", "check_provider"],
  provider_auth_invalid: ["access", "check_provider"],
  provider_quota_or_billing_required: ["access", "check_provider"],
  provider_rate_limited: ["capacity", "resend_request"],
  provider_network_error: ["dependency", "resend_request"],
  provider_service_unavailable: ["dependency", "resend_request"],
  provider_model_unavailable: ["configuration", "check_provider"],
  provider_timeout: ["dependency", "resend_request"],
  provider_response_refused: ["dependency", "none"],
  provider_request_rejected: ["dependency", "contact_support"],
  provider_request_too_large: ["capacity", "contact_support"],
  provider_output_invalid: ["dependency", "resend_request"],
  provider_lifecycle_failed: ["internal", "restart_host"],
  chat_reply_persistence_failed: ["internal", "contact_support"],
  internal_error: ["internal", "contact_support"],
} as const satisfies Record<
  string,
  readonly [OperationFailure["category"], OperationFailure["recovery"]]
>;

export type ChatFailureCode = keyof typeof failures;
type ChatFailure = OperationFailure & { code: ChatFailureCode };

export function chatFailure(
  code: ChatFailureCode,
  diagnosticId: string = createEventRef(),
): ChatFailure {
  const [category, recovery] = failures[code];
  return { code, category, recovery, diagnostic_id: diagnosticId };
}

export function chatFailureMessage(failure: OperationFailure, locale?: string): string {
  const language = noticeLocale(locale);
  const code = Object.hasOwn(failures, failure.code)
    ? (failure.code as ChatFailureCode)
    : "internal_error";
  const label =
    language === "zh-Hans" ? "诊断编号" : language === "zh-Hant" ? "診斷編號" : "Diagnostic ID";
  return `${chatFailureCopy(code, language)} ${label}: ${failure.diagnostic_id}`;
}

// Allowlisted error facts only; neither error.message nor diagnostic callbacks
// establish business truth. Unknown failures remain non-automatically-retryable.
export function classifyChatFailure(error: unknown, diagnosticId: string): ChatFailure {
  const value =
    typeof error === "object" && error !== null
      ? (error as { code?: unknown; reason?: unknown })
      : {};
  const code = typeof value.code === "string" ? value.code : value.reason;
  const mapped =
    typeof code === "string" && Object.hasOwn(failures, code)
      ? (code as ChatFailureCode)
      : (providerFailureCode(error) ?? "internal_error");
  return chatFailure(mapped, diagnosticId);
}
