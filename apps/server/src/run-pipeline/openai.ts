import { procedureExecutionErrorFields } from "../providers/error-diagnostics.js";
import { providerFailureCode } from "../providers/failure-classification.js";
import { failurePresentation, failureReason } from "@tutti/shared/utils";
import type { RuntimeFailure } from "@tutti/shared/schemas/api";

import type { ProjectId, TaskId } from "@tutti/shared/ids";

import type { ApprovalRequestManager } from "../approvals/index.js";
import {
  createNodeNpmCheckPlan,
  executeCheckPlan,
  type CheckProcessCoordinator,
} from "../checks/index.js";
import type {
  ControlPlaneLogger,
  RunCorrectionContext,
  RunPipelineInput,
  RunPipelineResolution,
  RunPipelineResult,
  RunPipelineRunner,
} from "../control-plane/index.js";
import type { ProviderUsageRecorder } from "../provider-usage/index.js";
import type { OpenAiStructuredOutputClient } from "../providers/openai/sdk-procedure-runner.js";
import type {
  CandidateArtifactValidationResult,
  ValidateCandidateArtifactOptions,
} from "../artifacts/index.js";
import {
  runArtifactCandidateGate,
  type ArtifactApplicabilityJudge,
} from "./artifact-applicability.js";
import {
  checkSkipFields,
  checkStatus,
  checksSummary,
  completedWithoutRepoChanges,
  docsStatusForChangedPaths,
  failedBeforeChecks,
  failedFinishedResult,
  promotionNotAttempted,
  promotionNotPromoted,
  successfulRunSummary,
  type RunPromotionProjection,
} from "./result-projections.js";
import { runWorkspaceWriteTask } from "./task-run-invocation.js";
import type { TaskRunOutput } from "./task-run-output.js";
import { readOpenAiApiKeyCredential } from "../providers/openai/credential-store.js";
import { resolveOpenAiProviderConfig } from "../providers/openai/provider-config.js";
import {
  openAiCredentialAccess,
  type OpenAiCredentialAccess,
  type OpenAiExecutionConfig,
} from "../providers/openai/execution-access.js";
import { CodexAppServerWorkspaceWriteRunError } from "../providers/openai/app-server/workspace-write-run.js";
import {
  inspectCodexLinuxSandboxReadiness,
  type CodexLinuxSandboxReadiness,
} from "../providers/openai/app-server/linux-sandbox-readiness.js";
import type { CodexAppServerAgentContextRuntime } from "../providers/openai/app-server/skills.js";
import type { CodexAppServerInvocationCoordinator } from "../providers/openai/app-server/invocation-coordinator.js";
import type { CodexAppServerLifecycleIncident } from "../providers/openai/app-server/invocation-lifecycle.js";
import { getProjectUserSkillsRoot } from "../skills/index.js";
import {
  collectProjectSourceDiff,
  createAcceptedCheckpoint,
  inspectProjectWorkspace,
  WorkspaceOpsError,
} from "../workspace-ops/index.js";

export { TASK_RUN_OUTPUT_SCHEMA } from "./task-run-output.js";

export type OpenAiRunPipelineRunnerOptions = OpenAiCredentialAccess & {
  config: OpenAiExecutionConfig;
  workspaceRoot: string;
  promptsRoot?: string;
  tuttiHome?: string;
  projectId?: ProjectId;
  userSkillsRoot?: string;
  builtInSkillsRoot?: string;
  agentContext?: CodexAppServerAgentContextRuntime;
  approvalManager?: ApprovalRequestManager;
  codexCommand?: string;
  requestTimeoutMs?: number;
  turnTimeoutMs?: number;
  checkTimeoutMs?: number;
  checkProcessCoordinator?: CheckProcessCoordinator;
  baseEnv?: NodeJS.ProcessEnv;
  logger?: ControlPlaneLogger | undefined;
  recordUsage?: ProviderUsageRecorder;
  invocationCoordinator?: CodexAppServerInvocationCoordinator;
  onLifecycleIncident?: (incident: CodexAppServerLifecycleIncident) => void;
  artifactApplicabilityClient?: OpenAiStructuredOutputClient;
  artifactApplicabilityJudge?: ArtifactApplicabilityJudge;
  validateArtifactCandidate?: (
    options: ValidateCandidateArtifactOptions,
  ) => Promise<CandidateArtifactValidationResult>;
  codexSandboxReadiness?: () => CodexLinuxSandboxReadiness;
};

