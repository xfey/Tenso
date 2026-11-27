import type {
  ActiveApprovalProjection,
  ActiveClarificationProjection,
  ExecutionStatusProjection,
  ScratchpadProjection,
} from "@tutti/api-client";
import type { WorklistSubmissionStatus } from "@tutti/shared/schemas/api";

import {
  executionActivities,
  hasActiveWorkflow,
  hasBlockingForegroundActivity,
  type ProcedureActionTracker,
} from "./shared.js";

/** Presentation only: Host projections remain authoritative for admission and completion. */
export function scratchpadSubmitState(input: {
  tracker: ProcedureActionTracker;
  execution: ExecutionStatusProjection;
  scratchpad: ScratchpadProjection;
  clarification: ActiveClarificationProjection;
  approval: ActiveApprovalProjection;
  submission?: WorklistSubmissionStatus | null;
}) {
  const { tracker, execution, scratchpad, clarification, approval } = input;
  const submission =
    input.submission &&
    tracker?.kind === "activity" &&
    tracker.workflowRef !== undefined &&
    input.submission.operation.ref !== tracker.workflowRef
      ? undefined
      : input.submission;
  if (submission !== undefined && tracker?.kind !== "request") {
    const activeSubmit = submission?.status === "running" || submission?.status === "waiting_input";
    return {
      activeSubmit,
      settled: submission?.status === "succeeded" || submission?.status === "failed",
      failure: submission?.status === "failed" ? submission.failure : undefined,
      submitPending: activeSubmit,
      syncPending: hasActiveWorkflow(execution, "scratchpad_refresh"),
      actionsDisabled:
        submission?.status === "unknown" ||
        (submission === null && tracker !== null) ||
        hasBlockingForegroundActivity(execution) ||
        clarification.state === "active" ||
        approval.state === "pending",
    };
  }
  const tracked = tracker?.kind === "activity" ? tracker : undefined;
  const matches = (value: { activity_ref?: string; workflow_ref?: string }) =>
    tracked !== undefined &&
    (value.activity_ref === tracked.activityRef ||
      (tracked.workflowRef !== undefined && value.workflow_ref === tracked.workflowRef));
  const trackedActivityActive = executionActivities(execution).some(matches);
  const compileClarification =
    clarification.state === "active" && clarification.thread.owner.kind === "task_compile";
  const activeSubmit =
    trackedActivityActive ||
    compileClarification ||
    hasActiveWorkflow(execution, "task_compile", "foreground") ||
    hasActiveWorkflow(execution, "project_context_bootstrap", "foreground") ||
    hasActiveWorkflow(execution, "scratchpad_refresh", "foreground");

  // Old submitted/empty projections and a new ready cycle say nothing about this submission.
  const receipt =
    tracked !== undefined &&
    (scratchpad.receipts.some(matches) ||
      (scratchpad.state === "submitted" &&
        matches({
          ...(scratchpad.submitted_by_activity_ref === undefined
            ? {}
            : { activity_ref: scratchpad.submitted_by_activity_ref }),
          ...(scratchpad.submitted_by_workflow_ref === undefined
            ? {}
            : { workflow_ref: scratchpad.submitted_by_workflow_ref }),
        })));
  const conclusion = execution.last_conclusion;
  // A completed flush/bootstrap is not completion of the chain. Only a receipt proves success.
  // needs_human is also nonterminal: the clarification projection can arrive slightly later.
  const failure =
    !activeSubmit && conclusion?.kind === "failed" && matches(conclusion) ? conclusion : undefined;
  const settled = receipt || failure !== undefined;

  return {
    activeSubmit,
    settled,
    failure,
    submitPending: activeSubmit || (tracker !== null && tracker.kind !== "unconfirmed" && !settled),
    syncPending: hasActiveWorkflow(execution, "scratchpad_refresh"),
    actionsDisabled:
      tracker?.kind === "unconfirmed" ||
      hasBlockingForegroundActivity(execution) ||
      clarification.state === "active" ||
      approval.state === "pending",
  };
}
