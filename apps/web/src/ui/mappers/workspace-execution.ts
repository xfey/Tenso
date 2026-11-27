import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import type { ExecutionStatusProjection } from "@tutti/api-client";
import type { WorkflowKind } from "@tutti/shared/domain";

import type { ExecutionProgressPanelView, SidebarStatusShortcutView } from "./workspace-types.js";
import { runtimeActionDetailText } from "./runtime-action-text.js";

type RunStageDefinition = {
  id: string;
  summary: string;
  displayStageId: RunDisplayStageId;
};

type RunDisplayStageId = "prepare" | "implement" | "validate" | "save";

type RunDisplayStageDefinition = {
  id: RunDisplayStageId;
  label: string;
};

type ProcedureProgressDefinition = {
  key: WorkflowKind;
  label: string;
  target: SidebarStatusShortcutView["target"];
};

type ExecutionProgressCompletionSource = NonNullable<
  ExecutionProgressPanelView["completionSource"]
>;
type ExecutionRuntimeSnapshot = NonNullable<ExecutionStatusProjection["runtime"]>;
type ExecutionRuntimeAction = NonNullable<ExecutionRuntimeSnapshot["current_action"]>;
type ExecutionProgressTimingOptions = {
  now?: Date | number | string;
};

const runDisplayStageDefinitions: [RunDisplayStageDefinition, ...RunDisplayStageDefinition[]] = [
  {
    id: "prepare",
    label: "Preparing workspace",
  },
  {
    id: "implement",
    label: "Implementing with Codex",
  },
  {
    id: "validate",
    label: "Validating result",
  },
  {
    id: "save",
    label: "Saving result",
  },
];

const runStageDefinitions: [RunStageDefinition, ...RunStageDefinition[]] = [
  {
    id: "workspace_inspect",
    summary: "inspecting the persistent project workspace",
    displayStageId: "prepare",
  },
  {
    id: "artifact_candidate_validate",
    summary: "validating the candidate Artifact preview",
    displayStageId: "validate",
  },
  {
    id: "provider_task_run",
    summary: "running Codex task implementation",
    displayStageId: "implement",
  },
  {
    id: "provider_retry",
    summary: "retrying Codex task after a transient provider failure",
    displayStageId: "implement",
  },
  {
    id: "candidate_diff_collect",
    summary: "collecting candidate changes",
    displayStageId: "validate",
  },
  {
    id: "checks",
    summary: "running project checks",
    displayStageId: "validate",
  },
  {
    id: "post_checks_diff_collect",
    summary: "rechecking candidate changes after checks",
    displayStageId: "validate",
  },
  {
    id: "accepted_checkpoint",
    summary: "saving the validated project state as an accepted checkpoint",
    displayStageId: "save",
  },
  {
    id: "promotion_reconcile",
    summary: "reconciling promotion after mainline changed",
    displayStageId: "save",
  },
  {
    id: "self_correction",
    summary: "retrying task implementation after pipeline feedback",
    displayStageId: "implement",
  },
];

const procedureProgressDefinitions: Record<WorkflowKind, ProcedureProgressDefinition> = {
  scratchpad_refresh: {
    key: "scratchpad_refresh",
    label: "Refreshing Scratchpad",
    target: { kind: "scratchpad" },
  },
  project_context_bootstrap: {
    key: "project_context_bootstrap",
    label: "Preparing project context",
    target: { kind: "scratchpad" },
  },
  task_compile: {
    key: "task_compile",
    label: "Compiling Worklist tasks",
    target: { kind: "scratchpad" },
  },
  context_sync: {
    key: "context_sync",
    label: "Synchronizing project context",
    target: { kind: "worklist" },
  },
  reference_summary_refresh: {
    key: "reference_summary_refresh",
    label: "Processing reference",
    target: { kind: "references" },
  },
  recovery_check: {
    key: "recovery_check",
    label: "Recovering workspace",
    target: { kind: "worklist" },
  },
  follow_up_check: {
    key: "follow_up_check",
    label: "Checking follow-up",
    target: { kind: "worklist" },
  },
};

const EXECUTION_PROGRESS_TITLE = "Tenso is working on";
const HIDDEN_GLOBAL_PROCEDURES = new Set<WorkflowKind>(["scratchpad_refresh"]);
const PROJECT_CONTEXT_BOOTSTRAP_WORKFLOW: WorkflowKind = "project_context_bootstrap";
const THINKING_ACTIVITY_MIN_SECONDS = 3;

