import { fitsModelInput } from "../../providers/openai/input-budget.js";
import { copyFileSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, isAbsolute, join, relative, resolve } from "node:path";

import type { ProjectId, TaskModuleId } from "@tutti/shared/ids";
import { renderPromptTemplate } from "../../prompt-templates/index.js";
import type { ExecutionRuntimeSnapshot } from "@tutti/shared/schemas/api";
import { clarificationAnswerRole } from "@tutti/shared/utils";

import {
  renderLanguageAwarePrompt,
  languageOutputContract,
} from "../../communication-language/prompt.js";
import type { ProviderUsageRecorder } from "../../provider-usage/index.js";
import {
  createOpenAiStructuredOutputClient,
  runOpenAiStructuredOutput,
  type OpenAiStructuredOutputClient,
} from "../../providers/openai/sdk-procedure-runner.js";
import { readOpenAiApiKeyCredential } from "../../providers/openai/credential-store.js";
import { resolveOpenAiProviderConfig } from "../../providers/openai/provider-config.js";
import {
  openAiCredentialAccess,
  type OpenAiCredentialAccess,
  type OpenAiExecutionConfig,
} from "../../providers/openai/execution-access.js";
import {
  SCRATCHPAD_REFRESH_OUTPUT_SCHEMA,
  TASK_COMPILE_OUTPUT_SCHEMA,
  CONTEXT_SYNC_OUTPUT_SCHEMA,
  PROJECT_BRIEF_REFRESH_OUTPUT_SCHEMA,
  FOLLOW_UP_CHECK_OUTPUT_SCHEMA,
  REFERENCE_FILE_SUMMARY_OUTPUT_SCHEMA,
  isContextSyncWorkflowOutput,
  isFollowUpCheckStructuredOutput,
  isProjectBriefRefreshWorkflowOutput,
  isReferenceFileSummaryStructuredOutput,
  isScratchpadRefreshStructuredOutput,
  isTaskCompileStructuredOutput,
} from "./structured-output.js";
import type {
  FollowUpCheckWorkflowInput,
  FollowUpCheckStructuredOutput,
  FollowUpCheckWorkflowOutput,
  ProcedureWorkflowRunContext,
  ContextSyncWorkflowInput,
  ProjectBriefRefreshWorkflowInput,
  ProcedureWorkflowRunner,
  ProcedureWorkflowRunnerResolution,
  ReferenceFileSummaryStructuredOutput,
  ReferenceFileSummaryWorkflowInput,
  ReferenceFileSummaryWorkflowOutput,
  ScratchpadRefreshWorkflowInput,
  TaskCompilePromptInput,
  TaskCompileStructuredOutput,
  TaskCompileWorkflowInput,
  TaskCompileWorkflowOutput,
} from "./types.js";
import {
  runCodexAppServerReadOnlyProcedure,
  type CodexAppServerReadOnlyProcedureInput,
  type CodexAppServerReadOnlyProcedureResult,
} from "../../providers/openai/app-server/read-only-procedure.js";
import { CODEX_APP_SERVER_VERSION } from "../../providers/openai/codex-app-server.js";
import {
  acquireCodexTaskSessionLock,
  createProviderFingerprint,
  markCodexTaskSessionArchived,
  openCodexDurableSession,
  recordCodexSessionArchiveFailure,
  recordCodexTaskSessionThread,
  type CodexDurableSession,
  type CodexSessionKind,
} from "../../providers/openai/app-server/session-store.js";
import type { CodexAppServerAgentContextRuntime } from "../../providers/openai/app-server/skills.js";
import type { CodexAppServerInvocationCoordinator } from "../../providers/openai/app-server/invocation-coordinator.js";
import type { CodexAppServerLifecycleIncident } from "../../providers/openai/app-server/invocation-lifecycle.js";
import { getProjectUserSkillsRoot } from "../../skills/index.js";

