import {
  createClarificationRoundRef,
  createClarificationThreadRef,
  createMessageId,
  type ActivityRef,
  type ClarificationRoundRef,
  type ClarificationThreadRef,
  type MessageId,
  type TaskId,
  type WorkflowInvocationRef,
} from "@tutti/shared/ids";
import type {
  ClarificationRequestPayload,
  ClarificationSuccessorRef,
} from "@tutti/shared/schemas/api";

import type { SqliteDatabase } from "../store/index.js";

import type {
  OpenNextTaskBoundClarificationRoundInput,
  OpenNextTaskBoundClarificationRoundResult,
  OpenNextTaskCompileClarificationRoundInput,
  OpenNextTaskCompileClarificationRoundResult,
  OpenTaskCompileClarificationRoundInput,
  OpenTaskCompileClarificationRoundResult,
} from "./types.js";
import type { MessageRow, TaskRow } from "./storage-types.js";
import { nowIso, stringifyJson } from "./serialization.js";
import { insertClarificationRoundOpeningRecords } from "./clarification-round-writes.js";
import {
  mapClarificationRoundRow,
  mapClarificationThreadRow,
  readClarificationRoundRow,
  readClarificationThreadRow,
} from "./clarification-records.js";
import { mapMessageRow } from "./messages.js";
import { readTaskProjection } from "./worklist.js";

export function insertTaskBoundClarificationRound(
  db: SqliteDatabase,
  input: {
    task_id: TaskId;
    activity_ref: ActivityRef;
    request_payload: ClarificationRequestPayload;
    opened_at: string;
  },
): {
  threadId: ClarificationThreadRef;
  roundId: ClarificationRoundRef;
  cardMessageId: MessageId;
  openingMessageId: MessageId;
} {
  const threadId = createClarificationThreadRef();
  const roundId = createClarificationRoundRef();
  const cardMessageId = createMessageId();
  const openingMessageId = createMessageId();
  const refs = {
    task_id: input.task_id,
    activity_ref: input.activity_ref,
    clarification_thread_ref: threadId,
    clarification_round_ref: roundId,
  };

  db.prepare<[ClarificationThreadRef, TaskId, ActivityRef, string, string], never>(
    `
      INSERT INTO clarification_threads (
        id,
        owner_kind,
        owner_workflow_ref,
        owner_task_id,
        status,
        current_round_id,
        created_from_activity_ref,
        created_at,
        updated_at
      )
      VALUES (?, 'task', NULL, ?, 'active', NULL, ?, ?, ?)
    `,
  ).run(threadId, input.task_id, input.activity_ref, input.opened_at, input.opened_at);

  insertClarificationRoundOpeningRecords(db, {
    threadId,
    roundId,
    roundIndex: 1,
    cardMessageId,
    openingMessageId,
    requestPayload: input.request_payload,
    refs,
    openedAt: input.opened_at,
  });

  db.prepare<[ClarificationRoundRef, string, ClarificationThreadRef], never>(
    `
      UPDATE clarification_threads
      SET current_round_id = ?, updated_at = ?
      WHERE id = ?
    `,
  ).run(roundId, input.opened_at, threadId);

  return {
    threadId,
    roundId,
    cardMessageId,
    openingMessageId,
  };
}

