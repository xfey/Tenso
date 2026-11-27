import { providerFailureCode } from "../providers/failure-classification.js";
import type { ClarificationRoundRef, WorkflowInvocationRef } from "@tutti/shared/ids";
import type { ClarificationChangedEventPayload } from "@tutti/shared/schemas/api";

import {
  materializeClarificationSuccessor,
  readActiveTaskCompileContext,
  readClarificationRoundProjection,
  readWorklistProjection,
  rollbackTaskCompileContext,
} from "../collaboration-state/index.js";
import type { ProcedureEngine, ProcedureEngineState } from "../procedure-engine/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import type { HostProjectStore } from "../store/index.js";
import { withHostStoreTransaction } from "../store/index.js";
import { linkTaskCompileActivity } from "../collaboration-state/task-compile-requests.js";
import { clarificationInvalidates } from "./invalidations.js";
import { applyTaskCompileProcedureOutput } from "./task-compile-output.js";
import { readTaskCompileClarificationRounds } from "./task-compile-clarification-context.js";
import { materializePromptSourceMessages } from "./task-source-context.js";
import { failProcedure, logProcedureExecutionError } from "./procedure-logging.js";
import type { IntentRuntimeStartResult, IntentRuntimeTerminal } from "./intent-dispatcher.js";
import type { ControlPlaneLogger } from "./types.js";
import type { Phase5ControlPlaneOptions } from "./types.js";
import { materializeRecentReferences, readRecentReferenceSources } from "./recent-references.js";
import type { ProcedureWorkflowRunnerResolver } from "./workflows/index.js";
import {
  workflowLanguageContext,
  sourceLanguageEvidence,
  logLanguageContext,
} from "./communication-language.js";

export function startControlPlaneTaskCompileContinuation(options: {
  engine: ProcedureEngine;
  store: HostProjectStore;
  events: WorkspaceEventBus;
  owner: { kind: "task_compile"; workflow_ref: string } | { kind: "task"; task_id: string };
  roundId: ClarificationRoundRef;
  resolveWorkflowRunner: ProcedureWorkflowRunnerResolver;
  projectContext: Phase5ControlPlaneOptions["projectContext"] | undefined;
  logger?: ControlPlaneLogger | undefined;
  now: () => Date;
  publishProcedureTransition: (state: ProcedureEngineState) => void;
  onTasksAdded: () => void;
  onTerminal?: (result?: IntentRuntimeTerminal) => void;
}): IntentRuntimeStartResult {
  if (options.owner.kind !== "task_compile") {
    return { kind: "obsolete", errorCode: "owner_kind_mismatch" };
  }
  const workflowRef = options.owner.workflow_ref as WorkflowInvocationRef;
  if (readActiveTaskCompileContext(options.store.db, workflowRef) === null) {
    return { kind: "obsolete", errorCode: "task_compile_context_absent" };
  }

  const runnerResolution = options.resolveWorkflowRunner();
  if (runnerResolution.kind !== "ready") {
    return { kind: "not_ready", errorCode: "workflow_runner_unavailable" };
  }

  const start = options.engine.startProcedure({
    workflow_ref: workflowRef,
    workflow_kind: "task_compile",
    lane: "foreground",
    title: "Continue Worklist Compile",
    summary: "Continuing task_compile from clarification input.",
    now: options.now,
    onTransition: (state) => {
      try {
        linkTaskCompileActivity(options.store.db, workflowRef, state.activity.activity_ref);
        options.publishProcedureTransition(state);
      } finally {
        if (state.transition_kind === "terminal") {
          options.onTerminal?.(
            state.activity.status === "failed"
              ? { state: "failed", errorCode: "procedure_failed" }
              : undefined,
          );
        }
      }
    },
    onError: ({ context, error }) =>
      logProcedureExecutionError({
        store: options.store,
        logger: options.logger,
        workflowKind: "task_compile",
        workflowRef,
        activityRef: context.activity_ref,
        error,
      }),
    execute: async (context) => {
      let round: ReturnType<typeof readClarificationRoundProjection> = null;
      try {
        round = readClarificationRoundProjection(options.store.db, options.roundId);
        const taskCompileContext = readActiveTaskCompileContext(options.store.db, workflowRef);
        if (taskCompileContext === null) {
          throw new Error("Active Task Compile Context is unavailable");
        }
        const clarificationRounds = readTaskCompileClarificationRounds({
          store: options.store,
          workflowRef,
          throughRoundId: options.roundId,
        });
        const recentReferences =
          options.projectContext === undefined
            ? []
            : materializeRecentReferences({
                workspaceRoot: options.projectContext.workspaceRoot,
                sources: readRecentReferenceSources(options.store.db, taskCompileContext.sources),
                now: options.now,
              });
        const sourceMessages = materializePromptSourceMessages(
          options.store.db,
          taskCompileContext.sources,
        );
        const language = workflowLanguageContext(options.store.db, {
          workflowRef,
          sources: sourceLanguageEvidence(options.store.db, taskCompileContext.sources),
          answers: clarificationRounds.flatMap((entry) => entry.answer_messages),
        });
        logLanguageContext(options.logger, language, {
          workflow_ref: workflowRef,
          activity_ref: context.activity_ref,
        });
        const output = await runnerResolution.runner.runTaskCompile(
          {
            communication_language: language,
            workflow_ref: workflowRef,
            scratchpad: taskCompileContext.scratchpad_snapshot,
            source_messages: sourceMessages,
            worklist: readWorklistProjection(options.store.db),
            ...(recentReferences.length === 0 ? {} : { recent_references: recentReferences }),
            clarification_rounds: clarificationRounds,
          },
          {
            workflow_ref: workflowRef,
            activity_ref: context.activity_ref,
            reportProgress: context.reportProgress,
          },
        );
        logLanguageContext(
          options.logger,
          language,
          { workflow_ref: workflowRef, activity_ref: context.activity_ref },
          output.communication_language,
        );
        return applyTaskCompileProcedureOutput({
          store: options.store,
          events: options.events,
          output,
          workflowRef,
          activityRef: context.activity_ref,
          now: options.now,
          continueFromRoundId: options.roundId,
          onTasksAdded: options.onTasksAdded,
        });
      } catch (error) {
        const threadId = round?.thread_id;
        failProcedure({
          logger: options.logger,
          store: options.store,
          workflowKind: "task_compile",
          workflowRef,
          activityRef: context.activity_ref,
          error,
          cleanup: () => {
            withHostStoreTransaction(options.store.db, (tx) => {
              materializeClarificationSuccessor(tx, {
                round_id: options.roundId,
                successor_ref: { kind: "chain_closed" },
                close_thread: true,
                closed_reason: "cancelled",
                now: options.now,
              });
              rollbackTaskCompileContext(tx, {
                failure_code: providerFailureCode(error),
                workflow_ref: workflowRef,
                now: options.now,
              });
            });
            if (threadId !== undefined) {
              options.events.publish<ClarificationChangedEventPayload>({
                event_type: "clarification.changed",
                payload: {
                  reason: "successor_materialized",
                  thread_id: threadId,
                  round_id: options.roundId,
                  successor_ref: { kind: "chain_closed" },
                },
                invalidates: clarificationInvalidates(options.roundId, threadId),
              });
            }
          },
        });
      }
    },
  });

  return start.kind === "accepted" ? { kind: "accepted" } : { kind: "busy" };
}
