import type { RunLineage } from "@tutti/shared/domain";
import {
  createActivityRef,
  type ActivityRef,
  type RunResultId,
  type TaskId,
  type TaskModuleId,
} from "@tutti/shared/ids";
import type {
  RetryTaskDisposition,
  RetryTaskPayload,
  RunResultProjection,
} from "@tutti/shared/schemas/api";

import {
  materializeTaskRetryRun,
  readNextRunnableTask,
  readTaskDetailProjection,
  readTaskRunResultsPage,
} from "../collaboration-state/index.js";
import { withHostStoreTransaction, type HostProjectStore } from "../store/index.js";

import { toDomainRunLineage } from "./run-lineage.js";
import type { StartRunForTaskInput } from "./run-start.js";
import type {
  ControlPlaneCommandResult,
  RunCorrectionContext,
  RunDispatchContext,
  RunPipelineResolver,
} from "./types.js";
import { enqueueRunDispatchIntent } from "./run-dispatch-intents.js";

type ActiveActivity = {
  activity_ref: ActivityRef;
};

function retryCorrectionContext(
  result: RunResultProjection,
  detail: NonNullable<ReturnType<typeof readTaskDetailProjection>>,
): RunCorrectionContext {
  const resultProjection = detail.detail.result;
  const reasonCode =
    result.result_kind === "failed"
      ? result.error_code
      : resultProjection.checks === "failed"
        ? "checks_failed"
        : (resultProjection.promotion?.reason_code ?? "previous_run_failed");
  return {
    previous_provider_result:
      result.result_kind === "finished"
        ? {
            decision: "completed",
            summary: result.summary,
            ...(result.user_note_candidate === undefined
              ? {}
              : { user_note_candidate: result.user_note_candidate }),
          }
        : { decision: "failed", summary: result.summary },
    summary: result.summary,
    reason_code: reasonCode,
    guidance:
      "Continue the same task from the retained project state and correct the problem that caused the previous Run to fail.",
    diagnostic: {
      source: "previous_run_result",
      text: result.summary,
      truncated: false,
    },
    promotion_failure:
      resultProjection.promotion?.status === "not_promoted"
        ? {
            reason_code: resultProjection.promotion.reason_code ?? reasonCode,
            summary: resultProjection.promotion.summary ?? result.summary,
          }
        : null,
  };
}

export function retryControlPlaneTask(input: {
  store: HostProjectStore;
  taskId: TaskId;
  payload: RetryTaskPayload;
  resolveRunPipeline: RunPipelineResolver | undefined;
  readActiveActivity: () => ActiveActivity | null;
  startRunForTask: (run: StartRunForTaskInput) => void;
  now: () => Date;
}): ControlPlaneCommandResult<RetryTaskDisposition, never> {
  const active = input.readActiveActivity();
  if (active !== null) {
    return { disposition: { kind: "already_running", activity_ref: active.activity_ref } };
  }

  const pipelineResolution = input.resolveRunPipeline?.();
  if (pipelineResolution === undefined || pipelineResolution.kind === "not_configured") {
    return { disposition: { kind: "provider_not_configured" } };
  }
  if (pipelineResolution.kind === "unavailable") {
    return {
      disposition: {
        kind: "provider_unavailable",
        reason: pipelineResolution.reason,
        retryable: pipelineResolution.retryable,
      },
    };
  }

  const latestResult = readTaskRunResultsPage(input.store.db, input.taskId, { limit: 1 })?.items[0];
  const detail = readTaskDetailProjection(input.store.db, input.taskId);
  if (latestResult === undefined || detail === null) {
    return { disposition: { kind: "task_not_failed" } };
  }

  const activityRef = createActivityRef();
  const materialized = withHostStoreTransaction(input.store.db, (tx) => {
    const retry = materializeTaskRetryRun(tx, {
      task_id: input.taskId,
      expected_latest_run_result_id: input.payload.expected_latest_run_result_id as RunResultId,
      activity_ref: activityRef,
      now: input.now,
    });
    if (retry.disposition.kind === "accepted") {
      enqueueRunDispatchIntent(tx, { activityRef, now: input.now });
    }
    return retry;
  });
  if (materialized.disposition.kind !== "accepted") {
    return materialized;
  }

  const taskDetail = readTaskDetailProjection(input.store.db, input.taskId);
  if (taskDetail === null) {
    return { disposition: { kind: "retry_requires_resolution" } };
  }
  const parentLineage = toDomainRunLineage(latestResult.run_lineage);
  const runLineage: RunLineage = {
    kind: "retry",
    attempt: parentLineage.attempt + 1,
    parent_activity_ref: latestResult.activity_ref as ActivityRef,
    root_activity_ref:
      parentLineage.root_activity_ref ?? (latestResult.activity_ref as ActivityRef),
  };
  const next = readNextRunnableTask(input.store.db);
  const orderedTaskRefs =
    next.kind === "found"
      ? [input.taskId, ...next.queued_task_ids.filter((taskId) => taskId !== input.taskId)]
      : [input.taskId];
  const dispatchContext: RunDispatchContext = {
    trigger: "recovery",
    queue_scope: { kind: "worklist" },
    current_task_id: input.taskId,
    ordered_task_refs: orderedTaskRefs,
    current_module_id: taskDetail.task.module_id as TaskModuleId,
  };
  input.startRunForTask({
    activity_ref: activityRef,
    task: taskDetail.task,
    task_detail: taskDetail,
    run_lineage: runLineage,
    dispatch_context: dispatchContext,
    correction_context: retryCorrectionContext(latestResult, detail),
    runner: pipelineResolution.runner,
  });

  return materialized;
}
