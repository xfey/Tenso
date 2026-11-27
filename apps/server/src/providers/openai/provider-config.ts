import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import type { ProjectId } from "@tutti/shared/ids";

import { type OpenAiCredentialRef, openAiCredentialExists } from "./credential-store.js";
import { readTextFile, writePrivateTextFileAtomically } from "./machine-local-files.js";
import type { OPENAI_API_KEY_AUTH_KIND, OPENAI_PROVIDER } from "./model-config.js";
import { OpenAiProviderConfigError } from "./provider-config-errors.js";
import { parseOpenAiProviderConfig } from "./provider-config-shape.js";
import {
  formatProjectOpenAiProviderConfig,
  parseTomlOpenAiSection,
  parseTuttiConfigToml,
} from "./provider-config-toml.js";

export { OpenAiProviderConfigError } from "./provider-config-errors.js";
export { parseOpenAiProviderConfig } from "./provider-config-shape.js";

export type OpenAiProviderConfig = {
  provider: typeof OPENAI_PROVIDER;
  auth_kind: typeof OPENAI_API_KEY_AUTH_KIND;
  credential_ref: OpenAiCredentialRef;
  redacted_key: string;
  validated_at: string;
  default_model: string;
  api_base_url?: string;
  organization_id?: string;
  openai_project_id?: string;
};

export type RedactedOpenAiProviderConfigProjection = {
  status: "configured";
  provider: typeof OPENAI_PROVIDER;
  auth_kind: typeof OPENAI_API_KEY_AUTH_KIND;
  redacted_key: string;
  default_model: string;
  validated_at: string;
};

export type OpenAiProviderConfigProjection =
  | { status: "not_configured" }
  | RedactedOpenAiProviderConfigProjection
  | {
      status: "invalid";
      provider?: typeof OPENAI_PROVIDER;
      auth_kind?: typeof OPENAI_API_KEY_AUTH_KIND;
      redacted_key?: string;
      default_model?: string;
      validated_at?: string;
      invalid_reason_code?: "unknown";
    };

export type ProviderConfigReadResult<TConfig> =
  | {
      kind: "missing";
      source_path: string;
    }
  | {
      kind: "invalid";
      source_path: string;
      error: OpenAiProviderConfigError;
    }
  | {
      kind: "ok";
      source_path: string;
      config: TConfig;
    };

export type OpenAiProviderConfigResolution =
  | {
      kind: "project_config";
      source_path: string;
      config: OpenAiProviderConfig;
    }
  | {
      kind: "unavailable";
      reason: "project_config_missing" | "project_config_invalid" | "project_credential_missing";
      source_path?: string;
      error?: OpenAiProviderConfigError;
    };

export function resolveTuttiHome(input: string | undefined, cwd = process.cwd()): string {
  if (input === undefined || input.trim() === "") {
    return join(homedir(), ".tutti");
  }

  const trimmed = input.trim();
  if (trimmed === "~") {
    return homedir();
  }

  if (trimmed.startsWith("~/")) {
    return join(homedir(), trimmed.slice(2));
  }

  return isAbsolute(trimmed) ? resolve(trimmed) : resolve(cwd, trimmed);
}

export function getProjectProviderConfigPath(tuttiHome: string, projectId: ProjectId): string {
  return join(tuttiHome, "projects", projectId, "config.toml");
}

const providerConfigMutationTails = new Map<string, Promise<void>>();

export async function withProjectOpenAiProviderConfigLock<T>(
  options: { tuttiHome: string; projectId: ProjectId },
  operation: () => Promise<T>,
): Promise<T> {
  const key = getProjectProviderConfigPath(options.tuttiHome, options.projectId);
  const previous = providerConfigMutationTails.get(key) ?? Promise.resolve();
  let release: () => void = () => {};
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  providerConfigMutationTails.set(key, tail);

  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (providerConfigMutationTails.get(key) === tail) {
      providerConfigMutationTails.delete(key);
    }
  }
}

