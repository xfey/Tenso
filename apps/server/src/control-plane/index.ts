import { observeRuntime } from "../runtime-observation.js";
import { procedureExecutionErrorFields } from "../providers/error-diagnostics.js";
import { startRunFromFollowUp } from "./follow-up-run.js";
import { HostCollaborationLifecycle } from "./collaboration-lifecycle.js";
import type { CollaborationLifecycleCommand } from "@tutti/shared/schemas/internal";
import {
  type ActivityRef,
  type ClarificationRoundRef,
  type IdempotencyKey,
  type TaskId,
  type WorkflowInvocationRef,
} from "@tutti/shared/ids";
import type { TrustedCollaborationAuthor } from "../collaboration-ingestion/types.js";
import type { WorkflowKind } from "@tutti/shared/domain";
import type {
  ExecutionStatusProjection,
  MessageProjection,
  ContextSyncDisposition,
  ContextSyncResult,
  RefreshScratchpadDisposition,
  RefreshScratchpadResult,
  RunSchedulerNowDisposition,
  RunSchedulerNowPayload,
  RetryTaskDisposition,
  RetryTaskPayload,
  RefreshReferenceSummariesDisposition,
  RefreshReferenceSummariesPayload,
  RefreshReferenceSummariesResult,
  SendClarificationRoundMessageDisposition,
  SendClarificationRoundMessagePayload,
  SendClarificationRoundMessageResult,
  SubmitClarificationRoundDisposition,
  SubmitClarificationRoundPayload,
  SubmitClarificationRoundResult,
  SubmitWorklistDisposition,
  SubmitWorklistPayload,
  SubmitWorklistResult,
  TaskProjection,
  ProcedureLane,
} from "@tutti/shared/schemas/api";

import {
  readActiveClarificationProjection,
  readActiveTaskCompileContext,
  markScratchpadRefreshSucceeded,
  readPendingTaskCompileSubmission,
  readTaskDetailProjection,
  readTaskProjectionByActivityRef,
  readScratchpadSourceState,
} from "../collaboration-state/index.js";
import { ProcedureEngine, type ProcedureEngineState } from "../procedure-engine/index.js";
import { RunEngine, type RunEngineState } from "../run-engine/index.js";
import type { HostProjectStore } from "../store/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import {
  WorkspaceOpsError,
  isReferenceFilePath,
  readReferenceSummaryTargets,
} from "../workspace-ops/index.js";
import type {
  ProcedureWorkflowRunnerResolver,
  ContextSyncWorkflowTrigger,
} from "./workflows/index.js";
import type {
  ControlPlaneCommandResult,
  ControlPlaneLogger,
  Phase5ControlPlaneOptions,
  RunPipelineResolver,
  StartupRecoveryOptions,
  StartupRecoveryResult,
} from "./types.js";
import {
  publishProcedureTransition as publishProcedureTransitionEvent,
  publishRunResultRecorded as publishRunResultRecordedEvent,
  publishRunTransition as publishRunTransitionEvent,
  publishTaskRunStarted as publishTaskRunStartedEvent,
} from "./event-publishers.js";
import { startContextSyncAnalysisProcedure } from "./context-sync.js";
import { startReferenceSummaryRefreshProcedure } from "./reference-summary-refresh.js";
import { runControlPlaneStartupRecovery } from "./startup-recovery.js";
import { reconcileFailedProcedures } from "./failure-reconciliation.js";
import { readControlPlaneExecutionStatus } from "./execution-status.js";
import { ScratchpadAutoRefreshScheduler } from "./scratchpad-auto-refresh.js";
import { startControlPlaneScratchpadRefresh } from "./scratchpad-refresh-start.js";
import { shouldUseMessageAsScratchpadSource } from "./scratchpad-source-messages.js";
import {
  resumeControlPlaneTaskCompileChain,
  resumePendingTaskCompileSubmission,
  startControlPlaneTaskCompile,
} from "./task-compile-start.js";
import { startControlPlaneTaskCompileContinuation } from "./task-compile-continuation.js";
import { startControlPlaneTaskBoundFollowUpCheck } from "./follow-up-start.js";
import {
  runControlPlaneSchedulerForTaskArrival,
  runControlPlaneSchedulerNow,
} from "./run-scheduler.js";
import { startControlPlaneRunForTask, type StartRunForTaskInput } from "./run-start.js";
import { retryControlPlaneTask } from "./run-retry.js";
import {
  enqueueClarificationSuccessorIntent,
  runSendClarificationRoundMessage,
  runSubmitClarificationRound,
} from "./clarification-commands.js";
import type { ControlPlaneIntent } from "./dispatch-intents.js";
import {
  ControlPlaneIntentDispatcher,
  type IntentRuntimeStartResult,
  type IntentRuntimeTerminal,
} from "./intent-dispatcher.js";
import {
  emitTaskCompletedResultMessage,
  emitTaskFailedResultMessage,
} from "./worklist-terminal-feedback.js";

type ActiveActivity = {
  activity_ref: ActivityRef;
  activity_kind: "run" | "procedure";
  lane?: ProcedureLane;
  workflow_kind?: WorkflowKind;
  workflow_ref?: WorkflowInvocationRef;
};

export type {
  ControlPlaneCommandResult,
  ControlPlaneLogger,
  Phase5ControlPlaneOptions,
  RunCorrectionContext,
  RunContinuationContext,
  RunDispatchContext,
  RunDispatchTrigger,
  RunPipelineInput,
  RunPipelineResolution,
  RunPipelineResolver,
  RunPipelineResult,
  RunPipelineRunner,
  StartupRecoveryOptions,
  StartupRecoveryResult,
  TrustedHumanAuthor,
} from "./types.js";

