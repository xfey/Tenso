import type {
  ActivityRef,
  ClarificationRoundRef,
  ClarificationThreadRef,
  MessageId,
  TaskId,
} from "@tutti/shared/ids";
import type {
  ClarificationRoundProjection,
  ClarificationSuccessorRef,
  TaskDetailResultProjection,
} from "@tutti/shared/schemas/api";

import { withHostStoreTransaction, type SqliteDatabase } from "../store/index.js";

import type {
  CloseTaskBoundClarificationRetaskingRequiredInput,
  CloseTaskBoundClarificationRetaskingRequiredResult,
  MaterializeClarificationSuccessorInput,
  MaterializeTaskBoundRunSuccessorInput,
  MaterializeTaskBoundRunSuccessorResult,
  SubmitClarificationRoundInput,
} from "./types.js";
import type { TaskRow } from "./storage-types.js";
import { nowIso, stringifyJson } from "./serialization.js";
import {
  mapClarificationRoundRow,
  mapClarificationThreadRow,
  readClarificationRoundProjection,
  readClarificationRoundRow,
  readClarificationThreadRow,
} from "./clarification-records.js";
import { createMainChatSystemMessage } from "./messages.js";
import { readTaskDetailProjection } from "./task-details.js";
import { readTaskProjection } from "./worklist.js";
import { recordReadNotificationEvent } from "./read-state.js";

export function submitClarificationRound(
  db: SqliteDatabase,
  input: SubmitClarificationRoundInput,
): ClarificationRoundProjection | null {
  const submittedAt = nowIso(input.now);
  let round: ClarificationRoundProjection | null = null;

  db.transaction(() => {
    const row = readClarificationRoundRow(db, input.round_id);
    if (row === null) {
      round = null;
      return;
    }
    if (row.status === "sealed") {
      round = mapClarificationRoundRow(row, db);
      return;
    }

    const messageRows = db
      .prepare<[ClarificationRoundRef], { id: MessageId }>(
        `
          SELECT id
          FROM messages
          WHERE scope_kind = 'clarification_round'
            AND clarification_round_id = ?
          ORDER BY created_at ASC, id ASC
        `,
      )
      .all(input.round_id);
    const submittedMessageRefs = messageRows.map((message) => message.id);
    db.prepare<[string, string, string, ClarificationRoundRef], never>(
      `
        UPDATE clarification_rounds
        SET
          status = 'sealed',
          submitted_at = ?,
          submitted_message_refs_json = ?,
          updated_at = ?
        WHERE id = ?
      `,
    ).run(submittedAt, stringifyJson(submittedMessageRefs), submittedAt, input.round_id);
    db.prepare<
      [ClarificationRoundRef, ClarificationThreadRef, string | null, string, string],
      never
    >(
      `
        INSERT INTO clarification_submit_replay_hints (
          clarification_round_id,
          clarification_thread_id,
          accepted_command_id,
          created_at,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(clarification_round_id) DO UPDATE SET
          accepted_command_id = excluded.accepted_command_id,
          updated_at = excluded.updated_at
      `,
    ).run(
      input.round_id,
      row.clarification_thread_id,
      input.accepted_command_id ?? null,
      submittedAt,
      submittedAt,
    );
    round = readClarificationRoundProjection(db, input.round_id);
  })();

  return round;
}

export function materializeClarificationSuccessor(
  db: SqliteDatabase,
  input: MaterializeClarificationSuccessorInput,
): ClarificationRoundProjection | null {
  const updatedAt = nowIso(input.now);
  let round: ClarificationRoundProjection | null = null;

  db.transaction(() => {
    const row = readClarificationRoundRow(db, input.round_id);
    if (row === null) {
      round = null;
      return;
    }
    if (row.successor_status === "materialized") {
      round = mapClarificationRoundRow(row, db);
      return;
    }

    db.prepare<[string, string, ClarificationRoundRef], never>(
      `
        UPDATE clarification_rounds
        SET
          successor_status = 'materialized',
          successor_ref_json = ?,
          updated_at = ?
        WHERE id = ?
      `,
    ).run(stringifyJson(input.successor_ref), updatedAt, input.round_id);

    if (input.close_thread === true) {
      db.prepare<[string, string, ClarificationThreadRef], never>(
        `
          UPDATE clarification_threads
          SET
            status = 'closed',
            current_round_id = NULL,
            closed_reason = ?,
            updated_at = ?
          WHERE id = ?
        `,
      ).run(input.closed_reason ?? "resolved", updatedAt, row.clarification_thread_id);
    }

    db.prepare<[ClarificationRoundRef], never>(
      `
        DELETE FROM clarification_submit_replay_hints
        WHERE clarification_round_id = ?
      `,
    ).run(input.round_id);

    round = readClarificationRoundProjection(db, input.round_id);
  })();

  return round;
}

