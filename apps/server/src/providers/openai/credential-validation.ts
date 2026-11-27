import OpenAI, {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  AuthenticationError,
  PermissionDeniedError,
  RateLimitError,
} from "openai";

import {
  MAX_PROVIDER_REQUEST_RETRIES,
  transientRequestDelayMs,
  waitForRequestRetry,
} from "./request-retry.js";

import { DEFAULT_OPENAI_MODEL } from "./model-config.js";

export type OpenAiCredentialValidationFailureReason =
  | "provider_auth_invalid"
  | "provider_quota_or_billing_required"
  | "provider_rate_limited"
  | "provider_request_rejected"
  | "provider_model_unavailable"
  | "provider_network_error";

export type OpenAiCredentialValidationDiagnostic = {
  error_name: string;
  http_status?: number;
  provider_error_code?: string | null;
  retryable_evidence: string[];
};

export type OpenAiCredentialValidationInput = {
  apiKey: string;
  defaultModel?: string;
  apiBaseUrl?: string;
  organizationId?: string;
  openAiProjectId?: string;
};

export type OpenAiCredentialValidationResult =
  | {
      kind: "ok";
      default_model: string;
      validated_at: string;
    }
  | {
      kind: "failed";
      reason: OpenAiCredentialValidationFailureReason;
      retryable: boolean;
      diagnostic?: OpenAiCredentialValidationDiagnostic;
    };

export type OpenAiCredentialValidationClient = {
  responses: {
    create: (
      body: {
        model: string;
        input: string;
      },
      options?: {
        timeout?: number;
        maxRetries?: number;
      },
    ) => Promise<unknown>;
  };
};

export type OpenAiModelDiscoveryInput = {
  apiKey: string;
  apiBaseUrl?: string;
  organizationId?: string;
  openAiProjectId?: string;
};

export type OpenAiModelDiscoveryClient = {
  models: {
    list: (options?: { timeout?: number; maxRetries?: number }) => Promise<unknown>;
  };
};

export type OpenAiModelDiscoveryResult =
  | {
      kind: "ok";
      models: string[];
    }
  | {
      kind: "unavailable";
      reason: "model_list_unavailable" | "model_list_empty";
    };

export type ValidateOpenAiCredentialOptions = {
  client?: OpenAiCredentialValidationClient;
  now?: () => Date;
};

const VALIDATION_INPUT = "Tenso provider validation. Reply with the single word ok.";
const VALIDATION_TIMEOUT_MS = 120_000;
const MODEL_DISCOVERY_TIMEOUT_MS = 60_000;

function createOpenAiValidationClient(
  input: OpenAiCredentialValidationInput,
): OpenAiCredentialValidationClient {
  const clientOptions: ConstructorParameters<typeof OpenAI>[0] = {
    apiKey: input.apiKey,
    maxRetries: 0,
    timeout: VALIDATION_TIMEOUT_MS,
  };

  if (input.apiBaseUrl !== undefined) {
    clientOptions.baseURL = input.apiBaseUrl;
  }
  if (input.organizationId !== undefined) {
    clientOptions.organization = input.organizationId;
  }
  if (input.openAiProjectId !== undefined) {
    clientOptions.project = input.openAiProjectId;
  }

  return new OpenAI(clientOptions);
}