export type ProjectOpenAiRunPipelineRunnerOptions = {
  tuttiHome: string;
  projectId: ProjectId;
  workspaceRoot: string;
  promptsRoot?: string;
  agentContext?: CodexAppServerAgentContextRuntime;
  approvalManager?: ApprovalRequestManager;
  logger?: ControlPlaneLogger | undefined;
  recordUsage?: ProviderUsageRecorder;
  invocationCoordinator?: CodexAppServerInvocationCoordinator;
  checkProcessCoordinator?: CheckProcessCoordinator;
  onLifecycleIncident?: (incident: CodexAppServerLifecycleIncident) => void;
};

function summarizeProviderError(error: CodexAppServerWorkspaceWriteRunError): RunPipelineResult {
  const looksLikeSchemaError =
    error.details.turn_error_code === "invalid_json_schema" ||
    error.message.includes("invalid_json_schema") ||
    error.message.includes("Invalid schema") ||
    error.message.includes("response_format");
  const turnStateUnknown = error.details.turn_start_state === "start_requested";
  const errorCode = looksLikeSchemaError
    ? "codex_app_server_output_schema_invalid"
    : turnStateUnknown
      ? "codex_app_server_turn_state_unknown"
      : `codex_app_server_${error.code}`;

  const failureCode = turnStateUnknown
    ? error.code === "turn_timeout"
      ? "provider_turn_timeout"
      : "provider_turn_unknown"
    : looksLikeSchemaError
      ? "provider_schema_invalid"
      : (providerFailureCode(error) ?? failureReason(errorCode));
  const presentation = failurePresentation({ code: failureCode, context: "run", locale: "en" });

  return {
    ...failedBeforeChecks({
      summary: `${presentation.description} ${presentation.guidance}`,
      errorCode,
      retryable:
        !looksLikeSchemaError &&
        error.details.turn_start_state === "not_started" &&
        (error.code === "app_server_protocol_error" || error.code === "thread_start_failed"),
    }),
    failure: {
      code: failureCode,
      phase: "unknown",
    },
  };
}

function summarizeWorkspaceOpsError(
  error: WorkspaceOpsError,
  changedPaths: string[] | undefined,
): RunPipelineResult {
  return failedBeforeChecks({
    summary: `Workspace operation failed. (workspace_ops_${error.code})`,
    errorCode: `workspace_ops_${error.code}`,
    retryable: error.code === "conflict",
    ...(changedPaths === undefined ? {} : { changedPaths }),
    promotion:
      error.code === "conflict"
        ? promotionNotPromoted(
            "mainline_not_promotable",
            "Workspace state could not be accepted safely.",
          )
        : promotionNotAttempted(
            "workspace_ops_failed",
            "Workspace operation failed before promotion.",
          ),
  });
}

function runLineageFields(input: RunPipelineInput): Record<string, unknown> {
  return {
    run_lineage_kind: input.run_lineage.kind,
    run_lineage_attempt: input.run_lineage.attempt,
    ...(input.run_lineage.kind !== "initial"
      ? {
          parent_activity_ref: input.run_lineage.parent_activity_ref,
          root_activity_ref: input.run_lineage.root_activity_ref,
        }
      : {}),
  };
}

function runPipelineFields(input: RunPipelineInput): Record<string, unknown> {
  return {
    activity_ref: input.activity_ref,
    task_id: input.task.id,
    trigger: input.dispatch_context.trigger,
    ...runLineageFields(input),
  };
}

function logRunPipelineStage(
  options: OpenAiRunPipelineRunnerOptions,
  input: RunPipelineInput,
  fields: Record<string, unknown>,
  message: string,
): void {
  options.logger?.info(
    {
      ...runPipelineFields(input),
      ...fields,
    },
    message,
  );
}

