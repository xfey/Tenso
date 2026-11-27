import type { HostProjectApiClient, MessageProjection, MessageWindow } from "@tutti/api-client";
import type { MessageId } from "@tutti/shared/ids";

export const MAIN_CHAT_PAGE_LIMIT = 100;

export type MessageHistoryEntry =
  | { kind: "latest" }
  | { kind: "start" }
  | { kind: "around"; messageId: MessageId };

export type MessagePageParam =
  | { kind: "initial"; entry: MessageHistoryEntry }
  | { kind: "older"; before: string }
  | { kind: "newer"; after: string };

type GetMessagesRequest = NonNullable<Parameters<HostProjectApiClient["getMessages"]>[0]>;

function messageOrderKey(message: MessageProjection): string {
  return `${message.created_at}:${message.id}`;
}

export function initialMessagePageParam(entry: MessageHistoryEntry): MessagePageParam {
  return { kind: "initial", entry };
}

export function messageHistoryRequest(
  pageParam: MessagePageParam,
  limit = MAIN_CHAT_PAGE_LIMIT,
): GetMessagesRequest {
  if (pageParam.kind === "older") {
    return { before: pageParam.before, limit };
  }
  if (pageParam.kind === "newer") {
    return { after: pageParam.after, limit };
  }

  switch (pageParam.entry.kind) {
    case "latest":
      return { limit };
    case "start":
      return { anchor: "start", limit };
    case "around":
      return { around: pageParam.entry.messageId, limit };
  }
}

export function previousMessagePageParam(page: MessageWindow): MessagePageParam | undefined {
  const cursor = page.window.older_cursor;
  return page.window.has_older && cursor !== undefined
    ? { kind: "older", before: cursor }
    : undefined;
}

export function nextMessagePageParam(page: MessageWindow): MessagePageParam | undefined {
  const cursor = page.window.newer_cursor;
  return page.window.has_newer && cursor !== undefined
    ? { kind: "newer", after: cursor }
    : undefined;
}

export function mergeMessageHistoryPages(
  pages: readonly MessageWindow[],
  fallbackLimit = MAIN_CHAT_PAGE_LIMIT,
): MessageWindow {
  const firstPage = pages[0];
  const lastPage = pages.at(-1);
  if (firstPage === undefined || lastPage === undefined) {
    return {
      items: [],
      window: {
        has_older: false,
        has_newer: false,
        limit: fallbackLimit,
      },
    };
  }

  const messagesById = new Map<string, MessageProjection>();
  for (const page of pages) {
    for (const message of page.items) {
      messagesById.set(message.id, message);
    }
  }

  const items = [...messagesById.values()].sort((left, right) =>
    messageOrderKey(left).localeCompare(messageOrderKey(right)),
  );
  const window: MessageWindow["window"] = {
    has_older: firstPage.window.has_older,
    has_newer: lastPage.window.has_newer,
    limit: firstPage.window.limit,
  };
  if (window.has_older && firstPage.window.older_cursor !== undefined) {
    window.older_cursor = firstPage.window.older_cursor;
  }
  if (window.has_newer && lastPage.window.newer_cursor !== undefined) {
    window.newer_cursor = lastPage.window.newer_cursor;
  }

  return { items, window };
}
