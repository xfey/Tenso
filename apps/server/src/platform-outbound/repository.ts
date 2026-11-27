import {
  createIdempotencyKey,
  type ClarificationRoundRef,
  type ClarificationThreadRef,
} from "@tutti/shared/ids";
import { Value } from "@sinclair/typebox/value";
import {
  PlatformOutboundContentSchema,
  type PlatformOutboundContent,
  type PlatformClarificationContent,
} from "@tutti/shared/schemas/internal";

import type { SqliteDatabase } from "../store/index.js";
import {
  readClarificationRoundProjection,
  readClarificationThreadResponse,
} from "../collaboration-state/index.js";
import type { HostPlatformOutboundIntentRecord, HostPlatformOutboundWorkItem } from "./types.js";
import { platformTaskResultText } from "./task-result-text.js";

type ExternalSourceDestinationRow = {
  platform: "feishu";
  installation_ref: string;
  binding_ref: string;
};

type PlatformStatusCandidateRow = {
  id: string;
  message_kind: string;
  refs_json: string | null;
};

const MAX_PLATFORM_OUTBOUND_TEXT_LENGTH = 4_000;

function boundedPlatformOutboundText(value: string): string {
  const characters = [...value.trim()];
  if (characters.length <= MAX_PLATFORM_OUTBOUND_TEXT_LENGTH) {
    return characters.join("");
  }
  return `${characters.slice(0, MAX_PLATFORM_OUTBOUND_TEXT_LENGTH - 3).join("")}...`;
}

function readLatestFeishuDestination(tx: SqliteDatabase): ExternalSourceDestinationRow | null {
  return (
    tx
      .prepare<[], ExternalSourceDestinationRow>(
        `
          SELECT platform, installation_ref, binding_ref
          FROM external_source_mappings
          WHERE platform = 'feishu'
          ORDER BY accepted_at DESC, message_id DESC
          LIMIT 1
        `,
      )
      .get() ?? null
  );
}