export function materializeTaskBoundRunSuccessor(
  db: SqliteDatabase,
  input: MaterializeTaskBoundRunSuccessorInput,
): MaterializeTaskBoundRunSuccessorResult | null {
  const updatedAt = nowIso(input.now);
  let result: MaterializeTaskBoundRunSuccessorResult | null = null;

  db.transaction(() => {
    const row = readClarificationRoundRow(db, input.round_id);
    if (row === null) {
      result = null;
      return;
    }
    const thread = readClarificationThreadRow(db, row.clarification_thread_id);
    if (thread === null) {
      throw new Error("Cannot materialize task-bound successor without a thread");
    }
    if (thread.owner_kind !== "task" || thread.owner_task_id === null) {
      throw new Error("Cannot materialize task-bound Run successor for a non-task thread");
    }
    if (row.status !== "sealed") {
      throw new Error("Cannot materialize successor for an unsealed clarification round");
    }
    if (thread.current_round_id !== input.round_id && row.successor_status !== "materialized") {
      throw new Error("Cannot materialize successor for a non-current task-bound round");
    }
    if (row.successor_status === "materialized") {
      result = {
        kind: "already_materialized",
        thread: mapClarificationThreadRow(thread),
        round: mapClarificationRoundRow(row, db),
        task: readTaskProjection(db, thread.owner_task_id as TaskId),
      };
      return;
    }

    const taskRow = db
      .prepare<[TaskId], TaskRow>("SELECT * FROM tasks WHERE id = ?")
      .get(thread.owner_task_id as TaskId);
    if (taskRow === undefined) {
      throw new Error("Cannot materialize task-bound successor for a missing task");
    }
    if (taskRow.status !== "pending" || taskRow.active_clarification_thread_id !== thread.id) {
      throw new Error("Task-bound successor requires a pending task with this active thread");
    }

    db.prepare<[ActivityRef, string, TaskId], never>(
      `
        UPDATE tasks
        SET status = 'running',
            current_activity_ref = ?,
            active_clarification_thread_id = NULL,
            updated_at = ?
        WHERE id = ?
          AND status = 'pending'
      `,
    ).run(input.activity_ref, updatedAt, thread.owner_task_id as TaskId);
    recordReadNotificationEvent(db, {
      scope: "worklist",
      source_kind: "task_follow_up",
      source_ref: thread.owner_task_id,
      occurred_at: updatedAt,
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
        kind: "run",
        activity_ref: input.activity_ref,
      } satisfies ClarificationSuccessorRef),
      updatedAt,
      input.round_id,
    );

    db.prepare<[ClarificationRoundRef], never>(
      `
        DELETE FROM clarification_submit_replay_hints
        WHERE clarification_round_id = ?
      `,
    ).run(input.round_id);

    db.prepare<[string, ClarificationThreadRef], never>(
      `
        UPDATE clarification_threads
        SET
          status = 'closed',
          current_round_id = NULL,
          closed_reason = 'resolved',
          updated_at = ?
        WHERE id = ?
      `,
    ).run(updatedAt, thread.id);

    const updatedThread = readClarificationThreadRow(db, thread.id);
    const updatedRound = readClarificationRoundRow(db, input.round_id);
    const updatedTask = readTaskProjection(db, thread.owner_task_id as TaskId);
    if (updatedThread === null || updatedRound === null || updatedTask === null) {
      throw new Error("Task-bound successor materialization did not produce readable projections");
    }

    result = {
      kind: "materialized",
      thread: mapClarificationThreadRow(updatedThread),
      round: mapClarificationRoundRow(updatedRound, db),
      task: updatedTask,
    };
  })();

  return result;
}

