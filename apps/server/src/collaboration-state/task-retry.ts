import type { ActivityRef, RunResultId, TaskId } from "@tutti/shared/ids";
import type { RetryTaskDisposition } from "@tutti/shared/schemas/api";

import { withHostStoreTransaction, type SqliteDatabase } from "../store/index.js";

import type { RunResultRow, TaskRow } from "./storage-types.js";
import { nowIso, parseJson, stringifyJson } from "./serialization.js";
import { readTaskDetailProjection } from "./task-details.js";
import { readTaskProjection } from "./worklist.js";
import { recordReadNotificationEvent } from "./read-state.js";

export type MaterializeTaskRetryResult = {
  disposition: RetryTaskDisposition;
};

export function readMaterializedTaskRetry(
  db: SqliteDatabase,
  runResultId: RunResultId,
): Extract<RetryTaskDisposition, { kind: "accepted" }> | null {
  const row = db
    .prepare<[RunResultId], RunResultRow>("SELECT * FROM run_results WHERE id = ?")
    .get(runResultId);
  if (row === undefined) {
    return null;
  }
  const result = parseJson<Record<string, unknown>>(row.result_json, {});
  if (typeof result.retry_activity_ref !== "string") {
    return null;
  }
  return {
    kind: "accepted",
    task_id: row.task_id,
    activity_ref: result.retry_activity_ref,
    retried_run_result_id: row.id,
  };
}

function failedResultCanRetry(row: RunResultRow, result: Record<string, unknown>): boolean {
  if (result.retry_action === "retryable") {
    return true;
  }
  if (row.result_kind === "failed") {
    const errorCode = typeof result.error_code === "string" ? result.error_code : "unknown";
    return (
      errorCode !== "codex_app_server_output_schema_invalid" &&
      errorCode !== "codex_app_server_auth_failed" &&
      errorCode !== "codex_app_server_session_unavailable" &&
      errorCode !== "codex_app_server_turn_state_unknown" &&
      errorCode !== "codex_app_server_process_lifecycle_failed" &&
      errorCode !== "run_pipeline_failed" &&
      !errorCode.startsWith("workspace_ops_")
    );
  }
  if (row.result_kind !== "finished" || result.outcome !== "failed") {
    return false;
  }
  if (!Array.isArray(result.external_side_effects)) {
    return true;
  }
  return !result.external_side_effects.some(
    (effect: unknown) =>
      typeof effect === "object" &&
      effect !== null &&
      "status" in effect &&
      (effect.status === "succeeded" || effect.status === "unknown"),
  );
}

export function materializeTaskRetryRun(
  db: SqliteDatabase,
  input: {
    task_id: TaskId;
    expected_latest_run_result_id: RunResultId;
    activity_ref: ActivityRef;
    now?: () => Date;
  },
): MaterializeTaskRetryResult {
  return withHostStoreTransaction(db, (tx) => {
    const taskRow = tx
      .prepare<[TaskId], TaskRow>("SELECT * FROM tasks WHERE id = ?")
      .get(input.task_id);
    if (taskRow === undefined) {
      return { disposition: { kind: "task_not_failed" } };
    }
    if (taskRow.latest_run_result_id !== input.expected_latest_run_result_id) {
      return {
        disposition: {
          kind: "latest_run_result_changed",
          ...(taskRow.latest_run_result_id === null
            ? {}
            : { latest_run_result_id: taskRow.latest_run_result_id as RunResultId }),
        },
      };
    }
    if (taskRow.status === "running" && taskRow.current_activity_ref !== null) {
      return {
        disposition: {
          kind: "already_running",
          activity_ref: taskRow.current_activity_ref as ActivityRef,
        },
      };
    }
    if (taskRow.status !== "failed") {
      return { disposition: { kind: "task_not_failed" } };
    }

    const runResultRow = tx
      .prepare<[RunResultId], RunResultRow>("SELECT * FROM run_results WHERE id = ?")
      .get(input.expected_latest_run_result_id);
    if (runResultRow === undefined || runResultRow.task_id !== input.task_id) {
      return { disposition: { kind: "latest_run_result_changed" } };
    }
    const result = parseJson<Record<string, unknown>>(runResultRow.result_json, {});
    if (result.retry_activity_ref !== undefined) {
      return {
        disposition: {
          kind: "retry_already_started",
          activity_ref: result.retry_activity_ref as ActivityRef,
        },
      };
    }
    if (!failedResultCanRetry(runResultRow, result)) {
      return { disposition: { kind: "retry_requires_resolution" } };
    }

    const updatedAt = nowIso(input.now);
    tx.prepare<[string, RunResultId], never>(
      "UPDATE run_results SET result_json = ? WHERE id = ?",
    ).run(
      stringifyJson({
        ...result,
        retry_action: "retried",
        retry_activity_ref: input.activity_ref,
        retried_at: updatedAt,
      }),
      input.expected_latest_run_result_id,
    );
    tx.prepare<[ActivityRef, string, TaskId], never>(
      `
        UPDATE tasks
        SET status = 'running',
            current_activity_ref = ?,
            updated_at = ?
        WHERE id = ?
          AND status = 'failed'
      `,
    ).run(input.activity_ref, updatedAt, input.task_id);

    const detail = readTaskDetailProjection(tx, input.task_id);
    if (detail === null) {
      throw new Error("Task retry could not read task detail.");
    }
    tx.prepare<[string, string, TaskId], never>(
      "UPDATE task_details SET result_json = ?, updated_at = ? WHERE task_id = ?",
    ).run(
      stringifyJson({ ...detail.detail.result, retry_action: "retried", updated_at: updatedAt }),
      updatedAt,
      input.task_id,
    );
    recordReadNotificationEvent(tx, {
      scope: "worklist",
      source_kind: "task_run_started",
      source_ref: input.task_id,
      occurred_at: updatedAt,
    });

    const task = readTaskProjection(tx, input.task_id);
    if (task === null) {
      throw new Error("Task retry did not produce a readable task.");
    }
    return {
      disposition: {
        kind: "accepted",
        task_id: input.task_id,
        activity_ref: input.activity_ref,
        retried_run_result_id: input.expected_latest_run_result_id,
      },
    };
  });
}