export type OpenAiProcedureWorkflowRunnerOptions = {
  config: OpenAiExecutionConfig;
  client: OpenAiStructuredOutputClient;
  recordUsage?: ProviderUsageRecorder;
  promptsRoot?: string;
  readOnlyAppServer?: OpenAiCredentialAccess & {
    workspaceRoot: string;
    codexCommand?: string;
    requestTimeoutMs?: number;
    turnTimeoutMs?: number;
    baseEnv?: NodeJS.ProcessEnv;
    tuttiHome?: string;
    projectId?: ProjectId;
    userSkillsRoot?: string;
    builtInSkillsRoot?: string;
    agentContext?: CodexAppServerAgentContextRuntime;
    invocationCoordinator?: CodexAppServerInvocationCoordinator;
    onLifecycleIncident?: (incident: CodexAppServerLifecycleIncident) => void;
  };
};

export type ProjectOpenAiProcedureWorkflowRunnerOptions = {
  tuttiHome: string;
  projectId: ProjectId;
  workspaceRoot: string;
  promptsRoot?: string;
  agentContext?: CodexAppServerAgentContextRuntime;
  recordUsage?: ProviderUsageRecorder;
  invocationCoordinator?: CodexAppServerInvocationCoordinator;
  onLifecycleIncident?: (incident: CodexAppServerLifecycleIncident) => void;
};

function readOnlyAppServerOptions(
  options: OpenAiProcedureWorkflowRunnerOptions,
  prompt: string,
  outputSchema: unknown,
  skillSelectionName: "task_compile" | "context_sync" | "reference_summary_refresh",
) {
  if (options.readOnlyAppServer === undefined) {
    throw new Error("Codex app-server read-only Procedure adapter is not configured");
  }

  return {
    ...openAiCredentialAccess(options.readOnlyAppServer),
    workspaceRoot: options.readOnlyAppServer.workspaceRoot,
    prompt,
    outputSchema,
    structuredOutputRepairPrompt: renderPromptTemplate({
      templateKey: "codex.structured_output_repair",
      variables: { output_schema_json: outputSchema },
      ...(options.promptsRoot === undefined ? {} : { promptsRoot: options.promptsRoot }),
    }),
    skillSelectionName,
    defaultModel: options.config.default_model,
    ...(options.config.api_base_url === undefined
      ? {}
      : { apiBaseUrl: options.config.api_base_url }),
    ...(options.readOnlyAppServer.codexCommand === undefined
      ? {}
      : { codexCommand: options.readOnlyAppServer.codexCommand }),
    ...(options.readOnlyAppServer.requestTimeoutMs === undefined
      ? {}
      : { requestTimeoutMs: options.readOnlyAppServer.requestTimeoutMs }),
    ...(options.readOnlyAppServer.turnTimeoutMs === undefined
      ? {}
      : { turnTimeoutMs: options.readOnlyAppServer.turnTimeoutMs }),
    ...(options.readOnlyAppServer.baseEnv === undefined
      ? {}
      : { baseEnv: options.readOnlyAppServer.baseEnv }),
    ...(options.readOnlyAppServer.tuttiHome === undefined
      ? {}
      : { tuttiHome: options.readOnlyAppServer.tuttiHome }),
    ...(options.readOnlyAppServer.userSkillsRoot === undefined
      ? {}
      : { userSkillsRoot: options.readOnlyAppServer.userSkillsRoot }),
    ...(options.readOnlyAppServer.builtInSkillsRoot === undefined
      ? {}
      : { builtInSkillsRoot: options.readOnlyAppServer.builtInSkillsRoot }),
    ...(options.readOnlyAppServer.agentContext === undefined
      ? {}
      : { agentContext: options.readOnlyAppServer.agentContext }),
    ...(options.readOnlyAppServer.invocationCoordinator === undefined
      ? {}
      : { invocationCoordinator: options.readOnlyAppServer.invocationCoordinator }),
    ...(options.readOnlyAppServer.onLifecycleIncident === undefined
      ? {}
      : { onLifecycleIncident: options.readOnlyAppServer.onLifecycleIncident }),
  };
}

