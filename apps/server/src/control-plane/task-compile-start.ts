import { observeRuntime } from "../runtime-observation.js";
import { providerFailureCode } from "../providers/failure-classification.js";
import {
  createWorkflowInvocationRef,
  type ActivityRef,
  type ControlPlaneIntentId,
  type WorkflowInvocationRef,
} from "@tutti/shared/ids";
import {
  workflowLanguageContext,
  sourceLanguageEvidence,
  logLanguageContext,
} from "./communication-language.js";
import type {
  ScratchpadProjection,
  SubmitWorklistDisposition,
  SubmitWorklistPayload,
  SubmitWorklistResult,
} from "@tutti/shared/schemas/api";

import {
  captureTaskCompileContext,
  readActiveTaskCompileContext,
  readCurrentScratchpadSourceRefs,
  readPendingTaskCompileSubmission,
  readScratchpadProjection,
  readScratchpadSourceState,
  readWorklistProjection,
  recordTaskCompileSubmission,
  rollbackTaskCompileContext,
} from "../collaboration-state/index.js";
import type {
  ScratchpadContentSnapshot,
  TaskCompileContextRecord,
} from "../collaboration-state/types.js";
import type {
  ProcedureEngine,
  ProcedureEngineState,
  ProcedureProgressUpdate,
} from "../procedure-engine/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import type { HostProjectStore } from "../store/index.js";
import { withHostStoreTransaction } from "../store/index.js";
import type {
  ControlPlaneCommandResult,
  ControlPlaneLogger,
  Phase5ControlPlaneOptions,
} from "./types.js";
import { failProcedure, logProcedureExecutionError } from "./procedure-logging.js";
import {
  readActiveScratchpadRefreshActivityRef,
  readControlPlaneScratchpadSourceBatch,
  runControlPlaneScratchpadRefreshProcedure,
  type ScratchpadSourceBatch,
} from "./scratchpad-refresh-start.js";
import { applyTaskCompileProcedureOutput } from "./task-compile-output.js";
import { enqueueControlPlaneIntent } from "./dispatch-intents.js";
import type { IntentRuntimeStartResult, IntentRuntimeTerminal } from "./intent-dispatcher.js";
import { materializePromptSourceMessages } from "./task-source-context.js";
import {
  materializeRecentReferences,
  readPendingRecentReferenceSummaryPaths,
  readRecentReferenceSources,
} from "./recent-references.js";
import { startReferenceSummaryRefreshProcedure } from "./reference-summary-refresh.js";
import {
  linkTaskCompileActivity,
  closeFailedTaskCompileRequest,
} from "../collaboration-state/task-compile-requests.js";
import type {
  ProcedureWorkflowRunner,
  ProcedureWorkflowRunnerResolver,
} from "./workflows/index.js";

