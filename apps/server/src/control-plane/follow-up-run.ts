import type { RunLineage } from "@tutti/shared/domain";
import {
  createActivityRef,
  type ActivityRef,
  type ClarificationRoundRef,
  type TaskId,
  type TaskModuleId,
} from "@tutti/shared/ids";
import type { ClarificationChangedEventPayload } from "@tutti/shared/schemas/api";

import {
  materializeTaskBoundRunSuccessor,
  readNextRunnableTask,
  readTaskDetailProjection,
  readTaskRunResultsPage,
} from "../collaboration-state/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import { withHostStoreTransaction, type HostProjectStore } from "../store/index.js";

import { readRunContinuationContextFromStore } from "./follow-up-context.js";
import { clarificationInvalidates } from "./invalidations.js";
import { toDomainRunLineage } from "./run-lineage.js";
import type { RunDispatchContext, RunPipelineResolver } from "./types.js";
import type { StartRunForTaskInput } from "./run-start.js";
import { enqueueRunDispatchIntent } from "./run-dispatch-intents.js";

type StartRunForTask = (input: StartRunForTaskInput) => void;

export function startRunFromFollowUp(input: {
  store: HostProjectStore;
  events: WorkspaceEventBus;
  resolveRunPipeline: RunPipelineResolver | undefined;
  readMainlineStatus: (() => { mainline_clean: boolean }) | undefined;
  startRunForTask: StartRunForTask;
  taskId: TaskId;
  threadId: string;
  roundId: ClarificationRoundRef;
  followUpCheckSummary?: string | undefined;
  now: () => Date;
}): void {
  const pipelineResolution = input.resolveRunPipeline?.();
  if (pipelineResolution === undefined || pipelineResolution.kind !== "ready") {
    return;
  }
  const latestRunResult = readTaskRunResultsPage(input.store.db, input.taskId, {
    limit: 1,
  })?.items[0];
  if (latestRunResult === undefined || latestRunResult.result_kind !== "needs_human") {
    return;
  }
  const continuationContext = readRunContinuationContextFromStore({
    db: input.store.db,
    task_id: input.taskId,
    thread_id: input.threadId,
    round_id: input.roundId,
    ...(input.followUpCheckSummary === undefined
      ? {}
      : { follow_up_check_summary: input.followUpCheckSummary }),
  });
  if (continuationContext === null) {
    return;
  }

  const activityRef = createActivityRef();
  const materialized = withHostStoreTransaction(input.store.db, (tx) => {
    const successor = materializeTaskBoundRunSuccessor(tx, {
      round_id: input.roundId,
      activity_ref: activityRef,
      now: input.now,
    });
    if (successor?.kind === "materialized") {
      enqueueRunDispatchIntent(tx, { activityRef, now: input.now });
    }
    return successor;
  });
  if (materialized === null || materialized.kind !== "materialized") {
    return;
  }

  const successorRef = {
    kind: "run" as const,
    activity_ref: activityRef,
  };
  input.events.publish<ClarificationChangedEventPayload>({
    event_type: "clarification.changed",
    payload: {
      reason: "successor_materialized",
      thread_id: input.threadId,
      round_id: input.roundId,
      successor_ref: successorRef,
    },
    invalidates: clarificationInvalidates(input.roundId, input.threadId),
  });

  const taskDetail = readTaskDetailProjection(input.store.db, input.taskId);
  if (taskDetail === null) {
    return;
  }

  const next = readNextRunnableTask(input.store.db);
  const queuedTaskIds =
    next.kind === "found"
      ? [
          input.taskId,
          ...next.queued_task_ids.filter((queuedTaskId) => queuedTaskId !== input.taskId),
        ]
      : [input.taskId];
  const parentLineage = toDomainRunLineage(latestRunResult.run_lineage);
  const runLineage: RunLineage = {
    kind: "continuation",
    attempt: parentLineage.attempt + 1,
    parent_activity_ref: latestRunResult.activity_ref as ActivityRef,
    root_activity_ref:
      parentLineage.root_activity_ref ?? (latestRunResult.activity_ref as ActivityRef),
  };
  const dispatchContext: RunDispatchContext = {
    trigger: "continuation",
    queue_scope: { kind: "worklist" },
    current_task_id: input.taskId,
    ordered_task_refs: queuedTaskIds,
    current_module_id: materialized.task.module_id as TaskModuleId,
  };

  input.startRunForTask({
    activity_ref: activityRef,
    task: materialized.task,
    task_detail: taskDetail,
    run_lineage: runLineage,
    dispatch_context: dispatchContext,
    continuation_context: continuationContext,
    runner: pipelineResolution.runner,
  });
}
