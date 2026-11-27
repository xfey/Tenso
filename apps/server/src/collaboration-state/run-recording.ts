import {
  createEventRef,
  createRunResultId,
  type ActivityRef,
  type MessageId,
  type TaskId,
} from "@tutti/shared/ids";
import type { TaskDetailResultProjection } from "@tutti/shared/schemas/api";

import { withHostStoreTransaction, type SqliteDatabase } from "../store/index.js";

import type {
  RecordRunNeedsHumanResultInput,
  RecordRunNeedsHumanResultResult,
  RecordRunResultInput,
  RecordRunResultResult,
} from "./types.js";
import type { MessageRow, RunResultRow, TaskRow } from "./storage-types.js";
import { nowIso, stringifyJson } from "./serialization.js";
import {
  mapClarificationRoundRow,
  mapClarificationThreadRow,
  readClarificationRoundRow,
  readClarificationThreadRow,
} from "./clarification-records.js";
import { insertTaskBoundClarificationRound } from "./clarification-rounds.js";
import { mapMessageRow } from "./messages.js";
import { mapRunResultRow } from "./run-results.js";
import { readTaskDetailProjection } from "./task-details.js";
import { readTaskProjection } from "./worklist.js";
import { recordReadNotificationEvent } from "./read-state.js";

export function recordRunResult(
  db: SqliteDatabase,
  input: RecordRunResultInput,
): RecordRunResultResult {
  return withHostStoreTransaction(db, (tx) => {
    if (readTaskProjection(tx, input.task_id) === null) {
      throw new Error(`Task was not found: ${input.task_id}`);
    }

    const createdAt = nowIso(input.now);
    const runResultId = createRunResultId();
    const sourceEventRef = createEventRef();
    const taskStatus =
      input.result.result_kind === "finished" && input.result.outcome === "completed"
        ? "done"
        : "failed";
    const blocksManualRetry =
      input.result.result_kind === "failed" &&
      (input.result.error_code === "codex_app_server_output_schema_invalid" ||
        input.result.error_code === "codex_app_server_auth_failed" ||
        input.result.error_code === "codex_app_server_session_unavailable" ||
        input.result.error_code === "codex_app_server_turn_state_unknown" ||
        input.result.error_code === "codex_app_server_process_lifecycle_failed" ||
        input.result.error_code === "run_pipeline_failed" ||
        input.result.error_code.startsWith("workspace_ops_"));
    const externalSideEffectBlocksRetry =
      input.result.result_kind === "finished" &&
      input.result.external_side_effects?.some(
        (effect) => effect.status === "succeeded" || effect.status === "unknown",
      ) === true;
    const retryAction =
      taskStatus === "failed" && !blocksManualRetry && !externalSideEffectBlocksRetry
        ? ("retryable" as const)
        : undefined;
    const resultJson = {
      ...input.result,
      ...(retryAction === undefined ? {} : { retry_action: retryAction }),
    };
    const detailResult: TaskDetailResultProjection = {
      latest_run_result_id: runResultId,
      result_kind: input.result.result_kind,
      run_lineage: input.run_lineage,
      summary: input.result.summary,
      ...(input.result.failure === undefined ? {} : { failure: input.result.failure }),
      updated_at: createdAt,
      ...(retryAction === undefined ? {} : { retry_action: retryAction }),
    };

    if (input.result.result_kind === "finished") {
      detailResult.outcome = input.result.outcome;
      if (input.result.user_note_candidate !== undefined) {
        detailResult.user_note_candidate = input.result.user_note_candidate;
      }
      detailResult.checks = input.result.checks;
      detailResult.docs = input.result.docs;
      if (input.result.skip_reason_code !== undefined) {
        detailResult.skip_reason_code = input.result.skip_reason_code;
      }
      if (input.result.skip_reason_summary !== undefined) {
        detailResult.skip_reason_summary = input.result.skip_reason_summary;
      }
      if (input.result.external_side_effects !== undefined) {
        detailResult.external_side_effects = input.result.external_side_effects;
      }
    } else {
      detailResult.error_code = input.result.error_code;
      detailResult.retryable = input.result.retryable;
    }
    if (input.result.changed_paths !== undefined) {
      detailResult.changed_paths = input.result.changed_paths;
    }
    if (input.result.promotion !== undefined) {
      detailResult.promotion = input.result.promotion;
    }

    tx.prepare<[string, ActivityRef, TaskId, string, string, string, string, string], never>(
      `
        INSERT INTO run_results (
          id,
          activity_ref,
          task_id,
          source_event_ref,
          run_lineage_json,
          result_kind,
          result_json,
          created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
    ).run(
      runResultId,
      input.activity_ref,
      input.task_id,
      sourceEventRef,
      stringifyJson(input.run_lineage),
      input.result.result_kind,
      stringifyJson(resultJson),
      createdAt,
    );

    tx.prepare<[TaskRow["status"], string, string, TaskId], never>(
      `
        UPDATE tasks
        SET status = ?,
            current_activity_ref = NULL,
            latest_run_result_id = ?,
            updated_at = ?
        WHERE id = ?
      `,
    ).run(taskStatus, runResultId, createdAt, input.task_id);

    tx.prepare<[string, ActivityRef, string, TaskId], never>(
      `
        UPDATE task_details
        SET result_json = ?,
            frozen_contract_since_activity_ref = COALESCE(
              frozen_contract_since_activity_ref,
              ?
            ),
            updated_at = ?
        WHERE task_id = ?
      `,
    ).run(stringifyJson(detailResult), input.activity_ref, createdAt, input.task_id);
    recordReadNotificationEvent(tx, {
      scope: "worklist",
      source_kind: "task_result",
      source_ref: runResultId,
      occurred_at: createdAt,
    });

    const runResultRow = tx
      .prepare<[string], RunResultRow>("SELECT * FROM run_results WHERE id = ?")
      .get(runResultId);
    const updatedTask = readTaskProjection(tx, input.task_id);
    const taskDetail = readTaskDetailProjection(tx, input.task_id);
    if (runResultRow === undefined || updatedTask === null || taskDetail === null) {
      throw new Error("Run result transaction did not produce readable projections");
    }

    return {
      run_result: mapRunResultRow(runResultRow),
      task: updatedTask,
      task_detail: taskDetail,
    };
  });
}

export function recordRunNeedsHumanResult(
  db: SqliteDatabase,
  input: RecordRunNeedsHumanResultInput,
): RecordRunNeedsHumanResultResult {
  return withHostStoreTransaction(db, (tx) => {
    const taskRow = tx
      .prepare<[TaskId], TaskRow>("SELECT * FROM tasks WHERE id = ?")
      .get(input.task_id);
    if (taskRow === undefined) {
      throw new Error(`Task was not found: ${input.task_id}`);
    }
    if (taskRow.status !== "running" || taskRow.current_activity_ref !== input.activity_ref) {
      throw new Error("Task is not running for this Run activity");
    }

    const createdAt = nowIso(input.now);
    const runResultId = createRunResultId();
    const sourceEventRef = createEventRef();
    const opened = insertTaskBoundClarificationRound(tx, {
      task_id: input.task_id,
      activity_ref: input.activity_ref,
      request_payload: input.result.clarification_request_payload,
      opened_at: createdAt,
    });
    const resultJson = {
      ...input.result,
      clarification_thread_ref: opened.threadId,
    };
    const detailResult: TaskDetailResultProjection = {
      latest_run_result_id: runResultId,
      result_kind: "needs_human",
      run_lineage: input.run_lineage,
      clarification_thread_ref: opened.threadId,
      summary: input.result.summary,
      updated_at: createdAt,
    };
    if (input.result.changed_paths !== undefined) {
      detailResult.changed_paths = input.result.changed_paths;
    }

    tx.prepare<[string, ActivityRef, TaskId, string, string, string, string], never>(
      `
        INSERT INTO run_results (
          id,
          activity_ref,
          task_id,
          source_event_ref,
          run_lineage_json,
          result_kind,
          result_json,
          created_at
        )
        VALUES (?, ?, ?, ?, ?, 'needs_human', ?, ?)
      `,
    ).run(
      runResultId,
      input.activity_ref,
      input.task_id,
      sourceEventRef,
      stringifyJson(input.run_lineage),
      stringifyJson(resultJson),
      createdAt,
    );

    tx.prepare<[string, string, string, TaskId], never>(
      `
        UPDATE tasks
        SET status = 'pending',
            current_activity_ref = NULL,
            active_clarification_thread_id = ?,
            latest_run_result_id = ?,
            updated_at = ?
        WHERE id = ?
      `,
    ).run(opened.threadId, runResultId, createdAt, input.task_id);

    tx.prepare<[string, ActivityRef, string, TaskId], never>(
      `
        UPDATE task_details
        SET result_json = ?,
            frozen_contract_since_activity_ref = COALESCE(
              frozen_contract_since_activity_ref,
              ?
            ),
            updated_at = ?
        WHERE task_id = ?
      `,
    ).run(stringifyJson(detailResult), input.activity_ref, createdAt, input.task_id);
    recordReadNotificationEvent(tx, {
      scope: "worklist",
      source_kind: "task_result",
      source_ref: runResultId,
      occurred_at: createdAt,
    });

    const runResultRow = tx
      .prepare<[string], RunResultRow>("SELECT * FROM run_results WHERE id = ?")
      .get(runResultId);
    const updatedTask = readTaskProjection(tx, input.task_id);
    const taskDetail = readTaskDetailProjection(tx, input.task_id);
    const thread = readClarificationThreadRow(tx, opened.threadId);
    const round = readClarificationRoundRow(tx, opened.roundId);
    const messages = tx
      .prepare<[MessageId, MessageId], MessageRow>(
        `
          SELECT *
          FROM messages
          WHERE id IN (?, ?)
          ORDER BY created_at ASC, id ASC
        `,
      )
      .all(opened.cardMessageId, opened.openingMessageId);
    const cardMessage = messages.find((message) => message.id === opened.cardMessageId);
    const openingMessage = messages.find((message) => message.id === opened.openingMessageId);
    if (
      runResultRow === undefined ||
      updatedTask === null ||
      taskDetail === null ||
      thread === null ||
      round === null ||
      cardMessage === undefined ||
      openingMessage === undefined
    ) {
      throw new Error("Run needs-human transaction did not produce readable projections");
    }

    return {
      run_result: mapRunResultRow(runResultRow),
      task: updatedTask,
      task_detail: taskDetail,
      thread: mapClarificationThreadRow(thread),
      round: mapClarificationRoundRow(round, db),
      card_message: mapMessageRow(cardMessage, tx),
      opening_message: mapMessageRow(openingMessage),
    };
  });
}