export function startControlPlaneTaskCompile(options: {
  engine: ProcedureEngine;
  store: HostProjectStore;
  events: WorkspaceEventBus;
  payload: SubmitWorklistPayload;
  resolveWorkflowRunner: ProcedureWorkflowRunnerResolver;
  projectContext: Phase5ControlPlaneOptions["projectContext"] | undefined;
  logger: ControlPlaneLogger | undefined;
  now: () => Date;
  publishProcedureTransition: (state: ProcedureEngineState) => void;
  registerReferenceSummaryWaiter: (
    activityRef: ActivityRef,
    waiter: (state: ProcedureEngineState) => void,
  ) => void;
  onTasksAdded: () => void;
  shouldContinue?: () => boolean;
}): ControlPlaneCommandResult<SubmitWorklistDisposition, SubmitWorklistResult> {
  const activeContext = readActiveTaskCompileContext(options.store.db);
  if (activeContext !== null) {
    return {
      result: {
        submission_ref: activeContext.workflow_ref,
        activity_ref: activeContext.captured_by_activity_ref,
      },
      disposition: {
        kind: "already_running",
        activity_ref: activeContext.captured_by_activity_ref,
      },
    };
  }
  const pendingSubmission = readPendingTaskCompileSubmission(options.store.db);
  if (pendingSubmission !== null) {
    return {
      result: {
        submission_ref: pendingSubmission.workflow_ref,
        activity_ref: pendingSubmission.accepted_activity_ref,
      },
      disposition: {
        kind: "already_running",
        activity_ref: pendingSubmission.accepted_activity_ref,
      },
    };
  }
  const scratchpad = readScratchpadProjection(options.store.db);
  if (
    options.payload.expected_scratchpad_updated_at !== undefined &&
    options.payload.expected_scratchpad_updated_at !== scratchpad.updated_at
  ) {
    return {
      disposition: {
        kind: "stale_scratchpad",
        current_scratchpad: scratchpad,
      },
    };
  }
  const runnerResolution = options.resolveWorkflowRunner();
  if (runnerResolution.kind === "not_configured") {
    return { disposition: { kind: "provider_not_configured" } };
  }
  if (runnerResolution.kind === "unavailable") {
    return {
      disposition: {
        kind: "provider_unavailable",
        reason: runnerResolution.reason,
        retryable: runnerResolution.retryable,
      },
    };
  }

  const taskCompileWorkflowRef = createWorkflowInvocationRef();

  const sourceBatch = readControlPlaneScratchpadSourceBatch(options.store, {
    ...(options.projectContext === undefined ? {} : { projectContext: options.projectContext }),
    now: options.now,
  });
  if (sourceBatch.source_message_count > 0) {
    const activeScratchpadRefresh = readActiveScratchpadRefreshActivityRef({
      engine: options.engine,
      store: options.store,
    });
    if (activeScratchpadRefresh !== undefined) {
      return {
        disposition: {
          kind: "already_running",
          activity_ref: activeScratchpadRefresh,
        },
      };
    }

    const started = startScratchpadRefreshBeforeTaskCompileActivity({
      ...options,
      runner: runnerResolution.runner,
      sourceBatch,
      taskCompileWorkflowRef,
      recordRecoveryIntent: false,
      onAccepted: (activityRef) =>
        recordTaskCompileSubmissionIntent({
          store: options.store,
          workflowRef: taskCompileWorkflowRef,
          acceptedActivityRef: activityRef,
          sourceBatch,
          now: options.now,
        }),
    });
    return withSubmissionRef(started, taskCompileWorkflowRef);
  }

  if (!scratchpadHasSubmittableContent(scratchpad)) {
    return { disposition: { kind: "scratchpad_empty" } };
  }

  const started = startReferenceSummaryGateOrNextStage({
    ...options,
    runner: runnerResolution.runner,
    taskCompileWorkflowRef,
  });
  if (started.disposition.kind === "accepted") {
    const activityRef = started.result?.activity_ref as ActivityRef | undefined;
    if (activityRef === undefined) {
      throw new Error("Accepted Task Compile chain is missing activity identity");
    }
    recordTaskCompileSubmissionIntent({
      store: options.store,
      workflowRef: taskCompileWorkflowRef,
      acceptedActivityRef: activityRef,
      sourceBatch,
      now: options.now,
    });
  }
  return withSubmissionRef(started, taskCompileWorkflowRef);
}

function withSubmissionRef(
  result: ControlPlaneCommandResult<SubmitWorklistDisposition, SubmitWorklistResult>,
  submissionRef: WorkflowInvocationRef,
): ControlPlaneCommandResult<SubmitWorklistDisposition, SubmitWorklistResult> {
  return result.disposition.kind === "accepted"
    ? { ...result, result: { ...result.result, submission_ref: submissionRef } }
    : result;
}

