import { redactAndTruncateText, redactError, redactText } from "@tutti/shared/utils";

export type LaunchErrorCode =
  | "unsafe_project_root"
  | "unsupported_tutti_schema"
  | "project_identity_conflict"
  | "project_surface_conflict"
  | "project_surface_mismatch"
  | "git_bootstrap_failed"
  | "sensitive_file_detected"
  | "relay_unavailable"
  | "relay_registration_failed"
  | "host_not_running"
  | "shutdown_confirmation_required"
  | "shutdown_rejected"
  | "archive_confirmation_required"
  | "archive_rejected"
  | "forget_confirmation_required"
  | "forget_rejected"
  | "project_target_ambiguous"
  | "project_target_not_found"
  | "provider_configuration_required"
  | "provider_setup_cancelled"
  | "provider_validation_failed"
  | "store_migration_failed"
  | "existing_server_unhealthy"
  | "takeover_rejected"
  | "takeover_failed"
  | "port_unavailable"
  | "desktop_integration_unavailable"
  | "desktop_protocol_invalid"
  | "desktop_open_failed";

export class LaunchError extends Error {
  constructor(
    public readonly code: LaunchErrorCode,
    message: string,
    public readonly next: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "LaunchError";
  }
}

export function formatLaunchError(error: unknown): string {
  if (error instanceof LaunchError) {
    if (error.code === "provider_setup_cancelled") {
      return ["Tenso launch cancelled", "", `Reason: ${redactText(error.message)}`].join("\n");
    }

    const lines = [
      "Tenso launch failed",
      "",
      `Code: ${error.code}`,
      `Reason: ${formatBoundedText(error.message)}`,
    ];
    const detailLines = Object.entries(error.details)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `Detail ${key}: ${formatBoundedDetail(value)}`);
    if (detailLines.length > 0) {
      lines.push(...detailLines);
    }
    lines.push(`Next: ${redactText(error.next)}`);

    return lines.join("\n");
  }

  return [
    "Tenso launch failed",
    "",
    "Code: internal_error",
    `Reason: ${formatUnknownErrorReason(error)}`,
    "Next: Retry after checking the local debug logs.",
  ].join("\n");
}

export function formatCliError(error: unknown): string {
  if (error instanceof LaunchError) {
    if (error.code === "provider_setup_cancelled") {
      return ["Tenso command cancelled", "", `Reason: ${redactText(error.message)}`].join("\n");
    }

    const lines = [
      "Tenso command failed",
      "",
      `Code: ${error.code}`,
      `Reason: ${formatBoundedText(error.message)}`,
    ];
    const detailLines = Object.entries(error.details)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `Detail ${key}: ${formatBoundedDetail(value)}`);
    if (detailLines.length > 0) {
      lines.push(...detailLines);
    }
    lines.push(`Next: ${redactText(error.next)}`);

    return lines.join("\n");
  }

  return [
    "Tenso command failed",
    "",
    "Code: internal_error",
    `Reason: ${formatUnknownErrorReason(error)}`,
    "Next: Retry after checking the local debug logs.",
  ].join("\n");
}

const MAX_REASON_LENGTH = 320;
const MAX_DETAIL_LENGTH = 720;

function formatBoundedText(value: string): string {
  return redactAndTruncateText(value, MAX_REASON_LENGTH);
}

function formatBoundedDetail(value: unknown): string {
  return redactAndTruncateText(formatDetailValue(value), MAX_DETAIL_LENGTH);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function formatCliErrorReason(error: unknown): string {
  const redactedError = redactError(error);
  if (typeof redactedError === "string" && redactedError.trim() !== "") {
    return formatBoundedText(redactedError);
  }
  if (isRecord(redactedError)) {
    const message = redactedError.message;
    if (typeof message === "string" && message.trim() !== "") {
      return formatBoundedText(message);
    }
    const name = redactedError.name;
    if (typeof name === "string" && name.trim() !== "") {
      return formatBoundedText(name);
    }
  }

  return "Unexpected error.";
}

function formatUnknownErrorReason(error: unknown): string {
  return formatCliErrorReason(error);
}

function stripStackFields(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => stripStackFields(entry));
  }
  if (isRecord(value)) {
    const stripped: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      if (key.toLowerCase() === "stack") {
        continue;
      }
      stripped[key] = stripStackFields(nested);
    }
    return stripped;
  }

  return value;
}

function formatDetailValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((entry) => formatDetailValue(entry)).join(", ");
  }
  if (value === null) {
    return "null";
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  return JSON.stringify(stripStackFields(value)) ?? "undefined";
}