export class Phase5ControlPlane {
  private readonly engine: ProcedureEngine;
  private readonly runEngine: RunEngine;
  private readonly store: HostProjectStore;
  private readonly events: WorkspaceEventBus;
  private readonly resolveWorkflowRunner: ProcedureWorkflowRunnerResolver;
  private readonly resolveRunPipeline: RunPipelineResolver | undefined;
  private readonly readMainlineStatus: Phase5ControlPlaneOptions["readMainlineStatus"] | undefined;
  private readonly readActiveApproval: Phase5ControlPlaneOptions["readActiveApproval"] | undefined;
  private readonly logger: ControlPlaneLogger | undefined;
  private readonly projectContext: Phase5ControlPlaneOptions["projectContext"] | undefined;
  private readonly runLifecycle: Phase5ControlPlaneOptions["runLifecycle"] | undefined;
  private readonly now: () => Date;
  private readonly scratchpadAutoRefreshScheduler: ScratchpadAutoRefreshScheduler;
  private readonly intentDispatcher: ControlPlaneIntentDispatcher;
  private readonly pendingReferenceSummaryPaths = new Set<string>();
  private readonly referenceSummaryWaiters = new Map<
    ActivityRef,
    Array<(state: ProcedureEngineState) => void>
  >();
  private pendingAllReferenceSummaries = false;
  private referenceSummaryStartScheduled = false;
  private closing = false;
  private readonly pendingRunInputs = new Map<ActivityRef, StartRunForTaskInput>();
  private readonly runIntentTerminals = new Map<
    ActivityRef,
    (result?: IntentRuntimeTerminal) => void
  >();
  private lastRecoveryConclusion: NonNullable<ExecutionStatusProjection["last_conclusion"]> | null =
    null;

  readonly collaboration: HostCollaborationLifecycle;

  constructor(options: Phase5ControlPlaneOptions) {
    this.store = options.store;
    this.events = options.events;
    this.resolveWorkflowRunner = options.resolveWorkflowRunner;
    this.resolveRunPipeline = options.resolveRunPipeline;
    this.readMainlineStatus = options.readMainlineStatus;
    this.readActiveApproval = options.readActiveApproval;
    this.logger =
      options.logger === undefined
        ? undefined
        : {
            info: (fields, message) => observeRuntime(() => options.logger?.info(fields, message)),
          };
    this.projectContext = options.projectContext;
    this.runLifecycle = options.runLifecycle;
    this.now = options.now ?? (() => new Date());
    this.collaboration = new HostCollaborationLifecycle(
      this.store,
      options.projectSurface === "feishu",
      this.now,
    );
    const onTransitionError = (error: unknown, state: ProcedureEngineState | RunEngineState) => {
      this.logger?.info(
        {
          activity_ref: state.activity.activity_ref,
          transition_kind: state.transition_kind,
          ...procedureExecutionErrorFields(error),
        },
        "Runtime transition notification failed",
      );
    };
    this.engine = new ProcedureEngine({ now: this.now, onTransitionError });
    this.runEngine = new RunEngine({ now: this.now, onTransitionError });
    this.scratchpadAutoRefreshScheduler = new ScratchpadAutoRefreshScheduler({
      store: this.store,
      onError: (error) =>
        this.logger?.info(procedureExecutionErrorFields(error), "Scratchpad scheduler failed"),
      now: this.now,
      canStartWork: () => this.collaboration.canStartWork(),
      readScratchpadRefreshBlocker: () => this.readScratchpadRefreshBlocker(),
      startScratchpadRefresh: () => this.startScratchpadRefresh({ lane: "scratchpad_background" }),
    });
    this.intentDispatcher = new ControlPlaneIntentDispatcher({
      store: this.store,
      now: this.now,
      canDispatch: () => this.collaboration.canStartWork(),
      handler: (intent, runtime) => this.dispatchDurableIntent(intent, runtime),
      onError: (error) =>
        this.logger?.info(procedureExecutionErrorFields(error), "Intent reconciliation failed"),
      reconcile: () => {
        if (reconcileFailedProcedures({ store: this.store, events: this.events, now: this.now })) {
          this.scratchpadAutoRefreshScheduler.notifyActivityChanged();
        }
      },
    });
  }

  handleCollaborationLifecycle(command: CollaborationLifecycleCommand) {
    const result = this.collaboration.handle(command);
    if (this.collaboration.canStartWork()) {
      this.intentDispatcher.wake();
      this.scratchpadAutoRefreshScheduler.notifyActivityChanged();
    }
    return {
      ...result,
      pending_tasks:
        this.store.db
          .prepare<[], { n: number }>("SELECT count(*) AS n FROM tasks WHERE status='todo'")
          .get()?.n ?? 0,
    };
  }

  getExecutionStatus(): ExecutionStatusProjection {
    return readControlPlaneExecutionStatus({
      procedureEngine: this.engine,
      runEngine: this.runEngine,
      store: this.store,
      lastRecoveryConclusion: this.lastRecoveryConclusion,
      ...(this.readActiveApproval === undefined
        ? {}
        : { readActiveApproval: this.readActiveApproval }),
      now: this.now,
    });
  }