const runtimeActionLabels: Record<ExecutionRuntimeAction, string> = {
  analyzing_task: "Analyzing the task",
  searching_codebase: "Searching the codebase",
  reading_files: "Reading project files",
  planning: "Planning the next change",
  editing_files: "Editing project files",
  running_checks: "Running project checks",
  running_command: "Running a project command",
  using_tool: "Using a project tool",
  waiting_for_approval: "Waiting for approval",
  preparing_result: "Preparing the result",
  reading_context: "Reading project context",
  finalizing: "Preparing the result",
};

function millisFromDateLike(value: Date | number | string | undefined): number | null {
  if (value === undefined) {
    return null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (value instanceof Date) {
    return value.getTime();
  }

  const millis = Date.parse(value);
  return Number.isNaN(millis) ? null : millis;
}

function nowMillis(options: ExecutionProgressTimingOptions): number {
  return millisFromDateLike(options.now) ?? Date.now();
}

function formatElapsedDuration(totalSeconds: number, t: UiTranslator = englishText): string {
  if (totalSeconds < 60) {
    return t("{0}s", { "0": totalSeconds });
  }

  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return t("{0}m{1}s", { "0": minutes, "1": seconds });
  }

  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return t("{0}h{1}m", { "0": hours, "1": String(remainingMinutes).padStart(2, "0") });
}

function elapsedLabel(
  startedAt: string | undefined,
  options: ExecutionProgressTimingOptions,
  t: UiTranslator = englishText,
): string | undefined {
  const startedMillis = millisFromDateLike(startedAt);
  if (startedMillis === null) {
    return undefined;
  }

  const seconds = Math.max(0, Math.floor((nowMillis(options) - startedMillis) / 1000));
  return formatElapsedDuration(seconds, t);
}

function activeActivityElapsedLabel(
  executionStatus: ExecutionStatusProjection,
  options: ExecutionProgressTimingOptions,
  t: UiTranslator = englishText,
): string | undefined {
  return elapsedLabel(
    executionStatus.active_activity?.started_at ?? executionStatus.runtime?.started_at,
    options,
    t,
  );
}

function activeRuntime(
  executionStatus: ExecutionStatusProjection,
): ExecutionRuntimeSnapshot | undefined {
  const runtime = executionStatus.runtime;
  if (runtime === undefined) {
    return undefined;
  }
  const activeActivityRef = executionStatus.active_activity?.activity_ref;
  if (activeActivityRef !== undefined && runtime.activity_ref !== activeActivityRef) {
    return undefined;
  }

  return runtime;
}

