import { createActivityRef, type ActivityRef, type WorkflowInvocationRef } from "@tutti/shared/ids";
import type { ResultAnchor, WorkflowKind } from "@tutti/shared/domain";
import type {
  ActivityProjection,
  ExecutionActivitySummary,
  ExecutionRuntimeSnapshot,
  ExecutionStatusProjection,
  ProcedureLane,
} from "@tutti/shared/schemas/api";

import { safeRuntimeFailureSummary } from "../runtime-failures.js";
import { observeRuntime } from "../runtime-observation.js";

export type ProcedureTerminalConclusion = {
  kind: "completed" | "failed" | "needs_human";
  summary: string;
  result_anchor?: ResultAnchor;
};

export type ProcedureExecutionContext = {
  activity_ref: ActivityRef;
  workflow_ref: WorkflowInvocationRef;
  workflow_kind: WorkflowKind;
  lane: ProcedureLane;
  reportProgress: (progress: ProcedureProgressUpdate) => void;
};

export type ProcedureProgressUpdate = {
  summary?: string;
  phase?: string;
  runtime?: ExecutionRuntimeSnapshot;
};

export type StartProcedureOptions = {
  workflow_ref: WorkflowInvocationRef;
  workflow_kind: WorkflowKind;
  lane?: ProcedureLane;
  title: string;
  summary: string;
  now?: () => Date;
  execute: (context: ProcedureExecutionContext) => Promise<ProcedureTerminalConclusion>;
  onError?: (input: { context: ProcedureExecutionContext; error: unknown }) => void;
  onTransition?: (state: ProcedureEngineState) => void;
};

export type StartProcedureResult =
  | {
      kind: "accepted";
      activity: ActivityProjection;
    }
  | {
      kind: "already_running";
      activity_ref: ActivityRef;
    };

export type ProcedureEngineState = {
  activity: ActivityProjection;
  execution_status: ExecutionStatusProjection;
  transition_kind: "started" | "progress" | "terminal";
  progress?: ProcedureProgressUpdate;
};

type ActiveProcedure = {
  activity: ActivityProjection;
  lane: ProcedureLane;
  runtime?: ExecutionRuntimeSnapshot;
  promise: Promise<void>;
};

type LastConclusion = NonNullable<ExecutionStatusProjection["last_conclusion"]>;

const DEFAULT_PROCEDURE_LANE: ProcedureLane = "foreground";
const PROCEDURE_LANE_ORDER: ProcedureLane[] = ["foreground", "scratchpad_background"];

export class ProcedureEngine {
  private readonly activeByLane = new Map<ProcedureLane, ActiveProcedure>();
  private lastConclusion: LastConclusion | null = null;
  private readonly now: () => Date;

  private readonly onTransitionError:
    | ((error: unknown, state: ProcedureEngineState) => void)
    | undefined;

  constructor(
    options: {
      now?: () => Date;
      onTransitionError?: (error: unknown, state: ProcedureEngineState) => void;
    } = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.onTransitionError = options.onTransitionError;
  }

  private notify(
    state: ProcedureEngineState,
    callback: StartProcedureOptions["onTransition"],
  ): void {
    observeRuntime(
      () => callback?.(state),
      (error) => this.onTransitionError?.(error, state),
    );
  }

  startProcedure(options: StartProcedureOptions): StartProcedureResult {
    const lane = options.lane ?? DEFAULT_PROCEDURE_LANE;
    const activeInLane = this.activeByLane.get(lane);
    if (activeInLane !== undefined) {
      return {
        kind: "already_running",
        activity_ref: activeInLane.activity.activity_ref as ActivityRef,
      };
    }

    const startedAt = (options.now ?? this.now)().toISOString();
    const activityRef = createActivityRef();
    const activity: ActivityProjection = {
      activity_ref: activityRef,
      activity_kind: "procedure",
      status: "running",
      title: options.title,
      summary: options.summary,
      workflow_ref: options.workflow_ref,
      workflow_kind: options.workflow_kind,
      lane,
      started_at: startedAt,
      result_anchor: {
        kind: "workflow",
        workflow_ref: options.workflow_ref,
      },
    };

    const context: ProcedureExecutionContext = {
      activity_ref: activityRef,
      workflow_ref: options.workflow_ref,
      workflow_kind: options.workflow_kind,
      lane,
      reportProgress: (progress) =>
        this.updateActiveProgress(activityRef, lane, progress, options.onTransition),
    };
    const run = async () => {
      try {
        const conclusion = await options.execute(context);
        this.finishActive(activityRef, lane, conclusion, options.onTransition);
      } catch (error) {
        try {
          options.onError?.({ context, error });
        } catch {
          // Logging hooks must not change Procedure terminal semantics.
        }
        this.finishActive(
          activityRef,
          lane,
          {
            kind: "failed",
            summary: safeRuntimeFailureSummary("Procedure", error, "procedure_failed"),
          },
          options.onTransition,
        );
      }
    };

    const promise = Promise.resolve().then(run);
    this.activeByLane.set(lane, { activity, lane, promise });
    this.notify(this.stateForActivity(activity, "started"), options.onTransition);

    return {
      kind: "accepted",
      activity,
    };
  }