  runSchedulerNow(
    payload: RunSchedulerNowPayload = {},
  ): ControlPlaneCommandResult<RunSchedulerNowDisposition, never> {
    if (!this.collaboration.canStartWork()) return { disposition: { kind: "nothing_to_run" } };
    return runControlPlaneSchedulerNow({
      store: this.store,
      payload,
      resolveRunPipeline: this.resolveRunPipeline,
      readMainlineStatus: this.readMainlineStatus,
      readSchedulerBlocker: () => this.readSchedulerBlocker(),
      startRunForTask: (runInput) => this.startRunForTask(runInput),
      now: this.now,
    });
  }

  retryTask(
    taskId: TaskId,
    payload: RetryTaskPayload,
  ): ControlPlaneCommandResult<RetryTaskDisposition, never> {
    this.collaboration.assertCanStartWork();
    return retryControlPlaneTask({
      store: this.store,
      taskId,
      payload,
      resolveRunPipeline: this.resolveRunPipeline,
      readActiveActivity: () => this.readSchedulerBlocker(),
      startRunForTask: (runInput) => {
        void this.startRunForTask(runInput);
      },
      now: this.now,
    });
  }

  runStartupRecovery(options: StartupRecoveryOptions = {}): StartupRecoveryResult {
    const recovered = runControlPlaneStartupRecovery({
      store: this.store,
      events: this.events,
      options,
      now: this.now,
      getExecutionStatus: () => this.getExecutionStatus(),
      setLastRecoveryConclusion: (conclusion) => {
        this.lastRecoveryConclusion = conclusion;
      },
      enqueueSealedRound: (sealed, roundId) => {
        const ensured = enqueueClarificationSuccessorIntent(this.store.db, {
          owner: sealed.thread.owner,
          roundId,
          now: this.now,
        }).intent;
        return (
          ensured.state === "pending" || ensured.state === "claimed" || ensured.state === "running"
        );
      },
    });
    this.intentDispatcher.start();
    return recovered;
  }

  startScratchpadRefresh(
    options: { lane?: ProcedureLane } = {},
  ): ControlPlaneCommandResult<RefreshScratchpadDisposition, RefreshScratchpadResult> {
    this.collaboration.assertCanStartWork();
    return startControlPlaneScratchpadRefresh({
      engine: this.engine,
      store: this.store,
      events: this.events,
      resolveWorkflowRunner: this.resolveWorkflowRunner,
      projectContext: this.projectContext,
      ...(options.lane === undefined ? {} : { lane: options.lane }),
      logger: this.logger,
      now: this.now,
      publishProcedureTransition: (state) => this.publishProcedureTransition(state),
    });
  }

  notifyScratchpadSourceChanged(message: MessageProjection): void {
    if (!shouldUseMessageAsScratchpadSource(message)) {
      return;
    }
    this.scratchpadAutoRefreshScheduler.notifySourceChanged();
  }

  beginShutdown(): void {
    if (this.closing) {
      return;
    }
    this.closing = true;
    this.scratchpadAutoRefreshScheduler.dispose();
    this.pendingAllReferenceSummaries = false;
    this.pendingReferenceSummaryPaths.clear();
    this.intentDispatcher.dispose();
  }

  dispose(): Promise<void> {
    this.beginShutdown();
    return this.waitForIdle();
  }

  async waitForRepoInspectionIdle(onBlocked?: (blocker: ActiveActivity) => void): Promise<void> {
    for (;;) {
      const waits: Promise<void>[] = [];
      const run = this.readActiveRun();
      const procedure = this.readActiveForegroundProcedure();
      if (run !== null) {
        onBlocked?.(run);
        waits.push(this.runEngine.waitForIdle());
      }
      if (procedure !== null) {
        onBlocked?.(procedure);
        waits.push(this.engine.waitForLaneIdle("foreground"));
      }
      if (waits.length === 0) {
        return;
      }
      await Promise.all(waits);
    }
  }

  startTaskCompile(
    payload: SubmitWorklistPayload,
  ): ControlPlaneCommandResult<SubmitWorklistDisposition, SubmitWorklistResult> {
    this.collaboration.assertCanStartWork();
    const activeRun = this.readActiveRun();
    if (activeRun !== null) {
      return {
        disposition: {
          kind: "already_running",
          activity_ref: activeRun.activity_ref,
        },
      };
    }
    let tasksAdded = false;
    return startControlPlaneTaskCompile({
      engine: this.engine,
      store: this.store,
      events: this.events,
      payload,
      resolveWorkflowRunner: this.resolveWorkflowRunner,
      projectContext: this.projectContext,
      logger: this.logger,
      now: this.now,
      publishProcedureTransition: (state) => {
        this.publishProcedureTransition(state);
        if (
          !this.closing &&
          tasksAdded &&
          state.activity.status === "finished" &&
          state.activity.workflow_kind === "task_compile"
        ) {
          this.tryRunTaskArrivalScheduler();
        }
      },
      registerReferenceSummaryWaiter: (activityRef, waiter) => {
        const existing = this.referenceSummaryWaiters.get(activityRef) ?? [];
        existing.push(waiter);
        this.referenceSummaryWaiters.set(activityRef, existing);
      },
      onTasksAdded: () => {
        tasksAdded = true;
      },
      shouldContinue: () => !this.closing && this.collaboration.canStartWork(),
    });
  }

  startContextSyncAnalysis(): ControlPlaneCommandResult<ContextSyncDisposition, ContextSyncResult> {
    return this.startContextSync({ kind: "manual" });
  }