function readOnlyRuntimeTelemetry(
  context: ProcedureWorkflowRunContext | undefined,
  stageId: string,
) {
  if (context?.reportProgress === undefined) {
    return {};
  }

  return {
    runtimeTelemetry: {
      activityRef: context.activity_ref,
      stageId,
      onSnapshot: (snapshot: ExecutionRuntimeSnapshot) =>
        context.reportProgress?.({
          phase: stageId,
          runtime: snapshot,
        }),
    },
  };
}

async function runDurableReadOnlyProcedure<TOutput>(input: {
  options: OpenAiProcedureWorkflowRunnerOptions;
  context: ProcedureWorkflowRunContext | undefined;
  kind: Exclude<CodexSessionKind, "formal_task_run">;
  invocation: CodexAppServerReadOnlyProcedureInput<TOutput>;
  archiveAfterTurn: (output: TOutput) => boolean;
}): Promise<CodexAppServerReadOnlyProcedureResult<TOutput>> {
  const runtime = input.options.readOnlyAppServer;
  if (
    runtime?.tuttiHome === undefined ||
    runtime.projectId === undefined ||
    input.context === undefined
  ) {
    return runCodexAppServerReadOnlyProcedure(input.invocation);
  }

  let session: CodexDurableSession = openCodexDurableSession({
    tuttiHome: runtime.tuttiHome,
    projectId: runtime.projectId,
    kind: input.kind,
    ownerRef: input.context.workflow_ref,
    compatibility: {
      codexVersion: CODEX_APP_SERVER_VERSION,
      model: input.options.config.default_model,
      providerFingerprint: createProviderFingerprint({
        providerKind: "openai",
        ...(input.options.config.api_base_url === undefined
          ? {}
          : { apiBaseUrl: input.options.config.api_base_url }),
      }),
    },
  });
  const release = acquireCodexTaskSessionLock(session);
  try {
    return await runCodexAppServerReadOnlyProcedure({
      ...input.invocation,
      session: {
        codexHome: session.codexHome,
        ...(session.metadata.thread_id === undefined
          ? {}
          : { threadId: session.metadata.thread_id }),
        ...(session.metadata.lifecycle === "archived" ? { unarchive: true } : {}),
        onThreadReady: (threadId) => {
          session = recordCodexTaskSessionThread(session, threadId);
        },
        archiveAfterTurn: input.archiveAfterTurn,
        onThreadArchived: () => {
          session = markCodexTaskSessionArchived(session);
        },
        onThreadArchiveFailure: () => {
          recordCodexSessionArchiveFailure(session);
        },
      },
    });
  } finally {
    release();
  }
}

function referenceSummarySourcePath(
  options: OpenAiProcedureWorkflowRunnerOptions,
  input: ReferenceFileSummaryWorkflowInput,
): string {
  if (options.readOnlyAppServer === undefined) {
    throw new Error("Codex app-server read-only Procedure adapter is not configured");
  }

  const workspaceRoot = resolve(options.readOnlyAppServer.workspaceRoot);
  const filePath = resolve(workspaceRoot, input.file.path);
  const relativePath = relative(workspaceRoot, filePath);
  if (relativePath === "" || relativePath.startsWith("..") || isAbsolute(relativePath)) {
    throw new Error("Reference summary target must stay inside the workspace root");
  }

  return filePath;
}

function createReferenceSummaryWorkspace(input: { sourcePath: string; originalPath: string }): {
  cwd: string;
  cleanup: () => Promise<void>;
} {
  const root = mkdtempSync(join(tmpdir(), "tutti-reference-summary-"));
  const extension = extname(input.originalPath);
  copyFileSync(input.sourcePath, join(root, `target${extension}`));

  return {
    cwd: root,
    cleanup: () => rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 }),
  };
}