export function openTaskCompileClarificationRound(
  db: SqliteDatabase,
  input: OpenTaskCompileClarificationRoundInput,
): OpenTaskCompileClarificationRoundResult {
  const openedAt = nowIso(input.now);
  const threadId = createClarificationThreadRef();
  const roundId = createClarificationRoundRef();
  const cardMessageId = createMessageId();
  const openingMessageId = createMessageId();
  const refs = {
    workflow_ref: input.workflow_ref,
    ...(input.activity_ref === undefined ? {} : { activity_ref: input.activity_ref }),
    clarification_thread_ref: threadId,
    clarification_round_ref: roundId,
  };

  db.transaction(() => {
    db.prepare<
      [ClarificationThreadRef, WorkflowInvocationRef, ActivityRef | null, string, string],
      never
    >(
      `
        INSERT INTO clarification_threads (
          id,
          owner_kind,
          owner_workflow_ref,
          owner_task_id,
          status,
          current_round_id,
          created_from_activity_ref,
          created_at,
          updated_at
        )
        VALUES (?, 'task_compile', ?, NULL, 'active', NULL, ?, ?, ?)
      `,
    ).run(threadId, input.workflow_ref, input.activity_ref ?? null, openedAt, openedAt);

    insertClarificationRoundOpeningRecords(db, {
      threadId,
      roundId,
      roundIndex: 1,
      cardMessageId,
      openingMessageId,
      requestPayload: input.request_payload,
      refs,
      openedAt,
    });

    db.prepare<[ClarificationRoundRef, string, ClarificationThreadRef], never>(
      `
        UPDATE clarification_threads
        SET current_round_id = ?, updated_at = ?
        WHERE id = ?
      `,
    ).run(roundId, openedAt, threadId);
  })();

  const thread = readClarificationThreadRow(db, threadId);
  const round = readClarificationRoundRow(db, roundId);
  const messages = db
    .prepare<[MessageId, MessageId], MessageRow>(
      `
        SELECT *
        FROM messages
        WHERE id IN (?, ?)
        ORDER BY created_at ASC, id ASC
      `,
    )
    .all(cardMessageId, openingMessageId);
  const cardMessage = messages.find((message) => message.id === cardMessageId);
  const openingMessage = messages.find((message) => message.id === openingMessageId);
  if (
    thread === null ||
    round === null ||
    cardMessage === undefined ||
    openingMessage === undefined
  ) {
    throw new Error("Failed to read created clarification round");
  }

  return {
    thread: mapClarificationThreadRow(thread),
    round: mapClarificationRoundRow(round, db),
    card_message: mapMessageRow(cardMessage, db),
    opening_message: mapMessageRow(openingMessage),
  };
}

