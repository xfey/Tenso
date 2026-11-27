import type { RunLineage } from "@tutti/shared/domain";
import type { ActivityRef, TaskId } from "@tutti/shared/ids";
import type { RuntimeFailure, TaskProjection } from "@tutti/shared/schemas/api";

import {
  recordRunNeedsHumanResult,
  recordRunResult,
  type RecordRunNeedsHumanResultResult,
  type RecordRunResultResult,
} from "../collaboration-state/index.js";
import type { HostProjectStore } from "../store/index.js";
import { safeRuntimeFailureSummary } from "../runtime-failures.js";

import type { RunPipelineResult } from "./types.js";

type RecordedRunResult = RecordRunResultResult | RecordRunNeedsHumanResultResult;

type RunEngineTerminalResult = (
  | { kind: "needs_human"; summary: string }
  | { kind: "completed"; summary: string }
  | { kind: "failed"; summary: string }
) & { failure?: RuntimeFailure | undefined };

export type ControlPlaneRunResultRecord = {
  recorded: RecordedRunResult;
  terminal: RunEngineTerminalResult;
};

export function recordRunPipelineResult(input: {
  store: HostProjectStore;
  activityRef: ActivityRef;
  task: TaskProjection;
  runLineage: RunLineage;
  pipelineResult: RunPipelineResult;
  now: () => Date;
}): ControlPlaneRunResultRecord {
  if (input.pipelineResult.result_kind === "needs_human") {
    const recorded = recordRunNeedsHumanResult(input.store.db, {
      activity_ref: input.activityRef,
      task_id: input.task.id as TaskId,
      run_lineage: input.runLineage,
      result: input.pipelineResult,
      now: input.now,
    });

    return {
      recorded,
      terminal: {
        kind: "needs_human",
        summary: input.pipelineResult.summary,
      },
    };
  }

  const recorded = recordRunResult(input.store.db, {
    activity_ref: input.activityRef,
    task_id: input.task.id as TaskId,
    run_lineage: input.runLineage,
    result: input.pipelineResult,
    now: input.now,
  });

  return {
    recorded,
    terminal: {
      kind:
        input.pipelineResult.result_kind === "finished" &&
        input.pipelineResult.outcome === "completed"
          ? "completed"
          : "failed",
      summary: input.pipelineResult.summary,
      ...(input.pipelineResult.failure === undefined
        ? {}
        : { failure: input.pipelineResult.failure }),
    },
  };
}

export function recordRunPipelineFailure(input: {
  store: HostProjectStore;
  activityRef: ActivityRef;
  task: TaskProjection;
  runLineage: RunLineage;
  error: unknown;
  now: () => Date;
}): ControlPlaneRunResultRecord {
  const summary = safeRuntimeFailureSummary("Run", input.error, "run_failed");
  const recorded = recordRunResult(input.store.db, {
    activity_ref: input.activityRef,
    task_id: input.task.id as TaskId,
    run_lineage: input.runLineage,
    result: {
      result_kind: "failed",
      summary,
      error_code: "run_pipeline_failed",
      failure: { code: "internal_error", phase: "unknown" },
      retryable: false,
      promotion: {
        status: "not_attempted",
        summary: "Run failed before promotion.",
      },
    },
    now: input.now,
  });

  return {
    recorded,
    terminal: {
      kind: "failed",
      summary,
      failure: { code: "internal_error", phase: "unknown" },
    },
  };
}