function stageProgressSummary(stage: string): string {
  switch (stage) {
    case "workspace_inspect":
      return "inspecting the persistent project workspace.";
    case "codex_sandbox_preflight":
      return "checking the Host Codex sandbox environment.";
    case "provider_task_run":
      return "running Codex task implementation.";
    case "provider_retry":
      return "retrying Codex task after a transient provider failure.";
    case "candidate_diff_collect":
      return "collecting candidate changes.";
    case "artifact_candidate_validate":
      return "validating the candidate Artifact preview.";
    case "checks":
      return "running project checks.";
    case "post_checks_diff_collect":
      return "collecting the final project changes after checks.";
    case "accepted_checkpoint":
      return "saving the validated project state as an accepted checkpoint.";
    case "self_correction":
      return "retrying task implementation after pipeline feedback.";
    default:
      return `running stage ${stage}.`;
  }
}

function reportRunPipelineStageStarted(input: RunPipelineInput, stage: string): void {
  input.on_stage?.({
    stage,
    summary: stageProgressSummary(stage),
  });
}

function stageErrorFields(error: unknown): Record<string, unknown> {
  const providerCode = providerFailureCode(error);
  return {
    ...procedureExecutionErrorFields(error),
    ...(providerCode === undefined ? {} : { provider_failure_code: providerCode }),
  };
}

function elapsedMs(startedAt: number): number {
  return Math.max(0, Date.now() - startedAt);
}

async function loggedAsyncStage<T>(
  options: OpenAiRunPipelineRunnerOptions,
  input: RunPipelineInput,
  stage: string,
  run: () => Promise<T>,
  completedFields: (result: T) => Record<string, unknown> = () => ({}),
): Promise<T> {
  const startedAt = Date.now();
  reportRunPipelineStageStarted(input, stage);
  logRunPipelineStage(options, input, { stage }, "Run pipeline stage started");
  try {
    const result = await run();
    logRunPipelineStage(
      options,
      input,
      {
        stage,
        duration_ms: elapsedMs(startedAt),
        ...completedFields(result),
      },
      "Run pipeline stage completed",
    );
    return result;
  } catch (error) {
    logRunPipelineStage(
      options,
      input,
      {
        stage,
        duration_ms: elapsedMs(startedAt),
        ...stageErrorFields(error),
      },
      "Run pipeline stage failed",
    );
    throw error;
  }
}

function loggedSyncStage<T>(
  options: OpenAiRunPipelineRunnerOptions,
  input: RunPipelineInput,
  stage: string,
  run: () => T,
  completedFields: (result: T) => Record<string, unknown> = () => ({}),
): T {
  const startedAt = Date.now();
  reportRunPipelineStageStarted(input, stage);
  logRunPipelineStage(options, input, { stage }, "Run pipeline stage started");
  try {
    const result = run();
    logRunPipelineStage(
      options,
      input,
      {
        stage,
        duration_ms: elapsedMs(startedAt),
        ...completedFields(result),
      },
      "Run pipeline stage completed",
    );
    return result;
  } catch (error) {
    logRunPipelineStage(
      options,
      input,
      {
        stage,
        duration_ms: elapsedMs(startedAt),
        ...stageErrorFields(error),
      },
      "Run pipeline stage failed",
    );
    throw error;
  }
}

const MAX_SELF_CORRECTION_RETRIES = 1;

type SelfCorrectionRequest = {
  request_kind: "self_correction";
  fallback: RunPipelineResult;
  correction_context: RunCorrectionContext;
};

type AttemptResult = RunPipelineResult | SelfCorrectionRequest;

function runPipelineResultPromotion(result: RunPipelineResult): RunPromotionProjection | undefined {
  return "promotion" in result ? result.promotion : undefined;
}

