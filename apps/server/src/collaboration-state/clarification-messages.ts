import { createMessageId, type ClarificationRoundRef, type MessageId } from "@tutti/shared/ids";
import type { MessageProjection, MessageWindow } from "@tutti/shared/schemas/api";

import type { SqliteDatabase } from "../store/index.js";

import type {
  CreateClarificationRoundAgentMessageInput,
  CreateClarificationRoundMessageInput,
  MessageAuthorInput,
  ReadMessageWindowOptions,
} from "./types.js";
import type { MessageRow } from "./storage-types.js";
import { clampLimit, decodeCursor, messageCursor, nowIso, stringifyJson } from "./serialization.js";
import { readClarificationRoundRow } from "./clarification-records.js";
import { mapMessageRow } from "./messages.js";
import { recordReadNotificationEvent } from "./read-state.js";

export function createClarificationRoundMessage(
  db: SqliteDatabase,
  input: CreateClarificationRoundMessageInput,
): MessageProjection {
  const createdAt = nowIso(input.now);
  const id = createMessageId();
  const refs = {
    ...(input.refs ?? {}),
    clarification_round_ref: input.round_id,
  };

  db.prepare<
    [
      MessageId,
      ClarificationRoundRef,
      MessageAuthorInput["kind"],
      string | null,
      string | null,
      string | null,
      string,
      string,
      string,
    ],
    never
  >(
    `
      INSERT INTO messages (
        id,
        scope_kind,
        clarification_round_id,
        author_kind,
        author_ref,
        author_display_name,
        author_avatar_json,
        message_kind,
        body,
        refs_json,
        created_at
      )
      VALUES (?, 'clarification_round', ?, ?, ?, ?, ?, 'user_text', ?, ?, ?)
    `,
  ).run(
    id,
    input.round_id,
    input.author.kind,
    input.author.ref ?? null,
    input.author.display_name ?? null,
    input.author.avatar === undefined ? null : stringifyJson(input.author.avatar),
    input.body,
    stringifyJson(refs),
    createdAt,
  );
  recordReadNotificationEvent(db, {
    scope: "chat",
    source_kind: "message",
    source_ref: id,
    actor: {
      kind: input.author.kind,
      ...(input.author.ref === undefined ? {} : { ref: input.author.ref }),
    },
    occurred_at: createdAt,
  });

  return {
    id,
    scope: {
      kind: "clarification_round",
      clarification_round_ref: input.round_id,
    },
    author: input.author,
    message_kind: "user_text",
    body: input.body,
    refs,
    created_at: createdAt,
  };
}

export function createClarificationRoundAgentMessage(
  db: SqliteDatabase,
  input: CreateClarificationRoundAgentMessageInput,
): MessageProjection {
  const createdAt = nowIso(input.now);
  const id = createMessageId();
  const refs = {
    ...(input.refs ?? {}),
    clarification_round_ref: input.round_id,
  };

  db.prepare<[MessageId, ClarificationRoundRef, string, string, string], never>(
    `
      INSERT INTO messages (
        id,
        scope_kind,
        clarification_round_id,
        author_kind,
        message_kind,
        body,
        refs_json,
        created_at
      )
      VALUES (?, 'clarification_round', ?, 'agent', 'agent_text', ?, ?, ?)
    `,
  ).run(id, input.round_id, input.body, stringifyJson(refs), createdAt);
  recordReadNotificationEvent(db, {
    scope: "chat",
    source_kind: "message",
    source_ref: id,
    actor: { kind: "agent" },
    occurred_at: createdAt,
  });

  return {
    id,
    scope: {
      kind: "clarification_round",
      clarification_round_ref: input.round_id,
    },
    author: { kind: "agent" },
    message_kind: "agent_text",
    body: input.body,
    refs,
    created_at: createdAt,
  };
}

export function readClarificationRoundMessagesWindow(
  db: SqliteDatabase,
  roundId: ClarificationRoundRef,
  options: ReadMessageWindowOptions = {},
): MessageWindow | null {
  if (readClarificationRoundRow(db, roundId) === null) {
    return null;
  }

  const limit = clampLimit(options.limit);
  const before = decodeCursor(options.before);
  const after = decodeCursor(options.after);
  if (before !== null && after !== null) {
    throw new Error("before and after cursors cannot be used together");
  }

  let rows: MessageRow[];
  let hasOlder = false;
  let hasNewer = false;

  if (before !== null) {
    rows = db
      .prepare<[ClarificationRoundRef, string, string, string, number], MessageRow>(
        `
          SELECT *
          FROM messages
          WHERE scope_kind = 'clarification_round'
            AND clarification_round_id = ?
            AND (created_at < ? OR (created_at = ? AND id < ?))
          ORDER BY created_at DESC, id DESC
          LIMIT ?
        `,
      )
      .all(roundId, before.created_at, before.created_at, before.id, limit + 1);
    hasOlder = rows.length > limit;
    hasNewer = true;
    rows = rows.slice(0, limit).reverse();
  } else if (after !== null) {
    rows = db
      .prepare<[ClarificationRoundRef, string, string, string, number], MessageRow>(
        `
          SELECT *
          FROM messages
          WHERE scope_kind = 'clarification_round'
            AND clarification_round_id = ?
            AND (created_at > ? OR (created_at = ? AND id > ?))
          ORDER BY created_at ASC, id ASC
          LIMIT ?
        `,
      )
      .all(roundId, after.created_at, after.created_at, after.id, limit + 1);
    hasNewer = rows.length > limit;
    hasOlder = true;
    rows = rows.slice(0, limit);
  } else if (options.anchor === "latest") {
    rows = db
      .prepare<[ClarificationRoundRef, number], MessageRow>(
        `
          SELECT *
          FROM messages
          WHERE scope_kind = 'clarification_round'
            AND clarification_round_id = ?
          ORDER BY created_at DESC, id DESC
          LIMIT ?
        `,
      )
      .all(roundId, limit + 1);
    hasOlder = rows.length > limit;
    rows = rows.slice(0, limit).reverse();
  } else {
    rows = db
      .prepare<[ClarificationRoundRef, number], MessageRow>(
        `
          SELECT *
          FROM messages
          WHERE scope_kind = 'clarification_round'
            AND clarification_round_id = ?
          ORDER BY created_at ASC, id ASC
          LIMIT ?
        `,
      )
      .all(roundId, limit + 1);
    hasNewer = rows.length > limit;
    rows = rows.slice(0, limit);
  }

  const items = rows.map((row) => mapMessageRow(row));
  const first = items[0];
  const last = items.at(-1);
  const window: MessageWindow["window"] = {
    has_older: hasOlder,
    has_newer: hasNewer,
    limit,
  };
  if (hasOlder && first !== undefined) {
    window.older_cursor = messageCursor(first);
  }
  if (hasNewer && last !== undefined) {
    window.newer_cursor = messageCursor(last);
  }

  return { items, window };
}
