import {
  createEventRef,
  type ActivityRef,
  type ClarificationRoundRef,
  type TaskId,
} from "@tutti/shared/ids";
import type {
  ActivityEventSsePayload,
  ActivityProjection,
  ClarificationChangedEventPayload,
  ExecutionStatusChangedEventPayload,
  ExecutionStatusProjection,
  MessageCreatedEventPayload,
  MessageProjection,
  TaskDetailUpdatedEventPayload,
  TaskProjection,
  TaskUpdatedEventPayload,
  WorklistChangedEventPayload,
} from "@tutti/shared/schemas/api";

import {
  createMainChatSystemMessage,
  type RecordRunNeedsHumanResultResult,
  type RecordRunResultResult,
} from "../collaboration-state/index.js";
import type { ProcedureEngineState } from "../procedure-engine/index.js";
import type { RunEngineState } from "../run-engine/index.js";
import type { HostProjectStore } from "../store/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";

import {
  EXECUTION_STATUS_INVALIDATES,
  clarificationInvalidates,
  procedureFailureInvalidates,
  taskRunResultInvalidates,
  taskRunInvalidates,
} from "./invalidations.js";
import { defaultProcedureFailureSystemMessage } from "./formatters.js";

function activityEventKind(
  activity: ActivityProjection,
  transitionKind?: "started" | "progress" | "terminal",
) {
  if (transitionKind === "progress") {
    return "progress" as const;
  }

  if (activity.status === "running") {
    return "started" as const;
  }
  if (activity.status === "needs_human") {
    return "needs_human" as const;
  }
  if (activity.status === "failed") {
    return "failed" as const;
  }

  return "finished" as const;
}

export function publishTaskRunStarted(
  events: WorkspaceEventBus,
  task: TaskProjection,
  activityRef: ActivityRef,
): void {
  const taskId = task.id as TaskId;
  const invalidates = taskRunInvalidates(taskId);
  events.publish<WorklistChangedEventPayload>({
    event_type: "worklist.changed",
    payload: {
      reason: "task_state_changed",
      activity_ref: activityRef,
      changed_task_ids: [taskId],
    },
    invalidates,
  });
  events.publish<TaskUpdatedEventPayload>({
    event_type: "task.updated",
    payload: { task },
    invalidates,
  });
}

export function publishRunResultRecorded(
  events: WorkspaceEventBus,
  recorded: RecordRunResultResult | RecordRunNeedsHumanResultResult,
): void {
  const taskId = recorded.task.id as TaskId;
  const invalidates = taskRunResultInvalidates(taskId, recorded.task_detail.detail.result);
  if ("card_message" in recorded) {
    const threadId = recorded.thread.id;
    const roundId = recorded.round.id as ClarificationRoundRef;
    const clarificationHints = clarificationInvalidates(roundId, threadId);
    events.publish<MessageCreatedEventPayload>({
      event_type: "message.created",
      payload: {
        message: recorded.card_message,
      },
      invalidates: [...invalidates, ...clarificationHints],
    });
    events.publish<ClarificationChangedEventPayload>({
      event_type: "clarification.changed",
      payload: {
        reason: "round_opened",
        thread_id: threadId,
        round_id: roundId,
      },
      invalidates: [...invalidates, ...clarificationHints],
    });
  }
  events.publish<WorklistChangedEventPayload>({
    event_type: "worklist.changed",
    payload: {
      reason: "task_result_recorded",
      activity_ref: recorded.run_result.activity_ref,
      changed_task_ids: [taskId],
    },
    invalidates,
  });
  events.publish<TaskUpdatedEventPayload>({
    event_type: "task.updated",
    payload: {
      task: recorded.task,
    },
    invalidates,
  });
  events.publish<TaskDetailUpdatedEventPayload>({
    event_type: "task_detail.updated",
    payload: {
      task_id: taskId,
      task: recorded.task,
      detail: recorded.task_detail,
      latest_run_result_id: recorded.run_result.id,
    },
    invalidates,
  });
}

