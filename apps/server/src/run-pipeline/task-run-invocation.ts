import type { TaskId } from "@tutti/shared/ids";
import { openAiCredentialAccess } from "../providers/openai/execution-access.js";

import type { RunPipelineInput } from "../control-plane/index.js";
import { renderPromptTemplate } from "../prompt-templates/index.js";
import { renderLanguageAwarePrompt } from "../communication-language/prompt.js";
import { CODEX_APP_SERVER_VERSION } from "../providers/openai/codex-app-server.js";
import {
  CodexAppServerWorkspaceWriteRunError,
  DEFAULT_CODEX_TASK_TURN_TIMEOUT_MS,
  runCodexAppServerWorkspaceWriteRun,
  type CodexAppServerApprovalHandler,
  type CodexAppServerWorkspaceWriteRunResult,
} from "../providers/openai/app-server/workspace-write-run.js";
import {
  acquireCodexTaskSessionLock,
  createProviderFingerprint,
  markCodexTaskSessionArchived,
  openCodexTaskSession,
  readCodexSessionRecoveryEvidence,
  recordCodexSessionArchiveFailure,
  recordCodexTaskSessionThread,
  writeCodexSessionRecoveryEvidence,
  type CodexTaskSession,
} from "../providers/openai/app-server/session-store.js";
import type { CodexAppServerSkillSelectionName } from "../providers/openai/app-server/skills.js";
import type { OpenAiRunPipelineRunnerOptions } from "./openai.js";
import {
  TASK_RUN_OUTPUT_SCHEMA,
  isInitialTaskRunOutput,
  normalizeTaskRunOutput,
  type InitialTaskRunOutput,
  type TaskRunOutput,
} from "./task-run-output.js";

function taskContractRunInput(input: RunPipelineInput) {
  return {
    title: input.task.title,
    goal: input.task_detail.detail.contract.goal,
    scope: input.task_detail.detail.contract.scope,
    ...(input.source_messages === undefined || input.source_messages.length === 0
      ? {}
      : { source_messages: input.source_messages.map((message) => ({ ...message })) }),
    ...(input.clarification_rounds === undefined || input.clarification_rounds.length === 0
      ? {}
      : {
          clarification_rounds: input.clarification_rounds.map((round) => ({
            request: {
              ...(round.request_payload.title === undefined
                ? {}
                : { title: round.request_payload.title }),
              summary: round.request_payload.summary,
              request: round.request_payload.request,
            },
            answer_messages: round.answer_messages.map((message) => ({ ...message })),
          })),
        }),
    ...(input.recent_references === undefined || input.recent_references.length === 0
      ? {}
      : { recent_references: input.recent_references }),
  };
}

function renderResultContract(options: OpenAiRunPipelineRunnerOptions): string {
  return renderPromptTemplate({
    templateKey: "runs.task_result_contract",
    ...(options.promptsRoot === undefined ? {} : { promptsRoot: options.promptsRoot }),
  });
}

function createExecutePrompt(
  options: OpenAiRunPipelineRunnerOptions,
  input: RunPipelineInput,
  session: CodexTaskSession | undefined,
): string {
  let executionInput: unknown;
  if (input.run_lineage.kind === "continuation") {
    if (input.continuation_context === undefined) {
      throw new CodexAppServerWorkspaceWriteRunError(
        "session_unavailable",
        "Task continuation context is unavailable.",
      );
    }
    executionInput = {
      continuation: input.continuation_context,
      ...(session === undefined ||
      session.disposition !== "resumed" ||
      session.metadata.thread_id === undefined
        ? { task_context: taskContractRunInput(input) }
        : {}),
    };
  } else {
    executionInput = taskContractRunInput(input);
  }

  return renderLanguageAwarePrompt(
    {
      templateKey: "runs.task_execute",
      ...(options.promptsRoot === undefined ? {} : { promptsRoot: options.promptsRoot }),
      variables: { execution_input_json: executionInput },
    },
    input.communication_language,
  );
}