export function readProjectOpenAiProviderConfig(
  tuttiHome: string,
  projectId: ProjectId,
): ProviderConfigReadResult<OpenAiProviderConfig> {
  const sourcePath = getProjectProviderConfigPath(tuttiHome, projectId);
  const readResult = readTextFile(sourcePath);

  if (readResult.kind === "missing") {
    return { kind: "missing", source_path: sourcePath };
  }

  try {
    return {
      kind: "ok",
      source_path: sourcePath,
      config: parseOpenAiProviderConfig(
        parseTomlOpenAiSection({
          document: parseTuttiConfigToml(readResult.value),
        }),
      ),
    };
  } catch (error) {
    if (error instanceof OpenAiProviderConfigError) {
      return { kind: "invalid", source_path: sourcePath, error };
    }

    throw error;
  }
}

export function resolveOpenAiProviderConfig(options: {
  tuttiHome: string;
  projectId: ProjectId;
  credentialExists?: (
    tuttiHome: string,
    projectId: ProjectId,
    credentialRef: OpenAiCredentialRef,
  ) => boolean;
}): OpenAiProviderConfigResolution {
  const credentialExists = options.credentialExists ?? openAiCredentialExists;
  const projectConfig = readProjectOpenAiProviderConfig(options.tuttiHome, options.projectId);

  if (projectConfig.kind === "invalid") {
    return {
      kind: "unavailable",
      reason: "project_config_invalid",
      source_path: projectConfig.source_path,
      error: projectConfig.error,
    };
  }

  if (projectConfig.kind === "ok") {
    if (
      !credentialExists(options.tuttiHome, options.projectId, projectConfig.config.credential_ref)
    ) {
      return {
        kind: "unavailable",
        reason: "project_credential_missing",
        source_path: projectConfig.source_path,
      };
    }

    return {
      kind: "project_config",
      source_path: projectConfig.source_path,
      config: projectConfig.config,
    };
  }

  return {
    kind: "unavailable",
    reason: "project_config_missing",
    source_path: projectConfig.source_path,
  };
}

export function writeProjectOpenAiProviderConfig(
  tuttiHome: string,
  projectId: ProjectId,
  config: OpenAiProviderConfig,
): void {
  writePrivateTextFileAtomically(
    getProjectProviderConfigPath(tuttiHome, projectId),
    formatProjectOpenAiProviderConfig(config),
  );
}

export function createRedactedOpenAiProviderConfigProjection(
  config: OpenAiProviderConfig,
): RedactedOpenAiProviderConfigProjection {
  const projection: RedactedOpenAiProviderConfigProjection = {
    status: "configured",
    provider: config.provider,
    auth_kind: config.auth_kind,
    redacted_key: config.redacted_key,
    default_model: config.default_model,
    validated_at: config.validated_at,
  };

  return projection;
}

export function readOpenAiProviderConfigProjection(options: {
  tuttiHome: string;
  projectId: ProjectId;
}): OpenAiProviderConfigProjection {
  const resolution = resolveOpenAiProviderConfig(options);
  if (resolution.kind === "project_config") {
    return createRedactedOpenAiProviderConfigProjection(resolution.config);
  }

  if (resolution.reason === "project_config_missing") {
    return { status: "not_configured" };
  }

  const projection: OpenAiProviderConfigProjection = {
    status: "invalid",
    invalid_reason_code: "unknown",
  };
  if (resolution.reason === "project_credential_missing") {
    const config = readProjectOpenAiProviderConfig(options.tuttiHome, options.projectId);
    if (config.kind === "ok") {
      projection.provider = config.config.provider;
      projection.auth_kind = config.config.auth_kind;
      projection.redacted_key = config.config.redacted_key;
      projection.default_model = config.config.default_model;
      projection.validated_at = config.config.validated_at;
    }
  }

  return projection;
}
