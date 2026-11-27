import {
  createWorkflowInvocationRef,
  type ClarificationRoundRef,
  type TaskId,
} from "@tutti/shared/ids";

import type { ProcedureEngine, ProcedureEngineState } from "../procedure-engine/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import { withHostStoreTransaction, type HostProjectStore } from "../store/index.js";
import { readFollowUpCheckInputFromStore } from "./follow-up-context.js";
import {
  applyFollowUpCheckOutput,
  closeTaskBoundFollowUpAsRetaskingRequired,
} from "./follow-up-output.js";
import type { StartRunForTaskInput } from "./run-start.js";
import type {
  ControlPlaneLogger,
  Phase5ControlPlaneOptions,
  RunPipelineResolver,
} from "./types.js";
import { failProcedure } from "./procedure-logging.js";
import { reopenFailedFollowUp } from "./follow-up-recovery.js";
import {
  workflowLanguageContext,
  sourceLanguageEvidence,
  messageLanguageEvidence,
  logLanguageContext,
} from "./communication-language.js";
import { readScratchpadReceiptSourceRefs } from "../collaboration-state/index.js";
import type { IntentRuntimeStartResult, IntentRuntimeTerminal } from "./intent-dispatcher.js";
import type {
  FollowUpCheckWorkflowOutput,
  ProcedureWorkflowRunnerResolver,
} from "./workflows/index.js";

export function startControlPlaneTaskBoundFollowUpCheck(options: {
  engine: ProcedureEngine;
  store: HostProjectStore;
  events: WorkspaceEventBus;
  owner: { kind: "task"; task_id: string };
  threadId: string;
  roundId: ClarificationRoundRef;
  resolveWorkflowRunner: ProcedureWorkflowRunnerResolver;
  resolveRunPipeline: RunPipelineResolver | undefined;
  readMainlineStatus: Phase5ControlPlaneOptions["readMainlineStatus"] | undefined;
  logger: ControlPlaneLogger | undefined;
  now: () => Date;
  publishProcedureTransition: (state: ProcedureEngineState) => void;
  startRunForTask: (runInput: StartRunForTaskInput) => void;
  shouldContinue?: () => boolean;
  onTerminal?: (result?: IntentRuntimeTerminal) => void;
}): IntentRuntimeStartResult {
  const runnerResolution = options.resolveWorkflowRunner();
  if (runnerResolution.kind !== "ready" || runnerResolution.runner.runFollowUpCheck === undefined) {
    return { kind: "not_ready", errorCode: "follow_up_runner_unavailable" };
  }

  const workflowRef = createWorkflowInvocationRef();
  let resumeQueued = false;
  const start = options.engine.startProcedure({
    workflow_ref: workflowRef,
    workflow_kind: "follow_up_check",
    lane: "foreground",
    title: "Check Follow-up",
    summary: "Checking whether the task can continue.",
    now: options.now,
    onTransition: (state) => {
      try {
        options.publishProcedureTransition(state);
      } finally {
        if (state.transition_kind === "terminal") {
          options.onTerminal?.(
            state.activity.status === "failed"
              ? { state: "failed", errorCode: "procedure_failed" }
              : resumeQueued
                ? { state: "deferred" }
                : undefined,
          );
        }
      }
    },
    onError: ({ context, error }) =>
      failProcedure({
        store: options.store,
        logger: options.logger,
        workflowKind: "follow_up_check",
        workflowRef,
        activityRef: context.activity_ref,
        error,
        cleanup: () => reopenFailedFollowUp(options),
      }),
    execute: async (context) => {
      const inputResult = readFollowUpCheckInputFromStore({
        db: options.store.db,
        workflow_ref: workflowRef,
        task_id: options.owner.task_id as TaskId,
        thread_id: options.threadId,
        round_id: options.roundId,
      });
      if (inputResult.kind === "unavailable") {
        return {
          kind: "failed" as const,
          summary: "Task-bound clarification state could not be read.",
          result_anchor: {
            kind: "clarification_round" as const,
            clarification_round_ref: options.roundId,
          },
        };
      }
      if (inputResult.kind === "invalid") {
        return closeTaskBoundFollowUpAsRetaskingRequired({
          store: options.store,
          events: options.events,
          taskId: options.owner.task_id as TaskId,
          roundId: options.roundId,
          summary: inputResult.summary,
          now: options.now,
        });
      }

      const input = inputResult.input;
      const submitted = new Set(input.submitted_message_refs);
      input.communication_language = workflowLanguageContext(options.store.db, {
        workflowRef: input.task_detail.task.created_from_workflow_ref,
        taskId: input.task_id,
        sources: sourceLanguageEvidence(
          options.store.db,
          readScratchpadReceiptSourceRefs(
            options.store.db,
            input.task_detail.task.created_from_workflow_ref,
          ),
        ),
        answers: input.round_messages
          .filter((message) =>
            submitted.has(message.id as (typeof input.submitted_message_refs)[number]),
          )
          .map(messageLanguageEvidence),
      });
      logLanguageContext(options.logger, input.communication_language, {
        workflow_ref: workflowRef,
        activity_ref: context.activity_ref,
        task_id: input.task_id,
      });
      const output: FollowUpCheckWorkflowOutput | undefined =
        await runnerResolution.runner.runFollowUpCheck?.(input, {
          workflow_ref: workflowRef,
          activity_ref: context.activity_ref,
        });
      if (output === undefined) {
        return {
          kind: "failed" as const,
          summary: "follow_up_check runner is unavailable.",
          result_anchor: { kind: "workflow" as const, workflow_ref: workflowRef },
        };
      }

      logLanguageContext(
        options.logger,
        input.communication_language,
        { workflow_ref: workflowRef, activity_ref: context.activity_ref, task_id: input.task_id },
        output.communication_language,
      );
      const apply = () =>
        applyFollowUpCheckOutput({
          store: options.store,
          events: options.events,
          logger: options.logger,
          output,
          workflowRef,
          activityRef: context.activity_ref,
          roundId: options.roundId,
          followUpInput: input,
          now: options.now,
        });
      if (output.decision !== "resume") return apply();
      const conclusion = withHostStoreTransaction(options.store.db, () => {
        const applied = apply();
        // Persist approval before handing off to Run. A temporarily unavailable
        // provider or paused project retries dispatch, not the model check.
        options.store.db
          .prepare(
            "INSERT INTO collaboration_paused_followups(round_ref,task_id,thread_id,summary,created_at) VALUES (?,?,?,?,?) ON CONFLICT(round_ref) DO NOTHING",
          )
          .run(
            options.roundId,
            options.owner.task_id,
            options.threadId,
            output.summary,
            options.now().toISOString(),
          );
        return applied;
      });
      resumeQueued = output.decision === "resume";
      return conclusion;
    },
  });

  return start.kind === "accepted" ? { kind: "accepted" } : { kind: "busy" };
}