function createFinalizePrompt(
  options: OpenAiRunPipelineRunnerOptions,
  input: RunPipelineInput,
): string {
  return renderLanguageAwarePrompt(
    {
      templateKey: "runs.task_finalize",
      ...(options.promptsRoot === undefined ? {} : { promptsRoot: options.promptsRoot }),
      variables: { result_contract: renderResultContract(options) },
    },
    input.communication_language,
  );
}

function createRecoveryPrompt(input: {
  options: OpenAiRunPipelineRunnerOptions;
  pipelineInput: RunPipelineInput;
  session: CodexTaskSession | undefined;
  recovery: unknown;
}): string {
  const needsCanonicalContext =
    input.session === undefined || input.session.metadata.thread_id === undefined;
  return renderLanguageAwarePrompt(
    {
      templateKey: "runs.task_recovery",
      ...(input.options.promptsRoot === undefined
        ? {}
        : { promptsRoot: input.options.promptsRoot }),
      variables: {
        recovery_input_json: {
          ...(needsCanonicalContext
            ? { task_context: taskContractRunInput(input.pipelineInput) }
            : {}),
          recovery: input.recovery,
        },
        result_contract: renderResultContract(input.options),
      },
    },
    input.pipelineInput.communication_language,
  );
}

function usageSource(input: RunPipelineInput, phase: "execute" | "finalize" | "recovery"): string {
  if (phase === "finalize") {
    return "task_result_finalize";
  }
  if (phase === "recovery") {
    return "task_result_recovery";
  }
  return input.run_lineage.kind === "continuation"
    ? "follow_up_execute"
    : input.run_lineage.kind === "retry"
      ? "manual_retry_execute"
      : "workspace_write_execute";
}

function createApprovalHandler(
  options: OpenAiRunPipelineRunnerOptions,
  input: RunPipelineInput,
): CodexAppServerApprovalHandler | undefined {
  const manager = options.approvalManager;
  return manager === undefined
    ? undefined
    : (approvalInput) =>
        manager.awaitApproval({
          request: approvalInput.request,
          context: {
            taskId: input.task.id as TaskId,
            activityRef: input.activity_ref,
            workspaceRoot: approvalInput.context.workspaceRoot,
            codexHome: approvalInput.context.codexHome,
            ...(approvalInput.context.tuttiHome === undefined
              ? {}
              : { tuttiHome: approvalInput.context.tuttiHome }),
            ...(approvalInput.context.builtInSkillsRoot === undefined
              ? {}
              : { builtInSkillsRoot: approvalInput.context.builtInSkillsRoot }),
            sensitiveValues: approvalInput.context.sensitiveValues,
          },
          timeoutMs: approvalInput.context.turnTimeoutMs,
        });
}

function openTaskSession(
  options: OpenAiRunPipelineRunnerOptions,
  input: RunPipelineInput,
): CodexTaskSession | undefined {
  if (options.tuttiHome === undefined || options.projectId === undefined) {
    return undefined;
  }
  try {
    return openCodexTaskSession({
      tuttiHome: options.tuttiHome,
      projectId: options.projectId,
      taskId: input.task.id as TaskId,
      compatibility: {
        codexVersion: CODEX_APP_SERVER_VERSION,
        model: options.config.default_model,
        providerFingerprint: createProviderFingerprint({
          providerKind: "openai",
          ...(options.config.api_base_url === undefined
            ? {}
            : { apiBaseUrl: options.config.api_base_url }),
        }),
      },
    });
  } catch {
    throw new CodexAppServerWorkspaceWriteRunError(
      "session_unavailable",
      "The durable Codex task session is unavailable.",
    );
  }
}

