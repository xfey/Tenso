import {
  type OpenAiCredentialRef,
  isOpenAiCredentialRef,
} from "./credential-store.js";
import { DEFAULT_OPENAI_MODEL, OPENAI_API_KEY_AUTH_KIND, OPENAI_PROVIDER } from "./model-config.js";
import { OpenAiProviderConfigError } from "./provider-config-errors.js";
import type { OpenAiProviderConfig } from "./provider-config.js";

const PROJECT_CONFIG_KEYS = new Set([
  "provider",
  "auth_kind",
  "credential_ref",
  "redacted_key",
  "validated_at",
  "default_model",
  "api_base_url",
  "organization_id",
  "openai_project_id",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isIsoDateString(value: string): boolean {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function readOptionalString(value: Record<string, unknown>, field: string): string | undefined {
  const nested = value[field];
  if (nested === undefined) {
    return undefined;
  }

  if (!isNonEmptyString(nested)) {
    throw new OpenAiProviderConfigError("invalid_field", field);
  }

  return nested;
}

function validateOptionalUrl(value: string | undefined, field: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new OpenAiProviderConfigError("invalid_field", field);
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new OpenAiProviderConfigError("invalid_field", field);
  }

  return value;
}

function assertAllowedKeys(value: Record<string, unknown>, allowedKeys: Set<string>): void {
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      throw new OpenAiProviderConfigError("unknown_field", key);
    }
  }
}

function readRequiredTimestamp(value: Record<string, unknown>, field: string): string {
  const nested = value[field];
  if (!isNonEmptyString(nested) || !isIsoDateString(nested)) {
    throw new OpenAiProviderConfigError("invalid_field", field);
  }

  return nested;
}

function readRequiredCredentialRef(value: Record<string, unknown>): OpenAiCredentialRef {
  const credentialRef = value.credential_ref;
  if (!isNonEmptyString(credentialRef) || !isOpenAiCredentialRef(credentialRef)) {
    throw new OpenAiProviderConfigError("credential_ref_missing", "credential_ref");
  }

  return credentialRef;
}

export function parseOpenAiProviderConfig(value: unknown): OpenAiProviderConfig {
  if (!isRecord(value)) {
    throw new OpenAiProviderConfigError("not_object");
  }

  assertAllowedKeys(value, PROJECT_CONFIG_KEYS);

  if (value.provider !== OPENAI_PROVIDER) {
    throw new OpenAiProviderConfigError("invalid_provider", "provider");
  }

  if (value.auth_kind !== OPENAI_API_KEY_AUTH_KIND) {
    throw new OpenAiProviderConfigError("invalid_auth_kind", "auth_kind");
  }

  const config: OpenAiProviderConfig = {
    provider: OPENAI_PROVIDER,
    auth_kind: OPENAI_API_KEY_AUTH_KIND,
    credential_ref: readRequiredCredentialRef(value),
    redacted_key: readOptionalString(value, "redacted_key") ?? "",
    validated_at: readRequiredTimestamp(value, "validated_at"),
    default_model: readOptionalString(value, "default_model") ?? DEFAULT_OPENAI_MODEL,
  };

  if (config.redacted_key === "") {
    throw new OpenAiProviderConfigError("invalid_field", "redacted_key");
  }

  const apiBaseUrl = validateOptionalUrl(readOptionalString(value, "api_base_url"), "api_base_url");
  if (apiBaseUrl !== undefined) {
    config.api_base_url = apiBaseUrl;
  }

  const organizationId = readOptionalString(value, "organization_id");
  if (organizationId !== undefined) {
    config.organization_id = organizationId;
  }

  const openAiProjectId = readOptionalString(value, "openai_project_id");
  if (openAiProjectId !== undefined) {
    config.openai_project_id = openAiProjectId;
  }

  return config;
}