  private startContextSync(
    trigger: ContextSyncWorkflowTrigger,
  ): ControlPlaneCommandResult<ContextSyncDisposition, ContextSyncResult> {
    this.collaboration.assertCanStartWork();
    return startContextSyncAnalysisProcedure({
      engine: this.engine,
      store: this.store,
      events: this.events,
      trigger,
      resolveWorkflowRunner: this.resolveWorkflowRunner,
      readActiveActivity: () => this.readSchedulerBlocker(),
      projectContext: this.projectContext,
      logger: this.logger,
      now: this.now,
      publishProcedureTransition: (state) => this.publishProcedureTransition(state),
    });
  }

  startReferenceSummaryRefresh(
    payload: RefreshReferenceSummariesPayload = {},
  ): ControlPlaneCommandResult<
    RefreshReferenceSummariesDisposition,
    RefreshReferenceSummariesResult
  > {
    if (payload.paths === undefined) {
      this.pendingAllReferenceSummaries = false;
      this.pendingReferenceSummaryPaths.clear();
      if (this.projectContext === undefined) {
        this.pendingAllReferenceSummaries = true;
      } else {
        try {
          for (const target of readReferenceSummaryTargets({
            workspaceRoot: this.projectContext.workspaceRoot,
            now: this.now,
          })) {
            this.pendingReferenceSummaryPaths.add(target.path);
          }
        } catch (error) {
          if (!(error instanceof WorkspaceOpsError && error.code === "not_found")) {
            throw error;
          }
        }
      }
    } else {
      for (const path of payload.paths) {
        this.pendingReferenceSummaryPaths.add(path);
      }
    }

    return this.tryStartPendingReferenceSummaryRefresh();
  }

  private tryStartPendingReferenceSummaryRefresh(): ControlPlaneCommandResult<
    RefreshReferenceSummariesDisposition,
    RefreshReferenceSummariesResult
  > {
    this.collaboration.assertCanStartWork();
    const refreshAll = this.pendingAllReferenceSummaries;
    const paths = refreshAll ? undefined : [...this.pendingReferenceSummaryPaths];
    const result = startReferenceSummaryRefreshProcedure({
      engine: this.engine,
      store: this.store,
      events: this.events,
      ...(paths === undefined ? {} : { paths }),
      resolveWorkflowRunner: this.resolveWorkflowRunner,
      readActiveActivity: () => this.readSchedulerBlocker(),
      projectContext: this.projectContext,
      logger: this.logger,
      now: this.now,
      onTargetsPersisted: (targets) => {
        for (const target of targets) {
          this.pendingReferenceSummaryPaths.delete(target.path);
        }
      },
      publishProcedureTransition: (state) => this.publishProcedureTransition(state),
    });
    if (result.disposition.kind !== "already_running") {
      if (refreshAll) {
        this.pendingAllReferenceSummaries = false;
        this.pendingReferenceSummaryPaths.clear();
      } else {
        for (const path of paths ?? []) {
          this.pendingReferenceSummaryPaths.delete(path);
        }
      }
    }

    return result;
  }

  sendClarificationRoundMessage(
    roundId: ClarificationRoundRef,
    payload: SendClarificationRoundMessagePayload,
    author: TrustedCollaborationAuthor,
  ): ControlPlaneCommandResult<
    SendClarificationRoundMessageDisposition,
    SendClarificationRoundMessageResult
  > {
    return runSendClarificationRoundMessage({
      store: this.store,
      events: this.events,
      roundId,
      payload,
      author,
      now: this.now,
    });
  }

  submitClarificationRound(
    roundId: ClarificationRoundRef,
    payload: SubmitClarificationRoundPayload,
    commandId: IdempotencyKey,
  ): ControlPlaneCommandResult<
    SubmitClarificationRoundDisposition,
    SubmitClarificationRoundResult
  > {
    return runSubmitClarificationRound({
      store: this.store,
      events: this.events,
      roundId,
      payload,
      commandId,
      now: this.now,
      wakeIntentDispatcher: () => this.intentDispatcher.wake(),
    });
  }

  async waitForIdle(): Promise<void> {
    while (true) {
      await this.engine.waitForIdle();
      await this.runEngine.waitForIdle();
      await Promise.resolve();
      if (
        this.readAnyActiveActivity() === null &&
        (this.closing ||
          !this.collaboration.canStartWork() ||
          !this.hasPendingReferenceSummaryRefresh())
      ) {
        return;
      }
      if (!this.closing) {
        this.schedulePendingReferenceSummaryRefresh();
      }
    }
  }

  private hasPendingReferenceSummaryRefresh(): boolean {
    return this.pendingAllReferenceSummaries || this.pendingReferenceSummaryPaths.size !== 0;
  }

  private schedulePendingReferenceSummaryRefresh(): void {
    if (
      this.closing ||
      !this.collaboration.canStartWork() ||
      !this.hasPendingReferenceSummaryRefresh() ||
      this.referenceSummaryStartScheduled
    ) {
      return;
    }
    this.referenceSummaryStartScheduled = true;
    queueMicrotask(() => {
      this.referenceSummaryStartScheduled = false;
      if (
        !this.closing &&
        this.collaboration.canStartWork() &&
        this.hasPendingReferenceSummaryRefresh()
      ) {
        void this.tryStartPendingReferenceSummaryRefresh();
      }
    });
  }

