import { createActivityRef, type ActivityRef, type TaskId } from "@tutti/shared/ids";
import type { RunLineage } from "@tutti/shared/domain";
import type {
  RuntimeFailure,
  ActivityProjection,
  ExecutionRuntimeSnapshot,
  ExecutionStatusProjection,
  TaskProjection,
} from "@tutti/shared/schemas/api";

import { safeRuntimeFailureSummary } from "../runtime-failures.js";
import { observeRuntime } from "../runtime-observation.js";

export type RunTerminalConclusion = (
  | {
      kind: "completed";
      summary: string;
    }
  | {
      kind: "needs_human";
      summary: string;
    }
  | {
      kind: "failed";
      summary: string;
    }
) & { failure?: RuntimeFailure | undefined };

export type RunExecutionContext = {
  activity_ref: ActivityRef;
  task_id: TaskId;
  run_lineage: RunLineage;
  reportProgress: (progress: RunProgressUpdate) => void;
};

export type RunProgressUpdate = {
  summary: string;
  phase?: string;
  runtime?: ExecutionRuntimeSnapshot;
};

export type StartRunOptions = {
  activity_ref?: ActivityRef;
  task: TaskProjection;
  run_lineage: RunLineage;
  title: string;
  summary: string;
  now?: () => Date;
  execute: (context: RunExecutionContext) => Promise<RunTerminalConclusion>;
  onTransition?: (state: RunEngineState) => void;
};

export type StartRunResult =
  | {
      kind: "accepted";
      activity: ActivityProjection;
    }
  | {
      kind: "already_running";
      activity_ref: ActivityRef;
    };

export type RunEngineState = {
  activity: ActivityProjection;
  execution_status: ExecutionStatusProjection;
  transition_kind: "started" | "progress" | "terminal";
  progress?: RunProgressUpdate;
};

type ActiveRun = {
  activity: ActivityProjection;
  task: TaskProjection;
  runtime?: ExecutionRuntimeSnapshot;
  promise: Promise<void>;
};

type LastConclusion = NonNullable<ExecutionStatusProjection["last_conclusion"]>;

export class RunEngine {
  private active: ActiveRun | null = null;
  private lastConclusion: LastConclusion | null = null;
  private readonly now: () => Date;

  private readonly onTransitionError: ((error: unknown, state: RunEngineState) => void) | undefined;

  constructor(
    options: {
      now?: () => Date;
      onTransitionError?: (error: unknown, state: RunEngineState) => void;
    } = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.onTransitionError = options.onTransitionError;
  }

  private notify(state: RunEngineState, callback: StartRunOptions["onTransition"]): void {
    observeRuntime(
      () => callback?.(state),
      (error) => this.onTransitionError?.(error, state),
    );
  }

  startRun(options: StartRunOptions): StartRunResult {
    if (this.active !== null) {
      return {
        kind: "already_running",
        activity_ref: this.active.activity.activity_ref as ActivityRef,
      };
    }

    const startedAt = (options.now ?? this.now)().toISOString();
    const activityRef = options.activity_ref ?? createActivityRef();
    const activity: ActivityProjection = {
      activity_ref: activityRef,
      activity_kind: "run",
      status: "running",
      title: options.title,
      summary: options.summary,
      task_id: options.task.id,
      run_lineage: options.run_lineage,
      started_at: startedAt,
      result_anchor: {
        kind: "task",
        task_id: options.task.id,
      },
    };

    const context: RunExecutionContext = {
      activity_ref: activityRef,
      task_id: options.task.id as TaskId,
      run_lineage: options.run_lineage,
      reportProgress: (progress) =>
        this.updateActiveProgress(activityRef, progress, options.onTransition),
    };
    const run = async () => {
      try {
        const conclusion = await options.execute(context);
        this.finishActive(activityRef, conclusion, options.onTransition);
      } catch (error) {
        this.finishActive(
          activityRef,
          {
            kind: "failed",
            summary: safeRuntimeFailureSummary("Run", error, "run_failed"),
          },
          options.onTransition,
        );
      }
    };

    const promise = Promise.resolve().then(run);
    this.active = { activity, task: options.task, promise };
    this.notify(this.state("started"), options.onTransition);

    return {
      kind: "accepted",
      activity,
    };
  }

  getExecutionStatus(): ExecutionStatusProjection {
    if (this.active !== null) {
      const status: ExecutionStatusProjection = {
        status: "running",
        summary: this.active.activity.summary,
        active_task: this.active.task,
        active_activity: {
          activity_ref: this.active.activity.activity_ref,
          activity_kind: "run",
          ...(this.active.activity.started_at === undefined
            ? {}
            : { started_at: this.active.activity.started_at }),
        },
        updated_at: this.now().toISOString(),
      };
      if (this.active.runtime !== undefined) {
        status.runtime = this.active.runtime;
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
    while (this.active !== null) {
      await this.active.promise;
    }
  }

  private state(
    transitionKind: RunEngineState["transition_kind"],
    progress?: RunProgressUpdate,
  ): RunEngineState {
    if (this.active === null) {
      throw new Error("Run engine has no active run");
    }

    const state: RunEngineState = {
      activity: this.active.activity,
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
    progress: RunProgressUpdate,
    onTransition: StartRunOptions["onTransition"],
  ): void {
    const active = this.active;
    if (active === null || active.activity.activity_ref !== activityRef) {
      return;
    }

    active.activity.summary = progress.summary;
    if (progress.runtime !== undefined) {
      active.runtime = progress.runtime;
    } else if (progress.phase !== undefined && active.runtime !== undefined) {
      active.runtime = {
        ...active.runtime,
        stage_id: progress.phase,
      };
    }
    this.notify(this.state("progress", progress), onTransition);
  }

  private finishActive(
    activityRef: ActivityRef,
    conclusion: RunTerminalConclusion,
    onTransition: StartRunOptions["onTransition"],
  ): void {
    const active = this.active;
    if (active === null || active.activity.activity_ref !== activityRef) {
      return;
    }

    const endedAt = this.now().toISOString();
    active.activity.status =
      conclusion.kind === "completed"
        ? "finished"
        : conclusion.kind === "needs_human"
          ? "needs_human"
          : "failed";
    active.activity.summary = conclusion.summary;
    active.activity.ended_at = endedAt;
    this.lastConclusion = {
      kind: conclusion.kind,
      summary: conclusion.summary,
      ...(conclusion.failure === undefined ? {} : { failure: conclusion.failure }),
      task_id: active.task.id,
      activity_ref: activityRef,
      occurred_at: endedAt,
    };
    this.active = null;
    this.notify(
      {
        activity: active.activity,
        execution_status: this.getExecutionStatus(),
        transition_kind: "terminal",
      },
      onTransition,
    );
  }
}