function createOpenAiModelDiscoveryClient(
  input: OpenAiModelDiscoveryInput,
): OpenAiModelDiscoveryClient {
  const clientOptions: ConstructorParameters<typeof OpenAI>[0] = {
    apiKey: input.apiKey,
    maxRetries: 0,
    timeout: MODEL_DISCOVERY_TIMEOUT_MS,
  };

  if (input.apiBaseUrl !== undefined) {
    clientOptions.baseURL = input.apiBaseUrl;
  }
  if (input.organizationId !== undefined) {
    clientOptions.organization = input.organizationId;
  }
  if (input.openAiProjectId !== undefined) {
    clientOptions.project = input.openAiProjectId;
  }

  return new OpenAI(clientOptions);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function modelIdFromItem(item: unknown): string | undefined {
  if (!isRecord(item)) {
    return undefined;
  }

  const id = item.id;
  if (typeof id === "string" && id.trim() !== "") {
    return id.trim();
  }

  const name = item.name;
  if (typeof name === "string" && name.trim() !== "") {
    return name.trim();
  }

  return undefined;
}

function modelIdsFromResponse(response: unknown): string[] {
  if (!isRecord(response) || !Array.isArray(response.data)) {
    return [];
  }

  return [
    ...new Set(response.data.map(modelIdFromItem).filter((model) => model !== undefined)),
  ].sort((left, right) => left.localeCompare(right));
}

function lowerErrorText(error: unknown): string {
  if (error instanceof Error) {
    return error.message.toLowerCase();
  }

  return "";
}

function apiErrorCode(error: unknown): string | null | undefined {
  if (error instanceof APIError) {
    const code: unknown = error.code;
    if (typeof code === "string" || code === null || code === undefined) {
      return code;
    }

    return undefined;
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (typeof error.code === "string" || error.code === null || error.code === undefined)
  ) {
    return error.code;
  }

  return undefined;
}

function apiErrorStatus(error: unknown): number | undefined {
  if (error instanceof APIError) {
    const status: unknown = error.status;
    return typeof status === "number" ? status : undefined;
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number"
  ) {
    return error.status;
  }

  return undefined;
}

function errorName(error: unknown): string {
  if (error instanceof Error && error.name.trim() !== "") {
    return error.name;
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    typeof error.name === "string" &&
    error.name.trim() !== ""
  ) {
    return error.name;
  }

  return "UnknownError";
}

function retryableEvidence(input: {
  reason: OpenAiCredentialValidationFailureReason;
  retryable: boolean;
  status: number | undefined;
  error: unknown;
}): string[] {
  const evidence: string[] = [];
  if (input.retryable) {
    evidence.push(`reason:${input.reason}`);
  }
  if (input.status !== undefined && input.status >= 500) {
    evidence.push(`http_status:${input.status}`);
  }
  if (input.error instanceof APIConnectionTimeoutError) {
    evidence.push("sdk:connection_timeout");
  } else if (input.error instanceof APIConnectionError) {
    evidence.push("sdk:connection_error");
  } else if (input.error instanceof RateLimitError) {
    evidence.push("sdk:rate_limit");
  }

  return evidence;
}

export function summarizeOpenAiCredentialValidationError(
  error: unknown,
  reason: OpenAiCredentialValidationFailureReason,
): OpenAiCredentialValidationDiagnostic {
  const status = apiErrorStatus(error);
  const code = apiErrorCode(error);
  const retryable = isOpenAiCredentialValidationFailureRetryable(reason);
  const diagnostic: OpenAiCredentialValidationDiagnostic = {
    error_name: errorName(error),
    retryable_evidence: retryableEvidence({ reason, retryable, status, error }),
  };
  if (status !== undefined) {
    diagnostic.http_status = status;
  }
  if (code !== undefined) {
    diagnostic.provider_error_code = code;
  }

  return diagnostic;
}

function looksLikeQuotaOrBillingFailure(error: unknown): boolean {
  const code = apiErrorCode(error);
  if (
    code === "insufficient_quota" ||
    code === "billing_hard_limit_reached" ||
    code === "billing_not_active"
  ) {
    return true;
  }

  const message = lowerErrorText(error);
  return (
    message.includes("quota") ||
    message.includes("billing") ||
    message.includes("credit") ||
    message.includes("payment")
  );
}

function looksLikeModelUnavailable(error: unknown): boolean {
  const code = apiErrorCode(error);
  if (code === "model_not_found" || code === "model_not_available") {
    return true;
  }

  const message = lowerErrorText(error);
  return (
    message.includes("model") &&
    (message.includes("not found") ||
      message.includes("does not exist") ||
      message.includes("unavailable") ||
      message.includes("not available"))
  );
}

export function classifyOpenAiCredentialValidationError(
  error: unknown,
): OpenAiCredentialValidationFailureReason {
  const status = apiErrorStatus(error);

  if (error instanceof AuthenticationError || status === 401) {
    return "provider_auth_invalid";
  }

  if (looksLikeModelUnavailable(error)) {
    return "provider_model_unavailable";
  }

  if (looksLikeQuotaOrBillingFailure(error)) {
    return "provider_quota_or_billing_required";
  }

  if (error instanceof PermissionDeniedError || status === 403) {
    return "provider_quota_or_billing_required";
  }

  if (error instanceof RateLimitError || status === 429) {
    return "provider_rate_limited";
  }

  if (status === 400) return "provider_request_rejected";

  if (
    error instanceof APIConnectionError ||
    error instanceof APIConnectionTimeoutError ||
    status === undefined ||
    status >= 500
  ) {
    return "provider_network_error";
  }

  return "provider_network_error";
}

export function isOpenAiCredentialValidationFailureRetryable(
  reason: OpenAiCredentialValidationFailureReason,
): boolean {
  return reason === "provider_rate_limited" || reason === "provider_network_error";
}

export async function validateOpenAiCredential(
  input: OpenAiCredentialValidationInput,
  options: ValidateOpenAiCredentialOptions = {},
): Promise<OpenAiCredentialValidationResult> {
  const model = input.defaultModel ?? DEFAULT_OPENAI_MODEL;
  const client = options.client ?? createOpenAiValidationClient(input);

  const deadline = Date.now() + VALIDATION_TIMEOUT_MS;
  for (let attempt = 0; ; attempt += 1) {
    try {
      await client.responses.create(
        {
          model,
          input: VALIDATION_INPUT,
        },
        {
          timeout: Math.max(1, deadline - Date.now()),
          maxRetries: 0,
        },
      );

      return {
        kind: "ok",
        default_model: model,
        validated_at: (options.now ?? (() => new Date()))().toISOString(),
      };
    } catch (error) {
      const reason = classifyOpenAiCredentialValidationError(error);
      const waitMs =
        isOpenAiCredentialValidationFailureRetryable(reason) ||
        reason === "provider_request_rejected"
          ? transientRequestDelayMs(error, Date.now(), attempt)
          : undefined;
      if (
        attempt < MAX_PROVIDER_REQUEST_RETRIES &&
        waitMs !== undefined &&
        (await waitForRequestRetry(waitMs, deadline))
      )
        continue;
      return {
        kind: "failed",
        reason,
        retryable: isOpenAiCredentialValidationFailureRetryable(reason),
        diagnostic: summarizeOpenAiCredentialValidationError(error, reason),
      };
    }
  }
}

export async function discoverOpenAiModels(
  input: OpenAiModelDiscoveryInput,
  options: { client?: OpenAiModelDiscoveryClient } = {},
): Promise<OpenAiModelDiscoveryResult> {
  const client = options.client ?? createOpenAiModelDiscoveryClient(input);

  const deadline = Date.now() + MODEL_DISCOVERY_TIMEOUT_MS;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await client.models.list({
        timeout: Math.max(1, deadline - Date.now()),
        maxRetries: 0,
      });
      const models = modelIdsFromResponse(response);
      if (models.length === 0) {
        return {
          kind: "unavailable",
          reason: "model_list_empty",
        };
      }

      return {
        kind: "ok",
        models,
      };
    } catch (error) {
      const reason = classifyOpenAiCredentialValidationError(error);
      const waitMs =
        isOpenAiCredentialValidationFailureRetryable(reason) ||
        reason === "provider_request_rejected"
          ? transientRequestDelayMs(error, Date.now(), attempt)
          : undefined;
      if (
        attempt < MAX_PROVIDER_REQUEST_RETRIES &&
        waitMs !== undefined &&
        (await waitForRequestRetry(waitMs, deadline))
      )
        continue;
      return {
        kind: "unavailable",
        reason: "model_list_unavailable",
      };
    }
  }
}
