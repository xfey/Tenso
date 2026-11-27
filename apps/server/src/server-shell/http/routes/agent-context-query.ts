import { redactText } from "@tutti/shared/utils";

import { AgentContextBadRequestError } from "./agent-context-errors.js";

type OffsetCursor = {
  endpoint: "worklist" | "references" | "skills";
  offset: number;
};

export function queryString(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    return queryString(value[0]);
  }
  return typeof value === "string" ? value : undefined;
}

export function byteOffset(value: unknown): number {
  if (value === undefined) return 0;
  const raw = queryString(value);
  if (raw === undefined || !/^\d+$/u.test(raw) || !Number.isSafeInteger(Number(raw)))
    throw new AgentContextBadRequestError("Offset is invalid");
  return Number(raw);
}

export function boundedLimit(value: unknown, defaults: { default: number; max: number }): number {
  const raw = queryString(value);
  if (raw === undefined || raw.trim() === "") {
    return defaults.default;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new AgentContextBadRequestError("Limit is invalid");
  }

  return Math.min(parsed, defaults.max);
}

export function truncateText(value: string | undefined, maxChars: number): {
  text: string;
  truncated: boolean;
} {
  const redacted = redactText(value ?? "");
  if (redacted.length <= maxChars) {
    return { text: redacted, truncated: false };
  }

  return { text: redacted.slice(0, maxChars), truncated: true };
}

export function truncateArray(values: string[], maxItems: number, maxItemChars: number): {
  items: string[];
  truncated: boolean;
} {
  const limited = values.slice(0, maxItems);
  const itemTruncated = limited.map((value) => truncateText(value, maxItemChars));
  return {
    items: itemTruncated.map((item) => item.text),
    truncated: values.length > maxItems || itemTruncated.some((item) => item.truncated),
  };
}

function encodeOffsetCursor(cursor: OffsetCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeOffsetCursor(value: string | undefined, endpoint: OffsetCursor["endpoint"]): number {
  if (value === undefined || value.trim() === "") {
    return 0;
  }
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as unknown;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      (parsed as { endpoint?: unknown }).endpoint === endpoint &&
      Number.isInteger((parsed as { offset?: unknown }).offset) &&
      (parsed as { offset: number }).offset >= 0
    ) {
      return (parsed as { offset: number }).offset;
    }
  } catch {
    throw new AgentContextBadRequestError("Cursor is invalid");
  }

  throw new AgentContextBadRequestError("Cursor is invalid");
}

export function pageByOffset<T>(
  items: T[],
  options: { endpoint: OffsetCursor["endpoint"]; cursor?: string; limit: number },
) {
  const offset = decodeOffsetCursor(options.cursor, options.endpoint);
  const pageItems = items.slice(offset, offset + options.limit);
  const nextOffset = offset + pageItems.length;
  const hasMore = nextOffset < items.length;
  return {
    items: pageItems,
    page: {
      ...(hasMore ? { next_cursor: encodeOffsetCursor({ endpoint: options.endpoint, offset: nextOffset }) } : {}),
      limit: options.limit,
      has_more: hasMore,
    },
  };
}