async function runTaskTurn<TOutput>(input: {
  options: OpenAiRunPipelineRunnerOptions;
  pipelineInput: RunPipelineInput;
  prompt: string;
  phase: "execute" | "finalize" | "recovery";
  sandboxMode: "danger-full-access" | "read-only";
  networkAccess: boolean;
  session: CodexTaskSession | undefined;
  setSession: (session: CodexTaskSession) => void;
  skillSelectionName?: CodexAppServerSkillSelectionName;
  approvalHandler?: CodexAppServerApprovalHandler;
  outputSchema?: unknown;
  validateOutput?: (value: unknown) => value is TOutput;
  archiveAfterTurn?: (output: TOutput) => boolean;
}): Promise<CodexAppServerWorkspaceWriteRunResult<TOutput>> {
  let activeSession = input.session;
  const deadline = Date.now() + (input.options.turnTimeoutMs ?? DEFAULT_CODEX_TASK_TURN_TIMEOUT_MS);
  const invoke = () =>
    runCodexAppServerWorkspaceWriteRun<TOutput>({
      ...openAiCredentialAccess(input.options),
      workspaceRoot: input.options.workspaceRoot,
      prompt: input.prompt,
      sandboxMode: input.sandboxMode,
      networkAccess: input.networkAccess,
      defaultModel: input.options.config.default_model,
      approvalContext: {
        workspaceRoot: input.options.workspaceRoot,
        taskId: input.pipelineInput.task.id as TaskId,
        activityRef: input.pipelineInput.activity_ref,
      },
      ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
      ...(input.validateOutput === undefined ? {} : { validateOutput: input.validateOutput }),
      ...(input.skillSelectionName === undefined
        ? {}
        : { skillSelectionName: input.skillSelectionName }),
      ...(input.approvalHandler === undefined ? {} : { approvalHandler: input.approvalHandler }),
      ...(input.options.config.api_base_url === undefined
        ? {}
        : { apiBaseUrl: input.options.config.api_base_url }),
      ...(input.options.tuttiHome === undefined ? {} : { tuttiHome: input.options.tuttiHome }),
      ...(input.options.userSkillsRoot === undefined
        ? {}
        : { userSkillsRoot: input.options.userSkillsRoot }),
      ...(input.options.builtInSkillsRoot === undefined
        ? {}
        : { builtInSkillsRoot: input.options.builtInSkillsRoot }),
      ...(input.options.agentContext === undefined
        ? {}
        : { agentContext: input.options.agentContext }),
      ...(input.options.codexCommand === undefined
        ? {}
        : { codexCommand: input.options.codexCommand }),
      ...(input.options.requestTimeoutMs === undefined
        ? {}
        : { requestTimeoutMs: input.options.requestTimeoutMs }),
      turnTimeoutMs: Math.max(1, deadline - Date.now()),
      ...(input.options.baseEnv === undefined ? {} : { baseEnv: input.options.baseEnv }),
      ...(input.options.invocationCoordinator === undefined
        ? {}
        : { invocationCoordinator: input.options.invocationCoordinator }),
      ...(input.options.onLifecycleIncident === undefined
        ? {}
        : { onLifecycleIncident: input.options.onLifecycleIncident }),
      ...(activeSession === undefined
        ? {}
        : {
            session: {
              codexHome: activeSession.codexHome,
              ...(activeSession.metadata.thread_id === undefined
                ? {}
                : { threadId: activeSession.metadata.thread_id }),
              ...(activeSession.metadata.lifecycle === "archived" ? { unarchive: true } : {}),
              onThreadReady: (threadId: string) => {
                const updated = recordCodexTaskSessionThread(activeSession!, threadId);
                activeSession = updated;
                input.setSession(updated);
              },
              ...(input.archiveAfterTurn === undefined
                ? {}
                : {
                    archiveAfterTurn: input.archiveAfterTurn,
                    onThreadArchived: () => {
                      const updated = markCodexTaskSessionArchived(activeSession!);
                      activeSession = updated;
                      input.setSession(updated);
                    },
                    onThreadArchiveFailure: () => {
                      recordCodexSessionArchiveFailure(activeSession!);
                    },
                  }),
            },
          }),
      runtimeTelemetry: {
        activityRef: input.pipelineInput.activity_ref,
        stageId: `provider_task_${input.phase}`,
        workspaceRoot: input.options.workspaceRoot,
        onSnapshot: (snapshot) =>
          input.pipelineInput.on_stage?.({
            stage: `provider_task_${input.phase}`,
            summary:
              input.phase === "execute"
                ? "running Codex task implementation."
                : input.phase === "finalize"
                  ? "preparing the task result."
                  : "recovering the task result.",
            runtime: snapshot,
          }),
      },
    });

  input.pipelineInput.on_stage?.({
    stage: `provider_task_${input.phase}`,
    summary:
      input.phase === "execute"
        ? "running Codex task implementation."
        : input.phase === "finalize"
          ? "preparing the task result."
          : "recovering the task result.",
  });
  let result: CodexAppServerWorkspaceWriteRunResult<TOutput>;
  try {
    result = await invoke();
  } catch (error) {
    const canRetryBeforeTurn =
      error instanceof CodexAppServerWorkspaceWriteRunError &&
      error.details.turn_start_state === "not_started" &&
      (error.code === "app_server_protocol_error" || error.code === "thread_start_failed") &&
      Date.now() < deadline;
    if (!canRetryBeforeTurn) {
      throw error;
    }
    input.pipelineInput.on_stage?.({
      stage: "provider_retry",
      summary: "retrying the Codex connection before the task turn started.",
    });
    result = await invoke();
  }

  if (input.options.recordUsage !== undefined && result.usage !== undefined) {
    input.options.recordUsage({
      provider: "openai",
      source: usageSource(input.pipelineInput, input.phase),
      model: result.model,
      usage: result.usage,
      activity_ref: input.pipelineInput.activity_ref,
      task_id: input.pipelineInput.task.id as TaskId,
      run_lineage_kind: input.pipelineInput.run_lineage.kind,
    });
  }
  return result;
}

