import { describe, expect, it, vi } from "vitest";

import {
  classifyOpenAiCredentialValidationError,
  discoverOpenAiModels,
  validateOpenAiCredential,
  type OpenAiModelDiscoveryClient,
  type OpenAiCredentialValidationClient,
} from "./credential-validation.js";

function fakeClient(error?: unknown): OpenAiCredentialValidationClient {
  return {
    responses: {
      create: () => {
        if (error !== undefined) {
          const rejection =
            error instanceof Error
              ? error
              : Object.assign(new Error("provider validation failed"), error);
          return Promise.reject(rejection);
        }

        return Promise.resolve({ id: "resp_test" });
      },
    },
  };
}

function fakeModelClient(response: unknown): OpenAiModelDiscoveryClient {
  return {
    models: {
      list: () => Promise.resolve(response),
    },
  };
}

describe("OpenAI credential validation", () => {
  it.each([
    "The request is invalid: the request was rejected by an internal MaaS component. Please check the request body, required fields, and request format.",
    "The request is invalid: read body failed. Please check the request body, required fields, and request format.",
  ])(
    "recovers validation on the fifth gateway retry without changing the request or deadline: %s",
    async (message) => {
      vi.useFakeTimers();
      try {
        const create = vi.fn<OpenAiCredentialValidationClient["responses"]["create"]>();
        const error = {
          status: 400,
          error: {
            code: "400001",
            type: "invalid_request_error",
            message,
          },
        };
        for (let i = 0; i < 5; i++) create.mockRejectedValueOnce(error);
        create.mockResolvedValue({ id: "ok" });
        const promise = validateOpenAiCredential(
          { apiKey: "test" },
          { client: { responses: { create } } },
        );
        await vi.runAllTimersAsync();
        expect(await promise).toMatchObject({ kind: "ok" });
        expect(create).toHaveBeenCalledTimes(6);
        expect(create.mock.calls[5]?.[0]).toEqual(create.mock.calls[0]?.[0]);
        expect(create.mock.calls[5]?.[1]?.timeout).toBeLessThan(
          create.mock.calls[0]?.[1]?.timeout ?? 0,
        );
      } finally {
        vi.useRealTimers();
      }
    },
  );
  it.each(["validation", "discovery"])(
    "bounds %s network recovery to five retries",
    async (kind) => {
      vi.useFakeTimers();
      try {
        for (const succeeds of [true, false]) {
          const request = vi.fn();
          for (let i = 0; i < 5; i += 1) request.mockRejectedValueOnce({ status: 503 });
          if (succeeds) request.mockResolvedValue({ id: "ok", data: [{ id: "model" }] });
          else request.mockRejectedValue({ status: 503 });
          const promise =
            kind === "validation"
              ? validateOpenAiCredential(
                  { apiKey: "test" },
                  { client: { responses: { create: request } } },
                )
              : discoverOpenAiModels({ apiKey: "test" }, { client: { models: { list: request } } });
          await vi.runAllTimersAsync();
          expect((await promise).kind).toBe(
            succeeds ? "ok" : kind === "validation" ? "failed" : "unavailable",
          );
          expect(request).toHaveBeenCalledTimes(6);
          const options = request.mock.calls.map(
            (call) =>
              call[kind === "validation" ? 1 : 0] as { timeout: number; maxRetries: number },
          );
          expect(options.every((option) => option.maxRetries === 0)).toBe(true);
          expect(options[5]!.timeout).toBeLessThan(options[0]!.timeout);
        }
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each([401, 403, 400, 404])("does not repeat rejected model discovery (%i)", async (status) => {
    const list = vi
      .fn<OpenAiModelDiscoveryClient["models"]["list"]>()
      .mockRejectedValue({ status });
    expect(
      await discoverOpenAiModels({ apiKey: "test" }, { client: { models: { list } } }),
    ).toMatchObject({ kind: "unavailable" });
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("retries a transient validation failure once within the original deadline", async () => {
    vi.useFakeTimers();
    try {
      const create = vi
        .fn<OpenAiCredentialValidationClient["responses"]["create"]>()
        .mockRejectedValueOnce({ status: 503 })
        .mockResolvedValueOnce({ id: "ok" });
      const promise = validateOpenAiCredential(
        { apiKey: "sk-test", defaultModel: "test" },
        { client: { responses: { create } } },
      );
      await vi.runAllTimersAsync();
      expect(await promise).toMatchObject({ kind: "ok" });
      expect(create).toHaveBeenCalledTimes(2);
      expect(create.mock.calls[1]?.[1]?.timeout).toBeLessThan(
        create.mock.calls[0]?.[1]?.timeout ?? 0,
      );
      expect(create.mock.calls[1]?.[0]).toEqual(create.mock.calls[0]?.[0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("validates credentials through a minimal Responses API call", async () => {
    const client = fakeClient();
    const create = vi.spyOn(client.responses, "create");
    await expect(
      validateOpenAiCredential(
        {
          apiKey: "sk-proj-1234567890SECRET",
          defaultModel: "gpt-5.5",
        },
        {
          client,
          now: () => new Date("2026-05-12T00:00:00.000Z"),
        },
      ),
    ).resolves.toEqual({
      kind: "ok",
      default_model: "gpt-5.5",
      validated_at: "2026-05-12T00:00:00.000Z",
    });
    expect(create).toHaveBeenCalledExactlyOnceWith(
      {
        model: "gpt-5.5",
        input: "Tenso provider validation. Reply with the single word ok.",
      },
      { timeout: 120_000, maxRetries: 0 },
    );
  });

  it("classifies provider failures without exposing raw provider output", async () => {
    const result = await validateOpenAiCredential(
      {
        apiKey: "sk-proj-1234567890SECRET",
        defaultModel: "missing-model",
      },
      {
        client: fakeClient({
          status: 404,
          code: "model_not_found",
          message: "The model does not exist",
        }),
      },
    );

    expect(result).toEqual({
      kind: "failed",
      reason: "provider_model_unavailable",
      retryable: false,
      diagnostic: {
        error_name: "Error",
        http_status: 404,
        provider_error_code: "model_not_found",
        retryable_evidence: [],
      },
    });
  });

  it("maps known OpenAI failure categories to stable reasons", () => {
    expect(classifyOpenAiCredentialValidationError({ status: 401 })).toBe("provider_auth_invalid");
    expect(classifyOpenAiCredentialValidationError({ status: 403 })).toBe(
      "provider_quota_or_billing_required",
    );
    expect(
      classifyOpenAiCredentialValidationError({
        status: 429,
        code: "insufficient_quota",
        message: "billing quota exceeded",
      }),
    ).toBe("provider_quota_or_billing_required");
    expect(classifyOpenAiCredentialValidationError({ status: 429 })).toBe("provider_rate_limited");
    expect(classifyOpenAiCredentialValidationError({ status: 404 })).toBe("provider_network_error");
    expect(classifyOpenAiCredentialValidationError({ status: 404, code: "model_not_found" })).toBe(
      "provider_model_unavailable",
    );
    expect(classifyOpenAiCredentialValidationError({ status: 503 })).toBe("provider_network_error");
  });

  it("discovers model ids from provider model list responses", async () => {
    await expect(
      discoverOpenAiModels(
        {
          apiKey: "sk-proj-1234567890SECRET",
          apiBaseUrl: "https://api.example.com/v1",
        },
        {
          client: fakeModelClient({
            data: [
              { id: "gpt-5.5-mini" },
              { id: "gpt-5.5" },
              { id: "gpt-5.5" },
              { name: "custom-name-model" },
              {},
            ],
          }),
        },
      ),
    ).resolves.toEqual({
      kind: "ok",
      models: ["custom-name-model", "gpt-5.5", "gpt-5.5-mini"],
    });
  });

  it("falls back when model discovery returns no usable models", async () => {
    await expect(
      discoverOpenAiModels(
        {
          apiKey: "sk-proj-1234567890SECRET",
        },
        {
          client: fakeModelClient({ data: [{}] }),
        },
      ),
    ).resolves.toEqual({
      kind: "unavailable",
      reason: "model_list_empty",
    });
  });
});