function buildCorrectionContext(input: {
  result: RunPipelineResult;
  previousProviderResult: TaskRunOutput;
  reasonCode: string;
  guidance: string;
  diagnostic?: RunCorrectionContext["diagnostic"];
}): RunCorrectionContext {
  const correction: RunCorrectionContext = {
    previous_provider_result: input.previousProviderResult,
    summary: input.result.summary,
    reason_code: input.reasonCode,
    guidance: input.guidance,
    diagnostic: input.diagnostic ?? {
      source: "pipeline",
      text: input.result.summary,
      truncated: false,
    },
    promotion_failure: null,
  };
  const promotion = runPipelineResultPromotion(input.result);
  if (promotion?.status === "not_promoted") {
    correction.promotion_failure = {
      reason_code: promotion.reason_code ?? input.reasonCode,
      summary: promotion.summary ?? input.result.summary,
    };
  }

  return correction;
}

function requestSelfCorrection(input: {
  result: RunPipelineResult;
  previousProviderResult: TaskRunOutput;
  reasonCode: string;
  guidance: string;
  diagnostic?: RunCorrectionContext["diagnostic"];
}): SelfCorrectionRequest {
  return {
    request_kind: "self_correction",
    fallback: input.result,
    correction_context: buildCorrectionContext(input),
  };
}

function selfCorrectionInput(
  input: RunPipelineInput,
  nextAttempt: number,
  correctionContext: RunCorrectionContext,
): RunPipelineInput {
  return {
    ...input,
    run_lineage: {
      ...input.run_lineage,
      attempt: nextAttempt,
    },
    correction_context: correctionContext,
  };
}

function appendSelfCorrectionExhaustedSummary(input: {
  result: RunPipelineResult;
  attemptedRetries: number;
}): RunPipelineResult {
  if (input.attemptedRetries <= 0) {
    return input.result;
  }

  return {
    ...input.result,
    summary: `${input.result.summary} Self-correction retry limit reached after ${input.attemptedRetries} retry attempt${input.attemptedRetries === 1 ? "" : "s"}.`,
  };
}

function isSelfCorrectionRequest(result: AttemptResult): result is SelfCorrectionRequest {
  return "request_kind" in result && result.request_kind === "self_correction";
}

