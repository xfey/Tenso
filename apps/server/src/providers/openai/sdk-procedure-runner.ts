import OpenAI from "openai";
import { renderPromptTemplate } from "../../prompt-templates/index.js";
import { parseStructuredJson, StructuredJsonError } from "./structured-json.js";
import {
  MAX_PROVIDER_REQUEST_RETRIES,
  transientRequestDelayMs,
  waitForRequestRetry,
} from "./request-retry.js";
import { DEFAULT_PROCEDURE_TIMEOUT_MS, type OpenAiCredentialAccess } from "./execution-access.js";

import {
  type OpenAiCredentialValidationDiagnostic,
  type OpenAiCredentialValidationFailureReason,
  classifyOpenAiCredentialValidationError,
  isOpenAiCredentialValidationFailureRetryable,
  summarizeOpenAiCredentialValidationError,
} from "./credential-validation.js";
import { extractOpenAiResponseTokenUsage, type OpenAiTokenUsage } from "./token-usage.js";

export type OpenAiJsonSchema = {
  [key: string]: unknown;
};

export type OpenAiStructuredOutputClient = {
  responses: {
    create: (
      body: {
        model: string;
        input: string;
        instructions?: string;
        reasoning?: { effort: "low" };
        store: false;
        text: {
          format: {
            type: "json_schema";
            name: string;
            schema: OpenAiJsonSchema;
            description?: string;
            strict: true;
          };
        };
      },
      options?: {
        timeout?: number;
        maxRetries?: number;
      },
    ) => Promise<unknown>;
  };
};

export type OpenAiStructuredOutputClientInput = OpenAiCredentialAccess & {
  apiBaseUrl?: string;
  organizationId?: string;
  openAiProjectId?: string;
};

export type OpenAiStructuredOutputFailureReason =
  | OpenAiCredentialValidationFailureReason
  | "provider_invalid_response"
  | "provider_response_refused";

export type OpenAiStructuredOutputInvalidResponseKind =
  | "missing_output_text"
  | "empty_output_text"
  | "malformed_json"
  | "schema_invalid"
  | "incomplete_response"
  | "refused";

export type OpenAiStructuredOutputErrorDetails = {
  reason: OpenAiStructuredOutputFailureReason;
  retryable: boolean;
  invalid_response_kind?: OpenAiStructuredOutputInvalidResponseKind;
  provider_diagnostic?: OpenAiCredentialValidationDiagnostic;
};

export type RunOpenAiStructuredOutputOptions<TOutput> = {
  client?: OpenAiStructuredOutputClient;
  model: string;
  instructions: string;
  input: string;
  schemaName: string;
  schemaDescription?: string;
  schema: OpenAiJsonSchema;
  /** Completed output attempts; network retries have a separate shared budget. */
  maxAttempts?: number;
  timeoutMs?: number;
  validate?: (value: unknown) => value is TOutput;
};

export type OpenAiStructuredOutputResult<TOutput> = {
  output: TOutput;
  raw_text: string;
  usage?: OpenAiTokenUsage;
};

export class OpenAiStructuredOutputError extends Error {
  public readonly details: OpenAiStructuredOutputErrorDetails;

  constructor(
    public readonly reason: OpenAiStructuredOutputFailureReason,
    public readonly retryable: boolean,
    message: string,
    public readonly invalidResponseKind?: OpenAiStructuredOutputInvalidResponseKind,
    providerDiagnostic?: OpenAiCredentialValidationDiagnostic,
  ) {
    super(message);
    this.name = "OpenAiStructuredOutputError";
    this.details = {
      reason,
      retryable,
      ...(invalidResponseKind === undefined ? {} : { invalid_response_kind: invalidResponseKind }),
      ...(providerDiagnostic === undefined ? {} : { provider_diagnostic: providerDiagnostic }),
    };
  }
}