function referenceFileSummaryWorkflowOutput(
  output: ReferenceFileSummaryStructuredOutput,
  originalPath: string,
): ReferenceFileSummaryWorkflowOutput {
  if ("summarized" in output.result) {
    return {
      decision: "summarized",
      summary: output.result.summarized.summary,
      unavailable_reason: "",
      read_paths: [originalPath],
    };
  }

  return {
    decision: "unavailable",
    summary: "",
    unavailable_reason: output.result.unavailable.reason,
    read_paths: [originalPath],
  };
}

function followUpCheckPromptInput(input: FollowUpCheckWorkflowInput) {
  const submittedMessageRefs = new Set<string>(input.submitted_message_refs);
  const answers = input.round_messages
    .filter((message) => clarificationAnswerRole(message) !== null)
    .filter((message) => submittedMessageRefs.has(message.id))
    .filter((message) => message.body.trim().length > 0)
    .map((message) => ({ role: clarificationAnswerRole(message)!, text: message.body.trim() }));

  return {
    title: input.task_detail.task.title,
    goal: input.task_detail.detail.contract.goal,
    scope: input.task_detail.detail.contract.scope,
    previous_run: {
      summary: input.latest_run_result.summary,
      clarification_request_payload: input.clarification_request_payload,
    },
    answers,
  };
}

function followUpCheckWorkflowOutput(
  output: FollowUpCheckStructuredOutput,
): FollowUpCheckWorkflowOutput {
  if ("resume" in output.result) {
    return {
      decision: "resume",
      summary: output.result.resume.summary,
    };
  }

  if ("needs_more_input" in output.result) {
    return {
      decision: "needs_more_input",
      summary: output.result.needs_more_input.summary,
      clarification_request_payload: output.result.needs_more_input,
    };
  }

  return {
    decision: "requires_retasking",
    summary: output.result.requires_retasking.summary,
  };
}

export function buildTaskCompilePromptInput(
  input: TaskCompileWorkflowInput,
): TaskCompilePromptInput {
  const promptInput: TaskCompilePromptInput = {
    scratchpad: {
      topic: input.scratchpad.topic,
      background_summary: input.scratchpad.background_summary,
      current_consensus: input.scratchpad.current_consensus,
      open_questions: input.scratchpad.open_questions,
      task_changes: input.scratchpad.task_changes,
    },
    source_messages: input.source_messages.map((message) => ({ ...message })),
    worklist: {
      modules: input.worklist.modules.map((entry) => ({
        id: entry.module.id as TaskModuleId,
        name: entry.module.name,
        ...(entry.module.summary === undefined ? {} : { summary: entry.module.summary }),
        archived: entry.module.archived,
        tasks: entry.tasks.map((task) => ({
          title: task.title,
          summary: task.summary,
          status: task.status,
        })),
      })),
    },
  };

  if (input.recent_references !== undefined && input.recent_references.length !== 0) {
    promptInput.recent_references = input.recent_references.map((reference) => ({
      path: reference.path,
      name: reference.name,
      summary: { ...reference.summary },
    }));
  }

  if (input.clarification_rounds !== undefined) {
    promptInput.clarification_rounds = input.clarification_rounds.map((round) => ({
      request: {
        ...(round.request_payload.title === undefined
          ? {}
          : { title: round.request_payload.title }),
        summary: round.request_payload.summary,
        request: round.request_payload.request,
      },
      answer_messages: round.answer_messages,
    }));
  }

  return promptInput;
}

function taskCompileWorkflowOutput(output: TaskCompileStructuredOutput): TaskCompileWorkflowOutput {
  if ("clarification_request_payload" in output.result) {
    return {
      decision: "needs_human",
      clarification_request_payload: output.result.clarification_request_payload,
    };
  }

  return {
    decision: "ready",
    proposal: {
      modules: output.result.proposal.modules,
      tasks: output.result.proposal.tasks.map((task) => ({
        title: task.title,
        summary: task.goal,
        contract: {
          goal: task.goal,
          scope: task.scope,
        },
        ...(task.module_ref.kind === "new"
          ? { module_temp_key: task.module_ref.key }
          : { existing_module_key: task.module_ref.key }),
      })),
    },
  };
}

