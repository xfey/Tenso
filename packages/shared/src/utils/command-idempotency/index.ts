import { redactValue } from "../redaction/index.js";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export type CommandIdempotencyStatus = "in_progress" | "completed" | "failed";

export type CommandIdempotencyRecordLike = {
  command_id: string;
  command_name: string;
  target_ref?: string | null;
  request_hash: string;
  status: CommandIdempotencyStatus;
  disposition?: unknown;
};

export type CommandReplayDecision =
  | { kind: "start" }
  | {
      kind: "replay";
      status: Exclude<CommandIdempotencyStatus, "in_progress">;
      disposition: unknown;
    }
  | { kind: "in_progress"; disposition: InterruptedCommandDisposition }
  | { kind: "mismatch"; error_code: "command_replay_mismatch" };

export type InterruptedCommandDisposition = {
  kind: "interrupted";
  retry_with_new_command_id: true;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertJsonValue(value: unknown, path: string, seen: WeakSet<object>): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError(`Cannot canonicalize non-finite number at ${path}`);
    }

    return value;
  }

  if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw new TypeError(`Cannot canonicalize circular JSON at ${path}`);
    }

    seen.add(value);
    const items = value.map((item, index) => assertJsonValue(item, `${path}[${index}]`, seen));
    seen.delete(value);

    return items;
  }

  if (isRecord(value)) {
    if (seen.has(value)) {
      throw new TypeError(`Cannot canonicalize circular JSON at ${path}`);
    }

    seen.add(value);
    const record: { [key: string]: JsonValue } = {};
    for (const key of Object.keys(value).sort()) {
      record[key] = assertJsonValue(value[key], `${path}.${key}`, seen);
    }
    seen.delete(value);

    return record;
  }

  throw new TypeError(`Cannot canonicalize non-JSON value at ${path}`);
}

function stringifyCanonicalJson(value: JsonValue): string {
  if (value === null) {
    return "null";
  }

  if (typeof value === "string") {
    return JSON.stringify(value);
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map((item) => stringifyCanonicalJson(item)).join(",")}]`;
  }

  return `{${Object.keys(value)
    .sort()
    .map((key) => {
      const nested = value[key];
      if (nested === undefined) {
        throw new TypeError(`Cannot canonicalize non-JSON value at $.${key}`);
      }

      return `${JSON.stringify(key)}:${stringifyCanonicalJson(nested)}`;
    })
    .join(",")}}`;
}

export function canonicalJsonStringify(value: unknown): string {
  return stringifyCanonicalJson(assertJsonValue(value, "$", new WeakSet()));
}

export function createCommandRequestCanonicalInput(input: {
  command_name: string;
  target_ref?: string | null;
  payload: unknown;
}): string {
  return canonicalJsonStringify({
    command_name: input.command_name,
    target_ref: input.target_ref ?? null,
    payload: input.payload,
  });
}

export function createInterruptedCommandDisposition(): InterruptedCommandDisposition {
  return {
    kind: "interrupted",
    retry_with_new_command_id: true,
  };
}

export function redactCommandDisposition<TDisposition>(disposition: TDisposition): unknown {
  return redactValue(disposition);
}

export function decideCommandReplay(
  record: CommandIdempotencyRecordLike | null | undefined,
  requestHash: string,
): CommandReplayDecision {
  if (record === null || record === undefined) {
    return { kind: "start" };
  }

  if (record.request_hash !== requestHash) {
    return { kind: "mismatch", error_code: "command_replay_mismatch" };
  }

  if (record.status === "in_progress") {
    return {
      kind: "in_progress",
      disposition: createInterruptedCommandDisposition(),
    };
  }

  return {
    kind: "replay",
    status: record.status,
    disposition: redactCommandDisposition(record.disposition),
  };
}