const DEFAULT_TIMEOUT_MS = DEFAULT_PROCEDURE_TIMEOUT_MS;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createOpenAiStructuredOutputClient(
  input: OpenAiStructuredOutputClientInput,
): OpenAiStructuredOutputClient {
  if (input.credentialLease !== undefined) {
    const { credentialLease, ...connection } = input;
    return {
      responses: {
        create: (body, options) => {
          const timeout = options?.timeout ?? DEFAULT_TIMEOUT_MS;
          if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > DEFAULT_TIMEOUT_MS)
            return Promise.reject(new Error("managed_invocation_timeout_invalid"));
          return credentialLease(timeout, (apiKey) =>
            // Leased credentials are the managed route; arbitrary BYOK models
            // retain their own reasoning defaults and parameter support.
            createOpenAiStructuredOutputClient({ ...connection, apiKey }).responses.create(
              { ...body, reasoning: { effort: "low" } },
              { ...options, timeout, maxRetries: 0 },
            ),
          );
        },
      },
    };
  }
  const clientOptions: ConstructorParameters<typeof OpenAI>[0] = {
    apiKey: input.apiKey,
    maxRetries: 0,
    timeout: DEFAULT_TIMEOUT_MS,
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

function extractOutputText(response: unknown): string {
  let messageText: string | undefined;
  if (isRecord(response)) {
    const output = Array.isArray(response.output) ? response.output : [];
    const refused = output.some(
      (item: unknown) =>
        isRecord(item) &&
        Array.isArray(item.content) &&
        item.content.some((part: unknown) => isRecord(part) && part.type === "refusal"),
    );
    if (refused)
      throw new OpenAiStructuredOutputError(
        "provider_response_refused",
        false,
        "The model declined to produce a result.",
        "refused",
      );
    if (response.status !== undefined && response.status !== "completed") {
      throw new OpenAiStructuredOutputError(
        "provider_invalid_response",
        response.status === "incomplete",
        "The model response did not complete.",
        "incomplete_response",
      );
    }
    // output_text is an SDK convenience property; raw compatible Responses
    // clients may only provide output[]. Do not merge separate messages.
    const message: unknown = output.findLast(
      (item: unknown) => isRecord(item) && item.type === "message" && item.role === "assistant",
    );
    if (isRecord(message) && Array.isArray(message.content)) {
      if (message.status !== undefined && message.status !== "completed") {
        throw new OpenAiStructuredOutputError(
          "provider_invalid_response",
          true,
          "The final answer did not complete.",
          "incomplete_response",
        );
      }
      const parts = message.content.filter(
        (part: unknown): part is { type: "output_text"; text: string } =>
          isRecord(part) && part.type === "output_text" && typeof part.text === "string",
      );
      messageText = parts.map((part) => part.text).join("");
    }
  }
  const text =
    messageText ??
    (isRecord(response) && typeof response.output_text === "string"
      ? response.output_text
      : undefined);
  if (text === undefined) {
    throw new OpenAiStructuredOutputError(
      "provider_invalid_response",
      true,
      "OpenAI structured output response did not include output_text",
      "missing_output_text",
    );
  }

  const outputText = text.trim();
  if (outputText.length === 0) {
    throw new OpenAiStructuredOutputError(
      "provider_invalid_response",
      true,
      "OpenAI structured output response was empty",
      "empty_output_text",
    );
  }

  return outputText;
}

function parseOutputJson(rawText: string): unknown {
  try {
    return parseStructuredJson(rawText);
  } catch (error) {
    if (!(error instanceof StructuredJsonError)) throw error;
    throw new OpenAiStructuredOutputError(
      "provider_invalid_response",
      true,
      "OpenAI structured output response was not valid JSON",
      "malformed_json",
    );
  }
}

export async function runOpenAiStructuredOutput<TOutput>(
  options: RunOpenAiStructuredOutputOptions<TOutput>,
): Promise<OpenAiStructuredOutputResult<TOutput>> {
  const client = options.client;
  if (client === undefined) {
    throw new OpenAiStructuredOutputError(
      "provider_invalid_response",
      false,
      "OpenAI structured output client was not configured",
    );
  }

  const maxAttempts = Number.isFinite(options.maxAttempts ?? 2)
    ? Math.min(2, Math.max(1, Math.floor(options.maxAttempts ?? 2)))
    : 2;
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  let usage: OpenAiTokenUsage | undefined;
  let usageComplete = true;
  let correctingOutput = false;
  let requestRetries = 0;
  for (;;) {
    try {
      const response = await client.responses.create(
        {
          model: options.model,
          input: options.input,
          instructions: correctingOutput
            ? options.instructions +
              "\n\n" +
              renderPromptTemplate({
                templateKey: "provider.structured_output_retry",
                variables: { output_schema_json: options.schema },
              })
            : options.instructions,
          store: false,
          text: {
            format: {
              type: "json_schema",
              name: options.schemaName,
              schema: options.schema,
              ...(options.schemaDescription === undefined
                ? {}
                : { description: options.schemaDescription }),
              strict: true,
            },
          },
        },
        {
          timeout: Math.max(1, deadline - Date.now()),
          maxRetries: 0,
        },
      );

      const attemptUsage = extractOpenAiResponseTokenUsage(response);
      if (attemptUsage === undefined) usageComplete = false;
      else if (usage === undefined) usage = { ...attemptUsage };
      else
        for (const key of Object.keys(usage) as (keyof OpenAiTokenUsage)[])
          usage[key] += attemptUsage[key];
      const rawText = extractOutputText(response);
      const parsed = parseOutputJson(rawText);
      if (options.validate !== undefined && !options.validate(parsed)) {
        throw new OpenAiStructuredOutputError(
          "provider_invalid_response",
          true,
          "OpenAI structured output response failed local schema validation",
          "schema_invalid",
        );
      }

      return {
        output: parsed as TOutput,
        raw_text: rawText,
        ...(!usageComplete || usage === undefined ? {} : { usage }),
      };
    } catch (error) {
      if (error instanceof OpenAiStructuredOutputError) {
        if (
          maxAttempts > 1 &&
          !correctingOutput &&
          error.retryable &&
          error.reason === "provider_invalid_response" &&
          (await waitForRequestRetry(200, deadline))
        ) {
          correctingOutput = true;
          continue;
        }
        throw error;
      }

      const reason = classifyOpenAiCredentialValidationError(error);
      const retryable = isOpenAiCredentialValidationFailureRetryable(reason);
      const waitMs =
        retryable || reason === "provider_request_rejected"
          ? transientRequestDelayMs(error, Date.now(), requestRetries)
          : undefined;
      // A transport failure may have incurred usage without a receipt. Do not
      // report the successful attempt alone as the complete invocation total.
      usageComplete = false;
      if (
        requestRetries < MAX_PROVIDER_REQUEST_RETRIES &&
        waitMs !== undefined &&
        (await waitForRequestRetry(waitMs, deadline))
      ) {
        requestRetries += 1;
        continue;
      }
      throw new OpenAiStructuredOutputError(
        reason,
        retryable,
        "OpenAI structured output request failed",
        undefined,
        summarizeOpenAiCredentialValidationError(error, reason),
      );
    }
  }
}