  private startRunForTask(input: StartRunForTaskInput) {
    this.pendingRunInputs.set(input.activity_ref, input);
    const result = startControlPlaneRunForTask({
      runEngine: this.runEngine,
      store: this.store,
      run: input,
      projectContext: this.projectContext,
      resolveWorkflowRunner: this.resolveWorkflowRunner,
      logger: this.logger,
      now: this.now,
      publishRunTransition: (state) => {
        try {
          this.publishRunTransition(state);
        } finally {
          if (state.transition_kind === "terminal")
            observeRuntime(() => this.runLifecycle?.settled());
        }
      },
      publishTaskRunStarted: (task, activityRef) => this.publishTaskRunStarted(task, activityRef),
      publishRunResultRecorded: (recorded) => this.publishRunResultRecorded(recorded),
    });
    if (result.kind === "accepted") {
      observeRuntime(() => this.runLifecycle?.started());
    }
    this.intentDispatcher.wake();
    return result;
  }

  private readActiveRun(): ActiveActivity | null {
    const runStatus = this.runEngine.getExecutionStatus();
    if (runStatus.status !== "idle" && runStatus.active_activity !== undefined) {
      return {
        activity_ref: runStatus.active_activity.activity_ref as ActivityRef,
        activity_kind: runStatus.active_activity.activity_kind,
      };
    }

    return null;
  }

  private readActiveProcedures(): ActiveActivity[] {
    return this.engine.getActiveProcedures().map((activity) => ({
      activity_ref: activity.activity_ref as ActivityRef,
      activity_kind: "procedure" as const,
      lane: activity.lane ?? "foreground",
      ...(activity.workflow_kind === undefined ? {} : { workflow_kind: activity.workflow_kind }),
      ...(activity.workflow_ref === undefined
        ? {}
        : { workflow_ref: activity.workflow_ref as WorkflowInvocationRef }),
    }));
  }

  private readActiveForegroundProcedure(): ActiveActivity | null {
    return (
      this.readActiveProcedures().find((activity) => {
        return activity.lane === "foreground";
      }) ?? null
    );
  }

  private readActiveScratchpadRefreshProcedure(): ActiveActivity | null {
    return (
      this.readActiveProcedures().find((activity) => {
        return activity.workflow_kind === "scratchpad_refresh";
      }) ?? null
    );
  }

  private readAnyActiveActivity(): ActiveActivity | null {
    const activeRun = this.readActiveRun();
    if (activeRun !== null) {
      return activeRun;
    }

    return this.readActiveProcedures()[0] ?? null;
  }

  private readSchedulerBlocker(): ActiveActivity | null {
    const activeRun = this.readActiveRun();
    if (activeRun !== null) {
      return activeRun;
    }

    return this.readActiveForegroundProcedure();
  }

  private readScratchpadRefreshBlocker(): ActiveActivity | null {
    const activeScratchpadRefresh = this.readActiveScratchpadRefreshProcedure();
    if (activeScratchpadRefresh !== null) {
      return activeScratchpadRefresh;
    }

    const foreground = this.readActiveForegroundProcedure();
    if (foreground === null) {
      return null;
    }
    const activeContext = readActiveTaskCompileContext(this.store.db);
    if (
      activeContext !== null &&
      (foreground.workflow_kind === "project_context_bootstrap" ||
        (foreground.workflow_kind === "task_compile" &&
          foreground.workflow_ref === activeContext.workflow_ref))
    ) {
      return null;
    }

    return foreground;
  }

  private publishTaskRunStarted(task: TaskProjection, activityRef: ActivityRef): void {
    publishTaskRunStartedEvent(this.events, task, activityRef);
  }

  private publishRunResultRecorded(recorded: Parameters<typeof publishRunResultRecordedEvent>[1]) {
    publishRunResultRecordedEvent(this.events, recorded);
  }

  private publishRunTransition(state: RunEngineState): void {
    try {
      publishRunTransitionEvent({
        events: this.events,
        state,
        now: this.now,
        getExecutionStatus: () => this.getExecutionStatus(),
        onTerminal: (terminalState) => this.handleRunTerminalTransition(terminalState),
      });
    } finally {
      observeRuntime(() => this.scratchpadAutoRefreshScheduler.notifyActivityChanged());
      if (state.transition_kind === "terminal") {
        this.intentDispatcher.wake();
        this.schedulePendingReferenceSummaryRefresh();
      }
    }
  }

  private handleRunTerminalTransition(state: RunEngineState): void {
    const activityRef = state.activity.activity_ref as ActivityRef;
    this.runIntentTerminals.get(activityRef)?.();
    this.runIntentTerminals.delete(activityRef);
    this.pendingRunInputs.delete(activityRef);
    if (state.activity.status === "finished") {
      if (state.activity.task_id !== undefined) {
        const taskId = state.activity.task_id as TaskId;
        const detail = readTaskDetailProjection(this.store.db, taskId);
        const result = detail?.detail.result;
        if (
          result?.result_kind === "finished" &&
          result.outcome === "completed" &&
          result.promotion?.status === "promoted"
        ) {
          for (const path of result.changed_paths ?? []) {
            if (isReferenceFilePath(path)) {
              this.pendingReferenceSummaryPaths.add(path);
            }
          }
        }
        observeRuntime(
          () =>
            emitTaskCompletedResultMessage({
              store: this.store,
              events: this.events,
              taskId,
              activityRef: state.activity.activity_ref as ActivityRef,
              ...(this.projectContext === undefined
                ? {}
                : { workspaceRoot: this.projectContext.workspaceRoot }),
              now: this.now,
            }),
          (error) =>
            this.logger?.info(
              procedureExecutionErrorFields(error),
              "Task result message failed after commit",
            ),
        );
      }
      this.maybeScheduleAfterRunCompletion();
      return;
    }

    if (state.activity.status === "failed" && state.activity.task_id !== undefined) {
      emitTaskFailedResultMessage({
        store: this.store,
        events: this.events,
        taskId: state.activity.task_id as TaskId,
        activityRef: state.activity.activity_ref as ActivityRef,
        now: this.now,
      });
    }
  }

