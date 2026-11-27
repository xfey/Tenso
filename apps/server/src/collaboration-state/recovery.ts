import {
  createEventRef,
  createRunResultId,
  type ActivityRef,
  type TaskId,
} from "@tutti/shared/ids";
import type { RunLineage } from "@tutti/shared/domain";
import type { TaskDetailResultProjection } from "@tutti/shared/schemas/api";

import { withHostStoreTransaction, type SqliteDatabase } from "../store/index.js";

import type {
  RecoverStaleRunningTasksResult,
  StaleRunningTaskIdentity,
} from "./types.js";
import type { RunResultRow, TaskRow } from "./storage-types.js";
import { nowIso, parseJson, stringifyJson } from "./serialization.js";
import { mapRunResultRow } from "./run-results.js";
import { readTaskDetailProjection } from "./task-details.js";
import { readTaskProjection } from "./worklist.js";
import { recordReadNotificationEvent } from "./read-state.js";

function inferRecoveryRunLineage(tx: SqliteDatabase, taskRow: TaskRow): RunLineage {
  if (taskRow.latest_run_result_id === null) {
    return { attempt: 1, kind: "initial" };
  }

  const latestRunResult = tx
    .prepare<[string], RunResultRow>("SELECT * FROM run_results WHERE id = ?")
    .get(taskRow.latest_run_result_id);
  if (latestRunResult === undefined) {
    return { attempt: 1, kind: "initial" };
  }

  const parentLineage = parseJson<RunLineage>(latestRunResult.run_lineage_json, {
    attempt: 1,
    kind: "initial",
  });
  const runKind = latestRunResult.result_kind === "needs_human" ? "continuation" : "retry";

  return {
    attempt: parentLineage.attempt + 1,
    kind: runKind,
    parent_activity_ref: latestRunResult.activity_ref as ActivityRef,
    root_activity_ref:
      parentLineage.root_activity_ref ?? (latestRunResult.activity_ref as ActivityRef),
  };
}

export function readStaleRunningTaskIdentities(
  db: SqliteDatabase,
): StaleRunningTaskIdentity[] {
  const staleTasks = db
    .prepare<[], TaskRow>(
      `
        SELECT *
        FROM tasks
        WHERE status = 'running'
          AND current_activity_ref IS NOT NULL
        ORDER BY updated_at ASC, id ASC
      `,
    )
    .all();

  return staleTasks.map((taskRow) => ({
    task_id: taskRow.id as TaskId,
    activity_ref: taskRow.current_activity_ref as ActivityRef,
    run_lineage: inferRecoveryRunLineage(db, taskRow),
  }));
}

export function recoverStaleRunningTasksAsFailed(
  db: SqliteDatabase,
  input: { now?: () => Date } = {},
): RecoverStaleRunningTasksResult {
  return withHostStoreTransaction(db, (tx) => {
    const recoveredAt = nowIso(input.now);
    const staleTasks = tx
      .prepare<[], TaskRow>(
        `
          SELECT *
          FROM tasks
          WHERE status = 'running'
            AND current_activity_ref IS NOT NULL
          ORDER BY updated_at ASC, id ASC
        `,
      )
      .all();
    const recoveredRuns: RecoverStaleRunningTasksResult["recovered_runs"] = [];

    for (const taskRow of staleTasks) {
      const activityRef = taskRow.current_activity_ref as ActivityRef;
      const runResultId = createRunResultId();
      const sourceEventRef = createEventRef();
      const runLineage = inferRecoveryRunLineage(tx, taskRow);
      const resultJson = {
        result_kind: "failed" as const,
        summary: "Run was interrupted by host restart and marked failed during startup recovery.",
        error_code: "run_interrupted_by_restart",
        retryable: true,
        promotion: {
          status: "not_attempted" as const,
          reason_code: "startup_recovery_interrupted",
          summary: "Run did not reach promotion before the host process stopped.",
        },
      };
      const detailResult: TaskDetailResultProjection = {
        latest_run_result_id: runResultId,
        result_kind: "failed",
        run_lineage: runLineage,
        summary: resultJson.summary,
        error_code: resultJson.error_code,
        retryable: resultJson.retryable,
        promotion: resultJson.promotion,
        updated_at: recoveredAt,
      };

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
          VALUES (?, ?, ?, ?, ?, 'failed', ?, ?)
        `,
      ).run(
        runResultId,
        activityRef,
        taskRow.id as TaskId,
        sourceEventRef,
        stringifyJson(runLineage),
        stringifyJson(resultJson),
        recoveredAt,
      );

      tx.prepare<[string, string, TaskId], never>(
        `
          UPDATE tasks
          SET status = 'failed',
              current_activity_ref = NULL,
              latest_run_result_id = ?,
              updated_at = ?
          WHERE id = ?
            AND status = 'running'
        `,
      ).run(runResultId, recoveredAt, taskRow.id as TaskId);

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
      ).run(stringifyJson(detailResult), activityRef, recoveredAt, taskRow.id as TaskId);
      recordReadNotificationEvent(tx, {
        scope: "worklist",
        source_kind: "startup_recovery",
        source_ref: runResultId,
        occurred_at: recoveredAt,
      });

      const runResultRow = tx
        .prepare<[string], RunResultRow>("SELECT * FROM run_results WHERE id = ?")
        .get(runResultId);
      const task = readTaskProjection(tx, taskRow.id as TaskId);
      const taskDetail = readTaskDetailProjection(tx, taskRow.id as TaskId);
      if (runResultRow === undefined || task === null || taskDetail === null) {
        throw new Error("Startup recovery did not produce readable task projections");
      }

      recoveredRuns.push({
        activity_ref: activityRef,
        run_result: mapRunResultRow(runResultRow),
        task,
        task_detail: taskDetail,
      });
    }

    return { recovered_runs: recoveredRuns };
  });
}
