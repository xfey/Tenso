import type { RunLineage } from "@tutti/shared/domain";
import {
  createActivityRef,
  type ActivityRef,
  type TaskId,
  type TaskModuleId,
} from "@tutti/shared/ids";
import type {
  RunSchedulerNowDisposition,
  RunSchedulerNowPayload,
  ProcedureLane,
} from "@tutti/shared/schemas/api";

import {
  markTaskRunStarted,
  readActiveClarificationProjection,
  readNextRunnableTask,
  readTaskDetailProjection,
} from "../collaboration-state/index.js";
import type { StartRunResult } from "../run-engine/index.js";
import { withHostStoreTransaction, type HostProjectStore } from "../store/index.js";

import type {
  ControlPlaneCommandResult,
  RunDispatchTrigger,
  RunDispatchContext,
  RunPipelineResolution,
  RunPipelineResolver,
} from "./types.js";
import type { StartRunForTaskInput } from "./run-start.js";
import { enqueueRunDispatchIntent } from "./run-dispatch-intents.js";

type ActiveActivity = {
  activity_ref: ActivityRef;
  activity_kind: "run" | "procedure";
  lane?: ProcedureLane;
};

type StartRunForTask = (input: StartRunForTaskInput) => StartRunResult;

function runControlPlaneScheduler(input: {
  store: HostProjectStore;
  trigger: RunDispatchTrigger;
  resolveRunPipeline: RunPipelineResolver | undefined;
  readMainlineStatus: (() => { mainline_clean: boolean }) | undefined;
  readSchedulerBlocker: () => ActiveActivity | null;
  startRunForTask: StartRunForTask;
  now: () => Date;
}): ControlPlaneCommandResult<RunSchedulerNowDisposition, never> {
  const activeActivity = input.readSchedulerBlocker();
  if (activeActivity !== null) {
    return {
      disposition: {
        kind: "already_running",
        activity_ref: activeActivity.activity_ref,
        activity_kind: activeActivity.activity_kind,
      },
    };
  }

  const activeClarification = readActiveClarificationProjection(input.store.db);
  if (activeClarification.state === "active") {
    return {
      disposition: {
        kind: "blocked_by_clarification",
        thread_id: activeClarification.thread.id,
        round_id: activeClarification.round.id,
      },
    };
  }

  const pipelineResolution =
    input.resolveRunPipeline?.() ??
    ({
      kind: "unavailable",
      reason: "provider_model_unavailable",
      retryable: false,
    } satisfies RunPipelineResolution);
  if (pipelineResolution.kind === "not_configured") {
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
  const next = readNextRunnableTask(input.store.db);
  if (next.kind === "none") {
    return { disposition: { kind: "nothing_to_run" } };
  }

  const nextTaskId = next.task.id as TaskId;
  const taskDetail = readTaskDetailProjection(input.store.db, nextTaskId);
  if (taskDetail === null) {
    return { disposition: { kind: "nothing_to_run" } };
  }

  const activityRef = createActivityRef();
  const started = withHostStoreTransaction(input.store.db, (tx) => {
    const materialized = markTaskRunStarted(tx, {
      task_id: nextTaskId,
      activity_ref: activityRef,
      now: input.now,
    });
    if (materialized.kind === "started") {
      enqueueRunDispatchIntent(tx, { activityRef, now: input.now });
    }
    return materialized;
  });
  if (started.kind !== "started") {
    return { disposition: { kind: "nothing_to_run" } };
  }

  const runLineage: RunLineage = { attempt: 1, kind: "initial" };
  const dispatchContext: RunDispatchContext = {
    trigger: input.trigger,
    queue_scope: { kind: "worklist" },
    current_task_id: started.task.id as TaskId,
    ordered_task_refs: next.queued_task_ids,
    current_module_id: started.task.module_id as TaskModuleId,
  };
  const start = input.startRunForTask({
    activity_ref: activityRef,
    task: started.task,
    task_detail: taskDetail,
    run_lineage: runLineage,
    dispatch_context: dispatchContext,
    runner: pipelineResolution.runner,
  });
  if (start.kind === "already_running") {
    return {
      disposition: {
        kind: "already_running",
        activity_ref: start.activity_ref,
        activity_kind: "run",
      },
    };
  }

  return {
    disposition: {
      kind: "scheduled",
      task_id: started.task.id,
      activity_ref: activityRef,
      queued_task_ids: next.queued_task_ids,
    },
  };
}

export function runControlPlaneSchedulerNow(input: {
  store: HostProjectStore;
  payload: RunSchedulerNowPayload;
  resolveRunPipeline: RunPipelineResolver | undefined;
  readMainlineStatus: (() => { mainline_clean: boolean }) | undefined;
  readSchedulerBlocker: () => ActiveActivity | null;
  startRunForTask: StartRunForTask;
  now: () => Date;
}): ControlPlaneCommandResult<RunSchedulerNowDisposition, never> {
  void input.payload;

  return runControlPlaneScheduler({
    ...input,
    trigger: "manual_run_now",
  });
}

export function runControlPlaneSchedulerForTaskArrival(input: {
  store: HostProjectStore;
  resolveRunPipeline: RunPipelineResolver | undefined;
  readMainlineStatus: (() => { mainline_clean: boolean }) | undefined;
  readSchedulerBlocker: () => ActiveActivity | null;
  startRunForTask: StartRunForTask;
  now: () => Date;
}): ControlPlaneCommandResult<RunSchedulerNowDisposition, never> {
  return runControlPlaneScheduler({
    ...input,
    trigger: "task_arrival",
  });
}
