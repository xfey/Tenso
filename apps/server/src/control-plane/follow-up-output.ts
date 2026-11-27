import type {
  ActivityRef,
  ClarificationRoundRef,
  TaskId,
  WorkflowInvocationRef,
} from "@tutti/shared/ids";
import type {
  ClarificationChangedEventPayload,
  MessageCreatedEventPayload,
  TaskDetailUpdatedEventPayload,
  TaskUpdatedEventPayload,
  WorklistChangedEventPayload,
} from "@tutti/shared/schemas/api";

import {
  closeTaskBoundClarificationAsRetaskingRequired,
  openNextTaskBoundClarificationRound,
} from "../collaboration-state/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import type { HostProjectStore } from "../store/index.js";
import { withHostStoreTransaction } from "../store/index.js";
import { recordWorkflowLanguage } from "./communication-language.js";

import { clarificationInvalidates, taskRunInvalidates } from "./invalidations.js";
import type { ControlPlaneLogger } from "./types.js";
import type { FollowUpCheckWorkflowInput, FollowUpCheckWorkflowOutput } from "./workflows/index.js";

export function closeTaskBoundFollowUpAsRetaskingRequired(input: {
  store: HostProjectStore;
  events: WorkspaceEventBus;
  taskId: TaskId;
  roundId: ClarificationRoundRef;
  summary: string;
  now: () => Date;
}) {
  const closed = closeTaskBoundClarificationAsRetaskingRequired(input.store.db, {
    round_id: input.roundId,
    summary: input.summary,
    now: input.now,
  });
  if (closed === null) {
    return {
      kind: "failed" as const,
      summary: "Task-bound clarification state could not be closed.",
      result_anchor: {
        kind: "clarification_round" as const,
        clarification_round_ref: input.roundId,
      },
    };
  }

  const invalidates = taskRunInvalidates(input.taskId);
  if (closed.kind === "closed") {
    input.events.publish<MessageCreatedEventPayload>({
      event_type: "message.created",
      payload: { message: closed.message },
      invalidates: [...invalidates, ...clarificationInvalidates(input.roundId, closed.thread.id)],
    });
    input.events.publish<WorklistChangedEventPayload>({
      event_type: "worklist.changed",
      payload: {
        reason: "task_state_changed",
        changed_task_ids: [input.taskId],
      },
      invalidates,
    });
    input.events.publish<TaskUpdatedEventPayload>({
      event_type: "task.updated",
      payload: { task: closed.task },
      invalidates,
    });
    input.events.publish<TaskDetailUpdatedEventPayload>({
      event_type: "task_detail.updated",
      payload: {
        task_id: input.taskId,
        task: closed.task,
        detail: closed.task_detail,
      },
      invalidates,
    });
  }
  input.events.publish<ClarificationChangedEventPayload>({
    event_type: "clarification.changed",
    payload: {
      reason: "successor_materialized",
      thread_id: closed.thread.id,
      round_id: input.roundId,
      successor_ref: { kind: "chain_closed" },
    },
    invalidates: [...invalidates, ...clarificationInvalidates(input.roundId, closed.thread.id)],
  });

  return {
    kind: "failed" as const,
    summary: `Retasking required: ${input.summary}`,
    result_anchor: {
      kind: "clarification_round" as const,
      clarification_round_ref: input.roundId,
    },
  };
}

export function applyFollowUpCheckOutput(input: {
  store: HostProjectStore;
  events: WorkspaceEventBus;
  logger?: ControlPlaneLogger | undefined;
  output: FollowUpCheckWorkflowOutput;
  workflowRef: WorkflowInvocationRef;
  activityRef: ActivityRef;
  roundId: ClarificationRoundRef;
  followUpInput: FollowUpCheckWorkflowInput;
  now: () => Date;
}) {
  input.logger?.info(
    {
      workflow_ref: input.workflowRef,
      activity_ref: input.activityRef,
      decision: input.output.decision,
      summary: input.output.summary,
    },
    "Follow-up check completed",
  );

  if (input.output.decision === "needs_more_input") {
    const request = input.output.clarification_request_payload;
    const opened = withHostStoreTransaction(input.store.db, (tx) => {
      recordWorkflowLanguage(tx, {
        owner: { kind: "task", ref: input.followUpInput.task_id },
        ...(input.output.communication_language === undefined
          ? {}
          : { language: input.output.communication_language }),
        activityRef: input.activityRef,
        now: input.now,
      });
      return openNextTaskBoundClarificationRound(tx, {
        continue_from_round_id: input.roundId,
        request_payload: request,
        now: input.now,
      });
    });
    const nextRoundId = opened.round.id as ClarificationRoundRef;
    input.events.publish<ClarificationChangedEventPayload>({
      event_type: "clarification.changed",
      payload: {
        reason: "successor_materialized",
        thread_id: opened.thread.id,
        round_id: input.roundId,
        successor_ref: {
          kind: "next_round",
          clarification_round_ref: nextRoundId,
        },
      },
      invalidates: clarificationInvalidates(input.roundId, opened.thread.id),
    });
    input.events.publish<MessageCreatedEventPayload>({
      event_type: "message.created",
      payload: { message: opened.card_message },
      invalidates: clarificationInvalidates(nextRoundId, opened.thread.id),
    });
    input.events.publish<ClarificationChangedEventPayload>({
      event_type: "clarification.changed",
      payload: {
        reason: "round_opened",
        thread_id: opened.thread.id,
        round_id: nextRoundId,
      },
      invalidates: clarificationInvalidates(nextRoundId, opened.thread.id),
    });

    return {
      kind: "needs_human" as const,
      summary: input.output.clarification_request_payload.summary,
      result_anchor: {
        kind: "clarification_round" as const,
        clarification_round_ref: nextRoundId,
      },
    };
  }

  if (input.output.decision === "requires_retasking") {
    const summary =
      input.output.summary.trim().length === 0
        ? "The submitted answer requires a new task."
        : input.output.summary;
    return closeTaskBoundFollowUpAsRetaskingRequired({
      store: input.store,
      events: input.events,
      taskId: input.followUpInput.task_id,
      roundId: input.roundId,
      summary,
      now: input.now,
    });
  }

  const summary =
    input.output.summary.trim().length === 0 ? "Follow-up accepted." : input.output.summary;

  recordWorkflowLanguage(input.store.db, {
    owner: { kind: "task", ref: input.followUpInput.task_id },
    ...(input.output.communication_language === undefined
      ? {}
      : { language: input.output.communication_language }),
    activityRef: input.activityRef,
    now: input.now,
  });

  return {
    kind: "completed" as const,
    summary,
    result_anchor: {
      kind: "clarification_round" as const,
      clarification_round_ref: input.roundId,
    },
  };
}