async function runTaskAttempt(
  options: OpenAiRunPipelineRunnerOptions,
  input: RunPipelineInput,
): Promise<AttemptResult> {
  let changedPaths: string[] | undefined;

  try {
    if (options.codexSandboxReadiness !== undefined) {
      const readiness = loggedSyncStage(
        options,
        input,
        "codex_sandbox_preflight",
        options.codexSandboxReadiness,
        (result) => ({
          sandbox_readiness: result.kind,
          ...(result.kind === "unavailable" ? { reason_code: result.reason } : {}),
        }),
      );
      if (readiness.kind === "unavailable") {
        return {
          result_kind: "needs_human",
          summary: readiness.summary,
          clarification_request_payload: {
            title: "Host sandbox setup required",
            summary: readiness.summary,
            request: `${readiness.guidance} After the project Host environment is fixed, submit this round to retry the same task.`,
          },
        };
      }
    }

    loggedSyncStage(
      options,
      input,
      "workspace_inspect",
      () => inspectProjectWorkspace(options.workspaceRoot),
      (inspection) => ({ head_oid: inspection.head_ref }),
    );

    const taskOutput = await loggedAsyncStage(
      options,
      input,
      "provider_task_run",
      () => runWorkspaceWriteTask(options, input),
      (output) => ({ decision: output.decision }),
    );
    const diff = loggedSyncStage(
      options,
      input,
      "candidate_diff_collect",
      () => collectProjectSourceDiff(options.workspaceRoot),
      (result) => ({ changed_path_count: result.changed_paths.length }),
    );
    changedPaths = diff.changed_paths;

    if (taskOutput.decision === "needs_human") {
      logRunPipelineStage(
        options,
        input,
        {
          stage: "provider_task_run",
          decision: taskOutput.decision,
          changed_path_count: changedPaths.length,
        },
        "Run pipeline needs human input",
      );
      return {
        result_kind: "needs_human",
        summary: taskOutput.summary,
        clarification_request_payload: taskOutput.clarification_request_payload,
        changed_paths: changedPaths,
      };
    }

    if (taskOutput.decision === "failed") {
      const errorCode = "codex_task_failed";
      return failedBeforeChecks({
        summary: taskOutput.summary,
        errorCode,
        retryable: false,
        changedPaths,
        promotion: promotionNotAttempted(errorCode, taskOutput.summary),
      });
    }

    if (!diff.has_changes && taskOutput.decision === "completed_no_repo_changes") {
      return completedWithoutRepoChanges({
        summary: taskOutput.summary,
        ...(taskOutput.user_note_candidate === undefined
          ? {}
          : { userNoteCandidate: taskOutput.user_note_candidate }),
      });
    }

    if (!diff.has_changes) {
      const result = failedBeforeChecks({
        summary: "Codex completed the Run but produced no candidate changes.",
        errorCode: "no_candidate_changes",
        retryable: false,
        changedPaths,
        promotion: promotionNotAttempted(
          "no_candidate_changes",
          "No candidate changes were available for promotion.",
        ),
      });
      return requestSelfCorrection({
        result,
        previousProviderResult: taskOutput,
        reasonCode: "no_candidate_changes",
        guidance: "Produce a concrete candidate diff for the current task goal and scope.",
      });
    }

    const artifactGate = await loggedAsyncStage(
      options,
      input,
      "artifact_candidate_validate",
      () =>
        runArtifactCandidateGate({
          repoRoot: options.workspaceRoot,
          task: {
            title: input.task.title,
            goal: input.task_detail.detail.contract.goal,
            scope: input.task_detail.detail.contract.scope,
          },
          diff,
          config: options.config,
          ...openAiCredentialAccess(options),
          ...(options.promptsRoot === undefined ? {} : { promptsRoot: options.promptsRoot }),
          ...(options.baseEnv === undefined ? {} : { baseEnv: options.baseEnv }),
          ...(options.artifactApplicabilityClient === undefined
            ? {}
            : { client: options.artifactApplicabilityClient }),
          ...(options.artifactApplicabilityJudge === undefined
            ? {}
            : { judge: options.artifactApplicabilityJudge }),
          ...(options.validateArtifactCandidate === undefined
            ? {}
            : { validateCandidate: options.validateArtifactCandidate }),
          ...(options.recordUsage === undefined ? {} : { recordUsage: options.recordUsage }),
          activityRef: input.activity_ref,
          taskId: input.task.id as TaskId,
        }),
      (result) => ({
        artifact_gate_status: result.status,
        ...(result.status === "passed"
          ? { artifact_gate_disposition: result.disposition }
          : { artifact_reason_code: result.failure.reason_code }),
      }),
    );
    if (artifactGate.status === "failed") {
      const artifactResult = failedBeforeChecks({
        summary: artifactGate.failure.summary,
        errorCode: artifactGate.failure.reason_code,
        retryable: false,
        changedPaths,
        promotion: promotionNotAttempted(
          artifactGate.failure.reason_code,
          "Artifact candidate validation failed, so promotion was not attempted.",
        ),
      });
      if (!artifactGate.correctable) {
        return artifactResult;
      }
      return requestSelfCorrection({
        result: artifactResult,
        previousProviderResult: taskOutput,
        reasonCode: artifactGate.failure.reason_code,
        guidance: artifactGate.failure.guidance,
        diagnostic: artifactGate.failure.diagnostic,
      });
    }

    let docs = docsStatusForChangedPaths(changedPaths);

    const checkPlan = createNodeNpmCheckPlan({ workspaceRoot: options.workspaceRoot });
    const checks = await loggedAsyncStage(
      options,
      input,
      "checks",
      () =>
        executeCheckPlan({
          workspaceRoot: options.workspaceRoot,
          plan: checkPlan,
          ...(options.checkTimeoutMs === undefined ? {} : { timeoutMs: options.checkTimeoutMs }),
          ...(options.checkProcessCoordinator === undefined
            ? {}
            : { processCoordinator: options.checkProcessCoordinator }),
        }),
      (result) => ({ checks_status: result.status, command_count: result.commands.length }),
    );

    if (checks.status === "failed") {
      const result = failedFinishedResult({
        summary: checksSummary(checks),
        checks,
        docs,
        changedPaths,
        promotion: promotionNotAttempted(
          "checks_failed",
          "Local checks failed, so promotion was not attempted.",
        ),
      });
      return requestSelfCorrection({
        result,
        previousProviderResult: taskOutput,
        reasonCode: "checks_failed",
        guidance:
          "Use the failed checks summary to fix the candidate so the task can pass Tenso checks.",
      });
    }

    const postChecksDiff = loggedSyncStage(
      options,
      input,
      "post_checks_diff_collect",
      () => collectProjectSourceDiff(options.workspaceRoot),
      (result) => ({ changed_path_count: result.changed_paths.length }),
    );
    changedPaths = postChecksDiff.changed_paths;
    docs = docsStatusForChangedPaths(changedPaths);
    if (!postChecksDiff.has_changes) {
      const result = failedFinishedResult({
        summary: "Checks completed but no candidate changes remain for acceptance.",
        checks,
        docs,
        changedPaths,
        promotion: promotionNotAttempted(
          "no_candidate_changes",
          "No candidate changes were available for promotion after checks.",
        ),
      });
      return requestSelfCorrection({
        result,
        previousProviderResult: taskOutput,
        reasonCode: "no_candidate_changes",
        guidance: "Produce a concrete final candidate diff for the current task goal and scope.",
      });
    }

    const checkpoint = loggedSyncStage(
      options,
      input,
      "accepted_checkpoint",
      () =>
        createAcceptedCheckpoint({
          workspaceRoot: options.workspaceRoot,
          taskId: input.task.id as TaskId,
          activityRef: input.activity_ref,
          summary: `Complete Tenso task: ${input.task.title}`,
        }),
      (result) => ({
        promoted_commit_oid: result.promoted_commit_oid,
        checkpoint_disposition: result.disposition,
      }),
    );

    return {
      result_kind: "finished",
      outcome: "completed",
      summary: successfulRunSummary({
        implementation: taskOutput.summary,
        checks,
        completion: "Accepted checkpoint complete.",
      }),
      ...(taskOutput.user_note_candidate === undefined
        ? {}
        : { user_note_candidate: taskOutput.user_note_candidate }),
      checks: checkStatus(checks),
      docs,
      ...checkSkipFields(checks),
      changed_paths: changedPaths,
      promotion: {
        status: "promoted",
        commit_oid: checkpoint.promoted_commit_oid,
        summary: "Accepted checkpoint created after validation and checks.",
      },
    };
  } catch (error) {
    if (changedPaths === undefined) {
      try {
        changedPaths = collectProjectSourceDiff(options.workspaceRoot).changed_paths;
      } catch {
        // Preserve the original pipeline error when the best-effort diff cannot be collected.
      }
    }
    if (error instanceof CodexAppServerWorkspaceWriteRunError) {
      return {
        ...summarizeProviderError(error),
        ...(changedPaths === undefined ? {} : { changed_paths: changedPaths }),
      };
    }
    if (error instanceof WorkspaceOpsError) {
      return summarizeWorkspaceOpsError(error, changedPaths);
    }

    return failedBeforeChecks({
      summary: "Run pipeline could not complete. (run_pipeline_failed)",
      errorCode: "run_pipeline_failed",
      retryable: false,
      ...(changedPaths === undefined ? {} : { changedPaths }),
    });
  }
}

