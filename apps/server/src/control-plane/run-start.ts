import { observeRuntime } from "../runtime-observation.js";
import type { RunLineage } from "@tutti/shared/domain";
import type { ActivityRef, WorkflowInvocationRef } from "@tutti/shared/ids";
import type { TaskDetailProjection, TaskProjection } from "@tutti/shared/schemas/api";

import { readScratchpadReceiptSourceRefs } from "../collaboration-state/index.js";
import type { RunEngine, RunEngineState, StartRunResult } from "../run-engine/index.js";
import type { HostProjectStore } from "../store/index.js";

import { materializeWorkflowRecentReferences } from "./recent-references.js";
import { readCompletedTaskCompileClarificationRounds } from "./task-compile-clarification-context.js";
import { materializePromptSourceMessages } from "./task-source-context.js";
import {
  recordRunPipelineFailure,
  recordRunPipelineResult,
  type ControlPlaneRunResultRecord,
} from "./run-result-recording.js";
import {
  workflowLanguageContext,
  sourceLanguageEvidence,
  logLanguageContext,
} from "./communication-language.js";
import type {
  ControlPlaneLogger,
  Phase5ControlPlaneOptions,
  RunCorrectionContext,
  RunContinuationContext,
  RunDispatchContext,
  RunPipelineResult,
  RunPipelineRunner,
  RunPipelineStageProgress,
} from "./types.js";

export type StartRunForTaskInput = {
  activity_ref: ActivityRef;
  task: TaskProjection;
  task_detail: TaskDetailProjection;
  run_lineage: RunLineage;
  dispatch_context: RunDispatchContext;
  continuation_context?: RunContinuationContext;
  correction_context?: RunCorrectionContext;
  runner: RunPipelineRunner;
};

export type RunResultRecordedPublisher = (
  recorded: ReturnType<typeof recordRunPipelineResult>["recorded"],
) => void;

function runLineageFields(lineage: RunLineage): Record<string, unknown> {
  return {
    run_lineage_kind: lineage.kind,
    run_lineage_attempt: lineage.attempt,
    ...(lineage.kind === "continuation"
      ? {
          parent_activity_ref: lineage.parent_activity_ref,
          root_activity_ref: lineage.root_activity_ref,
        }
      : {}),
  };
}

function runLifecycleFields(input: StartRunForTaskInput): Record<string, unknown> {
  return {
    activity_ref: input.activity_ref,
    task_id: input.task.id,
    trigger: input.dispatch_context.trigger,
    ...runLineageFields(input.run_lineage),
  };
}

function pipelineResultFields(result: RunPipelineResult): Record<string, unknown> {
  if (result.result_kind === "finished") {
    return {
      result_kind: result.result_kind,
      outcome: result.outcome,
      checks: result.checks,
      docs: result.docs,
      changed_path_count: result.changed_paths?.length ?? 0,
      promotion_status: result.promotion?.status,
    };
  }

  if (result.result_kind === "failed") {
    return {
      result_kind: result.result_kind,
      error_code: result.error_code,
      retryable: result.retryable,
      changed_path_count: result.changed_paths?.length ?? 0,
      promotion_status: result.promotion?.status,
    };
  }

  return {
    result_kind: result.result_kind,
    changed_path_count: result.changed_paths?.length ?? 0,
  };
}

function elapsedMs(startedAt: Date, now: () => Date): number {
  return Math.max(0, now().getTime() - startedAt.getTime());
}

function errorCodeFields(error: unknown): Record<string, unknown> {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return { error_code: error.code };
  }

  return {};
}

function runStageSummary(input: StartRunForTaskInput, progress: RunPipelineStageProgress): string {
  return `Running task: ${input.task.title} - ${progress.summary}`;
}

