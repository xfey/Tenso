import type { ProjectId } from "@tutti/shared/ids";

import { readOpenAiApiKeyCredential } from "./credential-store.js";
import {
  discoverOpenAiModels,
  type OpenAiCredentialValidationFailureReason,
  type OpenAiCredentialValidationInput,
  type OpenAiCredentialValidationResult,
  type OpenAiModelDiscoveryInput,
  type OpenAiModelDiscoveryResult,
  validateOpenAiCredential,
} from "./credential-validation.js";
import {
  createRedactedOpenAiProviderConfigProjection,
  readProjectOpenAiProviderConfig,
  type OpenAiProviderConfig,
  type RedactedOpenAiProviderConfigProjection,
  withProjectOpenAiProviderConfigLock,
  writeProjectOpenAiProviderConfig,
} from "./provider-config.js";

export type ProjectOpenAiProviderUnavailableReason =
  | "provider_not_configured"
  | "provider_config_invalid"
  | "provider_credential_missing";

export type ProjectOpenAiModelDiscoveryResult =
  | OpenAiModelDiscoveryResult
  | {
      kind: "unavailable";
      reason: ProjectOpenAiProviderUnavailableReason;
    };

export type UpdateProjectOpenAiDefaultModelResult =
  | {
      kind: "updated";
      projection: RedactedOpenAiProviderConfigProjection;
    }
  | {
      kind: "unchanged";
      projection: RedactedOpenAiProviderConfigProjection;
    }
  | {
      kind: "stale_default_model";
      current_default_model: string;
    }
  | {
      kind: "validation_failed";
      reason: OpenAiCredentialValidationFailureReason;
      retryable: boolean;
    }
  | {
      kind: "provider_unavailable";
      reason: ProjectOpenAiProviderUnavailableReason;
    };

export type DiscoverProjectOpenAiModelsOptions = {
  tuttiHome: string;
  projectId: ProjectId;
  discoverModels?: (input: OpenAiModelDiscoveryInput) => Promise<OpenAiModelDiscoveryResult>;
};

export type UpdateProjectOpenAiDefaultModelOptions = {
  tuttiHome: string;
  projectId: ProjectId;
  defaultModel: string;
  expectedDefaultModel: string;
  now?: () => Date;
  validateCredential?: (
    input: OpenAiCredentialValidationInput,
  ) => Promise<OpenAiCredentialValidationResult>;
};

function providerConfigSnapshot(options: {
  tuttiHome: string;
  projectId: ProjectId;
}):
  | { kind: "ready"; config: OpenAiProviderConfig; apiKey: string }
  | { kind: "unavailable"; reason: ProjectOpenAiProviderUnavailableReason } {
  const config = readProjectOpenAiProviderConfig(options.tuttiHome, options.projectId);
  if (config.kind === "missing") {
    return { kind: "unavailable", reason: "provider_not_configured" };
  }
  if (config.kind === "invalid") {
    return { kind: "unavailable", reason: "provider_config_invalid" };
  }

  try {
    const credential = readOpenAiApiKeyCredential(
      options.tuttiHome,
      options.projectId,
      config.config.credential_ref,
    );
    return { kind: "ready", config: config.config, apiKey: credential.secret };
  } catch {
    return { kind: "unavailable", reason: "provider_credential_missing" };
  }
}

function providerInput(config: OpenAiProviderConfig, apiKey: string): OpenAiModelDiscoveryInput {
  return {
    apiKey,
    ...(config.api_base_url === undefined ? {} : { apiBaseUrl: config.api_base_url }),
    ...(config.organization_id === undefined ? {} : { organizationId: config.organization_id }),
    ...(config.openai_project_id === undefined
      ? {}
      : { openAiProjectId: config.openai_project_id }),
  };
}

export async function discoverProjectOpenAiModels(
  options: DiscoverProjectOpenAiModelsOptions,
): Promise<ProjectOpenAiModelDiscoveryResult> {
  return await withProjectOpenAiProviderConfigLock(options, async () => {
    const snapshot = providerConfigSnapshot(options);
    if (snapshot.kind === "unavailable") {
      return snapshot;
    }

    return await (options.discoverModels ?? discoverOpenAiModels)(
      providerInput(snapshot.config, snapshot.apiKey),
    );
  });
}

export async function updateProjectOpenAiDefaultModel(
  options: UpdateProjectOpenAiDefaultModelOptions,
): Promise<UpdateProjectOpenAiDefaultModelResult> {
  return await withProjectOpenAiProviderConfigLock(options, async () => {
    const snapshot = providerConfigSnapshot(options);
    if (snapshot.kind === "unavailable") {
      return { kind: "provider_unavailable", reason: snapshot.reason };
    }

    if (snapshot.config.default_model !== options.expectedDefaultModel) {
      return {
        kind: "stale_default_model",
        current_default_model: snapshot.config.default_model,
      };
    }
    if (snapshot.config.default_model === options.defaultModel) {
      return {
        kind: "unchanged",
        projection: createRedactedOpenAiProviderConfigProjection(snapshot.config),
      };
    }

    const validator =
      options.validateCredential ??
      ((input: OpenAiCredentialValidationInput) =>
        validateOpenAiCredential(input, options.now === undefined ? {} : { now: options.now }));
    const validation = await validator({
      ...providerInput(snapshot.config, snapshot.apiKey),
      defaultModel: options.defaultModel,
    });
    if (validation.kind === "failed") {
      return {
        kind: "validation_failed",
        reason: validation.reason,
        retryable: validation.retryable,
      };
    }

    const config: OpenAiProviderConfig = {
      ...snapshot.config,
      default_model: validation.default_model,
      validated_at: validation.validated_at,
    };
    writeProjectOpenAiProviderConfig(options.tuttiHome, options.projectId, config);

    return {
      kind: "updated",
      projection: createRedactedOpenAiProviderConfigProjection(config),
    };
  });
}
