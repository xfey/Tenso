import type { ActivityRef, ClarificationRoundRef, WorkflowInvocationRef } from "@tutti/shared/ids";
import type {
  ClarificationRequestPayload,
  ClarificationChangedEventPayload,
  MessageCreatedEventPayload,
  ScratchpadUpdatedEventPayload,
  WorklistProjection,
  WorklistChangedEventPayload,
} from "@tutti/shared/schemas/api";

import {
  applyTaskCompileProposal,
  completeTaskCompileContext,
  materializeClarificationSuccessor,
  openNextTaskCompileClarificationRound,
  openTaskCompileClarificationRound,
  readClarificationRoundProjection,
  readWorklistProjection,
} from "../collaboration-state/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import type { HostProjectStore } from "../store/index.js";
import { withHostStoreTransaction } from "../store/index.js";

import { clarificationInvalidates, taskCompileInvalidates } from "./invalidations.js";
import { normalizeTaskCompileProposal } from "./task-proposal.js";
import type { TaskCompileWorkflowOutput } from "./workflows/index.js";
import { recordWorkflowLanguage } from "./communication-language.js";
import type { LanguageDecision } from "../communication-language/index.js";
import { observeRuntime } from "../runtime-observation.js";

const EMPTY_INITIAL_WORKLIST_CLARIFICATION: ClarificationRequestPayload = {
  title: "Worklist scope needed",
  summary: "No existing Worklist task covers this Scratchpad, and no new task was produced.",
  request:
    "What concrete product, engineering, testing, deployment, or documentation-maintenance work should be added to the Worklist?",
};

function countWorklistTasks(worklist: WorklistProjection): number {
  return worklist.modules.reduce((count, module) => count + module.tasks.length, 0);
}

function openTaskCompileNeedsHuman(input: {
  store: HostProjectStore;
  events: WorkspaceEventBus;
  requestPayload: ClarificationRequestPayload;
  workflowRef: WorkflowInvocationRef;
  activityRef: ActivityRef;
  now: () => Date;
  continueFromRoundId?: ClarificationRoundRef;
  onTasksAdded?: () => void;
  language?: LanguageDecision;
}) {
  const opened = withHostStoreTransaction(input.store.db, (tx) => {
    recordWorkflowLanguage(tx, {
      owner: { kind: "workflow", ref: input.workflowRef },
      ...(input.language === undefined ? {} : { language: input.language }),
      activityRef: input.activityRef,
      now: input.now,
    });
    return input.continueFromRoundId === undefined
      ? openTaskCompileClarificationRound(input.store.db, {
          workflow_ref: input.workflowRef,
          activity_ref: input.activityRef,
          request_payload: input.requestPayload,
          now: input.now,
        })
      : openNextTaskCompileClarificationRound(input.store.db, {
          continue_from_round_id: input.continueFromRoundId,
          workflow_ref: input.workflowRef,
          activity_ref: input.activityRef,
          request_payload: input.requestPayload,
          now: input.now,
        });
  });
  const roundId = opened.round.id as ClarificationRoundRef;
  if (input.continueFromRoundId !== undefined) {
    input.events.publish<ClarificationChangedEventPayload>({
      event_type: "clarification.changed",
      payload: {
        reason: "successor_materialized",
        thread_id: opened.thread.id,
        round_id: input.continueFromRoundId,
        successor_ref: {
          kind: "next_round",
          clarification_round_ref: roundId,
        },
      },
      invalidates: clarificationInvalidates(input.continueFromRoundId, opened.thread.id),
    });
  }
  input.events.publish<MessageCreatedEventPayload>({
    event_type: "message.created",
    payload: { message: opened.card_message },
    invalidates: clarificationInvalidates(roundId, opened.thread.id),
  });
  input.events.publish<ClarificationChangedEventPayload>({
    event_type: "clarification.changed",
    payload: {
      reason: "round_opened",
      thread_id: opened.thread.id,
      round_id: roundId,
    },
    invalidates: clarificationInvalidates(roundId, opened.thread.id),
  });

  return {
    kind: "needs_human" as const,
    summary: input.requestPayload.summary,
    result_anchor: {
      kind: "clarification_round" as const,
      clarification_round_ref: roundId,
    },
  };
}