function formatTokenCount(tokens: number): string {
  if (tokens < 1_000) {
    return String(tokens);
  }
  if (tokens < 1_000_000) {
    const thousands = tokens / 1_000;
    const value =
      tokens < 100_000 ? thousands.toFixed(1).replace(/\.0$/u, "") : String(Math.round(thousands));
    return `${value}k`;
  }

  return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/u, "")}m`;
}

function tokenMetrics(runtime: ExecutionRuntimeSnapshot | undefined): string[] {
  const label = tokenLabel(runtime);
  return label === undefined ? [] : [label];
}

function tokenLabel(runtime: ExecutionRuntimeSnapshot | undefined): string | undefined {
  const totalTokens = runtime?.token_usage?.total_tokens;
  return totalTokens === undefined ? undefined : `${formatTokenCount(totalTokens)} tokens`;
}

function runtimeActionLabel(
  runtime: ExecutionRuntimeSnapshot | undefined,
  t: UiTranslator = englishText,
): string | undefined {
  if (runtime?.current_action_detail !== undefined) {
    return runtimeActionDetailText(runtime.current_action_detail, t);
  }
  const action = runtime?.current_action;
  if (action !== undefined) {
    return t(runtimeActionLabels[action]);
  }
  return runtime?.token_usage === undefined ? undefined : t(runtimeActionLabels.analyzing_task);
}

function runtimeActivityLabel(
  runtime: ExecutionRuntimeSnapshot | undefined,
  options: ExecutionProgressTimingOptions,
  t: UiTranslator = englishText,
): string | undefined {
  if (
    runtime?.current_action !== "analyzing_task" ||
    runtime.current_action_started_at === undefined
  ) {
    return undefined;
  }

  const startedMillis = millisFromDateLike(runtime.current_action_started_at);
  if (startedMillis === null) {
    return undefined;
  }
  const seconds = Math.max(0, Math.floor((nowMillis(options) - startedMillis) / 1_000));
  if (seconds < THINKING_ACTIVITY_MIN_SECONDS) {
    return undefined;
  }

  return t("Thinking for {0}", { "0": formatElapsedDuration(seconds, t) });
}

function completionSourceFromExecutionStatus(
  executionStatus: ExecutionStatusProjection,
): ExecutionProgressCompletionSource | undefined {
  const source: ExecutionProgressCompletionSource = {};
  if (executionStatus.active_activity?.activity_ref !== undefined) {
    source.activityRef = executionStatus.active_activity.activity_ref;
  }
  if (executionStatus.active_activity?.workflow_ref !== undefined) {
    source.workflowRef = executionStatus.active_activity.workflow_ref;
  }
  if (executionStatus.active_task?.id !== undefined) {
    source.taskId = executionStatus.active_task.id;
  }

  return Object.keys(source).length === 0 ? undefined : source;
}

function procedureProgressTarget(
  workflowKind: WorkflowKind,
  executionStatus: ExecutionStatusProjection,
  definition: ProcedureProgressDefinition,
): SidebarStatusShortcutView["target"] {
  if (workflowKind === "context_sync" && executionStatus.last_conclusion?.task_id !== undefined) {
    return { kind: "task", taskId: executionStatus.last_conclusion.task_id };
  }

  return definition.target;
}

function activeRunStageDefinition(summary: string): RunStageDefinition {
  return runStageDefinitions[activeRunStageIndex(summary)] ?? runStageDefinitions[0];
}

function runDisplayStageIndex(displayStageId: RunDisplayStageId): number {
  return runDisplayStageDefinitions.findIndex((stage) => stage.id === displayStageId);
}

function activeRunDisplayStageDefinition(summary: string): RunDisplayStageDefinition {
  const rawStage = activeRunStageDefinition(summary);
  const displayStageIndex = runDisplayStageIndex(rawStage.displayStageId);
  return runDisplayStageDefinitions[displayStageIndex] ?? runDisplayStageDefinitions[0];
}

function runningProcedureShortcut(
  executionStatus: ExecutionStatusProjection,
  t: UiTranslator = englishText,
): SidebarStatusShortcutView | null {
  if (
    executionStatus.status !== "running" ||
    executionStatus.active_activity?.activity_kind !== "procedure"
  ) {
    return null;
  }

  const workflowKind = executionStatus.active_activity.workflow_kind;
  if (workflowKind === undefined) {
    return null;
  }
  if (HIDDEN_GLOBAL_PROCEDURES.has(workflowKind)) {
    return null;
  }
  const definition = procedureProgressDefinitions[workflowKind];

  const target = procedureProgressTarget(workflowKind, executionStatus, definition);
  return {
    key: `procedure:${definition.key}`,
    label: t(definition.label),
    title: t(definition.label),
    tone: "running",
    target,
  };
}

function runningProcedureProgressPanel(
  executionStatus: ExecutionStatusProjection,
  options: ExecutionProgressTimingOptions,
  t: UiTranslator = englishText,
): ExecutionProgressPanelView | null {
  if (
    executionStatus.status !== "running" ||
    executionStatus.active_activity?.activity_kind !== "procedure"
  ) {
    return null;
  }

  const workflowKind = executionStatus.active_activity.workflow_kind;
  if (workflowKind === undefined) {
    return null;
  }
  if (HIDDEN_GLOBAL_PROCEDURES.has(workflowKind)) {
    return null;
  }
  const definition = procedureProgressDefinitions[workflowKind];

  const target = procedureProgressTarget(workflowKind, executionStatus, definition);
  const completionSource = completionSourceFromExecutionStatus(executionStatus);
  const runtime = activeRuntime(executionStatus);
  const metrics = tokenMetrics(runtime);
  const detail =
    workflowKind === PROJECT_CONTEXT_BOOTSTRAP_WORKFLOW
      ? t("Creating project context for the first time")
      : undefined;
  const stepElapsedLabel = elapsedLabel(
    executionStatus.active_activity?.started_at ?? runtime?.started_at,
    options,
    t,
  );
  return {
    key: `procedure:${definition.key}`,
    title: t(EXECUTION_PROGRESS_TITLE),
    summary: executionStatus.summary,
    tone: "running",
    metaLabel: t(definition.label),
    completionTarget: target,
    ...(completionSource === undefined ? {} : { completionSource }),
    steps: [
      {
        id: `procedure:${definition.key}:active`,
        label: t(definition.label),
        status: "running",
        ...(stepElapsedLabel === undefined ? {} : { elapsedLabel: stepElapsedLabel }),
        ...(detail === undefined ? {} : { detail }),
        ...(metrics.length === 0 ? {} : { metrics }),
      },
    ],
  };
}

function stageSummary(summary: string): string {
  const marker = " - ";
  const markerIndex = summary.indexOf(marker);
  if (markerIndex === -1) {
    return "";
  }

  return summary
    .slice(markerIndex + marker.length)
    .trim()
    .replace(/\.$/u, "");
}

function activeRunStageIndex(summary: string): number {
  const normalized = stageSummary(summary).toLocaleLowerCase();
  if (normalized === "") {
    return 0;
  }

  const index = runStageDefinitions.findIndex((stage) =>
    normalized.includes(stage.summary.toLocaleLowerCase()),
  );
  return index === -1 ? 0 : index;
}

function runTaskProgressPanel(
  executionStatus: ExecutionStatusProjection,
  options: ExecutionProgressTimingOptions,
  t: UiTranslator = englishText,
): ExecutionProgressPanelView | null {
  if (executionStatus.status !== "running" || executionStatus.active_task === undefined) {
    return null;
  }

  const activeStage = activeRunStageDefinition(executionStatus.summary);
  const activeDisplayIndex = runDisplayStageIndex(activeStage.displayStageId);
  const activeDisplayStage = activeRunDisplayStageDefinition(executionStatus.summary);
  const completionSource = completionSourceFromExecutionStatus(executionStatus);
  const runtime = activeRuntime(executionStatus);
  const activeElapsed = activeActivityElapsedLabel(executionStatus, options, t);

  return {
    key: `run:${executionStatus.active_task.id}`,
    title: t(EXECUTION_PROGRESS_TITLE),
    summary: executionStatus.active_task.title,
    tone: "running",
    metaLabel: t(activeDisplayStage.label),
    completionTarget: { kind: "task", taskId: executionStatus.active_task.id },
    ...(completionSource === undefined ? {} : { completionSource }),
    steps: runDisplayStageDefinitions.map((stage, index) => {
      const status =
        index < activeDisplayIndex ? "done" : index === activeDisplayIndex ? "running" : "waiting";
      const isActive = index === activeDisplayIndex;
      const isImplementing = stage.id === "implement";
      const detail = isActive && isImplementing ? runtimeActionLabel(runtime, t) : undefined;
      const detailPrefix = isActive ? tokenLabel(runtime) : undefined;
      const activityLabel =
        isActive && isImplementing ? runtimeActivityLabel(runtime, options, t) : undefined;
      return {
        id: stage.id,
        label: t(stage.label),
        status,
        ...(isActive && activeElapsed !== undefined ? { elapsedLabel: activeElapsed } : {}),
        ...(detailPrefix === undefined ? {} : { detailPrefix }),
        ...(detail === undefined ? {} : { detail }),
        ...(activityLabel === undefined ? {} : { activityLabel }),
      };
    }),
  };
}

function contextSyncProgressPanel(
  executionStatus: ExecutionStatusProjection,
  options: ExecutionProgressTimingOptions,
  t: UiTranslator = englishText,
): ExecutionProgressPanelView | null {
  if (
    executionStatus.status !== "running" ||
    executionStatus.active_activity?.workflow_kind !== "context_sync" ||
    executionStatus.last_conclusion?.kind !== "completed" ||
    executionStatus.last_conclusion.task_id === undefined
  ) {
    return null;
  }

  const completionSource = completionSourceFromExecutionStatus(executionStatus);
  const activeElapsed = activeActivityElapsedLabel(executionStatus, options, t);
  const metrics = tokenMetrics(activeRuntime(executionStatus));
  return {
    key: `context-sync:${executionStatus.last_conclusion.task_id}`,
    title: t(EXECUTION_PROGRESS_TITLE),
    summary: executionStatus.summary,
    tone: "running",
    metaLabel: t("Synchronizing context"),
    completionTarget: { kind: "task", taskId: executionStatus.last_conclusion.task_id },
    ...(completionSource === undefined ? {} : { completionSource }),
    steps: [
      { id: "task_complete", label: t("Task completed"), status: "done" },
      {
        id: "context_sync",
        label: t("Synchronizing project context"),
        status: "running",
        ...(activeElapsed === undefined ? {} : { elapsedLabel: activeElapsed }),
        ...(metrics.length === 0 ? {} : { metrics }),
      },
    ],
  };
}

function pendingProgressPanel(
  executionStatus: ExecutionStatusProjection,
  t: UiTranslator = englishText,
): ExecutionProgressPanelView {
  const target: SidebarStatusShortcutView["target"] =
    executionStatus.blocked_by?.kind === "approval"
      ? { kind: "approval" }
      : { kind: "clarification" };
  const key =
    executionStatus.blocked_by?.kind === "approval"
      ? executionStatus.blocked_by.approval_id
      : executionStatus.blocked_by?.kind === "clarification"
        ? executionStatus.blocked_by.round_id
        : executionStatus.updated_at;

  return {
    key: `pending:${key}`,
    title: t(EXECUTION_PROGRESS_TITLE),
    summary: executionStatus.summary,
    tone: "pending",
    metaLabel: t("Needs input"),
    completionTarget: target,
    steps: [{ id: "waiting_for_input", label: t("Needs input"), status: "pending" }],
  };
}

function failedProgressPanel(
  executionStatus: ExecutionStatusProjection,
  t: UiTranslator = englishText,
): ExecutionProgressPanelView | null {
  const taskId =
    executionStatus.last_conclusion?.task_id ??
    (executionStatus.status === "failed" ? executionStatus.active_task?.id : undefined);
  if (taskId === undefined && executionStatus.status !== "failed") {
    return null;
  }

  return {
    key: `failed:${taskId ?? executionStatus.updated_at}`,
    failure: {
      failure: executionStatus.last_conclusion?.failure,
      diagnosticId: executionStatus.last_conclusion?.activity_ref,
      originalSummary: executionStatus.last_conclusion?.summary ?? executionStatus.summary,
    },
    title: t(EXECUTION_PROGRESS_TITLE),
    summary: executionStatus.last_conclusion?.summary ?? executionStatus.summary,
    tone: "failed",
    metaLabel: t("Failed"),
    ...(taskId === undefined ? {} : { completionTarget: { kind: "task", taskId } }),
    steps: [{ id: "run_failed", label: t("Run failed"), status: "failed" }],
  };
}

export function mapExecutionProgressPanel(
  executionStatus: ExecutionStatusProjection,
  options: ExecutionProgressTimingOptions = {},
  t: UiTranslator = englishText,
): ExecutionProgressPanelView | null {
  const runProgressPanel = runTaskProgressPanel(executionStatus, options, t);
  if (runProgressPanel !== null) {
    return runProgressPanel;
  }

  const contextSyncPanel = contextSyncProgressPanel(executionStatus, options, t);
  if (contextSyncPanel !== null) {
    return contextSyncPanel;
  }

  const procedureProgressPanel = runningProcedureProgressPanel(executionStatus, options, t);
  if (procedureProgressPanel !== null) {
    return procedureProgressPanel;
  }

  if (executionStatus.status === "pending") {
    return pendingProgressPanel(executionStatus, t);
  }

  if (executionStatus.status === "failed") {
    return failedProgressPanel(executionStatus, t);
  }

  return null;
}

export function mapScratchpadSubmitProgressPanel(
  input: {
    activeScratchpadRefreshFromSubmit: boolean;
    activeProjectContextBootstrap: boolean;
    activeTaskCompile: boolean;
    activeTaskCompileClarification: boolean;
    startedAt?: string;
    runtime?: ExecutionRuntimeSnapshot;
    now?: Date | number | string;
  },
  t: UiTranslator = englishText,
): ExecutionProgressPanelView {
  const waitingForDecision =
    input.activeTaskCompileClarification &&
    !input.activeScratchpadRefreshFromSubmit &&
    !input.activeProjectContextBootstrap &&
    !input.activeTaskCompile;
  const steps: ExecutionProgressPanelView["steps"] = [];
  const stepElapsedLabel = elapsedLabel(input.startedAt, input, t);

  if (input.activeProjectContextBootstrap) {
    const metrics = tokenMetrics(input.runtime);
    steps.push({
      id: "scratchpad_submit:project_context",
      label: t("Preparing project context"),
      status: "running",
      ...(stepElapsedLabel === undefined ? {} : { elapsedLabel: stepElapsedLabel }),
      detail: t("Creating project context for the first time"),
      ...(metrics.length === 0 ? {} : { metrics }),
    });
  } else if (input.activeTaskCompile || input.activeScratchpadRefreshFromSubmit) {
    const metrics = input.activeTaskCompile ? tokenMetrics(input.runtime) : [];
    steps.push({
      id: "scratchpad_submit:task_compile",
      label: t("Compiling Worklist tasks"),
      status: "running",
      ...(stepElapsedLabel === undefined ? {} : { elapsedLabel: stepElapsedLabel }),
      ...(metrics.length === 0 ? {} : { metrics }),
    });
  } else {
    steps.push({
      id: "scratchpad_submit:task_compile",
      label: t("Compiling Worklist tasks"),
      status: waitingForDecision ? "done" : "running",
    });
  }

  if (waitingForDecision) {
    steps.push({ id: "scratchpad_submit:needs_input", label: t("Needs input"), status: "pending" });
  }

  const activeStep = steps.find((step) => step.status === "running" || step.status === "pending");
  const activeLabel = activeStep?.label ?? t("Compiling Worklist tasks");

  return {
    key: "scratchpad-submit",
    title: t(EXECUTION_PROGRESS_TITLE),
    summary: waitingForDecision
      ? t("Task compilation needs a decision before Worklist can update.")
      : t("Preparing the Scratchpad for formal tasks."),
    tone: waitingForDecision ? "pending" : "running",
    metaLabel: waitingForDecision ? t("Needs input") : activeLabel,
    completionTarget: waitingForDecision ? { kind: "clarification" } : { kind: "scratchpad" },
    steps,
  };
}

export function completeExecutionProgressPanel(
  panel: ExecutionProgressPanelView,
  summary: string,
  t: UiTranslator = englishText,
): ExecutionProgressPanelView {
  return {
    ...panel,
    key: `${panel.key}:complete`,
    title: t(EXECUTION_PROGRESS_TITLE),
    summary,
    tone: "complete",
    metaLabel: t("Complete"),
    steps: panel.steps.map((step) => ({ ...step, status: "done" })),
  };
}

export function executionProgressPanelMatchesCompletion(
  panel: ExecutionProgressPanelView,
  conclusion: NonNullable<ExecutionStatusProjection["last_conclusion"]>,
): boolean {
  const source = panel.completionSource;
  if (source === undefined) {
    return true;
  }

  if (source.activityRef !== undefined) {
    return conclusion.activity_ref === source.activityRef;
  }
  if (source.workflowRef !== undefined) {
    return conclusion.workflow_ref === source.workflowRef;
  }
  if (source.taskId !== undefined) {
    return conclusion.task_id === source.taskId;
  }

  return true;
}

export function mapExecutionStatusShortcuts(
  executionStatus: ExecutionStatusProjection,
  t: UiTranslator = englishText,
): SidebarStatusShortcutView[] {
  if (executionStatus.status === "idle") {
    return [];
  }

  const shortcuts: SidebarStatusShortcutView[] = [];

  if (executionStatus.status === "pending") {
    const target: SidebarStatusShortcutView["target"] =
      executionStatus.blocked_by?.kind === "approval"
        ? { kind: "approval" }
        : { kind: "clarification" };
    shortcuts.push({
      key: "pending",
      label: t("Needs input"),
      title: t("Needs input"),
      tone: "pending",
      target,
    });
  }

  const failedTaskId =
    executionStatus.last_conclusion?.kind === "failed"
      ? executionStatus.last_conclusion.task_id
      : executionStatus.status === "failed"
        ? (executionStatus.active_task?.id ?? executionStatus.last_conclusion?.task_id)
        : undefined;
  if (failedTaskId !== undefined) {
    shortcuts.push({
      key: "failed",
      label: t("Run failed"),
      tone: "failed",
      target: { kind: "task", taskId: failedTaskId },
    });
  }

  if (executionStatus.status === "running" && executionStatus.active_task !== undefined) {
    const activeStage = activeRunDisplayStageDefinition(executionStatus.summary);
    shortcuts.push({
      key: "running",
      label: t(activeStage.label),
      title: t(activeStage.label),
      tone: "running",
      target: { kind: "task", taskId: executionStatus.active_task.id },
    });
  }

  const runningProcedure = runningProcedureShortcut(executionStatus, t);
  if (runningProcedure !== null) {
    shortcuts.push(runningProcedure);
  }

  return shortcuts;
}