function recordUsage(
  options: OpenAiProcedureWorkflowRunnerOptions,
  source: string,
  result: { model?: string; usage?: Parameters<ProviderUsageRecorder>[0]["usage"] },
  anchors: Omit<
    Parameters<ProviderUsageRecorder>[0],
    "provider" | "source" | "model" | "usage" | "now"
  > = {},
): void {
  if (options.recordUsage === undefined || result.usage === undefined) {
    return;
  }

  options.recordUsage({
    provider: "openai",
    source,
    model: result.model ?? options.config.default_model,
    usage: result.usage,
    ...anchors,
  });
}

export function createOpenAiProcedureWorkflowRunner(
  options: OpenAiProcedureWorkflowRunnerOptions,
): ProcedureWorkflowRunner {
  const runner: ProcedureWorkflowRunner = {
    async runScratchpadRefresh(
      input: ScratchpadRefreshWorkflowInput,
      context: ProcedureWorkflowRunContext,
    ) {
      const { communication_language: language, ...businessInput } = input;
      const contract = languageOutputContract(
        SCRATCHPAD_REFRESH_OUTPUT_SCHEMA,
        isScratchpadRefreshStructuredOutput,
        language,
      );
      const instructions = renderLanguageAwarePrompt(
        {
          templateKey: "procedures.scratchpad_refresh",
          ...(options.promptsRoot === undefined ? {} : { promptsRoot: options.promptsRoot }),
          variables: {
            workflow_input_json: businessInput,
          },
        },
        language,
        true,
      );

      // Oversized source stays intact in invocation-owned chunks. The read-only
      // adapter can consume every chunk without sending a giant initial request.
      const result = fitsModelInput(instructions + JSON.stringify(contract.schema))
        ? await runOpenAiStructuredOutput({
            client: options.client,
            model: options.config.default_model,
            instructions,
            input: "Run scratchpad_refresh and return only structured JSON.",
            schemaName: "scratchpad_refresh_output",
            schemaDescription: "Tenso scratchpad_refresh terminal workflow output.",
            schema: contract.schema,
            validate: contract.validate,
          })
        : await runCodexAppServerReadOnlyProcedure({
            ...readOnlyAppServerOptions(
              options,
              instructions,
              contract.schema,
              "reference_summary_refresh",
            ),
            validateOutput: contract.validate,
            requireFileToolUse: true,
            networkAccess: false,
            webSearchMode: "disabled",
          });

      recordUsage(options, "scratchpad_refresh", result, {
        workflow_ref: context.workflow_ref,
        activity_ref: context.activity_ref,
      });
      const decoded = contract.unwrap(result.output);
      return {
        ...decoded.output.result,
        ...(decoded.language === undefined ? {} : { communication_language: decoded.language }),
      };
    },

    async runProjectBriefRefresh(
      input: ProjectBriefRefreshWorkflowInput,
      context?: ProcedureWorkflowRunContext,
    ) {
      const { communication_language: language, ...businessInput } = input;
      const instructions = renderLanguageAwarePrompt(
        {
          templateKey: "procedures.project_brief_refresh",
          ...(options.promptsRoot === undefined ? {} : { promptsRoot: options.promptsRoot }),
          variables: {
            workflow_input_json: businessInput,
          },
        },
        language,
      );

      const result = await runOpenAiStructuredOutput({
        client: options.client,
        model: options.config.default_model,
        instructions,
        input: "Run project_brief_refresh and return only structured JSON.",
        schemaName: "project_brief_refresh_output",
        schemaDescription: "Tenso Project Brief refresh output.",
        schema: PROJECT_BRIEF_REFRESH_OUTPUT_SCHEMA,
        validate: isProjectBriefRefreshWorkflowOutput,
      });

      recordUsage(options, "project_brief_refresh", result, {
        ...(context?.workflow_ref === undefined ? {} : { workflow_ref: context.workflow_ref }),
        ...(context?.activity_ref === undefined ? {} : { activity_ref: context.activity_ref }),
      });
      return result.output;
    },

    async runTaskCompile(input: TaskCompileWorkflowInput, context?: ProcedureWorkflowRunContext) {
      const language = input.communication_language;
      const contract = languageOutputContract(
        TASK_COMPILE_OUTPUT_SCHEMA,
        isTaskCompileStructuredOutput,
        language,
      );
      const instructions = renderLanguageAwarePrompt(
        {
          templateKey: "procedures.task_compile",
          ...(options.promptsRoot === undefined ? {} : { promptsRoot: options.promptsRoot }),
          variables: {
            workflow_input_json: buildTaskCompilePromptInput(input),
          },
        },
        language,
        true,
      );

      const result = await runDurableReadOnlyProcedure({
        options,
        context,
        kind: "task_compile",
        archiveAfterTurn: (output) => "proposal" in contract.unwrap(output).output.result,
        invocation: {
          ...readOnlyAppServerOptions(options, instructions, contract.schema, "task_compile"),
          ...readOnlyRuntimeTelemetry(context, "task_compile"),
          validateOutput: contract.validate,
          networkAccess: false,
          webSearchMode: "disabled",
        },
      });

      recordUsage(options, "task_compile", result, {
        workflow_ref: context?.workflow_ref ?? input.workflow_ref,
        ...(context?.activity_ref === undefined ? {} : { activity_ref: context.activity_ref }),
      });
      const decoded = contract.unwrap(result.output);
      return {
        ...taskCompileWorkflowOutput(decoded.output),
        ...(decoded.language === undefined ? {} : { communication_language: decoded.language }),
      };
    },

    async runFollowUpCheck(
      input: FollowUpCheckWorkflowInput,
      context?: ProcedureWorkflowRunContext,
    ) {
      const language = input.communication_language;
      const contract = languageOutputContract(
        FOLLOW_UP_CHECK_OUTPUT_SCHEMA,
        isFollowUpCheckStructuredOutput,
        language,
      );
      const instructions = renderLanguageAwarePrompt(
        {
          templateKey: "procedures.follow_up_check",
          ...(options.promptsRoot === undefined ? {} : { promptsRoot: options.promptsRoot }),
          variables: {
            workflow_input_json: followUpCheckPromptInput(input),
          },
        },
        language,
        true,
      );

      const result = await runOpenAiStructuredOutput({
        client: options.client,
        model: options.config.default_model,
        instructions,
        input: "Run follow_up_check and return only structured JSON.",
        schemaName: "follow_up_check_output",
        schemaDescription: "Tenso follow_up_check terminal workflow output.",
        schema: contract.schema,
        validate: contract.validate,
      });

      recordUsage(options, "follow_up_check", result, {
        workflow_ref: context?.workflow_ref ?? input.workflow_ref,
        ...(context?.activity_ref === undefined ? {} : { activity_ref: context.activity_ref }),
        task_id: input.task_id,
        run_lineage_kind: input.run_lineage.kind,
      });
      const decoded = contract.unwrap(result.output);
      return {
        ...followUpCheckWorkflowOutput(decoded.output),
        ...(decoded.language === undefined ? {} : { communication_language: decoded.language }),
      };
    },
  };

  if (options.readOnlyAppServer !== undefined) {
    runner.runContextSync = async (
      input: ContextSyncWorkflowInput,
      context?: ProcedureWorkflowRunContext,
    ) => {
      const instructions = renderLanguageAwarePrompt(
        {
          templateKey: "procedures.context_sync",
          ...(options.promptsRoot === undefined ? {} : { promptsRoot: options.promptsRoot }),
        },
        input.communication_language,
      );

      const result = await runDurableReadOnlyProcedure({
        options,
        context,
        kind: "context_sync",
        archiveAfterTurn: () => true,
        invocation: {
          ...readOnlyAppServerOptions(
            options,
            instructions,
            CONTEXT_SYNC_OUTPUT_SCHEMA,
            "context_sync",
          ),
          ...readOnlyRuntimeTelemetry(context, "context_sync"),
          validateOutput: isContextSyncWorkflowOutput,
        },
      });

      recordUsage(options, "context_sync", result, {
        workflow_ref: context?.workflow_ref ?? input.workflow_ref,
        activity_ref: context?.activity_ref ?? input.activity_ref,
      });
      return result.output;
    };

    runner.runReferenceFileSummary = async (
      input: ReferenceFileSummaryWorkflowInput,
      context?: ProcedureWorkflowRunContext,
    ) => {
      const sourcePath = referenceSummarySourcePath(options, input);
      const instructions = renderLanguageAwarePrompt(
        {
          templateKey: "procedures.reference_file_summary",
          ...(options.promptsRoot === undefined ? {} : { promptsRoot: options.promptsRoot }),
        },
        input.communication_language,
      );
      const workspace = createReferenceSummaryWorkspace({
        sourcePath,
        originalPath: input.file.path,
      });

      try {
        const result = await runCodexAppServerReadOnlyProcedure({
          ...readOnlyAppServerOptions(
            options,
            instructions,
            REFERENCE_FILE_SUMMARY_OUTPUT_SCHEMA,
            "reference_summary_refresh",
          ),
          ...readOnlyRuntimeTelemetry(context, "reference_summary_refresh"),
          appServerCwd: workspace.cwd,
          validateOutput: isReferenceFileSummaryStructuredOutput,
          readablePaths: [workspace.cwd],
          requireFileToolUse: true,
          networkAccess: false,
          webSearchMode: "disabled",
        });

        recordUsage(options, "reference_summary_refresh", result, {
          workflow_ref: context?.workflow_ref ?? input.workflow_ref,
          activity_ref: context?.activity_ref ?? input.activity_ref,
        });
        return referenceFileSummaryWorkflowOutput(result.output, input.file.path);
      } finally {
        await workspace.cleanup();
      }
    };
  }

  return runner;
}