export function failurePhase(stage: string): RuntimeFailure["phase"] {
  if (stage === "accepted_checkpoint") return "saving";
  if (
    [
      "checks",
      "post_checks_diff_collect",
      "candidate_diff_collect",
      "artifact_candidate_validate",
    ].includes(stage)
  )
    return "validating";
  if (stage === "provider_task_finalize") return "finalizing";
  if (["provider_task_recovery", "self_correction"].includes(stage)) return "recovering";
  if (["provider_task_run", "provider_task_execute", "provider_retry"].includes(stage))
    return "executing";
  return "preparing";
}

export function createOpenAiRunPipelineRunner(
  options: OpenAiRunPipelineRunnerOptions,
): RunPipelineRunner {
  return {
    async runTask(input: RunPipelineInput): Promise<RunPipelineResult> {
      let currentInput = input;
      let selfCorrectionRetries = 0;

      for (;;) {
        let phase: RuntimeFailure["phase"] = "preparing";
        const result = await runTaskAttempt(options, {
          ...currentInput,
          on_stage: (progress) => {
            phase = failurePhase(progress.stage);
            currentInput.on_stage?.(progress);
          },
        });
        const terminal = isSelfCorrectionRequest(result) ? result.fallback : result;
        if (
          terminal.result_kind === "failed" ||
          (terminal.result_kind === "finished" && terminal.outcome === "failed")
        ) {
          terminal.failure = {
            code:
              terminal.failure?.code ??
              failureReason(
                terminal.result_kind === "failed"
                  ? terminal.error_code
                  : terminal.checks === "failed"
                    ? "checks_failed"
                    : terminal.promotion?.reason_code,
              ),
            phase,
          };
        }

        if (!isSelfCorrectionRequest(result)) {
          return result;
        }

        if (selfCorrectionRetries >= MAX_SELF_CORRECTION_RETRIES) {
          return appendSelfCorrectionExhaustedSummary({
            result: result.fallback,
            attemptedRetries: selfCorrectionRetries,
          });
        }

        selfCorrectionRetries += 1;
        const correctionContext = result.correction_context;
        const nextAttempt = currentInput.run_lineage.attempt + 1;
        input.on_stage?.({
          stage: "self_correction",
          summary: "retrying task implementation after pipeline feedback.",
        });
        logRunPipelineStage(
          options,
          currentInput,
          {
            stage: "self_correction",
            next_attempt: nextAttempt,
            reason_code: correctionContext.reason_code,
          },
          "Run pipeline scheduling self-correction retry",
        );
        currentInput = selfCorrectionInput(input, nextAttempt, correctionContext);
      }
    },
  };
}

