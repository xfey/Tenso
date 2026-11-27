import type {
  ClarificationRoundRef,
  ClarificationThreadRef,
  MessageId,
} from "@tutti/shared/ids";
import type { ClarificationRequestPayload } from "@tutti/shared/schemas/api";

import type { SqliteDatabase } from "../store/index.js";
import { stringifyJson } from "./serialization.js";
import { recordReadNotificationEvent } from "./read-state.js";

export function insertClarificationRoundOpeningRecords(
  db: SqliteDatabase,
  input: {
    threadId: ClarificationThreadRef;
    roundId: ClarificationRoundRef;
    roundIndex: number;
    cardMessageId: MessageId;
    openingMessageId: MessageId;
    requestPayload: ClarificationRequestPayload;
    refs: Record<string, unknown>;
    openedAt: string;
  },
): void {
  db.prepare<[MessageId, string, string, string], never>(
    `
      INSERT INTO messages (
        id,
        scope_kind,
        author_kind,
        message_kind,
        body,
        refs_json,
        created_at
      )
      VALUES (?, 'main_chat', 'system', 'clarification_card', ?, ?, ?)
    `,
  ).run(
    input.cardMessageId,
    input.requestPayload.summary,
    stringifyJson(input.refs),
    input.openedAt,
  );
  recordReadNotificationEvent(db, {
    scope: "chat",
    source_kind: "message",
    source_ref: input.cardMessageId,
    actor: { kind: "system" },
    occurred_at: input.openedAt,
  });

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
      VALUES (?, 'clarification_round', ?, 'agent', 'clarification_request', ?, ?, ?)
    `,
  ).run(
    input.openingMessageId,
    input.roundId,
    input.requestPayload.request,
    stringifyJson(input.refs),
    input.openedAt,
  );
  recordReadNotificationEvent(db, {
    scope: "chat",
    source_kind: "message",
    source_ref: input.openingMessageId,
    actor: { kind: "agent" },
    occurred_at: input.openedAt,
  });

  db.prepare<
    [
      ClarificationRoundRef,
      ClarificationThreadRef,
      number,
      string,
      MessageId,
      MessageId,
      string,
      string,
    ],
    never
  >(
    `
      INSERT INTO clarification_rounds (
        id,
        clarification_thread_id,
        round_index,
        status,
        request_payload_json,
        card_message_id,
        opening_message_id,
        created_at,
        updated_at
      )
      VALUES (?, ?, ?, 'writable', ?, ?, ?, ?, ?)
    `,
  ).run(
    input.roundId,
    input.threadId,
    input.roundIndex,
    stringifyJson(input.requestPayload),
    input.cardMessageId,
    input.openingMessageId,
    input.openedAt,
    input.openedAt,
  );
}