export function resolveProjectOpenAiProcedureWorkflowRunner(
  options: ProjectOpenAiProcedureWorkflowRunnerOptions,
): ProcedureWorkflowRunnerResolution {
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
    runner: createOpenAiProcedureWorkflowRunner({
      config,
      ...(options.promptsRoot === undefined ? {} : { promptsRoot: options.promptsRoot }),
      client: createOpenAiStructuredOutputClient({
        apiKey: credential.secret,
        ...(config.api_base_url === undefined ? {} : { apiBaseUrl: config.api_base_url }),
        ...(config.organization_id === undefined ? {} : { organizationId: config.organization_id }),
        ...(config.openai_project_id === undefined
          ? {}
          : { openAiProjectId: config.openai_project_id }),
      }),
      readOnlyAppServer: {
        apiKey: credential.secret,
        workspaceRoot: options.workspaceRoot,
        tuttiHome: options.tuttiHome,
        projectId: options.projectId,
        userSkillsRoot: getProjectUserSkillsRoot(options.tuttiHome, options.projectId),
        ...(options.agentContext === undefined ? {} : { agentContext: options.agentContext }),
        ...(options.invocationCoordinator === undefined
          ? {}
          : { invocationCoordinator: options.invocationCoordinator }),
        ...(options.onLifecycleIncident === undefined
          ? {}
          : { onLifecycleIncident: options.onLifecycleIncident }),
      },
      ...(options.recordUsage === undefined ? {} : { recordUsage: options.recordUsage }),
    }),
  };
}
