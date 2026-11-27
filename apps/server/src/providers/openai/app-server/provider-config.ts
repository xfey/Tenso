import type { CodexAppServerConfigOverride } from "../codex-app-server.js";
import { MAX_PROVIDER_REQUEST_RETRIES } from "../request-retry.js";

export const CODEX_APP_SERVER_OPENAI_MODEL_PROVIDER = "openai";
export const CODEX_APP_SERVER_TUTTI_OPENAI_COMPATIBLE_MODEL_PROVIDER = "tutti_openai_compatible";

export function resolveCodexAppServerModelProvider(input: { apiBaseUrl?: string }): string {
  return input.apiBaseUrl === undefined
    ? CODEX_APP_SERVER_OPENAI_MODEL_PROVIDER
    : CODEX_APP_SERVER_TUTTI_OPENAI_COMPATIBLE_MODEL_PROVIDER;
}

export function buildCodexAppServerProviderConfigOverrides(input: {
  apiBaseUrl?: string;
}): CodexAppServerConfigOverride[] {
  const provider = resolveCodexAppServerModelProvider(input);
  // One native owner handles both failed requests and interrupted streams.
  // Retrying at both native layers would multiply the five-retry budget.
  const retryConfig = [
    { key: `model_providers.${provider}.request_max_retries`, value: "0" },
    {
      key: `model_providers.${provider}.stream_max_retries`,
      value: String(MAX_PROVIDER_REQUEST_RETRIES),
    },
    { key: "features.unbounded_connection_retries", value: "false" },
  ];
  if (input.apiBaseUrl === undefined) {
    return retryConfig;
  }

  return [
    ...retryConfig,
    {
      key: "model_provider",
      value: JSON.stringify(CODEX_APP_SERVER_TUTTI_OPENAI_COMPATIBLE_MODEL_PROVIDER),
    },
    {
      key: `model_providers.${CODEX_APP_SERVER_TUTTI_OPENAI_COMPATIBLE_MODEL_PROVIDER}.name`,
      value: JSON.stringify("Tenso OpenAI-compatible"),
    },
    {
      key: `model_providers.${CODEX_APP_SERVER_TUTTI_OPENAI_COMPATIBLE_MODEL_PROVIDER}.base_url`,
      value: JSON.stringify(input.apiBaseUrl),
    },
    {
      key: `model_providers.${CODEX_APP_SERVER_TUTTI_OPENAI_COMPATIBLE_MODEL_PROVIDER}.wire_api`,
      value: JSON.stringify("responses"),
    },
    {
      key: `model_providers.${CODEX_APP_SERVER_TUTTI_OPENAI_COMPATIBLE_MODEL_PROVIDER}.requires_openai_auth`,
      value: "true",
    },
    {
      key: `model_providers.${CODEX_APP_SERVER_TUTTI_OPENAI_COMPATIBLE_MODEL_PROVIDER}.stream_idle_timeout_ms`,
      value: "900000",
    },
    {
      key: `model_providers.${CODEX_APP_SERVER_TUTTI_OPENAI_COMPATIBLE_MODEL_PROVIDER}.supports_websockets`,
      value: "false",
    },
  ];
}
