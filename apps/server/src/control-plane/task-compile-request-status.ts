import type { WorkflowInvocationRef } from "@tutti/shared/ids";
import type {
  ExecutionStatusProjection,
  WorklistSubmissionStatus,
} from "@tutti/shared/schemas/api";
import { ProcedureFailureDiagnosticsSchema } from "@tutti/shared/schemas/api";
import { Value } from "@sinclair/typebox/value";
import {
  readActiveClarificationProjection,
  readActiveTaskCompileContext,
  readPendingTaskCompileSubmission,
} from "../collaboration-state/index.js";
import type { SqliteDatabase } from "../store/index.js";

import { providerFailureMetadata } from "../providers/failure-classification.js";

type RequestRow = {
  workflow_ref: string;
  current_activity_ref: string;
  created_at: string;
  failure_code: string | null;
};

/** Pure projection of owned records. A missing receipt is never proof of failure. */
export function readTaskCompileRequestStatus(
  db: SqliteDatabase,
  execution: ExecutionStatusProjection,
  workflowRef?: string,
): WorklistSubmissionStatus | null {
  const row =
    workflowRef === undefined
      ? db
          .prepare<
            [],
            RequestRow
          >("SELECT * FROM task_compile_requests ORDER BY rowid DESC LIMIT 1")
          .get()
      : db
          .prepare<
            [string],
            RequestRow
          >("SELECT * FROM task_compile_requests WHERE workflow_ref = ?")
          .get(workflowRef);
  if (row === undefined) return null;
  const common = {
    operation: { kind: "worklist_submit" as const, ref: row.workflow_ref },
    created_at: row.created_at,
    activity_ref: row.current_activity_ref,
  };
  if (
    db.prepare("SELECT 1 FROM scratchpad_receipts WHERE workflow_ref = ?").get(row.workflow_ref)
  ) {
    return { ...common, status: "succeeded", phase: "settled" };
  }
  if (row.failure_code !== null) {
    const evidence = db
      .prepare<
        [string],
        { facts_json: string }
      >("SELECT facts_json FROM procedure_failure_diagnostics WHERE workflow_ref=? ORDER BY rowid DESC LIMIT 1")
      .get(row.workflow_ref);
    const facts: unknown = evidence ? JSON.parse(evidence.facts_json) : undefined;
    return {
      ...common,
      status: "failed",
      phase: "settled",
      failure: {
        code: row.failure_code,
        ...providerFailureMetadata(row.failure_code),
        diagnostic_id: row.workflow_ref,
        ...(Value.Check(ProcedureFailureDiagnosticsSchema, facts) ? { diagnostics: facts } : {}),
      },
    };
  }
  const clarification = readActiveClarificationProjection(db);
  if (
    clarification.state === "active" &&
    clarification.thread.owner.kind === "task_compile" &&
    clarification.thread.owner.workflow_ref === row.workflow_ref &&
    clarification.round.status === "writable"
  ) {
    return {
      ...common,
      status: "waiting_input",
      phase: "clarification",
      round_id: clarification.round.id,
    };
  }
  const activities =
    execution.active_activities ?? (execution.active_activity ? [execution.active_activity] : []);
  const active = activities.find(
    (entry) =>
      entry.activity_ref === row.current_activity_ref || entry.workflow_ref === row.workflow_ref,
  );
  if (active !== undefined) {
    const kind = active.workflow_kind;
    const phase =
      kind === "scratchpad_refresh" ||
      kind === "reference_summary_refresh" ||
      kind === "project_context_bootstrap" ||
      kind === "task_compile"
        ? kind
        : "preparing";
    return { ...common, activity_ref: active.activity_ref, status: "running", phase };
  }
  const ref = row.workflow_ref as WorkflowInvocationRef;
  if (
    readPendingTaskCompileSubmission(db, ref) !== null ||
    readActiveTaskCompileContext(db, ref) !== null
  ) {
    return { ...common, status: "running", phase: "preparing" };
  }
  return { ...common, status: "unknown", phase: "unconfirmed" };
}

export function readTaskCompileCommandRef(
  db: SqliteDatabase,
  commandId: string,
): string | undefined {
  return db
    .prepare<
      [string],
      { workflow_ref: string }
    >("SELECT workflow_ref FROM task_compile_request_commands WHERE command_id = ?")
    .get(commandId)?.workflow_ref;
}