function recordTaskCompileSubmissionIntent(options: {
  store: HostProjectStore;
  workflowRef: WorkflowInvocationRef;
  acceptedActivityRef: ActivityRef;
  sourceBatch: ScratchpadSourceBatch;
  now: () => Date;
}): ControlPlaneIntentId {
  return withHostStoreTransaction(options.store.db, (tx) => {
    const sourceState = readScratchpadSourceState(tx);
    const through =
      options.sourceBatch.cursor_update.refreshed_through_cursor ??
      sourceState.refreshed_through_cursor;
    recordTaskCompileSubmission(tx, {
      workflow_ref: options.workflowRef,
      accepted_activity_ref: options.acceptedActivityRef,
      source_window: {
        ...(sourceState.cycle_start_cursor === undefined
          ? {}
          : { after: sourceState.cycle_start_cursor }),
        ...(through === undefined ? {} : { through }),
      },
      now: options.now,
    });
    return enqueueControlPlaneIntent(tx, {
      kind: "task_compile_start",
      ownerKind: "task_compile",
      ownerRef: options.workflowRef,
      dedupeKey: `task_compile_start:${options.workflowRef}`,
      lane: "foreground",
      priority: 30,
      now: options.now,
    }).intent.intent_id;
  });
}

function startControlPlaneTaskCompileActivity(options: {
  engine: ProcedureEngine;
  store: HostProjectStore;
  events: WorkspaceEventBus;
  runner: ProcedureWorkflowRunner;
  projectContext: Phase5ControlPlaneOptions["projectContext"] | undefined;
  logger: ControlPlaneLogger | undefined;
  now: () => Date;
  publishProcedureTransition: (state: ProcedureEngineState) => void;
  onTasksAdded: () => void;
  taskCompileWorkflowRef: WorkflowInvocationRef;
  onChainTerminal?: (result?: IntentRuntimeTerminal) => void;
}): ControlPlaneCommandResult<SubmitWorklistDisposition, SubmitWorklistResult> {
  const activeContext = readActiveTaskCompileContext(
    options.store.db,
    options.taskCompileWorkflowRef,
  );
  const scratchpad = readScratchpadProjection(options.store.db);
  if (activeContext === null && !scratchpadHasSubmittableContent(scratchpad)) {
    return { disposition: { kind: "scratchpad_empty" } };
  }

  const workflowRef = options.taskCompileWorkflowRef;
  const start = options.engine.startProcedure({
    workflow_ref: workflowRef,
    workflow_kind: "task_compile",
    lane: "foreground",
    title: "Compile Worklist",
    summary: "Compiling Scratchpad into Worklist tasks.",
    now: options.now,
    onTransition: (state) => {
      try {
        linkTaskCompileActivity(
          options.store.db,
          options.taskCompileWorkflowRef,
          state.activity.activity_ref,
        );
        options.publishProcedureTransition(state);
      } finally {
        if (state.transition_kind === "terminal") {
          options.onChainTerminal?.(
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
    execute: async (context) =>
      runControlPlaneTaskCompileProcedure({
        logger: options.logger,
        runner: options.runner,
        store: options.store,
        events: options.events,
        projectContext: options.projectContext,
        workflowRef,
        activityRef: context.activity_ref,
        reportProgress: context.reportProgress,
        now: options.now,
        onTasksAdded: options.onTasksAdded,
      }),
  });
  if (start.kind === "already_running") {
    return {
      disposition: {
        kind: "already_running",
        activity_ref: start.activity_ref,
      },
    };
  }

  return {
    disposition: { kind: "accepted" },
    result: {
      activity_ref: start.activity.activity_ref,
      workflow_ref: workflowRef,
    },
  };
}

function startScratchpadRefreshBeforeTaskCompileActivity(options: {
  engine: ProcedureEngine;
  store: HostProjectStore;
  events: WorkspaceEventBus;
  runner: ProcedureWorkflowRunner;
  sourceBatch: ScratchpadSourceBatch;
  projectContext: Phase5ControlPlaneOptions["projectContext"] | undefined;
  logger: ControlPlaneLogger | undefined;
  now: () => Date;
  publishProcedureTransition: (state: ProcedureEngineState) => void;
  registerReferenceSummaryWaiter: (
    activityRef: ActivityRef,
    waiter: (state: ProcedureEngineState) => void,
  ) => void;
  onTasksAdded: () => void;
  taskCompileWorkflowRef: WorkflowInvocationRef;
  shouldContinue?: () => boolean;
  recordRecoveryIntent?: boolean;
  recoveryIntentId?: ControlPlaneIntentId;
  onAccepted?: (activityRef: ActivityRef) => ControlPlaneIntentId;
  onChainTerminal?: (result?: IntentRuntimeTerminal) => void;
}): ControlPlaneCommandResult<SubmitWorklistDisposition, SubmitWorklistResult> {
  const workflowRef = createWorkflowInvocationRef();
  let recoveryIntentId = options.recoveryIntentId;
  const start = options.engine.startProcedure({
    workflow_ref: workflowRef,
    workflow_kind: "scratchpad_refresh",
    lane: "foreground",
    title: "Refresh Scratchpad",
    summary: "Refreshing Scratchpad before submitting to Worklist.",
    now: options.now,
    onTransition: (state) => {
      observeRuntime(() => {
        linkTaskCompileActivity(
          options.store.db,
          options.taskCompileWorkflowRef,
          state.activity.activity_ref,
        );
        options.publishProcedureTransition(state);
      });
      if (state.transition_kind !== "terminal") return;
      let errorCode = "task_compile_stage_unavailable";
      try {
        if (state.activity.status !== "finished") {
          errorCode = "scratchpad_refresh_failed";
          throw new Error(errorCode);
        }
        if (options.shouldContinue?.() === false) {
          options.onChainTerminal?.({ state: "deferred" });
          return;
        }
        const scratchpad = readScratchpadProjection(options.store.db);
        if (!scratchpadHasSubmittableContent(scratchpad)) {
          errorCode = "scratchpad_empty_after_refresh";
          withHostStoreTransaction(options.store.db, (tx) => {
            closeFailedTaskCompileRequest(
              tx,
              options.taskCompileWorkflowRef,
              options.now().toISOString(),
              "scratchpad_empty_after_refresh",
            );
            tx.prepare("DELETE FROM pending_task_compile_submissions WHERE workflow_ref = ?").run(
              options.taskCompileWorkflowRef,
            );
          });
          options.onChainTerminal?.({ state: "failed", errorCode });
          return;
        }
        const next = startReferenceSummaryGateOrNextStage(options);
        if (next.disposition.kind !== "accepted" && next.disposition.kind !== "already_running") {
          throw new Error(errorCode);
        }
      } catch (error) {
        failTaskCompileChain(options, state, error, errorCode);
      }
    },
    onError: ({ context, error }) =>
      logProcedureExecutionError({
        store: options.store,
        logger: options.logger,
        workflowKind: "scratchpad_refresh",
        workflowRef,
        activityRef: context.activity_ref,
        error,
      }),
    execute: async (context) =>
      runControlPlaneScratchpadRefreshProcedure({
        logger: options.logger,
        runner: options.runner,
        store: options.store,
        events: options.events,
        workflowRef,
        activityRef: context.activity_ref,
        sourceBatch: options.sourceBatch,
        lane: "foreground",
        ...(options.recordRecoveryIntent === undefined
          ? {}
          : { recordRecoveryIntent: options.recordRecoveryIntent }),
        ...(recoveryIntentId === undefined ? {} : { recoveryIntentId }),
        now: options.now,
      }),
  });
  if (start.kind === "already_running") {
    return {
      disposition: {
        kind: "already_running",
        activity_ref: start.activity_ref,
      },
    };
  }
  recoveryIntentId =
    options.onAccepted?.(start.activity.activity_ref as ActivityRef) ?? recoveryIntentId;

  return {
    disposition: { kind: "accepted" },
    result: {
      activity_ref: start.activity.activity_ref,
      workflow_ref: workflowRef,
    },
  };
}

type TaskCompileChainOptions = {
  engine: ProcedureEngine;
  store: HostProjectStore;
  events: WorkspaceEventBus;
  runner: ProcedureWorkflowRunner;
  projectContext: Phase5ControlPlaneOptions["projectContext"] | undefined;
  logger: ControlPlaneLogger | undefined;
  now: () => Date;
  publishProcedureTransition: (state: ProcedureEngineState) => void;
  registerReferenceSummaryWaiter: (
    activityRef: ActivityRef,
    waiter: (state: ProcedureEngineState) => void,
  ) => void;
  onTasksAdded: () => void;
  taskCompileWorkflowRef: WorkflowInvocationRef;
  shouldContinue?: () => boolean;
  onChainTerminal?: (result?: IntentRuntimeTerminal) => void;
};

function cursorIncludes(
  current: { created_at: string; message_id: string } | undefined,
  required: { created_at: string; message_id: string } | undefined,
): boolean {
  if (required === undefined) {
    return true;
  }
  if (current === undefined) {
    return false;
  }
  const timeOrder = current.created_at.localeCompare(required.created_at);
  return timeOrder > 0 || (timeOrder === 0 && current.message_id >= required.message_id);
}

export function resumePendingTaskCompileSubmission(options: {
  engine: ProcedureEngine;
  store: HostProjectStore;
  events: WorkspaceEventBus;
  taskCompileWorkflowRef: WorkflowInvocationRef;
  recoveryIntentId: ControlPlaneIntentId;
  resolveWorkflowRunner: ProcedureWorkflowRunnerResolver;
  projectContext: Phase5ControlPlaneOptions["projectContext"] | undefined;
  logger: ControlPlaneLogger | undefined;
  now: () => Date;
  publishProcedureTransition: (state: ProcedureEngineState) => void;
  registerReferenceSummaryWaiter: (
    activityRef: ActivityRef,
    waiter: (state: ProcedureEngineState) => void,
  ) => void;
  onTasksAdded: () => void;
  shouldContinue?: () => boolean;
  onChainTerminal: (result?: IntentRuntimeTerminal) => void;
}): IntentRuntimeStartResult {
  const submission = readPendingTaskCompileSubmission(
    options.store.db,
    options.taskCompileWorkflowRef,
  );
  if (submission === null) {
    return { kind: "obsolete", errorCode: "task_compile_submission_absent" };
  }
  const runnerResolution = options.resolveWorkflowRunner();
  if (runnerResolution.kind !== "ready") {
    return {
      kind: "not_ready",
      errorCode:
        runnerResolution.kind === "not_configured"
          ? "provider_not_configured"
          : "provider_unavailable",
    };
  }

  const sourceState = readScratchpadSourceState(options.store.db);
  if (cursorIncludes(sourceState.refreshed_through_cursor, submission.source_window.through)) {
    const result = startReferenceSummaryGateOrNextStage({
      ...options,
      runner: runnerResolution.runner,
    });
    if (result.disposition.kind === "accepted") {
      return { kind: "accepted" };
    }
    if (result.disposition.kind === "already_running") {
      const activityRef = result.disposition.activity_ref;
      const attached = options.engine
        .getActiveProcedures()
        .some(
          (activity) =>
            activity.activity_ref === activityRef &&
            activity.workflow_kind === "reference_summary_refresh",
        );
      return attached ? { kind: "accepted" } : { kind: "busy" };
    }
    return { kind: "not_ready", errorCode: "task_compile_stage_unavailable" };
  }

  if (readActiveScratchpadRefreshActivityRef(options) !== undefined) {
    return { kind: "busy" };
  }
  if (
    sourceState.backoff_until !== undefined &&
    sourceState.backoff_until > options.now().toISOString()
  ) {
    return {
      kind: "not_ready",
      errorCode: "scratchpad_refresh_backoff",
      availableAt: sourceState.backoff_until,
    };
  }

  const sourceBatch = readControlPlaneScratchpadSourceBatch(options.store, {
    ...(options.projectContext === undefined ? {} : { projectContext: options.projectContext }),
    sourceWindow: submission.source_window,
    now: options.now,
  });
  if (sourceBatch.source_message_count === 0) {
    return {
      kind: "not_ready",
      errorCode: "task_compile_source_boundary_unavailable",
    };
  }
  const result = startScratchpadRefreshBeforeTaskCompileActivity({
    ...options,
    runner: runnerResolution.runner,
    sourceBatch,
    taskCompileWorkflowRef: submission.workflow_ref,
    recordRecoveryIntent: false,
    recoveryIntentId: options.recoveryIntentId,
  });
  return result.disposition.kind === "accepted"
    ? { kind: "accepted" }
    : result.disposition.kind === "already_running"
      ? { kind: "busy" }
      : { kind: "not_ready", errorCode: "scratchpad_refresh_unavailable" };
}

export function resumeControlPlaneTaskCompileChain(options: {
  engine: ProcedureEngine;
  store: HostProjectStore;
  events: WorkspaceEventBus;
  taskCompileWorkflowRef: WorkflowInvocationRef;
  resolveWorkflowRunner: ProcedureWorkflowRunnerResolver;
  projectContext: Phase5ControlPlaneOptions["projectContext"] | undefined;
  logger: ControlPlaneLogger | undefined;
  now: () => Date;
  publishProcedureTransition: (state: ProcedureEngineState) => void;
  registerReferenceSummaryWaiter: (
    activityRef: ActivityRef,
    waiter: (state: ProcedureEngineState) => void,
  ) => void;
  onTasksAdded: () => void;
  shouldContinue?: () => boolean;
  onChainTerminal: (result?: IntentRuntimeTerminal) => void;
}): IntentRuntimeStartResult {
  if (readActiveTaskCompileContext(options.store.db, options.taskCompileWorkflowRef) === null) {
    return { kind: "obsolete", errorCode: "task_compile_context_absent" };
  }
  const runnerResolution = options.resolveWorkflowRunner();
  if (runnerResolution.kind !== "ready") {
    return { kind: "not_ready", errorCode: "workflow_runner_unavailable" };
  }
  const result = startReferenceSummaryGateOrNextStage({
    ...options,
    runner: runnerResolution.runner,
  });
  if (result.disposition.kind === "accepted") {
    return { kind: "accepted" };
  }
  if (result.disposition.kind === "already_running") {
    const activityRef = result.disposition.activity_ref;
    const attached = options.engine
      .getActiveProcedures()
      .some(
        (activity) =>
          activity.activity_ref === activityRef &&
          activity.workflow_kind === "reference_summary_refresh",
      );
    return attached ? { kind: "accepted" } : { kind: "busy" };
  }
  if (result.disposition.kind === "provider_not_configured") {
    return { kind: "not_ready", errorCode: "provider_not_configured" };
  }
  if (result.disposition.kind === "provider_unavailable") {
    return { kind: "not_ready", errorCode: "provider_unavailable" };
  }
  return { kind: "not_ready", errorCode: "task_compile_stage_unavailable" };
}

function startReferenceSummaryGateOrNextStage(
  options: TaskCompileChainOptions,
): ControlPlaneCommandResult<SubmitWorklistDisposition, SubmitWorklistResult> {
  const sourceRefs =
    readActiveTaskCompileContext(options.store.db, options.taskCompileWorkflowRef)?.sources ??
    readCurrentScratchpadSourceRefs(options.store.db);
  const referenceSources = readRecentReferenceSources(options.store.db, sourceRefs);
  const pendingPaths =
    options.projectContext === undefined
      ? []
      : readPendingRecentReferenceSummaryPaths({
          workspaceRoot: options.projectContext.workspaceRoot,
          sources: referenceSources,
          now: options.now,
        });
  if (pendingPaths.length === 0) {
    return startNextTaskCompileStage(options);
  }

  const activeReferenceSummary = options.engine
    .getActiveProcedures()
    .find(
      (activity) =>
        activity.lane === "foreground" && activity.workflow_kind === "reference_summary_refresh",
    );
  if (activeReferenceSummary !== undefined) {
    readOrCaptureTaskCompileContext({
      store: options.store,
      workflowRef: options.taskCompileWorkflowRef,
      activityRef: activeReferenceSummary.activity_ref as ActivityRef,
      now: options.now,
    });
    registerReferenceSummaryGateWaiter(options, activeReferenceSummary.activity_ref as ActivityRef);
    return {
      result: {
        submission_ref: options.taskCompileWorkflowRef,
        activity_ref: activeReferenceSummary.activity_ref,
      },
      disposition: {
        kind: "already_running",
        activity_ref: activeReferenceSummary.activity_ref,
      },
    };
  }

  const started = startReferenceSummaryRefreshProcedure({
    engine: options.engine,
    store: options.store,
    events: options.events,
    paths: pendingPaths,
    resolveWorkflowRunner: () => ({ kind: "ready", runner: options.runner }),
    readActiveActivity: () => {
      const active = options.engine
        .getActiveProcedures()
        .find((activity) => activity.lane === "foreground");
      return active === undefined ? null : { activity_ref: active.activity_ref as ActivityRef };
    },
    projectContext: options.projectContext,
    logger: options.logger,
    now: options.now,
    onExecuteStart: ({ activityRef }) => {
      readOrCaptureTaskCompileContext({
        store: options.store,
        workflowRef: options.taskCompileWorkflowRef,
        activityRef,
        now: options.now,
      });
    },
    publishProcedureTransition: options.publishProcedureTransition,
  });
  if (started.disposition.kind === "accepted") {
    const activityRef = started.result?.activity_ref as ActivityRef | undefined;
    const workflowRef = started.result?.workflow_ref;
    if (activityRef === undefined || workflowRef === undefined) {
      throw new Error("Accepted reference summary gate is missing activity identity");
    }
    registerReferenceSummaryGateWaiter(options, activityRef);
    return {
      disposition: { kind: "accepted" },
      result: {
        activity_ref: activityRef,
        workflow_ref: workflowRef,
      },
    };
  }
  if (started.disposition.kind === "already_running") {
    return { disposition: started.disposition };
  }
  if (started.disposition.kind === "no_targets") {
    return startNextTaskCompileStage(options);
  }
  return { disposition: started.disposition };
}

function registerReferenceSummaryGateWaiter(
  options: TaskCompileChainOptions,
  activityRef: ActivityRef,
): void {
  options.registerReferenceSummaryWaiter(activityRef, (state) => {
    let errorCode = "reference_summary_failed";
    try {
      if (state.activity.status !== "finished") throw new Error(errorCode);
      if (options.shouldContinue?.() === false) {
        options.onChainTerminal?.({ state: "deferred" });
        return;
      }
      errorCode = "task_compile_stage_unavailable";
      const next = startReferenceSummaryGateOrNextStage(options);
      if (next.disposition.kind !== "accepted" && next.disposition.kind !== "already_running") {
        throw new Error(errorCode);
      }
    } catch (error) {
      failTaskCompileChain(options, state, error, errorCode);
    }
  });
}

function failTaskCompileChain(
  options: TaskCompileChainOptions,
  state: ProcedureEngineState,
  error: unknown,
  errorCode: string,
): never {
  try {
    return failProcedure({
      store: options.store,
      logger: options.logger,
      workflowKind: "task_compile",
      workflowRef: options.taskCompileWorkflowRef,
      activityRef: state.activity.activity_ref as ActivityRef,
      error,
      cleanup: () =>
        rollbackTaskCompileContext(options.store.db, {
          workflow_ref: options.taskCompileWorkflowRef,
          now: options.now,
        }),
    });
  } finally {
    // Even if rollback cannot be saved, retain durable failure evidence for recovery.
    options.onChainTerminal?.({ state: "failed", errorCode });
  }
}

function startNextTaskCompileStage(
  options: TaskCompileChainOptions,
): ControlPlaneCommandResult<SubmitWorklistDisposition, SubmitWorklistResult> {
  // Project documentation is optional context, never a submission prerequisite.
  // This also applies when resuming a pinned submission from an older Host.
  return startControlPlaneTaskCompileActivity(options);
}

export async function runControlPlaneTaskCompileProcedure(options: {
  logger?: ControlPlaneLogger | undefined;
  runner: ProcedureWorkflowRunner;
  workflowRef: WorkflowInvocationRef;
  activityRef: ActivityRef;
  store: HostProjectStore;
  events: WorkspaceEventBus;
  projectContext: Phase5ControlPlaneOptions["projectContext"] | undefined;
  now: () => Date;
  onTasksAdded: () => void;
  reportProgress?: (progress: ProcedureProgressUpdate) => void;
}) {
  try {
    const context = readOrCaptureTaskCompileContext({
      store: options.store,
      workflowRef: options.workflowRef,
      activityRef: options.activityRef,
      now: options.now,
    });
    if (!scratchpadSnapshotHasSubmittableContent(context.scratchpad_snapshot)) {
      rollbackTaskCompileContext(options.store.db, {
        workflow_ref: options.workflowRef,
        now: options.now,
      });
      return {
        kind: "failed" as const,
        summary: "Scratchpad is empty. Discuss more before running.",
      };
    }

    const recentReferences =
      options.projectContext === undefined
        ? []
        : materializeRecentReferences({
            workspaceRoot: options.projectContext.workspaceRoot,
            sources: readRecentReferenceSources(options.store.db, context.sources),
            now: options.now,
          });
    const sourceMessages = materializePromptSourceMessages(options.store.db, context.sources);
    const language = workflowLanguageContext(options.store.db, {
      workflowRef: options.workflowRef,
      sources: sourceLanguageEvidence(options.store.db, context.sources),
    });
    logLanguageContext(options.logger, language, {
      workflow_ref: options.workflowRef,
      activity_ref: options.activityRef,
    });
    const output = await options.runner.runTaskCompile(
      {
        communication_language: language,
        workflow_ref: options.workflowRef,
        scratchpad: context.scratchpad_snapshot,
        source_messages: sourceMessages,
        worklist: readWorklistProjection(options.store.db),
        ...(recentReferences.length === 0 ? {} : { recent_references: recentReferences }),
      },
      {
        workflow_ref: options.workflowRef,
        activity_ref: options.activityRef,
        ...(options.reportProgress === undefined ? {} : { reportProgress: options.reportProgress }),
      },
    );

    logLanguageContext(
      options.logger,
      language,
      { workflow_ref: options.workflowRef, activity_ref: options.activityRef },
      output.communication_language,
    );
    return applyTaskCompileProcedureOutput({
      store: options.store,
      events: options.events,
      output,
      workflowRef: options.workflowRef,
      activityRef: options.activityRef,
      now: options.now,
      onTasksAdded: options.onTasksAdded,
    });
  } catch (error) {
    failProcedure({
      logger: options.logger,
      store: options.store,
      workflowKind: "task_compile",
      workflowRef: options.workflowRef,
      activityRef: options.activityRef,
      error,
      cleanup: () =>
        rollbackTaskCompileContext(options.store.db, {
          failure_code: providerFailureCode(error),
          workflow_ref: options.workflowRef,
          now: options.now,
        }),
    });
  }
}

function readOrCaptureTaskCompileContext(input: {
  store: HostProjectStore;
  workflowRef: WorkflowInvocationRef;
  activityRef: ActivityRef;
  now: () => Date;
}): TaskCompileContextRecord {
  return withHostStoreTransaction(input.store.db, (tx) => {
    const context =
      readActiveTaskCompileContext(tx, input.workflowRef) ??
      captureTaskCompileContext(tx, {
        workflow_ref: input.workflowRef,
        captured_by_activity_ref: input.activityRef,
        now: input.now,
      });
    linkTaskCompileActivity(tx, input.workflowRef, input.activityRef);
    enqueueControlPlaneIntent(tx, {
      kind: "task_compile_start",
      ownerKind: "task_compile",
      ownerRef: input.workflowRef,
      dedupeKey: `task_compile_start:${input.workflowRef}`,
      lane: "foreground",
      priority: 30,
      now: input.now,
    });
    return context;
  });
}

function scratchpadHasSubmittableContent(scratchpad: ScratchpadProjection): boolean {
  if (scratchpad.state !== "ready") {
    return false;
  }

  return [
    scratchpad.topic,
    scratchpad.background_summary,
    ...scratchpad.current_consensus,
    ...scratchpad.open_questions,
    ...scratchpad.task_changes,
  ].some((item) => item.trim().length > 0);
}

function scratchpadSnapshotHasSubmittableContent(scratchpad: ScratchpadContentSnapshot): boolean {
  return [
    scratchpad.topic,
    scratchpad.background_summary,
    ...scratchpad.current_consensus,
    ...scratchpad.open_questions,
    ...scratchpad.task_changes,
  ].some((item) => item.trim().length > 0);
}
