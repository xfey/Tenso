import type { ProviderFailureCode } from "../providers/failure-classification.js";
import type { SqliteDatabase } from "../store/index.js";

/** Persistence only: callers own acceptance, stage selection and rollback. */
export function registerTaskCompileRequest(
  db: SqliteDatabase,
  workflowRef: string,
  activityRef: string,
  createdAt: string,
): void {
  db.prepare(
    `INSERT OR IGNORE INTO task_compile_requests
    (workflow_ref, accepted_activity_ref, current_activity_ref, created_at)
    VALUES (?, ?, ?, ?)`,
  ).run(workflowRef, activityRef, activityRef, createdAt);
}

export function linkTaskCompileActivity(
  db: SqliteDatabase,
  workflowRef: string,
  activityRef: string,
): void {
  db.prepare(
    `UPDATE task_compile_requests SET current_activity_ref = ?
    WHERE workflow_ref = ? AND closed_at IS NULL`,
  ).run(activityRef, workflowRef);
}

export function closeFailedTaskCompileRequest(
  db: SqliteDatabase,
  workflowRef: string,
  now: string,
  code:
    | "task_compile_failed"
    | "scratchpad_empty_after_refresh"
    | ProviderFailureCode = "task_compile_failed",
): void {
  db.prepare(
    `UPDATE task_compile_requests SET failure_code = ?, closed_at = ?
    WHERE workflow_ref = ? AND closed_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM scratchpad_receipts WHERE workflow_ref = ?)`,
  ).run(code, now, workflowRef, workflowRef);
}