export function closeTaskBoundClarificationAsRetaskingRequired(
  db: SqliteDatabase,
  input: CloseTaskBoundClarificationRetaskingRequiredInput,
): CloseTaskBoundClarificationRetaskingRequiredResult | null {
  return withHostStoreTransaction(db, (tx) => {
    const updatedAt = nowIso(input.now);
    const row = readClarificationRoundRow(tx, input.round_id);
    if (row === null) {
      return null;
    }
    const thread = readClarificationThreadRow(tx, row.clarification_thread_id);
    if (thread === null) {
      throw new Error("Cannot close task-bound clarification without a thread");
    }
    if (thread.owner_kind !== "task" || thread.owner_task_id === null) {
      throw new Error("Cannot close a non-task clarification as retasking required");
    }
    if (row.status !== "sealed") {
      throw new Error("Cannot close an unsealed task-bound clarification round");
    }

    const taskId = thread.owner_task_id as TaskId;
    if (row.successor_status === "materialized") {
      return {
        kind: "already_materialized",
        thread: mapClarificationThreadRow(thread),
        round: mapClarificationRoundRow(row, db),
        task: readTaskProjection(tx, taskId),
        task_detail: readTaskDetailProjection(tx, taskId),
      };
    }
    if (thread.status !== "active" || thread.current_round_id !== input.round_id) {
      throw new Error("Cannot close a non-current task-bound clarification round");
    }

    const taskRow = tx.prepare<[TaskId], TaskRow>("SELECT * FROM tasks WHERE id = ?").get(taskId);
    if (taskRow === undefined) {
      throw new Error("Cannot close task-bound clarification for a missing task");
    }
    if (taskRow.status !== "pending" || taskRow.active_clarification_thread_id !== thread.id) {
      throw new Error("Retasking-required closure requires a pending task with this active thread");
    }

    tx.prepare<[string, string, ClarificationRoundRef], never>(
      `
        UPDATE clarification_rounds
        SET
          successor_status = 'materialized',
          successor_ref_json = ?,
          updated_at = ?
        WHERE id = ?
      `,
    ).run(
      stringifyJson({ kind: "chain_closed" } satisfies ClarificationSuccessorRef),
      updatedAt,
      input.round_id,
    );

    tx.prepare<[ClarificationRoundRef], never>(
      `
        DELETE FROM clarification_submit_replay_hints
        WHERE clarification_round_id = ?
      `,
    ).run(input.round_id);

    tx.prepare<[string, TaskId], never>(
      `
        UPDATE tasks
        SET status = 'failed',
            current_activity_ref = NULL,
            active_clarification_thread_id = NULL,
            updated_at = ?
        WHERE id = ?
          AND status = 'pending'
      `,
    ).run(updatedAt, taskId);
    recordReadNotificationEvent(tx, {
      scope: "worklist",
      source_kind: "task_follow_up",
      source_ref: taskId,
      occurred_at: updatedAt,
    });

    const currentDetail = readTaskDetailProjection(tx, taskId);
    if (currentDetail === null) {
      throw new Error("Cannot close task-bound clarification without task detail");
    }
    const detailResult: TaskDetailResultProjection = {
      ...(currentDetail.detail.result.latest_run_result_id === undefined
        ? {}
        : { latest_run_result_id: currentDetail.detail.result.latest_run_result_id }),
      ...(currentDetail.detail.result.run_lineage === undefined
        ? {}
        : { run_lineage: currentDetail.detail.result.run_lineage }),
      result_kind: "failed",
      outcome: "failed",
      summary: input.summary,
      error_code: "retasking_required",
      retryable: false,
      clarification_thread_ref: thread.id,
      updated_at: updatedAt,
    };
    if (currentDetail.detail.result.changed_paths !== undefined) {
      detailResult.changed_paths = currentDetail.detail.result.changed_paths;
    }

    tx.prepare<[string, string, TaskId], never>(
      `
        UPDATE task_details
        SET result_json = ?,
            updated_at = ?
        WHERE task_id = ?
      `,
    ).run(stringifyJson(detailResult), updatedAt, taskId);

    tx.prepare<[string, ClarificationThreadRef], never>(
      `
        UPDATE clarification_threads
        SET
          status = 'closed',
          current_round_id = NULL,
          closed_reason = 'contract_changed',
          updated_at = ?
        WHERE id = ?
      `,
    ).run(updatedAt, thread.id);

    const task = readTaskProjection(tx, taskId);
    const taskDetail = readTaskDetailProjection(tx, taskId);
    const updatedThread = readClarificationThreadRow(tx, thread.id);
    const updatedRound = readClarificationRoundRow(tx, input.round_id);
    if (task === null || taskDetail === null || updatedThread === null || updatedRound === null) {
      throw new Error("Retasking-required closure did not produce readable projections");
    }

    const message = createMainChatSystemMessage(tx, {
      body: `Retasking required: ${task.title}. ${input.summary}`,
      refs: {
        task_id: taskId,
        clarification_thread_ref: thread.id,
        clarification_round_ref: input.round_id,
      },
      ...(input.now === undefined ? {} : { now: input.now }),
    });

    return {
      kind: "closed",
      thread: mapClarificationThreadRow(updatedThread),
      round: mapClarificationRoundRow(updatedRound, db),
      task,
      task_detail: taskDetail,
      message,
    };
  });
}