  private tryRunTaskArrivalScheduler(): boolean {
    if (this.closing || !this.collaboration.canStartWork()) {
      return false;
    }
    const result = runControlPlaneSchedulerForTaskArrival({
      store: this.store,
      resolveRunPipeline: this.resolveRunPipeline,
      readMainlineStatus: this.readMainlineStatus,
      readSchedulerBlocker: () => this.readSchedulerBlocker(),
      startRunForTask: (runInput) => this.startRunForTask(runInput),
      now: this.now,
    });

    return result.disposition.kind === "scheduled";
  }

  private maybeScheduleAfterRunCompletion(): void {
    this.tryRunTaskArrivalScheduler();
  }

  private startTaskCompileContinuation(
    owner: { kind: "task_compile"; workflow_ref: string } | { kind: "task"; task_id: string },
    roundId: ClarificationRoundRef,
    onTerminal?: (result?: IntentRuntimeTerminal) => void,
  ): IntentRuntimeStartResult {
    let tasksAdded = false;
    return startControlPlaneTaskCompileContinuation({
      engine: this.engine,
      store: this.store,
      events: this.events,
      owner,
      roundId,
      resolveWorkflowRunner: this.resolveWorkflowRunner,
      projectContext: this.projectContext,
      logger: this.logger,
      now: this.now,
      publishProcedureTransition: (state) => {
        this.publishProcedureTransition(state);
        if (
          !this.closing &&
          tasksAdded &&
          state.activity.status === "finished" &&
          state.activity.workflow_kind === "task_compile"
        ) {
          this.tryRunTaskArrivalScheduler();
        }
      },
      onTasksAdded: () => {
        tasksAdded = true;
      },
      ...(onTerminal === undefined ? {} : { onTerminal }),
    });
  }

  private startTaskBoundFollowUpCheck(
    owner: { kind: "task"; task_id: string },
    threadId: string,
    roundId: ClarificationRoundRef,
    onTerminal?: (result?: IntentRuntimeTerminal) => void,
  ): IntentRuntimeStartResult {
    const deferred = this.store.db
      .prepare<
        [string],
        { summary: string }
      >("SELECT summary FROM collaboration_paused_followups WHERE round_ref=?")
      .get(roundId);
    if (deferred) {
      startRunFromFollowUp({
        store: this.store,
        events: this.events,
        resolveRunPipeline: this.resolveRunPipeline,
        readMainlineStatus: this.readMainlineStatus,
        startRunForTask: (input) => {
          void this.startRunForTask(input);
        },
        taskId: owner.task_id as TaskId,
        threadId,
        roundId,
        followUpCheckSummary: deferred.summary,
        now: this.now,
      });
      const current = readActiveClarificationProjection(this.store.db);
      if (
        current.state === "active" &&
        current.round.id === roundId &&
        current.round.successor_status === "not_materialized"
      )
        return { kind: "not_ready", errorCode: "provider_unavailable" };
      this.store.db
        .prepare("DELETE FROM collaboration_paused_followups WHERE round_ref=?")
        .run(roundId);
      onTerminal?.();
      return { kind: "accepted" };
    }
    return startControlPlaneTaskBoundFollowUpCheck({
      engine: this.engine,
      store: this.store,
      events: this.events,
      owner,
      threadId,
      roundId,
      resolveWorkflowRunner: this.resolveWorkflowRunner,
      resolveRunPipeline: this.resolveRunPipeline,
      readMainlineStatus: this.readMainlineStatus,
      logger: this.logger,
      now: this.now,
      publishProcedureTransition: (state) => this.publishProcedureTransition(state),
      startRunForTask: (runInput) => {
        if (!this.closing && this.collaboration.canStartWork()) {
          void this.startRunForTask(runInput);
        }
      },
      shouldContinue: () => !this.closing && this.collaboration.canStartWork(),
      ...(onTerminal === undefined ? {} : { onTerminal }),
    });
  }

  private dispatchDurableIntent(
    intent: ControlPlaneIntent,
    runtime: { terminal: (result?: IntentRuntimeTerminal) => void },
  ): IntentRuntimeStartResult {
    switch (intent.kind) {
      case "run_dispatch":
        return this.dispatchRunIntent(intent, runtime.terminal);
      case "scratchpad_refresh":
        return this.dispatchScratchpadIntent(intent, runtime.terminal);
      case "reference_summary_refresh":
        return this.dispatchReferenceSummaryIntent(runtime.terminal);
      case "task_compile_start":
        return this.dispatchTaskCompileStartIntent(intent, runtime.terminal);
      case "task_compile_continuation":
      case "task_bound_follow_up":
        return this.dispatchClarificationSuccessorIntent(intent, runtime.terminal);
    }
  }

  private dispatchRunIntent(
    intent: ControlPlaneIntent,
    terminal: (result?: IntentRuntimeTerminal) => void,
  ): IntentRuntimeStartResult {
    const activityRef = intent.owner_ref as ActivityRef;
    const task = readTaskProjectionByActivityRef(this.store.db, activityRef);
    if (task === null || task.status !== "running") {
      return { kind: "obsolete", errorCode: "run_already_terminal" };
    }
    const activeRun = this.readActiveRun();
    if (activeRun !== null) {
      if (activeRun.activity_ref !== activityRef) {
        return { kind: "busy" };
      }
      this.runIntentTerminals.set(activityRef, terminal);
      return { kind: "accepted" };
    }
    const runInput = this.pendingRunInputs.get(activityRef);
    if (runInput === undefined) {
      return { kind: "not_ready", errorCode: "run_dispatch_context_unavailable" };
    }
    this.runIntentTerminals.set(activityRef, terminal);
    const start = this.startRunForTask(runInput);
    if (start.kind === "accepted") {
      return { kind: "accepted" };
    }
    this.runIntentTerminals.delete(activityRef);
    return { kind: "busy" };
  }