export function openNextTaskCompileClarificationRound(
  db: SqliteDatabase,
  input: OpenNextTaskCompileClarificationRoundInput,
): OpenNextTaskCompileClarificationRoundResult {
  const openedAt = nowIso(input.now);
  const roundId = createClarificationRoundRef();
  const cardMessageId = createMessageId();
  const openingMessageId = createMessageId();
  let threadId: ClarificationThreadRef | null = null;

  db.transaction(() => {
    const previousRound = readClarificationRoundRow(db, input.continue_from_round_id);
    if (previousRound === null) {
      throw new Error("Cannot continue missing clarification round");
    }
    if (previousRound.status !== "sealed") {
      throw new Error("Cannot continue an unsealed clarification round");
    }
    if (previousRound.successor_status !== "not_materialized") {
      throw new Error("Clarification round successor is already materialized");
    }

    const thread = readClarificationThreadRow(db, previousRound.clarification_thread_id);
    if (thread === null) {
      throw new Error("Cannot continue clarification round without a thread");
    }
    if (thread.status !== "active") {
      throw new Error("Cannot continue a closed clarification thread");
    }
    if (thread.owner_kind !== "task_compile" || thread.owner_workflow_ref !== input.workflow_ref) {
      throw new Error("Cannot continue clarification round for a different workflow");
    }
    if (thread.current_round_id !== input.continue_from_round_id) {
      throw new Error("Cannot continue a non-current clarification round");
    }

    threadId = thread.id;
    const nextRoundIndex =
      db
        .prepare<[ClarificationThreadRef], { next_round_index: number }>(
          `
            SELECT COALESCE(MAX(round_index), 0) + 1 AS next_round_index
            FROM clarification_rounds
            WHERE clarification_thread_id = ?
          `,
        )
        .get(thread.id)?.next_round_index ?? previousRound.round_index + 1;
    const refs = {
      workflow_ref: input.workflow_ref,
      ...(input.activity_ref === undefined ? {} : { activity_ref: input.activity_ref }),
      clarification_thread_ref: thread.id,
      clarification_round_ref: roundId,
    };

    insertClarificationRoundOpeningRecords(db, {
      threadId: thread.id,
      roundId,
      roundIndex: nextRoundIndex,
      cardMessageId,
      openingMessageId,
      requestPayload: input.request_payload,
      refs,
      openedAt,
    });

    db.prepare<[string, string, ClarificationRoundRef], never>(
      `
        UPDATE clarification_rounds
        SET
          successor_status = 'materialized',
          successor_ref_json = ?,
          updated_at = ?
        WHERE id = ?
      `,
    ).run(
      stringifyJson({
        kind: "next_round",
        clarification_round_ref: roundId,
      } satisfies ClarificationSuccessorRef),
      openedAt,
      input.continue_from_round_id,
    );

    db.prepare<[ClarificationRoundRef], never>(
      `
        DELETE FROM clarification_submit_replay_hints
        WHERE clarification_round_id = ?
      `,
    ).run(input.continue_from_round_id);

    db.prepare<[ClarificationRoundRef, string, ClarificationThreadRef], never>(
      `
        UPDATE clarification_threads
        SET current_round_id = ?, updated_at = ?
        WHERE id = ?
      `,
    ).run(roundId, openedAt, thread.id);
  })();

  if (threadId === null) {
    throw new Error("Failed to open next clarification round");
  }

  const thread = readClarificationThreadRow(db, threadId);
  const previousRound = readClarificationRoundRow(db, input.continue_from_round_id);
  const round = readClarificationRoundRow(db, roundId);
  const messages = db
    .prepare<[MessageId, MessageId], MessageRow>(
      `
        SELECT *
        FROM messages
        WHERE id IN (?, ?)
        ORDER BY created_at ASC, id ASC
      `,
    )
    .all(cardMessageId, openingMessageId);
  const cardMessage = messages.find((message) => message.id === cardMessageId);
  const openingMessage = messages.find((message) => message.id === openingMessageId);
  if (
    thread === null ||
    previousRound === null ||
    round === null ||
    cardMessage === undefined ||
    openingMessage === undefined
  ) {
    throw new Error("Failed to read created clarification round");
  }

  return {
    thread: mapClarificationThreadRow(thread),
    previous_round: mapClarificationRoundRow(previousRound, db),
    round: mapClarificationRoundRow(round, db),
    card_message: mapMessageRow(cardMessage, db),
    opening_message: mapMessageRow(openingMessage),
  };
}

