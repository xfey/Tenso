import type { ProjectId } from "@tutti/shared/ids";

import {
  createOpenAiCredentialRef,
  createRedactedOpenAiApiKeyLabel,
  isOpenAiApiKey,
  type OpenAiCredentialRef,
  writeOpenAiApiKeyCredential,
} from "./credential-store.js";
import {
  type OpenAiCredentialValidationDiagnostic,
  type OpenAiCredentialValidationInput,
  type OpenAiCredentialValidationResult,
  validateOpenAiCredential,
} from "./credential-validation.js";
import { DEFAULT_OPENAI_MODEL, OPENAI_API_KEY_AUTH_KIND, OPENAI_PROVIDER } from "./model-config.js";
import {
  createRedactedOpenAiProviderConfigProjection,
  type OpenAiProviderConfig,
  type RedactedOpenAiProviderConfigProjection,
  withProjectOpenAiProviderConfigLock,
  writeProjectOpenAiProviderConfig,
} from "./provider-config.js";

export type ProjectOpenAiProviderSetupInput = {
  apiKey: string;
  apiBaseUrl?: string;
  defaultModel?: string;
};

export type OpenAiProviderCredentialValidator = (
  input: OpenAiCredentialValidationInput,
) => Promise<OpenAiCredentialValidationResult>;

export type ConfigureProjectOpenAiProviderOptions = ProjectOpenAiProviderSetupInput & {
  tuttiHome: string;
  projectId: ProjectId;
  validateCredential?: OpenAiProviderCredentialValidator;
  createCredentialRef?: () => OpenAiCredentialRef;
  now?: () => Date;
};

export type ConfigureProjectOpenAiProviderResult =
  | {
      kind: "configured";
      config: OpenAiProviderConfig;
      projection: RedactedOpenAiProviderConfigProjection;
    }
  | {
      kind: "validation_failed";
      reason:
        | Exclude<OpenAiCredentialValidationResult, { kind: "ok" }>["reason"]
        | "provider_auth_invalid";
      retryable: boolean;
      diagnostic?: OpenAiCredentialValidationDiagnostic;
    };

function trimOptional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

function validateApiBaseUrl(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return value;
    }
  } catch {
    // Fall through to the same validation result used for malformed URLs.
  }

  return undefined;
}

function validationInput(
  options: ConfigureProjectOpenAiProviderOptions,
): OpenAiCredentialValidationInput {
  const input: OpenAiCredentialValidationInput = {
    apiKey: options.apiKey.trim(),
    defaultModel: trimOptional(options.defaultModel) ?? DEFAULT_OPENAI_MODEL,
  };
  const apiBaseUrl = validateApiBaseUrl(trimOptional(options.apiBaseUrl));
  if (apiBaseUrl !== undefined) {
    input.apiBaseUrl = apiBaseUrl;
  }

  return input;
}

async function configureProjectOpenAiProviderUnlocked(
  options: ConfigureProjectOpenAiProviderOptions,
): Promise<ConfigureProjectOpenAiProviderResult> {
  const apiKey = options.apiKey.trim();
  if (!isOpenAiApiKey(apiKey)) {
    return {
      kind: "validation_failed",
      reason: "provider_auth_invalid",
      retryable: false,
    };
  }

  const apiBaseUrl = trimOptional(options.apiBaseUrl);
  if (apiBaseUrl !== undefined && validateApiBaseUrl(apiBaseUrl) === undefined) {
    return {
      kind: "validation_failed",
      reason: "provider_network_error",
      retryable: false,
    };
  }

  const validator = options.validateCredential ?? validateOpenAiCredential;
  const validation = await validator(validationInput(options));
  if (validation.kind === "failed") {
    return {
      kind: "validation_failed",
      reason: validation.reason,
      retryable: validation.retryable,
      ...(validation.diagnostic === undefined ? {} : { diagnostic: validation.diagnostic }),
    };
  }

  const credentialRef = (options.createCredentialRef ?? createOpenAiCredentialRef)();
  writeOpenAiApiKeyCredential({
    tuttiHome: options.tuttiHome,
    projectId: options.projectId,
    credentialRef,
    apiKey,
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  const config: OpenAiProviderConfig = {
    provider: OPENAI_PROVIDER,
    auth_kind: OPENAI_API_KEY_AUTH_KIND,
    credential_ref: credentialRef,
    redacted_key: createRedactedOpenAiApiKeyLabel(apiKey),
    default_model: validation.default_model,
    validated_at: validation.validated_at,
  };
  if (apiBaseUrl !== undefined) {
    config.api_base_url = apiBaseUrl;
  }

  writeProjectOpenAiProviderConfig(options.tuttiHome, options.projectId, config);

  return {
    kind: "configured",
    config,
    projection: createRedactedOpenAiProviderConfigProjection(config),
  };
}

export async function configureProjectOpenAiProvider(
  options: ConfigureProjectOpenAiProviderOptions,
): Promise<ConfigureProjectOpenAiProviderResult> {
  return await withProjectOpenAiProviderConfigLock(options, () =>
    configureProjectOpenAiProviderUnlocked(options),
  );
}
