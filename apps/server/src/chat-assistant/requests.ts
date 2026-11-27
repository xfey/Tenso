import { Value } from "@sinclair/typebox/value";
import {
  ChatRequestStatusSchema,
  type ChatRequestStatus,
  type OperationFailure,
} from "@tutti/shared/schemas/api";
import type { SqliteDatabase } from "../store/index.js";
import type { NoticeLocale } from "../communication-language/notice-locale.js";

export type ChatRequestRecord = {
  trigger_message_id: string;
  status: "queued" | "running" | "succeeded" | "failed";
  phase: "queue" | "workspace_wait" | "answer" | "settled";
  revision: number;
  attempt_ref: string | null;
  response_message_id: string | null;
  failure_json: string | null;
  created_at: string;
  updated_at: string;
  notice_locale: NoticeLocale;
};

export function readChatRequest(db: SqliteDatabase, messageId: string): ChatRequestRecord | null {
  return (
    db
      .prepare<
        [string],
        ChatRequestRecord
      >("SELECT * FROM chat_requests WHERE trigger_message_id = ?")
      .get(messageId) ?? null
  );
}

export function chatRequestStatus(row: ChatRequestRecord): ChatRequestStatus {
  const value = {
    operation: { kind: "chat_answer", ref: row.trigger_message_id },
    status: row.status,
    phase: row.phase,
    revision: row.revision,
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...(row.response_message_id === null ? {} : { response_message_id: row.response_message_id }),
    ...(row.failure_json === null ? {} : { failure: JSON.parse(row.failure_json) as unknown }),
  };
  if (!Value.Check(ChatRequestStatusSchema, value)) throw new Error("chat_request_invalid");
  return value;
}

export function insertChatRequest(
  db: SqliteDatabase,
  messageId: string,
  now: string,
  failure?: OperationFailure,
  noticeLocale: NoticeLocale = "en",
): void {
  db.prepare(
    `INSERT INTO chat_requests
    (trigger_message_id, status, phase, failure_json, created_at, updated_at, notice_locale)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(trigger_message_id) DO NOTHING`,
  ).run(
    messageId,
    failure ? "failed" : "queued",
    failure ? "settled" : "queue",
    failure ? JSON.stringify(failure) : null,
    now,
    now,
    noticeLocale,
  );
}

/** A narrow read-only signal for deferring automatic maintenance, not Chat lifecycle ownership. */
export function hasPendingChatRequests(db: SqliteDatabase): boolean {
  return (
    db
      .prepare<
        [],
        { present: number }
      >("SELECT 1 AS present FROM chat_requests WHERE status IN ('queued', 'running') LIMIT 1")
      .get() !== undefined
  );
}

export function countQueuedChatRequests(db: SqliteDatabase): number {
  return db
    .prepare<
      [],
      { count: number }
    >("SELECT count(*) AS count FROM chat_requests WHERE status = 'queued'")
    .get()!.count;
}

export function nextQueuedChatRequest(db: SqliteDatabase): ChatRequestRecord | null {
  return (
    db
      .prepare<
        [],
        ChatRequestRecord
      >("SELECT * FROM chat_requests WHERE status = 'queued' ORDER BY enqueue_order LIMIT 1")
      .get() ?? null
  );
}

/** CAS/fencing only. Lifecycle policy belongs to Chat Assistant, not the repository. */
export function updateChatRequest(
  db: SqliteDatabase,
  row: ChatRequestRecord,
  next: {
    status: ChatRequestRecord["status"];
    phase: ChatRequestRecord["phase"];
    attemptRef?: string;
    responseMessageId?: string;
    failure?: OperationFailure;
  },
  now: string,
): ChatRequestRecord | null {
  const changed = db
    .prepare(
      `UPDATE chat_requests SET status = ?, phase = ?,
    attempt_ref = ?, response_message_id = ?, failure_json = ?, updated_at = ?, revision = revision + 1
    WHERE trigger_message_id = ? AND revision = ?`,
    )
    .run(
      next.status,
      next.phase,
      next.attemptRef ?? row.attempt_ref,
      next.responseMessageId ?? null,
      next.failure ? JSON.stringify(next.failure) : null,
      now,
      row.trigger_message_id,
      row.revision,
    ).changes;
  return changed === 0 ? null : readChatRequest(db, row.trigger_message_id);
}

export function listRunningChatRequests(db: SqliteDatabase): ChatRequestRecord[] {
  return db
    .prepare<
      [],
      ChatRequestRecord
    >("SELECT * FROM chat_requests WHERE status = 'running' ORDER BY created_at, trigger_message_id")
    .all();
}

/** Correlation only; never changes lifecycle state based on a progress callback. */
export function linkChatRequestInvocation(
  db: SqliteDatabase,
  row: ChatRequestRecord,
  invocationRef: string,
): void {
  db.prepare(
    `INSERT OR IGNORE INTO chat_request_invocations(message_id, attempt_ref, invocation_ref)
    SELECT trigger_message_id, attempt_ref, ? FROM chat_requests
    WHERE trigger_message_id = ? AND attempt_ref = ? AND status = 'running'`,
  ).run(invocationRef, row.trigger_message_id, row.attempt_ref);
}