export function publishRunTransition(input: {
  events: WorkspaceEventBus;
  state: RunEngineState;
  now: () => Date;
  getExecutionStatus: () => ExecutionStatusProjection;
  onTerminal: (state: RunEngineState) => void;
}): void {
  const eventPayload: ActivityEventSsePayload["event"]["payload"] | undefined =
    input.state.transition_kind === "progress"
      ? {
          progress: {
            message: input.state.progress?.summary ?? input.state.activity.summary,
            ...(input.state.progress?.phase === undefined
              ? {}
              : { phase: input.state.progress.phase }),
          },
        }
      : input.state.activity.status === "running"
        ? undefined
        : {
            terminal: {
              result_kind:
                input.state.activity.status === "finished"
                  ? "finished"
                  : input.state.activity.status === "needs_human"
                    ? "needs_human"
                    : "failed",
              summary: input.state.activity.summary,
            },
          };
  try {
    input.events.publish<ActivityEventSsePayload>({
      event_type: "activity.event",
      payload: {
        activity: input.state.activity,
        event: {
          event_ref: createEventRef(),
          activity_ref: input.state.activity.activity_ref,
          event_kind: activityEventKind(input.state.activity, input.state.transition_kind),
          occurred_at: input.now().toISOString(),
          summary: input.state.activity.summary,
          ...(eventPayload === undefined ? {} : { payload: eventPayload }),
        },
      },
      invalidates: [{ kind: "activity", activity_ref: input.state.activity.activity_ref }],
    });
    input.events.publish<ExecutionStatusChangedEventPayload>({
      event_type: "execution_status.changed",
      payload: {
        execution_status: input.getExecutionStatus(),
      },
      invalidates: EXECUTION_STATUS_INVALIDATES,
    });
  } finally {
    if (input.state.activity.status !== "running") {
      input.onTerminal(input.state);
    }
  }
}

export function publishProcedureTransition(input: {
  events: WorkspaceEventBus;
  store: HostProjectStore;
  state: ProcedureEngineState;
  now: () => Date;
  getExecutionStatus: () => ExecutionStatusProjection;
}): void {
  const eventPayload: ActivityEventSsePayload["event"]["payload"] | undefined =
    input.state.transition_kind === "progress"
      ? {
          progress: {
            message: input.state.progress?.summary ?? input.state.activity.summary,
            ...(input.state.progress?.phase === undefined
              ? {}
              : { phase: input.state.progress.phase }),
          },
        }
      : input.state.activity.status === "running"
        ? undefined
        : {
            terminal: {
              result_kind:
                input.state.activity.status === "finished"
                  ? "finished"
                  : input.state.activity.status === "needs_human"
                    ? "needs_human"
                    : "failed",
              summary: input.state.activity.summary,
            },
          };
  input.events.publish<ActivityEventSsePayload>({
    event_type: "activity.event",
    payload: {
      activity: input.state.activity,
      event: {
        event_ref: createEventRef(),
        activity_ref: input.state.activity.activity_ref,
        event_kind: activityEventKind(input.state.activity, input.state.transition_kind),
        occurred_at: input.now().toISOString(),
        summary: input.state.activity.summary,
        ...(eventPayload === undefined ? {} : { payload: eventPayload }),
      },
    },
    invalidates: [{ kind: "activity", activity_ref: input.state.activity.activity_ref }],
  });
  if (
    input.state.activity.status === "failed" &&
    input.state.activity.workflow_kind !== "scratchpad_refresh"
  ) {
    const refs: MessageProjection["refs"] = {
      activity_ref: input.state.activity.activity_ref,
    };
    if (input.state.activity.workflow_ref !== undefined) {
      refs.workflow_ref = input.state.activity.workflow_ref;
    }

    const message = createMainChatSystemMessage(input.store.db, {
      body: defaultProcedureFailureSystemMessage(input.state.activity),
      refs,
      now: input.now,
    });
    input.events.publish<MessageCreatedEventPayload>({
      event_type: "message.created",
      payload: { message },
      invalidates: procedureFailureInvalidates(),
    });
  }
  input.events.publish<ExecutionStatusChangedEventPayload>({
    event_type: "execution_status.changed",
    payload: {
      execution_status: input.getExecutionStatus(),
    },
    invalidates: EXECUTION_STATUS_INVALIDATES,
  });
}