export function applyTaskCompileProcedureOutput(input: {
  store: HostProjectStore;
  events: WorkspaceEventBus;
  output: TaskCompileWorkflowOutput;
  workflowRef: WorkflowInvocationRef;
  activityRef: ActivityRef;
  now: () => Date;
  continueFromRoundId?: ClarificationRoundRef;
  onTasksAdded?: () => void;
}) {
  if (input.output.decision === "needs_human") {
    const requestPayload = input.output.clarification_request_payload;
    return openTaskCompileNeedsHuman({
      ...input,
      requestPayload,
      ...(input.output.communication_language === undefined
        ? {}
        : { language: input.output.communication_language }),
    });
  }

  const currentWorklist = readWorklistProjection(input.store.db);
  const proposal = normalizeTaskCompileProposal(input.output.proposal);
  if (
    input.continueFromRoundId === undefined &&
    proposal.tasks.length === 0 &&
    countWorklistTasks(currentWorklist) === 0
  ) {
    return openTaskCompileNeedsHuman({
      ...input,
      requestPayload: EMPTY_INITIAL_WORKLIST_CLARIFICATION,
      ...(input.output.communication_language === undefined
        ? {}
        : { language: input.output.communication_language }),
    });
  }

  const continuationRound =
    input.continueFromRoundId === undefined
      ? null
      : readClarificationRoundProjection(input.store.db, input.continueFromRoundId);
  const committed = withHostStoreTransaction(input.store.db, (tx) => {
    recordWorkflowLanguage(tx, {
      owner: { kind: "workflow", ref: input.workflowRef },
      ...(input.output.communication_language === undefined
        ? {}
        : { language: input.output.communication_language }),
      activityRef: input.activityRef,
      now: input.now,
    });
    const applied = applyTaskCompileProposal(tx, {
      workflow_ref: input.workflowRef,
      proposal,
      now: input.now,
    });
    const scratchpad = completeTaskCompileContext(tx, {
      workflow_ref: input.workflowRef,
      activity_ref: input.activityRef,
      now: input.now,
    });
    if (input.continueFromRoundId !== undefined) {
      materializeClarificationSuccessor(tx, {
        round_id: input.continueFromRoundId,
        successor_ref: {
          kind: "proposal_applied",
          workflow_ref: input.workflowRef,
        },
        close_thread: true,
        now: input.now,
      });
    }
    return { applied, scratchpad };
  });
  const { applied } = committed;
  if (applied.changed_task_ids.length > 0) {
    observeRuntime(() => input.onTasksAdded?.());
  }
  input.events.publish<WorklistChangedEventPayload>({
    event_type: "worklist.changed",
    payload: {
      reason: "task_compile_applied",
      workflow_ref: input.workflowRef,
      activity_ref: input.activityRef,
      changed_module_ids: applied.changed_module_ids,
      changed_task_ids: applied.changed_task_ids,
    },
    invalidates: taskCompileInvalidates(),
  });
  input.events.publish<ScratchpadUpdatedEventPayload>({
    event_type: "scratchpad.updated",
    payload: {
      scratchpad: committed.scratchpad,
      activity_ref: input.activityRef,
    },
    invalidates: taskCompileInvalidates(),
  });
  if (input.continueFromRoundId !== undefined && continuationRound !== null) {
    input.events.publish<ClarificationChangedEventPayload>({
      event_type: "clarification.changed",
      payload: {
        reason: "successor_materialized",
        thread_id: continuationRound.thread_id,
        round_id: input.continueFromRoundId,
        successor_ref: {
          kind: "proposal_applied",
          workflow_ref: input.workflowRef,
        },
      },
      invalidates: clarificationInvalidates(input.continueFromRoundId, continuationRound.thread_id),
    });
  }
  if (input.continueFromRoundId !== undefined) {
    return {
      kind: "completed" as const,
      summary: proposal.tasks.length === 0 ? "No new task created." : "Worklist compiled.",
      result_anchor: { kind: "workflow" as const, workflow_ref: input.workflowRef },
    };
  }

  return {
    kind: "completed" as const,
    summary: proposal.tasks.length === 0 ? "No new task created." : "Worklist compiled.",
    result_anchor: { kind: "workflow" as const, workflow_ref: input.workflowRef },
  };
}