export function startControlPlaneRunForTask(input: {
  runEngine: RunEngine;
  store: HostProjectStore;
  run: StartRunForTaskInput;
  projectContext: Phase5ControlPlaneOptions["projectContext"] | undefined;
  resolveWorkflowRunner: Phase5ControlPlaneOptions["resolveWorkflowRunner"];
  logger?: ControlPlaneLogger | undefined;
  now: () => Date;
  publishRunTransition: (state: RunEngineState) => void;
  publishTaskRunStarted: (task: TaskProjection, activityRef: ActivityRef) => void;
  publishRunResultRecorded: RunResultRecordedPublisher;
}): StartRunResult {
  const lifecycleFields = runLifecycleFields(input.run);
  const logger: ControlPlaneLogger | undefined =
    input.logger === undefined
      ? undefined
      : {
          info: (fields, message) => observeRuntime(() => input.logger?.info(fields, message)),
        };
  const start = input.runEngine.startRun({
    activity_ref: input.run.activity_ref,
    task: input.run.task,
    run_lineage: input.run.run_lineage,
    title: input.run.task.title,
    summary: `Running task: ${input.run.task.title}`,
    now: input.now,
    onTransition: input.publishRunTransition,
    execute: async (context) => {
      const pipelineStartedAt = input.now();
      logger?.info(lifecycleFields, "Run pipeline started");
      let committed: ControlPlaneRunResultRecord | undefined;
      try {
        const workflowRef = input.run.task.created_from_workflow_ref as WorkflowInvocationRef;
        const sourceMessages = materializePromptSourceMessages(
          input.store.db,
          readScratchpadReceiptSourceRefs(input.store.db, workflowRef),
        );
        const clarificationRounds = readCompletedTaskCompileClarificationRounds({
          store: input.store,
          workflowRef,
        });
        const recentReferences =
          input.projectContext === undefined
            ? []
            : materializeWorkflowRecentReferences({
                db: input.store.db,
                workspaceRoot: input.projectContext.workspaceRoot,
                workflowRef,
                now: input.now,
              });
        const language = workflowLanguageContext(input.store.db, {
          workflowRef,
          taskId: input.run.task.id,
          sources: sourceLanguageEvidence(
            input.store.db,
            readScratchpadReceiptSourceRefs(input.store.db, workflowRef),
          ),
        });
        logLanguageContext(logger, language, {
          activity_ref: context.activity_ref,
          task_id: input.run.task.id,
        });
        const pipelineResult = await input.run.runner.runTask({
          communication_language: language,
          activity_ref: context.activity_ref,
          task: input.run.task,
          task_detail: input.run.task_detail,
          run_lineage: input.run.run_lineage,
          dispatch_context: input.run.dispatch_context,
          ...(input.run.continuation_context === undefined
            ? {}
            : { continuation_context: input.run.continuation_context }),
          ...(input.run.correction_context === undefined
            ? {}
            : { correction_context: input.run.correction_context }),
          ...(sourceMessages.length === 0 ? {} : { source_messages: sourceMessages }),
          ...(clarificationRounds.length === 0
            ? {}
            : { clarification_rounds: clarificationRounds }),
          ...(recentReferences.length === 0 ? {} : { recent_references: recentReferences }),
          on_stage: (progress) =>
            context.reportProgress({
              phase: progress.stage,
              summary: runStageSummary(input.run, progress),
              ...(progress.runtime === undefined ? {} : { runtime: progress.runtime }),
            }),
        });
        const resultRecord = recordRunPipelineResult({
          store: input.store,
          activityRef: context.activity_ref,
          task: input.run.task,
          runLineage: input.run.run_lineage,
          pipelineResult,
          now: input.now,
        });
        committed = resultRecord;
        observeRuntime(() => input.publishRunResultRecorded(resultRecord.recorded));
        logger?.info(
          {
            ...lifecycleFields,
            duration_ms: elapsedMs(pipelineStartedAt, input.now),
            ...pipelineResultFields(pipelineResult),
          },
          "Run pipeline completed",
        );

        return resultRecord.terminal;
      } catch (error) {
        // Post-commit notification/logging failure cannot rewrite the canonical outcome.
        if (committed) {
          try {
            logger?.info(
              { ...lifecycleFields, error_name: error instanceof Error ? error.name : "NonError" },
              "Run result notification failed after commit",
            );
          } catch {
            /* Preserve committed truth even if the logger is unavailable. */
          }
          return committed.terminal;
        }
        const resultRecord = recordRunPipelineFailure({
          store: input.store,
          activityRef: context.activity_ref,
          task: input.run.task,
          runLineage: input.run.run_lineage,
          error,
          now: input.now,
        });
        observeRuntime(() => input.publishRunResultRecorded(resultRecord.recorded));
        logger?.info(
          {
            ...lifecycleFields,
            duration_ms: elapsedMs(pipelineStartedAt, input.now),
            error_name: error instanceof Error ? error.name : "NonError",
            ...errorCodeFields(error),
          },
          "Run pipeline failed",
        );

        return resultRecord.terminal;
      }
    },
  });
  if (start.kind === "accepted") {
    logger?.info(lifecycleFields, "Run accepted");
    observeRuntime(() => input.publishTaskRunStarted(input.run.task, input.run.activity_ref));
  } else {
    logger?.info(
      {
        ...lifecycleFields,
        active_activity_ref: start.activity_ref,
      },
      "Run start skipped because another Run is active",
    );
  }

  return start;
}