  private dispatchScratchpadIntent(
    intent: ControlPlaneIntent,
    terminal: (result?: IntentRuntimeTerminal) => void,
  ): IntentRuntimeStartResult {
    const sourceState = readScratchpadSourceState(this.store.db);
    if (sourceState.in_flight !== undefined) {
      return { kind: "busy" };
    }
    if (sourceState.dirty_since === undefined) {
      return { kind: "obsolete", errorCode: "scratchpad_source_clean" };
    }
    if (
      sourceState.backoff_until !== undefined &&
      new Date(sourceState.backoff_until).getTime() > this.now().getTime()
    ) {
      return {
        kind: "not_ready",
        errorCode: "scratchpad_backoff_active",
        availableAt: sourceState.backoff_until,
      };
    }
    const result = startControlPlaneScratchpadRefresh({
      engine: this.engine,
      store: this.store,
      events: this.events,
      resolveWorkflowRunner: this.resolveWorkflowRunner,
      projectContext: this.projectContext,
      lane: intent.lane === "scratchpad_background" ? "scratchpad_background" : "foreground",
      logger: this.logger,
      now: this.now,
      publishProcedureTransition: (state) => this.publishProcedureTransition(state),
      recordRecoveryIntent: false,
      recoveryIntentId: intent.intent_id,
      onTerminal: terminal,
    });
    if (result.disposition.kind === "accepted") {
      return { kind: "accepted" };
    }
    if (result.disposition.kind === "already_running") {
      return { kind: "busy" };
    }
    if (result.disposition.kind === "no_source_messages") {
      markScratchpadRefreshSucceeded(this.store.db, { now: this.now });
      return { kind: "obsolete", errorCode: "scratchpad_source_empty" };
    }
    if (result.disposition.kind === "provider_not_configured") {
      return { kind: "not_ready", errorCode: "provider_not_configured" };
    }
    return { kind: "not_ready", errorCode: "provider_unavailable" };
  }

  private dispatchReferenceSummaryIntent(
    terminal: (result?: IntentRuntimeTerminal) => void,
  ): IntentRuntimeStartResult {
    const result = startReferenceSummaryRefreshProcedure({
      engine: this.engine,
      store: this.store,
      events: this.events,
      resolveWorkflowRunner: this.resolveWorkflowRunner,
      readActiveActivity: () => this.readSchedulerBlocker(),
      projectContext: this.projectContext,
      logger: this.logger,
      now: this.now,
      publishProcedureTransition: (state) => this.publishProcedureTransition(state),
      recordRecoveryIntent: false,
      onTerminal: terminal,
    });
    if (result.disposition.kind === "accepted") {
      return { kind: "accepted" };
    }
    if (result.disposition.kind === "already_running") {
      return { kind: "busy" };
    }
    if (result.disposition.kind === "no_targets") {
      return { kind: "obsolete", errorCode: "reference_targets_terminal" };
    }
    if (result.disposition.kind === "provider_not_configured") {
      return { kind: "not_ready", errorCode: "provider_not_configured" };
    }
    return { kind: "not_ready", errorCode: "provider_unavailable" };
  }