function readJsonObject(value: string | null): Record<string, unknown> {
  if (value === null) {
    return {};
  }
  try {
    const parsed = JSON.parse(value) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function readNestedObject(
  value: Record<string, unknown>,
  key: string,
): Record<string, unknown> | null {
  const nested = value[key];
  return typeof nested === "object" && nested !== null && !Array.isArray(nested)
    ? (nested as Record<string, unknown>)
    : null;
}

export function initializePlatformOutboundEventCapture(
  db: SqliteDatabase,
  now: () => Date = () => new Date(),
): string {
  const timestamp = now().toISOString();
  db.prepare<[string, string]>(
    `
      INSERT INTO platform_outbound_event_capture_state (id, capture_after, updated_at)
      VALUES (1, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `,
  ).run(timestamp, timestamp);
  return (
    db
      .prepare<
        [],
        { capture_after: string }
      >("SELECT capture_after FROM platform_outbound_event_capture_state WHERE id = 1")
      .get()?.capture_after ?? timestamp
  );
}

export function createPlatformStatusOutboundIntent(
  tx: SqliteDatabase,
  input: {
    eventKind: "needs_input" | "task_completed" | "task_failed";
    eventKey: string;
    subjectKind: "clarification_round" | "approval_request" | "task_result";
    subjectRef: string;
    targetKind: "project" | "work";
    canonicalMessageId?: string;
    contentText?: string;
    content?: PlatformOutboundContent;
    now?: () => Date;
  },
): { created: boolean; intent: HostPlatformOutboundIntentRecord } | null {
  const existing = tx
    .prepare<
      [string],
      HostPlatformOutboundIntentRecord
    >("SELECT * FROM platform_outbound_intents WHERE event_key = ?")
    .get(input.eventKey);
  if (existing !== undefined) {
    return { created: false, intent: existing };
  }
  const destination = readLatestFeishuDestination(tx);
  if (destination === null) {
    return null;
  }
  const contentText = input.contentText?.trim();
  if (
    input.canonicalMessageId === undefined &&
    (contentText === undefined || contentText.length === 0) &&
    input.content === undefined
  ) {
    throw new TypeError("Platform status outbound content is missing");
  }
  if (contentText !== undefined && [...contentText].length > 4_000) {
    throw new TypeError("Platform status outbound content is too long");
  }
  if (input.content !== undefined && !Value.Check(PlatformOutboundContentSchema, input.content)) {
    throw new TypeError("Platform status outbound structured content is invalid");
  }
  const contentJson = input.content === undefined ? null : JSON.stringify(input.content);
  const timestamp = (input.now ?? (() => new Date()))().toISOString();
  const intentRef = createIdempotencyKey();
  tx.prepare<
    [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string | null,
      string | null,
      string | null,
      string,
      number,
      string,
      string,
      string,
    ]
  >(
    `
      INSERT INTO platform_outbound_intents (
        intent_ref, platform, installation_ref, binding_ref,
        event_kind, event_key, subject_kind, subject_ref, target_kind,
        canonical_message_id, content_text, content_json, disposition, attempt_count,
        next_attempt_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
  ).run(
    intentRef,
    destination.platform,
    destination.installation_ref,
    destination.binding_ref,
    input.eventKind,
    input.eventKey,
    input.subjectKind,
    input.subjectRef,
    input.targetKind,
    input.canonicalMessageId ?? null,
    contentText ?? null,
    contentJson,
    "pending",
    0,
    timestamp,
    timestamp,
    timestamp,
  );
  return {
    created: true,
    intent: tx
      .prepare<
        [string],
        HostPlatformOutboundIntentRecord
      >("SELECT * FROM platform_outbound_intents WHERE intent_ref = ?")
      .get(intentRef) as HostPlatformOutboundIntentRecord,
  };
}

export function materializePlatformStatusOutboundIntents(
  db: SqliteDatabase,
  now: () => Date = () => new Date(),
): HostPlatformOutboundIntentRecord[] {
  return db.transaction(() => {
    const captureAfter = initializePlatformOutboundEventCapture(db, now);
    const candidates = db
      .prepare<[string], PlatformStatusCandidateRow>(
        `
          SELECT messages.id, messages.message_kind, messages.refs_json
          FROM messages
          LEFT JOIN platform_outbound_intents
            ON platform_outbound_intents.canonical_message_id = messages.id
          LEFT JOIN clarification_rounds
            ON clarification_rounds.card_message_id = messages.id
          LEFT JOIN clarification_threads
            ON clarification_threads.id = clarification_rounds.clarification_thread_id
          WHERE messages.created_at >= ?
            AND platform_outbound_intents.intent_ref IS NULL
            AND (
              (
                messages.message_kind = 'clarification_card'
                AND clarification_rounds.status = 'writable'
                AND clarification_threads.status = 'active'
                AND clarification_threads.current_round_id = clarification_rounds.id
              )
              OR json_type(messages.refs_json, '$.task_result') = 'object'
            )
          ORDER BY messages.created_at, messages.id
        `,
      )
      .all(captureAfter);
    const created: HostPlatformOutboundIntentRecord[] = [];
    for (const candidate of candidates) {
      const refs = readJsonObject(candidate.refs_json);
      if (candidate.message_kind === "clarification_card") {
        const roundRef = refs.clarification_round_ref;
        if (typeof roundRef !== "string" || roundRef.length === 0) {
          continue;
        }
        const result = createPlatformStatusOutboundIntent(db, {
          eventKind: "needs_input",
          eventKey: `clarification_round:${roundRef}:opened`,
          subjectKind: "clarification_round",
          subjectRef: roundRef,
          targetKind: "project",
          canonicalMessageId: candidate.id,
          content: clarificationContent(db, roundRef as ClarificationRoundRef)!,
          now,
        });
        if (result?.created === true) {
          created.push(result.intent);
          const content = clarificationContent(db, roundRef as ClarificationRoundRef)!;
          db.prepare(
            "INSERT OR IGNORE INTO platform_clarification_projection_cursors (round_id, binding_ref, version) VALUES (?, ?, ?)",
          ).run(roundRef, result.intent.binding_ref, content.version);
        }
        continue;
      }
      const taskResult = readNestedObject(refs, "task_result");
      const resultKey = taskResult?.result_key;
      const status = taskResult?.status;
      if (
        typeof resultKey !== "string" ||
        resultKey.length === 0 ||
        (status !== "completed" && status !== "failed")
      ) {
        continue;
      }
      const contentText = platformTaskResultText(taskResult);
      const result = createPlatformStatusOutboundIntent(db, {
        eventKind: status === "completed" ? "task_completed" : "task_failed",
        eventKey: `task_result:${resultKey}`,
        subjectKind: "task_result",
        subjectRef: resultKey,
        targetKind: "work",
        canonicalMessageId: candidate.id,
        // Freeze new presentation with the intent. Upgrade/retry must not reformat
        // previously captured payloads or change Integration's content hash.
        ...(contentText === undefined ? {} : { contentText }),
        now,
      });
      if (result?.created === true) {
        created.push(result.intent);
      }
    }
    for (const cursor of db
      .prepare<
        [],
        { round_id: ClarificationRoundRef; binding_ref: string; version: number }
      >("SELECT round_id, binding_ref, version FROM platform_clarification_projection_cursors WHERE closed = 0")
      .all()) {
      const content = clarificationContent(db, cursor.round_id);
      if (content === null || readLatestFeishuDestination(db)?.binding_ref !== cursor.binding_ref) {
        db.prepare(
          "UPDATE platform_clarification_projection_cursors SET closed = 1 WHERE round_id = ?",
        ).run(cursor.round_id);
        continue;
      }
      if (content.version <= cursor.version) continue;
      const result = createPlatformStatusOutboundIntent(db, {
        eventKind: "needs_input",
        eventKey: `clarification_round:${cursor.round_id}:state:${content.version}`,
        subjectKind: "clarification_round",
        subjectRef: cursor.round_id,
        targetKind: "project",
        content,
        now,
      });
      if (result !== null) {
        db.prepare(
          "UPDATE platform_clarification_projection_cursors SET version = ?, closed = ? WHERE round_id = ?",
        ).run(content.version, content.state === "closed" ? 1 : 0, cursor.round_id);
        if (result.created) created.push(result.intent);
      }
    }
    return created;
  })();
}

function clarificationContent(
  db: SqliteDatabase,
  roundId: ClarificationRoundRef,
): PlatformClarificationContent | null {
  const round = readClarificationRoundProjection(db, roundId);
  if (round === null) return null;
  const thread = readClarificationThreadResponse(
    db,
    round.thread_id as ClarificationThreadRef,
  )?.thread;
  const state =
    thread?.status !== "active" || thread.current_round_id !== round.id
      ? "closed"
      : round.successor_status === "materialized"
        ? "continued"
        : round.status === "sealed"
          ? "submitted"
          : "writable";
  const answerRevision = round.answer_revision ?? 0;
  return {
    kind: "clarification",
    round_id: round.id,
    answer_revision: answerRevision,
    version: answerRevision * 4 + { writable: 0, submitted: 1, continued: 2, closed: 3 }[state],
    state,
    ...(state === "closed" && thread?.closed_reason !== undefined
      ? { closed_reason: thread.closed_reason }
      : {}),
    title: (round.request_payload.title ?? "Needs your input").slice(0, 512),
    request: round.request_payload.request.slice(0, 4_000),
    opened_at: round.created_at,
  };
}

export function createPlatformOutboundIntent(
  tx: SqliteDatabase,
  input: {
    triggerMessageId: string;
    canonicalMessageId: string;
    now?: () => Date;
  },
): { created: boolean; intent: HostPlatformOutboundIntentRecord } | null {
  const existing = tx
    .prepare<
      [string],
      HostPlatformOutboundIntentRecord
    >("SELECT * FROM platform_outbound_intents WHERE canonical_message_id = ?")
    .get(input.canonicalMessageId);
  if (existing !== undefined) {
    return { created: false, intent: existing };
  }
  // An H5 round answer can finish before the periodic status worker observes the
  // opening card. Capture its destination first, in this same transaction.
  if (
    tx
      .prepare("SELECT 1 FROM messages WHERE id = ? AND scope_kind = 'clarification_round'")
      .get(input.triggerMessageId) !== undefined
  )
    materializePlatformStatusOutboundIntents(tx, input.now);
  const destination =
    tx
      .prepare<[string], ExternalSourceDestinationRow>(
        `
        SELECT platform, installation_ref, binding_ref
        FROM external_source_mappings
        WHERE message_id = ? AND platform = 'feishu'
      `,
      )
      .get(input.triggerMessageId) ??
    tx
      .prepare<[string], ExternalSourceDestinationRow>(
        `
      SELECT i.platform, i.installation_ref, i.binding_ref FROM messages m
      JOIN platform_clarification_projection_cursors c ON c.round_id = m.clarification_round_id
      JOIN platform_outbound_intents i ON i.event_key = 'clarification_round:' || c.round_id || ':opened'
      WHERE m.id = ? AND m.scope_kind = 'clarification_round'
    `,
      )
      .get(input.triggerMessageId);
  if (destination === undefined) {
    return null;
  }
  const timestamp = (input.now ?? (() => new Date()))().toISOString();
  const intentRef = createIdempotencyKey();
  tx.prepare<
    [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      number,
      string,
      string,
      string,
    ]
  >(
    `
      INSERT INTO platform_outbound_intents (
        intent_ref, platform, installation_ref, binding_ref,
        event_kind, event_key, subject_kind, subject_ref, target_kind,
        trigger_message_id, canonical_message_id, disposition, attempt_count,
        next_attempt_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
  ).run(
    intentRef,
    destination.platform,
    destination.installation_ref,
    destination.binding_ref,
    "chat_response",
    `chat_response:${input.canonicalMessageId}`,
    "message",
    input.canonicalMessageId,
    "project",
    input.triggerMessageId,
    input.canonicalMessageId,
    "pending",
    0,
    timestamp,
    timestamp,
    timestamp,
  );
  tx.prepare(
    "UPDATE platform_outbound_intents SET text_delivery_version = 1 WHERE intent_ref = ?",
  ).run(intentRef);
  return {
    created: true,
    intent: tx
      .prepare<
        [string],
        HostPlatformOutboundIntentRecord
      >("SELECT * FROM platform_outbound_intents WHERE intent_ref = ?")
      .get(intentRef) as HostPlatformOutboundIntentRecord,
  };
}

export function recoverInterruptedPlatformOutboundIntents(
  db: SqliteDatabase,
  now: () => Date = () => new Date(),
): number {
  const timestamp = now().toISOString();
  return db
    .prepare<[string, string]>(
      `
        UPDATE platform_outbound_intents
        SET disposition = 'retry_wait', error_code = 'worker_interrupted',
            next_attempt_at = ?, updated_at = ?
        WHERE disposition = 'sending'
      `,
    )
    .run(timestamp, timestamp).changes;
}

export function claimDuePlatformOutboundIntent(
  db: SqliteDatabase,
  now: () => Date = () => new Date(),
): HostPlatformOutboundWorkItem | null {
  return db.transaction(() => {
    const timestamp = now().toISOString();
    const row = db
      .prepare<
        [string],
        HostPlatformOutboundIntentRecord & {
          body: string | null;
          clarification_round_id: string | null;
        }
      >(
        `
          SELECT platform_outbound_intents.*,
                 COALESCE(platform_outbound_intents.content_text, messages.body) AS body, messages.clarification_round_id
          FROM platform_outbound_intents
          LEFT JOIN messages ON messages.id = platform_outbound_intents.canonical_message_id
          WHERE platform_outbound_intents.disposition IN ('pending', 'retry_wait')
            AND (
              platform_outbound_intents.next_attempt_at IS NULL
              OR platform_outbound_intents.next_attempt_at <= ?
            )
          ORDER BY platform_outbound_intents.created_at, platform_outbound_intents.intent_ref
          LIMIT 1
        `,
      )
      .get(timestamp);
    if (row === undefined) {
      return null;
    }
    let content: PlatformOutboundContent | null = null;
    if (row.text_delivery_version === 1 && row.body !== null) {
      // Bound UTF-16 length for both TypeBox and the platform; never split a
      // surrogate pair. Numbered parts remain deterministic across retries.
      const chunks: string[] = [];
      let chunk = "";
      for (const character of row.body.trim()) {
        if (chunk.length + character.length > 3_000) {
          chunks.push(chunk);
          chunk = "";
        }
        chunk += character;
      }
      if (chunk) chunks.push(chunk);
      const parts = chunks.map(
        (part, index) => `${chunks.length > 1 ? `[${index + 1}/${chunks.length}] ` : ""}${part}`,
      );
      content = {
        kind: "text",
        text: parts[0] ?? "",
        ...(parts.length > 1 ? { continuations: parts.slice(1) } : {}),
        ...(row.clarification_round_id == null
          ? {}
          : { clarification_round_ref: row.clarification_round_id }),
      };
    } else if (row.content_json !== null) {
      try {
        const parsed = JSON.parse(row.content_json) as unknown;
        content = Value.Check(PlatformOutboundContentSchema, parsed) ? parsed : null;
      } catch {
        content = null;
      }
    } else if (row.body !== null) {
      const body = boundedPlatformOutboundText(row.body);
      content =
        body.length === 0
          ? null
          : {
              kind: "text",
              text: body,
              ...(row.clarification_round_id == null
                ? {}
                : { clarification_round_ref: row.clarification_round_id }),
            };
    }
    if (content === null) {
      return null;
    }
    db.prepare<[string, string, string]>(
      `
        UPDATE platform_outbound_intents
        SET disposition = 'sending', attempt_count = attempt_count + 1,
            last_attempt_at = ?, next_attempt_at = NULL, updated_at = ?
        WHERE intent_ref = ?
      `,
    ).run(timestamp, timestamp, row.intent_ref);
    const intent = db
      .prepare<
        [string],
        HostPlatformOutboundIntentRecord
      >("SELECT * FROM platform_outbound_intents WHERE intent_ref = ?")
      .get(row.intent_ref) as HostPlatformOutboundIntentRecord;
    return { intent, content };
  })();
}

export function markPlatformOutboundHandedOff(
  db: SqliteDatabase,
  input: { intentRef: string; deliveryRef: string; now?: () => Date },
): void {
  const timestamp = (input.now ?? (() => new Date()))().toISOString();
  db.prepare<[string, string, string, string]>(
    `
      UPDATE platform_outbound_intents
      SET disposition = 'handed_off', delivery_ref = ?, error_code = NULL,
          handed_off_at = ?, updated_at = ?
      WHERE intent_ref = ?
    `,
  ).run(input.deliveryRef, timestamp, timestamp, input.intentRef);
}

export function markPlatformOutboundRetry(
  db: SqliteDatabase,
  input: { intentRef: string; errorCode: string; nextAttemptAt: string; now?: () => Date },
): void {
  const timestamp = (input.now ?? (() => new Date()))().toISOString();
  db.prepare<[string, string, string, string]>(
    `
      UPDATE platform_outbound_intents
      SET disposition = 'retry_wait', error_code = ?, next_attempt_at = ?, updated_at = ?
      WHERE intent_ref = ?
    `,
  ).run(input.errorCode, input.nextAttemptAt, timestamp, input.intentRef);
}

export function markPlatformOutboundTerminal(
  db: SqliteDatabase,
  input: { intentRef: string; errorCode: string; now?: () => Date },
): void {
  const timestamp = (input.now ?? (() => new Date()))().toISOString();
  db.prepare<[string, string, string]>(
    `
      UPDATE platform_outbound_intents
      SET disposition = 'terminal', error_code = ?, next_attempt_at = NULL, updated_at = ?
      WHERE intent_ref = ?
    `,
  ).run(input.errorCode, timestamp, input.intentRef);
}

export function readPlatformOutboundIntent(
  db: SqliteDatabase,
  intentRef: string,
): HostPlatformOutboundIntentRecord | null {
  return (
    db
      .prepare<
        [string],
        HostPlatformOutboundIntentRecord
      >("SELECT * FROM platform_outbound_intents WHERE intent_ref = ?")
      .get(intentRef) ?? null
  );
}
