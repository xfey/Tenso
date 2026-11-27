import type { MessageProjection, MessageWindow } from "@tutti/api-client";
import type { MessageId } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  initialMessagePageParam,
  MAIN_CHAT_PAGE_LIMIT,
  mergeMessageHistoryPages,
  messageHistoryRequest,
  nextMessagePageParam,
  previousMessagePageParam,
  type MessageHistoryEntry,
} from "./workspace-message-history.js";

function message(id: MessageId, createdAt: string): MessageProjection {
  return {
    id,
    scope: { kind: "main_chat" },
    author: { kind: "agent", display_name: "Tenso" },
    message_kind: "agent_text",
    body: id,
    created_at: createdAt,
  };
}

function window(
  items: MessageProjection[],
  options: Partial<MessageWindow["window"]> = {},
): MessageWindow {
  return {
    items,
    window: {
      has_older: false,
      has_newer: false,
      limit: MAIN_CHAT_PAGE_LIMIT,
      ...options,
    },
  };
}

const firstId = "msg_01ARZ3NDEKTSV4RRFFQ69G5FAA" as MessageId;
const secondId = "msg_01ARZ3NDEKTSV4RRFFQ69G5FAB" as MessageId;
const thirdId = "msg_01ARZ3NDEKTSV4RRFFQ69G5FAC" as MessageId;

describe("workspace message history", () => {
  it.each<{
    entry: MessageHistoryEntry;
    request: Record<string, unknown>;
  }>([
    { entry: { kind: "latest" }, request: { limit: MAIN_CHAT_PAGE_LIMIT } },
    {
      entry: { kind: "start" },
      request: { anchor: "start", limit: MAIN_CHAT_PAGE_LIMIT },
    },
    {
      entry: { kind: "around", messageId: secondId },
      request: { around: secondId, limit: MAIN_CHAT_PAGE_LIMIT },
    },
  ])("maps the $entry.kind entry to its initial Host request", ({ entry, request }) => {
    expect(messageHistoryRequest(initialMessagePageParam(entry))).toEqual(request);
  });

  it("maps older and newer cursors to directional Host requests", () => {
    expect(messageHistoryRequest({ kind: "older", before: "older-cursor" }, 25)).toEqual({
      before: "older-cursor",
      limit: 25,
    });
    expect(messageHistoryRequest({ kind: "newer", after: "newer-cursor" }, 25)).toEqual({
      after: "newer-cursor",
      limit: 25,
    });
  });

  it("only exposes directional page params when the matching cursor exists", () => {
    const page = window([], {
      has_older: true,
      has_newer: true,
      older_cursor: "older-cursor",
      newer_cursor: "newer-cursor",
    });

    expect(previousMessagePageParam(page)).toEqual({
      kind: "older",
      before: "older-cursor",
    });
    expect(nextMessagePageParam(page)).toEqual({
      kind: "newer",
      after: "newer-cursor",
    });
    expect(previousMessagePageParam(window([], { has_older: true }))).toBeUndefined();
    expect(nextMessagePageParam(window([], { has_newer: true }))).toBeUndefined();
  });

  it("deduplicates overlapping pages and sorts by created_at then id", () => {
    const first = message(firstId, "2026-07-30T08:00:00.000Z");
    const second = message(secondId, "2026-07-30T08:01:00.000Z");
    const third = message(thirdId, "2026-07-30T08:01:00.000Z");
    const merged = mergeMessageHistoryPages([
      window([second, first], {
        has_older: true,
        has_newer: true,
        older_cursor: "oldest",
        newer_cursor: "middle",
      }),
      window([third, second], {
        has_older: true,
        has_newer: false,
        older_cursor: "middle",
      }),
    ]);

    expect(merged.items.map((item) => item.id)).toEqual([firstId, secondId, thirdId]);
    expect(merged.window).toEqual({
      has_older: true,
      has_newer: false,
      limit: MAIN_CHAT_PAGE_LIMIT,
      older_cursor: "oldest",
    });
  });

  it("returns an empty bounded window before any page loads", () => {
    expect(mergeMessageHistoryPages([], 12)).toEqual({
      items: [],
      window: { has_older: false, has_newer: false, limit: 12 },
    });
  });
});
