import type { ClarificationRoundRef, WorkflowInvocationRef } from "@tutti/shared/ids";
import {
  materializeClarificationSuccessor,
  rollbackTaskCompileContext,
} from "../collaboration-state/index.js";
import { withHostStoreTransaction, type SqliteDatabase } from "../store/index.js";

/** Repair failure-write bugs using durable failure evidence, at startup or reconciliation.
 * Idle alone is not evidence, and a pending/claimed attempt must not be cancelled.
 */
export function recoverFailedTaskCompileAdmissions(db: SqliteDatabase, now: () => Date): number {
  const rows = db
    .prepare<[], { workflow_ref: WorkflowInvocationRef; round_ref: ClarificationRoundRef | null }>(
      `
    SELECT r.workflow_ref, c.id AS round_ref FROM task_compile_requests r
    LEFT JOIN clarification_threads t ON t.owner_kind='task_compile'
      AND t.owner_workflow_ref=r.workflow_ref AND t.status='active'
    LEFT JOIN clarification_rounds c ON c.id=t.current_round_id
    WHERE r.closed_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM scratchpad_receipts s WHERE s.workflow_ref=r.workflow_ref)
      AND (
        (t.id IS NULL AND EXISTS (SELECT 1 FROM control_plane_intents i
          WHERE i.owner_ref=r.workflow_ref AND i.kind='task_compile_start' AND i.state='failed'))
        OR (c.status='sealed' AND c.successor_status='not_materialized'
          AND EXISTS (SELECT 1 FROM control_plane_intents i WHERE i.owner_ref=c.id
            AND i.kind='task_compile_continuation' AND i.state='failed'))
      )
      AND NOT EXISTS (SELECT 1 FROM control_plane_intents i
        WHERE i.state IN ('pending','claimed','running') AND (
          (i.kind='task_compile_start' AND i.owner_ref=r.workflow_ref)
          OR (i.kind='task_compile_continuation' AND i.owner_ref=c.id)))`,
    )
    .all();
  let count = 0;
  for (const row of rows) {
    withHostStoreTransaction(db, (tx) => {
      if (row.round_ref !== null)
        materializeClarificationSuccessor(tx, {
          round_id: row.round_ref,
          successor_ref: { kind: "chain_closed" },
          close_thread: true,
          closed_reason: "cancelled",
          now,
        });
      if (rollbackTaskCompileContext(tx, { workflow_ref: row.workflow_ref, now })) count++;
    });
  }
  return count;
}
