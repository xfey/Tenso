import { redactError, redactText, redactValue } from "../redaction/index.js";

export type RuntimeLogLevel = "debug" | "info" | "warn" | "error";

export type RuntimeLogFields = Record<string, unknown>;

export type RuntimeLogger = {
  debug?: (fields: RuntimeLogFields, message: string) => void;
  info: (fields: RuntimeLogFields, message: string) => void;
  warn?: (fields: RuntimeLogFields, message: string) => void;
  error?: (fields: RuntimeLogFields, message: string) => void;
};

export type RuntimeLogEntry = {
  level: RuntimeLogLevel;
  time: string;
  service: string;
  component: string;
  message: string;
} & RuntimeLogFields;

export type CreateRuntimeLogEntryInput = {
  level: RuntimeLogLevel;
  service: string;
  component: string;
  message: string;
  fields?: RuntimeLogFields | undefined;
  now: () => Date;
};

export type RuntimeSerializedErrorLog = Record<string, unknown> & {
  type: string;
  message: string;
  stack: string;
};

const RESERVED_LOG_KEYS = new Set(["level", "time", "service", "component", "message"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeLogValue(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === undefined) {
    return undefined;
  }
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return redactValue(value);
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (value instanceof Error) {
    return redactError(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeLogValue(item, seen));
  }
  if (isRecord(value)) {
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    const normalized: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      const normalizedNested = normalizeLogValue(nested, seen);
      if (normalizedNested !== undefined) {
        normalized[key] = normalizedNested;
      }
    }
    seen.delete(value);
    return redactValue(normalized);
  }

  if (typeof value === "function") {
    return value.name.trim().length === 0 ? "[Function]" : `[Function:${redactText(value.name)}]`;
  }
  if (typeof value === "symbol") {
    return value.description === undefined
      ? "[Symbol]"
      : `[Symbol:${redactText(value.description)}]`;
  }

  return "[Unsupported]";
}

function normalizeLogFields(fields: RuntimeLogFields | undefined): RuntimeLogFields {
  if (fields === undefined) {
    return {};
  }

  const normalized: RuntimeLogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    const normalizedValue = normalizeLogValue(value);
    if (normalizedValue === undefined) {
      continue;
    }
    const logKey = RESERVED_LOG_KEYS.has(key) ? `field_${key}` : key;
    normalized[logKey] = normalizedValue;
  }

  return normalized;
}

export function createRuntimeLogEntry(input: CreateRuntimeLogEntryInput): RuntimeLogEntry {
  return {
    ...normalizeLogFields(input.fields),
    level: input.level,
    time: input.now().toISOString(),
    service: redactText(input.service),
    component: redactText(input.component),
    message: redactText(input.message),
  };
}

export function serializeRuntimeLogLine(input: CreateRuntimeLogEntryInput): string {
  return redactText(JSON.stringify(createRuntimeLogEntry(input)));
}

function copyStringField(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  key: string,
): void {
  const value = source[key];
  if (typeof value === "string") {
    target[key] = redactText(value);
  }
}

function copyNumberField(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  key: string,
): void {
  const value = source[key];
  if (typeof value === "number") {
    target[key] = value;
  }
}

export function serializeRuntimeRequestLog(request: unknown): Record<string, unknown> {
  if (!isRecord(request)) {
    return {};
  }

  const serialized: Record<string, unknown> = {};
  copyStringField(serialized, request, "id");
  copyStringField(serialized, request, "method");
  copyStringField(serialized, request, "url");
  copyStringField(serialized, request, "hostname");
  copyStringField(serialized, request, "remoteAddress");
  copyNumberField(serialized, request, "remotePort");

  if (request.headers !== undefined) {
    serialized.headers = redactValue(request.headers);
  }

  return serialized;
}

export function serializeRuntimeResponseLog(response: unknown): Record<string, unknown> {
  if (!isRecord(response)) {
    return {};
  }

  const serialized: Record<string, unknown> = {};
  copyNumberField(serialized, response, "statusCode");

  return serialized;
}

export function serializeRuntimeErrorLog(error: unknown): RuntimeSerializedErrorLog {
  const redacted = redactError(error);

  if (isRecord(redacted)) {
    return {
      ...redacted,
      type: typeof redacted.name === "string" ? redacted.name : "Error",
      message: typeof redacted.message === "string" ? redacted.message : "Unknown error",
      stack: typeof redacted.stack === "string" ? redacted.stack : "",
    };
  }

  return {
    type: "Error",
    message: "Unknown error",
    stack: "",
  };
}