  getActiveProcedures(): ActivityProjection[] {
    return this.orderedActiveProcedures().map((active) => active.activity);
  }

  getExecutionStatus(): ExecutionStatusProjection {
    const active = this.primaryActiveProcedure();
    if (active !== null) {
      const activeActivities = this.orderedActiveProcedures().map((entry) =>
        executionActivityFromProcedure(entry.activity),
      );
      const status: ExecutionStatusProjection = {
        status: "running",
        summary: active.activity.summary,
        active_activity: executionActivityFromProcedure(active.activity),
        active_activities: activeActivities,
        updated_at: this.now().toISOString(),
      };
      if (active.runtime !== undefined) {
        status.runtime = active.runtime;
      }

      return status;
    }

    const idle: ExecutionStatusProjection = {
      status: "idle",
      summary: "Idle",
      updated_at: this.now().toISOString(),
    };
    if (this.lastConclusion !== null) {
      idle.last_conclusion = this.lastConclusion;
    }

    return idle;
  }

  async waitForIdle(): Promise<void> {
    while (this.activeByLane.size > 0) {
      await Promise.all(this.orderedActiveProcedures().map((active) => active.promise));
    }
  }

  async waitForLaneIdle(lane: ProcedureLane): Promise<void> {
    while (this.activeByLane.has(lane)) {
      await this.activeByLane.get(lane)?.promise;
    }
  }

  private stateForActivity(
    activity: ActivityProjection,
    transitionKind: ProcedureEngineState["transition_kind"],
    progress?: ProcedureProgressUpdate,
  ): ProcedureEngineState {
    const state: ProcedureEngineState = {
      activity,
      execution_status: this.getExecutionStatus(),
      transition_kind: transitionKind,
    };
    if (progress !== undefined) {
      state.progress = progress;
    }

    return state;
  }

  private updateActiveProgress(
    activityRef: ActivityRef,
    lane: ProcedureLane,
    progress: ProcedureProgressUpdate,
    onTransition: StartProcedureOptions["onTransition"],
  ): void {
    const active = this.activeByLane.get(lane);
    if (active === undefined || active.activity.activity_ref !== activityRef) {
      return;
    }

    if (progress.summary !== undefined) {
      active.activity.summary = progress.summary;
    }
    if (progress.runtime !== undefined) {
      active.runtime = progress.runtime;
    } else if (progress.phase !== undefined && active.runtime !== undefined) {
      active.runtime = {
        ...active.runtime,
        stage_id: progress.phase,
      };
    }
    this.notify(this.stateForActivity(active.activity, "progress", progress), onTransition);
  }

  private finishActive(
    activityRef: ActivityRef,
    lane: ProcedureLane,
    conclusion: ProcedureTerminalConclusion,
    onTransition: StartProcedureOptions["onTransition"],
  ): void {
    const active = this.activeByLane.get(lane);
    if (active === undefined || active.activity.activity_ref !== activityRef) {
      return;
    }

    const endedAt = this.now().toISOString();
    const status =
      conclusion.kind === "completed"
        ? "finished"
        : conclusion.kind === "needs_human"
          ? "needs_human"
          : "failed";
    active.activity.status = status;
    active.activity.summary = conclusion.summary;
    active.activity.ended_at = endedAt;
    if (conclusion.result_anchor !== undefined) {
      active.activity.result_anchor = conclusion.result_anchor;
    }
    this.lastConclusion = {
      kind: conclusion.kind,
      summary: conclusion.summary,
      activity_ref: activityRef,
      ...(active.activity.workflow_ref === undefined
        ? {}
        : { workflow_ref: active.activity.workflow_ref }),
      occurred_at: endedAt,
    };
    this.activeByLane.delete(lane);
    this.notify(
      {
        activity: active.activity,
        execution_status: this.getExecutionStatus(),
        transition_kind: "terminal",
      },
      onTransition,
    );
  }

  private primaryActiveProcedure(): ActiveProcedure | null {
    for (const lane of PROCEDURE_LANE_ORDER) {
      const active = this.activeByLane.get(lane);
      if (active !== undefined) {
        return active;
      }
    }

    return null;
  }

  private orderedActiveProcedures(): ActiveProcedure[] {
    return PROCEDURE_LANE_ORDER.flatMap((lane) => {
      const active = this.activeByLane.get(lane);
      return active === undefined ? [] : [active];
    });
  }
}

function executionActivityFromProcedure(activity: ActivityProjection): ExecutionActivitySummary {
  return {
    activity_ref: activity.activity_ref,
    activity_kind: "procedure",
    ...(activity.workflow_ref === undefined ? {} : { workflow_ref: activity.workflow_ref }),
    ...(activity.workflow_kind === undefined ? {} : { workflow_kind: activity.workflow_kind }),
    ...(activity.lane === undefined ? {} : { lane: activity.lane }),
    ...(activity.started_at === undefined ? {} : { started_at: activity.started_at }),
  };
}
