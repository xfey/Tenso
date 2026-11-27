import { Buffer } from "node:buffer";

import type { MessageProjection, TaskContractProjection } from "@tutti/shared/schemas/api";

import type { PageCursor, TimelineCursor } from "./storage-types.js";

export class CollaborationStateCursorError extends Error {
  readonly statusCode = 400;
  readonly code = "bad_request";

  constructor() {
    super("Cursor is invalid");
    this.name = "CollaborationStateCursorError";
  }
}

export function clampLimit(limit: number | undefined): number {
  if (limit === undefined) {
    return 100;
  }

  return Math.min(Math.max(Math.trunc(limit), 1), 200);
}

export function parseJson<T>(json: string, fallback: T): T {
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

function stringArrayFromJson(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

export function parseTaskContractJson(json: string): TaskContractProjection {
  const value = parseJson<unknown>(json, null);
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { goal: "", scope: [] };
  }

  const record = value as Record<string, unknown>;
  return {
    goal: typeof record.goal === "string" ? record.goal : "",
    scope: stringArrayFromJson(record.scope),
  };
}

export function stringifyJson(value: unknown): string {
  return JSON.stringify(value);
}

export function nowIso(now: (() => Date) | undefined): string {
  return (now ?? (() => new Date()))().toISOString();
}

export function encodeCursor(cursor: TimelineCursor | PageCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function decodeCursor(cursor: string | undefined): TimelineCursor | null {
  if (cursor === undefined || cursor.trim() === "") {
    return null;
  }

  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    if (
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      typeof (value as { created_at?: unknown }).created_at === "string" &&
      typeof (value as { id?: unknown }).id === "string"
    ) {
      return value as TimelineCursor;
    }
  } catch {
    throw new CollaborationStateCursorError();
  }

  throw new CollaborationStateCursorError();
}

export function messageCursor(message: MessageProjection): string {
  return encodeCursor({ created_at: message.created_at, id: message.id });
}