  private dispatchTaskCompileStartIntent(
    intent: ControlPlaneIntent,
    terminal: (result?: IntentRuntimeTerminal) => void,
  ): IntentRuntimeStartResult {
    const activeContext = readActiveTaskCompileContext(this.store.db);
    const activeClarification = readActiveClarificationProjection(this.store.db);
    if (activeContext === null) {
      const submission = readPendingTaskCompileSubmission(
        this.store.db,
        intent.owner_ref as WorkflowInvocationRef,
      );
      if (submission === null) {
        return { kind: "obsolete", errorCode: "task_compile_context_absent" };
      }
      if (activeClarification.state === "active") {
        return { kind: "not_ready", errorCode: "clarification_active" };
      }
      let tasksAdded = false;
      return resumePendingTaskCompileSubmission({
        engine: this.engine,
        store: this.store,
        events: this.events,
        taskCompileWorkflowRef: submission.workflow_ref,
        recoveryIntentId: intent.intent_id,
        resolveWorkflowRunner: this.resolveWorkflowRunner,
        projectContext: this.projectContext,
        logger: this.logger,
        now: this.now,
        publishProcedureTransition: (state) => {
          this.publishProcedureTransition(state);
          if (
            !this.closing &&
            tasksAdded &&
            state.activity.status === "finished" &&
            state.activity.workflow_kind === "task_compile"
          ) {
            this.tryRunTaskArrivalScheduler();
          }
        },
        registerReferenceSummaryWaiter: (activityRef, waiter) => {
          const existing = this.referenceSummaryWaiters.get(activityRef) ?? [];
          existing.push(waiter);
          this.referenceSummaryWaiters.set(activityRef, existing);
        },
        onTasksAdded: () => {
          tasksAdded = true;
        },
        shouldContinue: () => !this.closing && this.collaboration.canStartWork(),
        onChainTerminal: terminal,
      });
    }
    if (activeContext.workflow_ref !== intent.owner_ref) {
      return { kind: "obsolete", errorCode: "task_compile_context_absent" };
    }
    if (activeClarification.state === "active") {
      if (
        activeClarification.thread.owner.kind === "task_compile" &&
        activeClarification.thread.owner.workflow_ref === activeContext.workflow_ref
      ) {
        return { kind: "obsolete", errorCode: "task_compile_waiting_for_human" };
      }
      return { kind: "not_ready", errorCode: "clarification_active" };
    }
    const foreground = this.readActiveForegroundProcedure();
    if (
      foreground?.workflow_kind === "reference_summary_refresh" &&
      this.referenceSummaryWaiters.has(foreground.activity_ref)
    ) {
      return { kind: "busy" };
    }
    let tasksAdded = false;
    return resumeControlPlaneTaskCompileChain({
      engine: this.engine,
      store: this.store,
      events: this.events,
      taskCompileWorkflowRef: activeContext.workflow_ref,
      resolveWorkflowRunner: this.resolveWorkflowRunner,
      projectContext: this.projectContext,
      logger: this.logger,
      now: this.now,
      publishProcedureTransition: (state) => {
        this.publishProcedureTransition(state);
        if (
          !this.closing &&
          tasksAdded &&
          state.activity.status === "finished" &&
          state.activity.workflow_kind === "task_compile"
        ) {
          this.tryRunTaskArrivalScheduler();
        }
      },
      registerReferenceSummaryWaiter: (activityRef, waiter) => {
        const existing = this.referenceSummaryWaiters.get(activityRef) ?? [];
        existing.push(waiter);
        this.referenceSummaryWaiters.set(activityRef, existing);
      },
      onTasksAdded: () => {
        tasksAdded = true;
      },
      shouldContinue: () => !this.closing && this.collaboration.canStartWork(),
      onChainTerminal: terminal,
    });
  }

  private dispatchClarificationSuccessorIntent(
    intent: ControlPlaneIntent,
    terminal: (result?: IntentRuntimeTerminal) => void,
  ): IntentRuntimeStartResult {
    const active = readActiveClarificationProjection(this.store.db);
    if (
      active.state === "none" ||
      active.thread.status !== "active" ||
      active.round.id !== intent.owner_ref ||
      active.round.status !== "sealed" ||
      active.round.successor_status !== "not_materialized"
    ) {
      return { kind: "obsolete", errorCode: "clarification_successor_not_required" };
    }
    if (intent.kind === "task_compile_continuation") {
      if (active.thread.owner.kind !== "task_compile") {
        return { kind: "obsolete", errorCode: "clarification_owner_kind_changed" };
      }
      return this.startTaskCompileContinuation(
        active.thread.owner,
        active.round.id as ClarificationRoundRef,
        terminal,
      );
    }
    if (active.thread.owner.kind !== "task") {
      return { kind: "obsolete", errorCode: "clarification_owner_kind_changed" };
    }
    return this.startTaskBoundFollowUpCheck(
      active.thread.owner,
      active.thread.id,
      active.round.id as ClarificationRoundRef,
      terminal,
    );
  }

  private publishProcedureTransition(state: ProcedureEngineState): void {
    this.logProcedureTransition(state);
    observeRuntime(
      () =>
        publishProcedureTransitionEvent({
          events: this.events,
          store: this.store,
          state,
          now: this.now,
          getExecutionStatus: () => this.getExecutionStatus(),
        }),
      (error) =>
        this.logger?.info(
          { activity_ref: state.activity.activity_ref, ...procedureExecutionErrorFields(error) },
          "Procedure notification failed",
        ),
    );
    observeRuntime(() => this.scratchpadAutoRefreshScheduler.notifyActivityChanged());
    if (state.transition_kind === "terminal") {
      const activityRef = state.activity.activity_ref as ActivityRef;
      const waiters = this.referenceSummaryWaiters.get(activityRef) ?? [];
      this.referenceSummaryWaiters.delete(activityRef);
      for (const waiter of waiters) {
        try {
          waiter(state);
        } catch (error) {
          this.logger?.info(
            {
              activity_ref: activityRef,
              error_name: error instanceof Error ? error.name : "UnknownError",
            },
            "Reference summary continuation failed",
          );
        }
      }
      if (!this.closing) {
        this.intentDispatcher.wake();
        this.schedulePendingReferenceSummaryRefresh();
      }
    }
  }

  private logProcedureTransition(state: ProcedureEngineState): void {
    const activity = state.activity;
    const fields: Record<string, unknown> = {
      activity_ref: activity.activity_ref,
      activity_status: activity.status,
      ...(activity.workflow_ref === undefined ? {} : { workflow_ref: activity.workflow_ref }),
      ...(activity.workflow_kind === undefined ? {} : { workflow_kind: activity.workflow_kind }),
      ...(activity.started_at === undefined ? {} : { started_at: activity.started_at }),
      ...(activity.ended_at === undefined ? {} : { ended_at: activity.ended_at }),
    };
    if (activity.started_at !== undefined && activity.ended_at !== undefined) {
      fields.duration_ms = Math.max(
        0,
        new Date(activity.ended_at).getTime() - new Date(activity.started_at).getTime(),
      );
    }

    const message =
      activity.status === "running"
        ? "Procedure started"
        : activity.status === "finished"
          ? "Procedure completed"
          : activity.status === "needs_human"
            ? "Procedure needs human input"
            : "Procedure failed";
    this.logger?.info(fields, message);
  }
}
