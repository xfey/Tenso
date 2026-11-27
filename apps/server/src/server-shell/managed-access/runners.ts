import { createHash, randomUUID } from "node:crypto";
import type { ReadOnlyChatAssistantModel } from "../../chat-assistant/index.js";
import type { RunPipelineRunner } from "../../control-plane/index.js";
import {
  createOpenAiProcedureWorkflowRunner,
  type ProjectOpenAiProcedureWorkflowRunnerOptions,
} from "../../control-plane/workflows/openai.js";
import type { ProcedureWorkflowRunner } from "../../control-plane/workflows/types.js";
import {
  createOpenAiReadOnlyChatAssistantModel,
  type ProjectOpenAiReadOnlyChatAssistantModelOptions,
} from "../../providers/openai/chat-assistant.js";
import { createOpenAiStructuredOutputClient } from "../../providers/openai/sdk-procedure-runner.js";
import { inspectCodexLinuxSandboxReadiness } from "../../providers/openai/app-server/linux-sandbox-readiness.js";
import {
  createOpenAiRunPipelineRunner,
  type ProjectOpenAiRunPipelineRunnerOptions,
} from "../../run-pipeline/openai.js";
import { getProjectUserSkillsRoot } from "../../skills/index.js";
import { bindManagedExecution, type ManagedExecutionRuntime } from "./execution-binding.js";
import { failedBeforeChecks } from "../../run-pipeline/result-projections.js";
import { ManagedLocalStateError } from "./private-store.js";
import { ManagedControlError } from "./model-control-client.js";
import { NativeAuthorityTransportError } from "@tutti/relay-client";

// Shell composition only. The provider adapters know nothing about account,
// delegation, New API, or private native journals.
export function createManagedWorkflowRunner(
  runtime: ManagedExecutionRuntime,
  options: ProjectOpenAiProcedureWorkflowRunnerOptions,
): ProcedureWorkflowRunner {
  async function resolve(ref: string) {
    const access = await bindManagedExecution(runtime, { kind: "workflow", ref });
    return createOpenAiProcedureWorkflowRunner({
      config: access.config,
      client: createOpenAiStructuredOutputClient({
        credentialLease: access.credentialLease,
        apiBaseUrl: access.config.api_base_url!,
      }),
      ...(options.promptsRoot === undefined ? {} : { promptsRoot: options.promptsRoot }),
      ...(options.recordUsage === undefined ? {} : { recordUsage: options.recordUsage }),
      readOnlyAppServer: {
        ...options,
        credentialLease: access.credentialLease,
        userSkillsRoot: getProjectUserSkillsRoot(options.tuttiHome, options.projectId),
      },
    });
  }
  return {
    async runScratchpadRefresh(input, context) {
      return (await resolve(context.workflow_ref)).runScratchpadRefresh(input, context);
    },
    async runTaskCompile(input, context) {
      return (await resolve(input.workflow_ref)).runTaskCompile(input, context);
    },
    async runContextSync(input, context) {
      return (await resolve(input.workflow_ref)).runContextSync!(input, context);
    },
    async runReferenceFileSummary(input, context) {
      // One workflow drains multiple targets concurrently. Do not make two files
      // share a model-session lease, or expose filesystem paths as owner refs.
      const ref = createHash("sha256")
        .update(JSON.stringify([input.workflow_ref, input.file.path, input.file.blob_oid]))
        .digest("hex");
      return (await resolve(ref)).runReferenceFileSummary!(input, context);
    },
    async runProjectBriefRefresh(input, context) {
      return (await resolve(context?.workflow_ref ?? randomUUID())).runProjectBriefRefresh!(
        input,
        context,
      );
    },
    async runFollowUpCheck(input, context) {
      return (await resolve(input.workflow_ref)).runFollowUpCheck!(input, context);
    },
  };
}

export function createManagedRunPipeline(
  runtime: ManagedExecutionRuntime,
  options: ProjectOpenAiRunPipelineRunnerOptions,
): RunPipelineRunner {
  return {
    async runTask(input) {
      let access: Awaited<ReturnType<typeof bindManagedExecution>>;
      try {
        access = await bindManagedExecution(runtime, { kind: "task", ref: input.task.id });
      } catch (error) {
        const known =
          error instanceof ManagedLocalStateError ||
          error instanceof ManagedControlError ||
          error instanceof NativeAuthorityTransportError;
        return failedBeforeChecks({
          summary:
            "Tenso trial access is unavailable. Check project authorization and trial allowance before retrying.",
          errorCode: known ? error.code : "managed_selection_unavailable",
          retryable: true,
        });
      }
      return createOpenAiRunPipelineRunner({
        ...options,
        ...access,
        userSkillsRoot: getProjectUserSkillsRoot(options.tuttiHome, options.projectId),
        ...(process.platform === "linux"
          ? { codexSandboxReadiness: () => inspectCodexLinuxSandboxReadiness() }
          : {}),
      }).runTask(input);
    },
  };
}

export function createManagedChatModel(
  runtime: ManagedExecutionRuntime,
  options: ProjectOpenAiReadOnlyChatAssistantModelOptions,
): ReadOnlyChatAssistantModel {
  return {
    async answer(input) {
      const access = await bindManagedExecution(runtime, { kind: "chat", ref: randomUUID() });
      return createOpenAiReadOnlyChatAssistantModel({
        ...options,
        ...access,
        userSkillsRoot: getProjectUserSkillsRoot(options.tuttiHome, options.projectId),
      }).answer(input);
    },
  };
}