export function openNextTaskBoundClarificationRound(
  db: SqliteDatabase,
  input: OpenNextTaskBoundClarificationRoundInput,
): OpenNextTaskBoundClarificationRoundResult {
  const openedAt = nowIso(input.now);
  const roundId = createClarificationRoundRef();
  const cardMessageId = createMessageId();
  const openingMessageId = createMessageId();
  let threadId: ClarificationThreadRef | null = null;
  let taskId: TaskId | null = null;

  db.transaction(() => {
    const previousRound = readClarificationRoundRow(db, input.continue_from_round_id);
    if (previousRound === null) {
      throw new Error("Cannot continue missing task-bound clarification round");
    }
    if (previousRound.status !== "sealed") {
      throw new Error("Cannot continue an unsealed task-bound clarification round");
    }
    if (previousRound.successor_status !== "not_materialized") {
      throw new Error("Task-bound clarification round successor is already materialized");
    }

    const thread = readClarificationThreadRow(db, previousRound.clarification_thread_id);
    if (thread === null) {
      throw new Error("Cannot continue task-bound clarification without a thread");
    }
    if (thread.status !== "active") {
      throw new Error("Cannot continue a closed task-bound clarification thread");
    }
    if (thread.owner_kind !== "task" || thread.owner_task_id === null) {
      throw new Error("Cannot continue a non-task clarification thread as task-bound");
    }
    if (thread.current_round_id !== input.continue_from_round_id) {
      throw new Error("Cannot continue a non-current task-bound clarification round");
    }

    const taskRow = db
      .prepare<[TaskId], TaskRow>("SELECT * FROM tasks WHERE id = ?")
      .get(thread.owner_task_id as TaskId);
    if (taskRow === undefined) {
      throw new Error("Cannot continue task-bound clarification for a missing task");
    }
    if (taskRow.status !== "pending" || taskRow.active_clarification_thread_id !== thread.id) {
      throw new Error("Task-bound next round requires a pending task with this active thread");
    }

    threadId = thread.id;
    taskId = thread.owner_task_id as TaskId;
    const nextRoundIndex =
      db
        .prepare<[ClarificationThreadRef], { next_round_index: number }>(
          `
            SELECT COALESCE(MAX(round_index), 0) + 1 AS next_round_index
            FROM clarification_rounds
            WHERE clarification_thread_id = ?
          `,
        )
        .get(thread.id)?.next_round_index ?? previousRound.round_index + 1;
    const refs = {
      task_id: taskId,
      clarification_thread_ref: thread.id,
      clarification_round_ref: roundId,
    };

    insertClarificationRoundOpeningRecords(db, {
      threadId: thread.id,
      roundId,
      roundIndex: nextRoundIndex,
      cardMessageId,
      openingMessageId,
      requestPayload: input.request_payload,
      refs,
      openedAt,
    });

    db.prepare<[string, string, ClarificationRoundRef], never>(
      `
        UPDATE clarification_rounds
        SET
          successor_status = 'materialized',
          successor_ref_json = ?,
          updated_at = ?
        WHERE id = ?
      `,
    ).run(
      stringifyJson({
        kind: "next_round",
        clarification_round_ref: roundId,
      } satisfies ClarificationSuccessorRef),
      openedAt,
      input.continue_from_round_id,
    );

    db.prepare<[ClarificationRoundRef], never>(
      `
        DELETE FROM clarification_submit_replay_hints
        WHERE clarification_round_id = ?
      `,
    ).run(input.continue_from_round_id);

    db.prepare<[ClarificationRoundRef, string, ClarificationThreadRef], never>(
      `
        UPDATE clarification_threads
        SET current_round_id = ?, updated_at = ?
        WHERE id = ?
      `,
    ).run(roundId, openedAt, thread.id);
  })();

  if (threadId === null || taskId === null) {
    throw new Error("Failed to open next task-bound clarification round");
  }

  const thread = readClarificationThreadRow(db, threadId);
  const previousRound = readClarificationRoundRow(db, input.continue_from_round_id);
  const round = readClarificationRoundRow(db, roundId);
  const task = readTaskProjection(db, taskId);
  const messages = db
    .prepare<[MessageId, MessageId], MessageRow>(
      `
        SELECT *
        FROM messages
        WHERE id IN (?, ?)
        ORDER BY created_at ASC, id ASC
      `,
    )
    .all(cardMessageId, openingMessageId);
  const cardMessage = messages.find((message) => message.id === cardMessageId);
  const openingMessage = messages.find((message) => message.id === openingMessageId);
  if (
    thread === null ||
    previousRound === null ||
    round === null ||
    task === null ||
    cardMessage === undefined ||
    openingMessage === undefined
  ) {
    throw new Error("Failed to read created task-bound clarification round");
  }

  return {
    thread: mapClarificationThreadRow(thread),
    previous_round: mapClarificationRoundRow(previousRound, db),
    round: mapClarificationRoundRow(round, db),
    task,
    card_message: mapMessageRow(cardMessage, db),
    opening_message: mapMessageRow(openingMessage),
  };
}
