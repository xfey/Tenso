// Provider-neutral, machine-local diagnostics. Never forward raw events or text.
export type ProviderInvocationProgress = {
  stage:
    | "provider_queued"
    | "provider_started"
    | "context_ready"
    | "skills_ready"
    | "turn_started"
    | "turn_completed"
    | "output_repair_requested"
    | "provider_retry"
    | "provider_failed";
  invocation_ref?: string;
  skill_count?: number;
  completed_tool_count?: number;
  turn_timeout_ms?: number;
  notification_count?: number;
  server_request_count?: number;
  last_activity_age_ms?: number;
  agent_output_chars?: number;
  json_candidate_count?: number;
  agent_message_count?: number;
  output_parse_reason?: "no_json_object" | "malformed_json";
  reason_code?:
    | "provider_unavailable"
    | "app_server_protocol_error"
    | "auth_failed"
    | "thread_start_failed"
    | "turn_failed"
    | "turn_timeout"
    | "unexpected_server_request"
    | "skill_selection_failed"
    | "output_parse_failed"
    | "output_validation_failed"
    | "file_read_not_observed"
    | "write_detected"
    | "secret_leak_detected"
    | "process_lifecycle_failed"
    | "admission_unavailable";
};

export type ProviderInvocationProgressObserver = (event: ProviderInvocationProgress) => void;

/** Copy only finite counters and allowlisted parse reasons; never raw methods or prose. */
export function providerInvocationFailureCounters(error: unknown, now = Date.now()) {
  if (typeof error !== "object" || error === null || !("details" in error)) return {};
  const details = error.details;
  if (typeof details !== "object" || details === null) return {};
  const source = details as Record<string, unknown>;
  const counters: Partial<ProviderInvocationProgress> = {};
  for (const key of [
    "turn_timeout_ms",
    "notification_count",
    "completed_tool_count",
    "agent_output_chars",
    "json_candidate_count",
    "agent_message_count",
  ] as const) {
    const value = source[key];
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
      counters[key] = value;
  }
  if (
    source.output_parse_reason === "no_json_object" ||
    source.output_parse_reason === "malformed_json"
  ) {
    counters.output_parse_reason = source.output_parse_reason;
  }
  if (Array.isArray(source.server_request_methods))
    counters.server_request_count = source.server_request_methods.length;
  if (
    typeof source.last_activity_at === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(source.last_activity_at)
  ) {
    const age = now - Date.parse(source.last_activity_at);
    if (Number.isSafeInteger(age) && age >= 0) counters.last_activity_age_ms = age;
  }
  return counters;
}

export function reportProviderInvocationProgress(
  observer: ProviderInvocationProgressObserver | undefined,
  event: ProviderInvocationProgress,
): void {
  try {
    observer?.(event);
  } catch {
    /* Diagnostics cannot change the provider outcome. */
  }
}