function outputRecoveryEvidence(error: CodexAppServerWorkspaceWriteRunError) {
  return {
    previous_agent_output: error.details.agent_output ?? "",
    provider_output_failure: {
      kind: error.code === "output_parse_failed" ? "malformed_or_missing_json" : "schema_mismatch",
      diagnostic: error.message,
    },
  };
}

function taskResultEndsCurrentLineage(output: InitialTaskRunOutput): boolean {
  return !("needs_human" in output.result);
}

function gateRecoveryEvidence(input: RunPipelineInput) {
  const context = input.correction_context!;
  return {
    previous_provider_result: context.previous_provider_result,
    gate_failure: {
      summary: context.summary,
      reason_code: context.reason_code,
      guidance: context.guidance,
      diagnostic: context.diagnostic,
      promotion_failure: context.promotion_failure,
    },
  };
}

function recoveryEvidenceForRun(input: {
  pipelineInput: RunPipelineInput;
  session: CodexTaskSession | undefined;
  current: Record<string, unknown>;
}): Record<string, unknown> {
  if (input.pipelineInput.run_lineage.kind !== "retry" || input.session === undefined) {
    return input.current;
  }
  const persisted = readCodexSessionRecoveryEvidence(input.session);
  if (
    persisted === null ||
    persisted.owner_activity_ref !== input.pipelineInput.run_lineage.parent_activity_ref
  ) {
    return input.current;
  }
  return {
    ...input.current,
    previous_run_recovery_evidence: persisted.evidence,
    previous_run_recovery_evidence_truncated: persisted.truncated,
  };
}

function persistRecoveryEvidence(input: {
  pipelineInput: RunPipelineInput;
  session: CodexTaskSession | undefined;
  evidence: Record<string, unknown>;
}): void {
  if (input.session === undefined) {
    return;
  }
  writeCodexSessionRecoveryEvidence({
    session: input.session,
    ownerActivityRef: input.pipelineInput.activity_ref,
    evidence: input.evidence,
  });
}