export function resolveProjectOpenAiRunPipelineRunner(
  options: ProjectOpenAiRunPipelineRunnerOptions,
): RunPipelineResolution {
  const resolution = resolveOpenAiProviderConfig({
    tuttiHome: options.tuttiHome,
    projectId: options.projectId,
  });
  if (resolution.kind === "unavailable") {
    return { kind: "not_configured" };
  }

  const config = resolution.config;
  let credential: { secret: string };
  try {
    credential = readOpenAiApiKeyCredential(
      options.tuttiHome,
      options.projectId,
      config.credential_ref,
    );
  } catch {
    return { kind: "not_configured" };
  }

  return {
    kind: "ready",
    runner: createOpenAiRunPipelineRunner({
      config,
      apiKey: credential.secret,
      workspaceRoot: options.workspaceRoot,
      tuttiHome: options.tuttiHome,
      projectId: options.projectId,
      userSkillsRoot: getProjectUserSkillsRoot(options.tuttiHome, options.projectId),
      ...(options.agentContext === undefined ? {} : { agentContext: options.agentContext }),
      ...(options.approvalManager === undefined
        ? {}
        : { approvalManager: options.approvalManager }),
      ...(options.promptsRoot === undefined ? {} : { promptsRoot: options.promptsRoot }),
      ...(options.logger === undefined ? {} : { logger: options.logger }),
      ...(options.recordUsage === undefined ? {} : { recordUsage: options.recordUsage }),
      ...(options.invocationCoordinator === undefined
        ? {}
        : { invocationCoordinator: options.invocationCoordinator }),
      ...(options.checkProcessCoordinator === undefined
        ? {}
        : { checkProcessCoordinator: options.checkProcessCoordinator }),
      ...(options.onLifecycleIncident === undefined
        ? {}
        : { onLifecycleIncident: options.onLifecycleIncident }),
      ...(process.platform === "linux"
        ? { codexSandboxReadiness: () => inspectCodexLinuxSandboxReadiness() }
        : {}),
    }),
  };
}
