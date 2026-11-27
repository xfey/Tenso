import { Value } from "@sinclair/typebox/value";
import {
  ProcedureFailureDiagnosticsSchema,
  type ProcedureFailureDiagnostics,
} from "@tutti/shared/schemas/api";

const MAX_DETAIL_ARRAY_ITEMS = 20;
const SAFE_DETAIL_KEYS = [
  "turn_status",
  "turn_error_code",
  "turn_error_http_status",
  "turn_timeout_ms",
  "notification_count",
  "server_request_methods",
  "notification_methods",
  "output_parse_reason",
  "agent_output_chars",
  "json_candidate_count",
  "agent_message_count",
  "completed_tool_count",
  "file_tool_count",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorDetails(error: unknown): unknown {
  if (!isRecord(error) || !isRecord(error.details)) {
    return undefined;
  }
  const safe: Record<string, unknown> = {};
  for (const key of SAFE_DETAIL_KEYS) {
    const value = error.details[key];
    const schema = ProcedureFailureDiagnosticsSchema.properties.error_details.properties[key];
    if (Value.Check(schema, value)) {
      safe[key] = value;
      continue;
    }
    if (Array.isArray(value)) {
      safe[key] = value
        .filter(
          (item): item is string =>
            typeof item === "string" && /^[A-Za-z0-9_.:/ -]{1,128}$/.test(item),
        )
        .slice(0, MAX_DETAIL_ARRAY_ITEMS);
    }
  }
  return Object.keys(safe).length === 0 ? undefined : safe;
}

function errorCode(error: unknown): string | undefined {
  if (!isRecord(error) || typeof error.code !== "string") {
    return undefined;
  }

  return /^[A-Za-z0-9_.:/ -]{1,128}$/.test(error.code) ? error.code : undefined;
}

export function procedureExecutionErrorFields(error: unknown): ProcedureFailureDiagnostics {
  const code = errorCode(error);
  const details = errorDetails(error);
  const fields = {
    error_name:
      error instanceof Error && /^[A-Za-z0-9_.:/ -]{1,128}$/.test(error.name)
        ? error.name
        : "Error",
    ...(code === undefined ? {} : { error_code: code }),
    ...(details === undefined ? {} : { error_details: details }),
  };
  return Value.Check(ProcedureFailureDiagnosticsSchema, fields) ? fields : { error_name: "Error" };
}
