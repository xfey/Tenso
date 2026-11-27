import {
  createMessageId,
  type MessageId,
  type RunResultId,
  type TaskId,
  type WorkflowInvocationRef,
} from "@tutti/shared/ids";
import type {
  ClarificationRequestPayload,
  MessageProjection,
  MessageWindow,
} from "@tutti/shared/schemas/api";

import { withHostStoreTransaction, type SqliteDatabase } from "../store/index.js";

import type {
  CreateMainChatAgentMessageInput,
  CreateMainChatMessageInput,
  CreateMainChatSystemMessageInput,
  MessageAuthorInput,
  ReadMessageWindowOptions,
} from "./types.js";
import type { ClarificationRoundRow, MessageRow } from "./storage-types.js";
import {
  clampLimit,
  decodeCursor,
  messageCursor,
  nowIso,
  parseJson,
  stringifyJson,
} from "./serialization.js";
import { recordReadNotificationEvent } from "./read-state.js";

function escapeMarkdownText(value: string): string {
  return value.replace(/[!-/:-@[-`{-~]/gu, "\\$&");
}

function initialProjectWelcomeMessage(projectName: string): string {
  const normalizedProjectName = projectName.trim().replace(/\s+/gu, " ") || "this project";
  return [
    `Welcome to ${escapeMarkdownText(normalizedProjectName)} 👋`,
    "This is where your team can shape ideas, align on goals, and bring the project to life. Tenso will keep the Scratchpad updated as the conversation develops.",
    "When you’re ready, click Run to begin implementation. You can also mention `@tenso` whenever you need help.",
  ].join("\n\n");
}

function readClarificationCardForMessage(
  db: SqliteDatabase,
  messageId: MessageId,
): MessageProjection["clarification_card"] | undefined {
  const row = db
    .prepare<[MessageId], ClarificationRoundRow & { thread_current_round_id: string | null }>(
      `
        SELECT
          clarification_rounds.*,
          clarification_threads.current_round_id AS thread_current_round_id
        FROM clarification_rounds
        JOIN clarification_threads
          ON clarification_threads.id = clarification_rounds.clarification_thread_id
        WHERE clarification_rounds.card_message_id = ?
      `,
    )
    .get(messageId);
  if (row === undefined) {
    return undefined;
  }

  const requestPayload = parseJson<ClarificationRequestPayload>(row.request_payload_json, {
    summary: "",
    request: "",
  });
  const card: NonNullable<MessageProjection["clarification_card"]> = {
    thread_id: row.clarification_thread_id,
    round_id: row.id,
    summary: requestPayload.summary,
    status: row.status,
    is_current_round: row.thread_current_round_id === row.id,
  };
  if (requestPayload.title !== undefined) {
    card.title = requestPayload.title;
  }

  return card;
}

export function mapMessageRow(row: MessageRow, db?: SqliteDatabase): MessageProjection {
  const author: MessageProjection["author"] = {
    kind: row.author_kind,
  };
  if (row.author_ref !== null) {
    author.ref = row.author_ref;
  }
  if (row.author_display_name !== null) {
    author.display_name = row.author_display_name;
  }
  if (row.author_avatar_json !== null) {
    const avatar = parseJson<MessageProjection["author"]["avatar"]>(
      row.author_avatar_json,
      undefined,
    );
    if (avatar !== undefined) {
      author.avatar = avatar;
    }
  }

  const message: MessageProjection = {
    id: row.id,
    scope:
      row.scope_kind === "main_chat"
        ? { kind: "main_chat" }
        : {
            kind: "clarification_round",
            clarification_round_ref: row.clarification_round_id ?? "",
          },
    author,
    message_kind: row.message_kind,
    body: row.body,
    created_at: row.created_at,
  };
  if (row.refs_json !== null) {
    message.refs = parseJson(row.refs_json, {});
  }
  const taskResult = message.refs?.task_result;
  if (db !== undefined && taskResult?.latest_run_result_id !== undefined) {
    const runResult = db
      .prepare<
        [string],
        { result_json: string }
      >("SELECT result_json FROM run_results WHERE id = ?")
      .get(taskResult.latest_run_result_id);
    if (runResult !== undefined) {
      const result = parseJson<Record<string, unknown>>(runResult.result_json, {});
      if (result.retry_action === "retryable" || result.retry_action === "retried") {
        taskResult.retry_action = result.retry_action;
      } else {
        delete taskResult.retry_action;
      }
    }
  }
  if (db !== undefined && row.message_kind === "clarification_card") {
    const clarificationCard = readClarificationCardForMessage(db, row.id);
    if (clarificationCard !== undefined) {
      message.clarification_card = clarificationCard;
    }
  }

  return message;
}

export function createMainChatMessage(
  db: SqliteDatabase,
  input: CreateMainChatMessageInput,
): MessageProjection {
  const now = (input.now ?? (() => new Date()))().toISOString();
  const id = createMessageId();
  db.prepare<
    [
      MessageId,
      MessageAuthorInput["kind"],
      string | null,
      string | null,
      string | null,
      string,
      string | null,
      string,
    ],
    never
  >(
    `
      INSERT INTO messages (
        id,
        scope_kind,
        author_kind,
        author_ref,
        author_display_name,
        author_avatar_json,
        message_kind,
        body,
        refs_json,
        created_at
      )
      VALUES (?, 'main_chat', ?, ?, ?, ?, 'user_text', ?, ?, ?)
    `,
  ).run(
    id,
    input.author.kind,
    input.author.ref ?? null,
    input.author.display_name ?? null,
    input.author.avatar === undefined ? null : stringifyJson(input.author.avatar),
    input.body,
    input.refs === undefined ? null : stringifyJson(input.refs),
    now,
  );
  recordReadNotificationEvent(db, {
    scope: "chat",
    source_kind: "message",
    source_ref: id,
    actor: {
      kind: input.author.kind,
      ...(input.author.ref === undefined ? {} : { ref: input.author.ref }),
    },
    occurred_at: now,
  });

  const message: MessageProjection = {
    id,
    scope: { kind: "main_chat" },
    author: input.author,
    message_kind: "user_text",
    body: input.body,
    created_at: now,
  };
  if (input.refs !== undefined) {
    message.refs = input.refs;
  }

  return message;
}

export function createMainChatSystemMessage(
  db: SqliteDatabase,
  input: CreateMainChatSystemMessageInput,
): MessageProjection {
  const createdAt = nowIso(input.now);
  const id = createMessageId();
  db.prepare<[MessageId, string, string | null, string], never>(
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
      VALUES (?, 'main_chat', 'system', 'system_notice', ?, ?, ?)
    `,
  ).run(id, input.body, input.refs === undefined ? null : stringifyJson(input.refs), createdAt);
  recordReadNotificationEvent(db, {
    scope: "chat",
    source_kind: "message",
    source_ref: id,
    actor: { kind: "system" },
    occurred_at: createdAt,
  });

  const message: MessageProjection = {
    id,
    scope: { kind: "main_chat" },
    author: { kind: "system" },
    message_kind: "system_notice",
    body: input.body,
    created_at: createdAt,
  };
  if (input.refs !== undefined) {
    message.refs = input.refs;
  }

  return message;
}

function insertMainChatAgentMessage(
  db: SqliteDatabase,
  input: CreateMainChatAgentMessageInput,
  options: { recordReadState: boolean },
): MessageProjection {
  const createdAt = nowIso(input.now);
  const id = createMessageId();
  db.prepare<[MessageId, string, string | null, string], never>(
    `
      INSERT INTO messages (
        id,
        scope_kind,
        author_kind,
        author_ref,
        author_display_name,
        message_kind,
        body,
        refs_json,
        created_at
      )
      VALUES (?, 'main_chat', 'agent', 'tutti', 'Tenso', 'agent_text', ?, ?, ?)
    `,
  ).run(id, input.body, input.refs === undefined ? null : stringifyJson(input.refs), createdAt);
  if (options.recordReadState) {
    recordReadNotificationEvent(db, {
      scope: "chat",
      source_kind: "message",
      source_ref: id,
      actor: { kind: "agent", ref: "tutti" },
      occurred_at: createdAt,
    });
  }

  const message: MessageProjection = {
    id,
    scope: { kind: "main_chat" },
    author: { kind: "agent", ref: "tutti", display_name: "Tenso" },
    message_kind: "agent_text",
    body: input.body,
    created_at: createdAt,
  };
  if (input.refs !== undefined) {
    message.refs = input.refs;
  }

  return message;
}

export function createMainChatAgentMessage(
  db: SqliteDatabase,
  input: CreateMainChatAgentMessageInput,
): MessageProjection {
  return insertMainChatAgentMessage(db, input, { recordReadState: true });
}

/**
 * Seeds onboarding copy only while a project chat is still empty. The direct
 * repository write is intentional: this is not user discussion, so it must not
 * trigger the chat assistant, read-state notifications, or Scratchpad work.
 */
export function ensureInitialProjectWelcomeMessage(
  db: SqliteDatabase,
  input: { projectName: string; now?: () => Date },
): MessageProjection | null {
  return withHostStoreTransaction(db, (tx) => {
    const existing = tx.prepare<[], { found: 1 }>("SELECT 1 AS found FROM messages LIMIT 1").get();
    if (existing !== undefined) {
      return null;
    }

    return insertMainChatAgentMessage(
      tx,
      {
        body: initialProjectWelcomeMessage(input.projectName),
        refs: { scratchpad_source: "exclude" },
        ...(input.now === undefined ? {} : { now: input.now }),
      },
      { recordReadState: false },
    );
  });
}

export function readMessageProjectionById(
  db: SqliteDatabase,
  messageId: MessageId,
): MessageProjection | null {
  const row = db
    .prepare<[MessageId], MessageRow>(
      `
        SELECT *
        FROM messages
        WHERE id = ?
      `,
    )
    .get(messageId);

  return row === undefined ? null : mapMessageRow(row, db);
}

export function hasMainChatWorklistFeedbackMessage(
  db: SqliteDatabase,
  feedbackKey: string,
): boolean {
  const row = db
    .prepare<[string], { exists_flag: 1 }>(
      `
        SELECT 1 AS exists_flag
        FROM messages
        WHERE scope_kind = 'main_chat'
          AND json_extract(refs_json, '$.worklist_feedback.feedback_key') = ?
        LIMIT 1
      `,
    )
    .get(feedbackKey);

  return row !== undefined;
}

export function hasMainChatTaskResultMessage(db: SqliteDatabase, resultKey: string): boolean {
  const row = db
    .prepare<[string], { exists_flag: 1 }>(
      `
        SELECT 1 AS exists_flag
        FROM messages
        WHERE scope_kind = 'main_chat'
          AND json_extract(refs_json, '$.task_result.result_key') = ?
        LIMIT 1
      `,
    )
    .get(resultKey);

  return row !== undefined;
}

export function hasMainChatWorklistCompileMessage(
  db: SqliteDatabase,
  workflowRef: WorkflowInvocationRef,
): boolean {
  const row = db
    .prepare<[WorkflowInvocationRef], { exists_flag: 1 }>(
      `
        SELECT 1 AS exists_flag
        FROM messages
        WHERE scope_kind = 'main_chat'
          AND json_extract(refs_json, '$.worklist_compile.workflow_ref') = ?
        LIMIT 1
      `,
    )
    .get(workflowRef);

  return row !== undefined;
}

export function hasMainChatArtifactPreviewMessage(
  db: SqliteDatabase,
  runResultId: RunResultId,
): boolean {
  const row = db
    .prepare<[RunResultId], { exists_flag: 1 }>(
      `
        SELECT 1 AS exists_flag
        FROM messages
        WHERE scope_kind = 'main_chat'
          AND json_extract(refs_json, '$.artifact_preview.run_result_id') = ?
        LIMIT 1
      `,
    )
    .get(runResultId);

  return row !== undefined;
}

type WorklistFeedbackRefs = {
  worklist_feedback?: {
    status?: unknown;
    reason?: unknown;
    items?: unknown;
  };
};

export function readCompletedWorklistFeedbackTaskIds(db: SqliteDatabase): Set<TaskId> {
  const rows = db
    .prepare<[], { refs_json: string }>(
      `
        SELECT refs_json
        FROM messages
        WHERE scope_kind = 'main_chat'
          AND refs_json IS NOT NULL
          AND json_extract(refs_json, '$.worklist_feedback.status') = 'completed'
      `,
    )
    .all();
  const taskIds = new Set<TaskId>();

  for (const row of rows) {
    const refs = parseJson<WorklistFeedbackRefs>(row.refs_json, {});
    const feedback = refs.worklist_feedback;
    if (
      feedback?.status !== "completed" ||
      feedback.reason !== "all_tasks_done" ||
      !Array.isArray(feedback.items)
    ) {
      continue;
    }

    for (const item of feedback.items) {
      if (
        typeof item === "object" &&
        item !== null &&
        !Array.isArray(item) &&
        (item as { status?: unknown }).status === "done" &&
        typeof (item as { task_id?: unknown }).task_id === "string"
      ) {
        taskIds.add((item as { task_id: string }).task_id as TaskId);
      }
    }
  }

  return taskIds;
}

export function readMainChatMessageWindow(
  db: SqliteDatabase,
  options: ReadMessageWindowOptions = {},
): MessageWindow {
  const limit = clampLimit(options.limit);
  const before = decodeCursor(options.before);
  const after = decodeCursor(options.after);
  if (before !== null && after !== null) {
    throw new Error("before and after cursors cannot be used together");
  }
  if (options.around !== undefined && (before !== null || after !== null)) {
    throw new Error("around cannot be used with before or after cursors");
  }

  let rows: MessageRow[];
  let hasOlder = false;
  let hasNewer = false;

  if (options.around !== undefined) {
    const target = db
      .prepare<[MessageId], MessageRow>(
        `
          SELECT *
          FROM messages
          WHERE scope_kind = 'main_chat'
            AND id = ?
        `,
      )
      .get(options.around as MessageId);
    if (target === undefined) {
      rows = [];
    } else {
      const beforeLimit = Math.floor((limit - 1) / 2);
      const afterLimit = Math.max(0, limit - beforeLimit - 1);
      const olderRows = db
        .prepare<[string, string, MessageId, number], MessageRow>(
          `
            SELECT *
            FROM messages
            WHERE scope_kind = 'main_chat'
              AND (
                created_at < ?
                OR (created_at = ? AND id < ?)
              )
            ORDER BY created_at DESC, id DESC
            LIMIT ?
          `,
        )
        .all(target.created_at, target.created_at, target.id, beforeLimit + 1);
      const newerRows = db
        .prepare<[string, string, MessageId, number], MessageRow>(
          `
            SELECT *
            FROM messages
            WHERE scope_kind = 'main_chat'
              AND (
                created_at > ?
                OR (created_at = ? AND id > ?)
              )
            ORDER BY created_at ASC, id ASC
            LIMIT ?
          `,
        )
        .all(target.created_at, target.created_at, target.id, afterLimit + 1);
      hasOlder = olderRows.length > beforeLimit;
      hasNewer = newerRows.length > afterLimit;
      rows = [
        ...olderRows.slice(0, beforeLimit).reverse(),
        target,
        ...newerRows.slice(0, afterLimit),
      ];
    }
  } else if (before !== null) {
    rows = db
      .prepare<[string, string, string, number], MessageRow>(
        `
          SELECT *
          FROM messages
          WHERE scope_kind = 'main_chat'
            AND (created_at < ? OR (created_at = ? AND id < ?))
          ORDER BY created_at DESC, id DESC
          LIMIT ?
        `,
      )
      .all(before.created_at, before.created_at, before.id, limit + 1);
    hasOlder = rows.length > limit;
    hasNewer = true;
    rows = rows.slice(0, limit).reverse();
  } else if (after !== null) {
    rows = db
      .prepare<[string, string, string, number], MessageRow>(
        `
          SELECT *
          FROM messages
          WHERE scope_kind = 'main_chat'
            AND (created_at > ? OR (created_at = ? AND id > ?))
          ORDER BY created_at ASC, id ASC
          LIMIT ?
        `,
      )
      .all(after.created_at, after.created_at, after.id, limit + 1);
    hasNewer = rows.length > limit;
    hasOlder = true;
    rows = rows.slice(0, limit);
  } else if (options.anchor === "start") {
    rows = db
      .prepare<[number], MessageRow>(
        `
          SELECT *
          FROM messages
          WHERE scope_kind = 'main_chat'
          ORDER BY created_at ASC, id ASC
          LIMIT ?
        `,
      )
      .all(limit + 1);
    hasNewer = rows.length > limit;
    rows = rows.slice(0, limit);
  } else {
    rows = db
      .prepare<[number], MessageRow>(
        `
          SELECT *
          FROM messages
          WHERE scope_kind = 'main_chat'
          ORDER BY created_at DESC, id DESC
          LIMIT ?
        `,
      )
      .all(limit + 1);
    hasOlder = rows.length > limit;
    rows = rows.slice(0, limit).reverse();
  }

  const items = rows.map((row) => mapMessageRow(row, db));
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

export function readMainChatMessagesForScratchpadCycle(
  db: SqliteDatabase,
  after?: { created_at: string; message_id: MessageId },
): MessageProjection[] {
  const rows =
    after === undefined
      ? db
          .prepare<[], MessageRow>(
            `
              SELECT *
              FROM messages
              WHERE scope_kind = 'main_chat'
              ORDER BY created_at ASC, id ASC
            `,
          )
          .all()
      : db
          .prepare<[string, string, MessageId], MessageRow>(
            `
              SELECT *
              FROM messages
              WHERE scope_kind = 'main_chat'
                AND (
                  created_at > ?
                  OR (created_at = ? AND id > ?)
                )
              ORDER BY created_at ASC, id ASC
            `,
          )
          .all(after.created_at, after.created_at, after.message_id);

  return rows.map((row) => mapMessageRow(row, db));
}

export function readMainChatMessagesBeforeCursor(
  db: SqliteDatabase,
  options: { before_created_at: string; before_id: MessageId; limit: number },
): MessageProjection[] {
  const limit = clampLimit(options.limit);
  const rows = db
    .prepare<[string, string, MessageId, number], MessageRow>(
      `
        SELECT *
        FROM messages
        WHERE scope_kind = 'main_chat'
          AND (
            created_at < ?
            OR (created_at = ? AND id < ?)
          )
        ORDER BY created_at DESC, id DESC
        LIMIT ?
      `,
    )
    .all(options.before_created_at, options.before_created_at, options.before_id, limit);

  return rows.reverse().map((row) => mapMessageRow(row, db));
}
