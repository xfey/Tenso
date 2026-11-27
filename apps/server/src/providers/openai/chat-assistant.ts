import type { ProjectId } from "@tutti/shared/ids";

import {
  CHAT_ASSISTANT_OUTPUT_SCHEMA,
  isChatAssistantOutput,
  type ReadOnlyChatAssistantModel,
} from "../../chat-assistant/index.js";
import { readOpenAiApiKeyCredential } from "./credential-store.js";
import { resolveOpenAiProviderConfig } from "./provider-config.js";
import {
  openAiCredentialAccess,
  type OpenAiCredentialAccess,
  type OpenAiExecutionConfig,
} from "./execution-access.js";
import {
  CodexAppServerReadOnlyProcedureError,
  runCodexAppServerReadOnlyProcedure,
} from "./app-server/read-only-procedure.js";
import {
  reportProviderInvocationProgress,
  providerInvocationFailureCounters,
} from "../invocation-progress.js";
import type { CodexAppServerAgentContextRuntime } from "./app-server/skills.js";
import type { CodexAppServerInvocationCoordinator } from "./app-server/invocation-coordinator.js";
import type { CodexAppServerLifecycleIncident } from "./app-server/invocation-lifecycle.js";
import type { ProviderUsageRecorder } from "../../provider-usage/index.js";
import { getProjectUserSkillsRoot } from "../../skills/index.js";
import { renderPromptTemplate } from "../../prompt-templates/index.js";

export type OpenAiReadOnlyChatAssistantModelOptions = OpenAiCredentialAccess & {
  config: OpenAiExecutionConfig;
  workspaceRoot: string;
  tuttiHome?: string;
  userSkillsRoot?: string;
  builtInSkillsRoot?: string;
  agentContext?: CodexAppServerAgentContextRuntime;
  codexCommand?: string;
  requestTimeoutMs?: number;
  turnTimeoutMs?: number;
  baseEnv?: NodeJS.ProcessEnv;
  recordUsage?: ProviderUsageRecorder;
  invocationCoordinator?: CodexAppServerInvocationCoordinator;
  onLifecycleIncident?: (incident: CodexAppServerLifecycleIncident) => void;
};

export type ProjectOpenAiReadOnlyChatAssistantModelOptions = {
  tuttiHome: string;
  projectId: ProjectId;
  workspaceRoot: string;
  agentContext?: CodexAppServerAgentContextRuntime;
  recordUsage?: ProviderUsageRecorder;
  invocationCoordinator?: CodexAppServerInvocationCoordinator;
  onLifecycleIncident?: (incident: CodexAppServerLifecycleIncident) => void;
};

export type ReadOnlyChatAssistantModelResolution =
  | {
      kind: "ready";
      model: ReadOnlyChatAssistantModel;
    }
  | {
      kind: "not_configured";
    };

export function createOpenAiReadOnlyChatAssistantModel(
  options: OpenAiReadOnlyChatAssistantModelOptions,
): ReadOnlyChatAssistantModel {
  return {
    async answer(input) {
      const result = await runCodexAppServerReadOnlyProcedure({
        ...(input.onProgress === undefined ? {} : { onProgress: input.onProgress }),
        ...openAiCredentialAccess(options),
        workspaceRoot: options.workspaceRoot,
        prompt: input.prompt,
        outputSchema: CHAT_ASSISTANT_OUTPUT_SCHEMA,
        validateOutput: isChatAssistantOutput,
        structuredOutputRepairPrompt: renderPromptTemplate({
          templateKey: "codex.structured_output_repair",
          variables: { output_schema_json: CHAT_ASSISTANT_OUTPUT_SCHEMA },
        }),
        defaultModel: options.config.default_model,
        ...(options.config.api_base_url === undefined
          ? {}
          : { apiBaseUrl: options.config.api_base_url }),
        networkAccess: true,
        webSearchMode: "live",
        skillSelectionName: "chat_assistant",
        ...(options.tuttiHome === undefined ? {} : { tuttiHome: options.tuttiHome }),
        ...(options.userSkillsRoot === undefined ? {} : { userSkillsRoot: options.userSkillsRoot }),
        ...(options.builtInSkillsRoot === undefined
          ? {}
          : { builtInSkillsRoot: options.builtInSkillsRoot }),
        ...(options.agentContext === undefined ? {} : { agentContext: options.agentContext }),
        ...(options.codexCommand === undefined ? {} : { codexCommand: options.codexCommand }),
        ...(options.requestTimeoutMs === undefined
          ? {}
          : { requestTimeoutMs: options.requestTimeoutMs }),
        ...(options.turnTimeoutMs === undefined ? {} : { turnTimeoutMs: options.turnTimeoutMs }),
        ...(options.baseEnv === undefined ? {} : { baseEnv: options.baseEnv }),
        ...(options.invocationCoordinator === undefined
          ? {}
          : { invocationCoordinator: options.invocationCoordinator }),
        ...(options.onLifecycleIncident === undefined
          ? {}
          : { onLifecycleIncident: options.onLifecycleIncident }),
      }).catch((error: unknown) => {
        reportProviderInvocationProgress(input.onProgress, {
          ...providerInvocationFailureCounters(error),
          stage: "provider_failed",
          reason_code:
            error instanceof CodexAppServerReadOnlyProcedureError
              ? error.code
              : "provider_unavailable",
        });
        throw error;
      });

      if (options.recordUsage !== undefined && result.usage !== undefined) {
        options.recordUsage({
          provider: "openai",
          source: "chat_assistant",
          model: result.model,
          usage: result.usage,
        });
      }

      return result.output;
    },
  };
}

export function resolveProjectOpenAiReadOnlyChatAssistantModel(
  options: ProjectOpenAiReadOnlyChatAssistantModelOptions,
): ReadOnlyChatAssistantModelResolution {
  const resolution = resolveOpenAiProviderConfig({
    tuttiHome: options.tuttiHome,
    projectId: options.projectId,
  });
  if (resolution.kind === "unavailable") {
    return { kind: "not_configured" };
  }

  const config = resolution.config;
  try {
    const credential = readOpenAiApiKeyCredential(
      options.tuttiHome,
      options.projectId,
      config.credential_ref,
    );
    return {
      kind: "ready",
      model: createOpenAiReadOnlyChatAssistantModel({
        config,
        apiKey: credential.secret,
        workspaceRoot: options.workspaceRoot,
        tuttiHome: options.tuttiHome,
        userSkillsRoot: getProjectUserSkillsRoot(options.tuttiHome, options.projectId),
        ...(options.agentContext === undefined ? {} : { agentContext: options.agentContext }),
        ...(options.recordUsage === undefined ? {} : { recordUsage: options.recordUsage }),
        ...(options.invocationCoordinator === undefined
          ? {}
          : { invocationCoordinator: options.invocationCoordinator }),
        ...(options.onLifecycleIncident === undefined
          ? {}
          : { onLifecycleIncident: options.onLifecycleIncident }),
      }),
    };
  } catch {
    return { kind: "not_configured" };
  }
}