export async function runWorkspaceWriteTask(
  options: OpenAiRunPipelineRunnerOptions,
  input: RunPipelineInput,
): Promise<TaskRunOutput> {
  let session = openTaskSession(options, input);
  const releaseSessionLock =
    session === undefined ? undefined : acquireCodexTaskSessionLock(session);
  const setSession = (updated: CodexTaskSession) => {
    session = updated;
  };
  const approvalHandler = createApprovalHandler(options, input);
  const skillSelectionName =
    input.run_lineage.kind === "continuation" ? "follow_up_run" : "workspace_write_run";

  try {
    let structuredResult: CodexAppServerWorkspaceWriteRunResult<InitialTaskRunOutput>;
    let resultDeadline = Date.now() + (options.turnTimeoutMs ?? DEFAULT_CODEX_TASK_TURN_TIMEOUT_MS);
    try {
      if (input.correction_context !== undefined) {
        const recovery = recoveryEvidenceForRun({
          pipelineInput: input,
          session,
          current: gateRecoveryEvidence(input),
        });
        persistRecoveryEvidence({ pipelineInput: input, session, evidence: recovery });
        structuredResult = await runTaskTurn({
          options: { ...options, turnTimeoutMs: Math.max(1, resultDeadline - Date.now()) },
          pipelineInput: input,
          prompt: createRecoveryPrompt({
            options,
            pipelineInput: input,
            session,
            recovery,
          }),
          phase: "recovery",
          sandboxMode: "danger-full-access",
          networkAccess: true,
          session,
          setSession,
          skillSelectionName,
          ...(approvalHandler === undefined ? {} : { approvalHandler }),
          outputSchema: TASK_RUN_OUTPUT_SCHEMA,
          validateOutput: (value): value is InitialTaskRunOutput => isInitialTaskRunOutput(value),
          archiveAfterTurn: taskResultEndsCurrentLineage,
        });
      } else {
        await runTaskTurn<string>({
          options,
          pipelineInput: input,
          prompt: createExecutePrompt(options, input, session),
          phase: "execute",
          sandboxMode: "danger-full-access",
          networkAccess: true,
          session,
          setSession,
          skillSelectionName,
          ...(approvalHandler === undefined ? {} : { approvalHandler }),
        });

        resultDeadline = Date.now() + (options.turnTimeoutMs ?? DEFAULT_CODEX_TASK_TURN_TIMEOUT_MS);
        structuredResult = await runTaskTurn({
          options,
          pipelineInput: input,
          prompt: createFinalizePrompt(options, input),
          phase: "finalize",
          sandboxMode: "read-only",
          networkAccess: false,
          session,
          setSession,
          outputSchema: TASK_RUN_OUTPUT_SCHEMA,
          validateOutput: (value): value is InitialTaskRunOutput => isInitialTaskRunOutput(value),
          archiveAfterTurn: taskResultEndsCurrentLineage,
        });
      }
    } catch (error) {
      if (
        !(error instanceof CodexAppServerWorkspaceWriteRunError) ||
        error.details.turn_start_state !== "terminal" ||
        Date.now() >= resultDeadline ||
        (error.code !== "output_parse_failed" && error.code !== "output_validation_failed")
      ) {
        throw error;
      }
      const recovery = outputRecoveryEvidence(error);
      persistRecoveryEvidence({ pipelineInput: input, session, evidence: recovery });
      structuredResult = await runTaskTurn({
        options: { ...options, turnTimeoutMs: Math.max(1, resultDeadline - Date.now()) },
        pipelineInput: input,
        prompt: createRecoveryPrompt({
          options,
          pipelineInput: input,
          session,
          recovery,
        }),
        phase: "recovery",
        sandboxMode: "read-only",
        networkAccess: false,
        session,
        setSession,
        outputSchema: TASK_RUN_OUTPUT_SCHEMA,
        validateOutput: (value): value is InitialTaskRunOutput => isInitialTaskRunOutput(value),
        archiveAfterTurn: taskResultEndsCurrentLineage,
      });
    }
    return normalizeTaskRunOutput(structuredResult.output);
  } finally {
    options.approvalManager?.clearPending();
    releaseSessionLock?.();
  }
}
