import { afterEach, describe, expect, it, vi } from "vitest";
import { APIConnectionError, BadRequestError } from "openai";

import {
  type OpenAiStructuredOutputClient,
  runOpenAiStructuredOutput,
} from "./sdk-procedure-runner.js";

const maasError = new BadRequestError(
  400,
  {
    code: "400001",
    type: "invalid_request_error",
    param: "",
    message:
      "The request is invalid: the request was rejected by an internal MaaS component. Please check the request body, required fields, and request format.",
  },
  undefined,
  new Headers(),
);
const readBodyError = new BadRequestError(
  400,
  {
    code: "400001",
    type: "invalid_request_error",
    param: "",
    message:
      "The request is invalid: read body failed. Please check the request body, required fields, and request format.",
  },
  undefined,
  new Headers(),
);

function createFakeClient(
  impl: OpenAiStructuredOutputClient["responses"]["create"],
): OpenAiStructuredOutputClient {
  return {
    responses: {
      create: impl,
    },
  };
}

describe("OpenAI SDK structured output runner", () => {
  afterEach(() => vi.useRealTimers());
  it("requests strict JSON schema output and parses the returned JSON", async () => {
    const calls: unknown[] = [];
    const client = createFakeClient((body) => {
      calls.push(body);
      return Promise.resolve({ output_text: '{"decision":"ready"}' });
    });

    const result = await runOpenAiStructuredOutput<{ decision: "ready" }>({
      client,
      model: "gpt-test",
      instructions: "Follow the workflow.",
      input: "workspace facts",
      schemaName: "scratchpad_refresh_output",
      schema: {
        type: "object",
        properties: {
          decision: { const: "ready" },
        },
        required: ["decision"],
        additionalProperties: false,
      },
      validate: (value): value is { decision: "ready" } =>
        typeof value === "object" &&
        value !== null &&
        "decision" in value &&
        value.decision === "ready",
    });

    expect(result.output).toEqual({ decision: "ready" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toHaveProperty("max_output_tokens");
    expect(calls[0]).not.toHaveProperty("reasoning");
    expect(calls[0]).toMatchObject({
      model: "gpt-test",
      input: "workspace facts",
      instructions: "Follow the workflow.",
      store: false,
      text: {
        format: {
          type: "json_schema",
          name: "scratchpad_refresh_output",
          strict: true,
        },
      },
    });
  });

  it("retries missing or empty structured output once by default", async () => {
    for (const firstResponse of [{}, { output_text: "   " }]) {
      const calls: unknown[] = [];
      const client = createFakeClient((body, options) => {
        calls.push({ body, options });
        if (calls.length === 1) {
          return Promise.resolve(firstResponse);
        }

        return Promise.resolve({ output_text: '{"decision":"ready"}' });
      });

      const result = await runOpenAiStructuredOutput<{ decision: "ready" }>({
        client,
        model: "gpt-test",
        instructions: "Follow the workflow.",
        input: "workspace facts",
        schemaName: "scratchpad_refresh_output",
        schema: {},
        validate: (value): value is { decision: "ready" } =>
          typeof value === "object" &&
          value !== null &&
          "decision" in value &&
          value.decision === "ready",
      });

      expect(result.output).toEqual({ decision: "ready" });
      expect(calls).toHaveLength(2);
    }
  });

  it("honors maxAttempts for empty structured output", async () => {
    const calls: unknown[] = [];
    const client = createFakeClient((body, options) => {
      calls.push({ body, options });
      return Promise.resolve({ output_text: "   " });
    });

    await expect(
      runOpenAiStructuredOutput({
        client,
        model: "gpt-test",
        instructions: "Follow the workflow.",
        input: "workspace facts",
        schemaName: "scratchpad_refresh_output",
        schema: {},
        maxAttempts: 1,
      }),
    ).rejects.toMatchObject({
      reason: "provider_invalid_response",
      invalidResponseKind: "empty_output_text",
      details: {
        reason: "provider_invalid_response",
        retryable: true,
        invalid_response_kind: "empty_output_text",
      },
    });
    expect(calls).toHaveLength(1);
  });

  it("rejects malformed or schema-invalid provider output", async () => {
    const malformedCalls: unknown[] = [];
    const malformedClient = createFakeClient((body, options) => {
      malformedCalls.push({ body, options });
      return Promise.resolve({ output_text: "not json" });
    });
    await expect(
      runOpenAiStructuredOutput({
        client: malformedClient,
        model: "gpt-test",
        instructions: "Follow the workflow.",
        input: "workspace facts",
        schemaName: "x",
        schema: {},
      }),
    ).rejects.toMatchObject({
      reason: "provider_invalid_response",
      retryable: true,
      invalidResponseKind: "malformed_json",
    });
    expect(malformedCalls).toHaveLength(2);

    const invalidCalls: unknown[] = [];
    const invalidClient = createFakeClient((body, options) => {
      invalidCalls.push({ body, options });
      return Promise.resolve({ output_text: '{"decision":"bad"}' });
    });
    await expect(
      runOpenAiStructuredOutput<{ decision: "ready" }>({
        client: invalidClient,
        model: "gpt-test",
        instructions: "Follow the workflow.",
        input: "workspace facts",
        schemaName: "x",
        schema: {},
        validate: (value): value is { decision: "ready" } =>
          typeof value === "object" &&
          value !== null &&
          "decision" in value &&
          value.decision === "ready",
      }),
    ).rejects.toMatchObject({
      reason: "provider_invalid_response",
      invalidResponseKind: "schema_invalid",
    });
    expect(invalidCalls).toHaveLength(2);
  });

  it("maps provider API failures to provider availability reasons", async () => {
    vi.useFakeTimers();
    const client = createFakeClient(() => {
      const error = new Error("rate limited") as Error & { code: string; status: number };
      error.code = "rate_limit_exceeded";
      error.status = 429;
      return Promise.reject(error);
    });

    const assertion = expect(
      runOpenAiStructuredOutput({
        client,
        model: "gpt-test",
        instructions: "Follow the workflow.",
        input: "workspace facts",
        schemaName: "x",
        schema: {},
      }),
    ).rejects.toMatchObject({
      reason: "provider_rate_limited",
      retryable: true,
      details: {
        reason: "provider_rate_limited",
        retryable: true,
        provider_diagnostic: {
          error_name: "Error",
          http_status: 429,
          provider_error_code: "rate_limit_exceeded",
          retryable_evidence: ["reason:provider_rate_limited"],
        },
      },
    });
    await vi.runAllTimersAsync();
    await assertion;
  });
});

describe("bounded SDK recovery", () => {
  afterEach(() => vi.useRealTimers());
  const base = {
    model: "gpt-test",
    instructions: "Keep the original language.",
    input: "frozen input",
    schemaName: "result",
    schema: { type: "object", required: ["answer"] },
    validate: (value: unknown): value is { answer: string } =>
      typeof value === "object" &&
      value !== null &&
      "answer" in value &&
      typeof value.answer === "string",
  };
  const usage = { input_tokens: 10, output_tokens: 5, total_tokens: 15 };

  it("reads the final raw Responses message without relying on the SDK aggregate", async () => {
    const create = vi.fn<OpenAiStructuredOutputClient["responses"]["create"]>().mockResolvedValue({
      status: "completed",
      output: [
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Progress" }],
        },
        {
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: '{"answer":"ok"}' }],
        },
      ],
    });
    expect(
      (await runOpenAiStructuredOutput({ ...base, client: { responses: { create } } })).output,
    ).toEqual({ answer: "ok" });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it.each(["broken", '{"wrong":"field"}'])(
    "regenerates %s once with explicit schema and accounts for both responses",
    async (bad) => {
      vi.useFakeTimers();
      const create = vi
        .fn<OpenAiStructuredOutputClient["responses"]["create"]>()
        .mockResolvedValueOnce({ output_text: bad, usage })
        .mockResolvedValueOnce({ output_text: '{"answer":"完成"}', usage });
      const promise = runOpenAiStructuredOutput({ ...base, client: { responses: { create } } });
      await vi.runAllTimersAsync();
      const result = await promise;
      expect(create).toHaveBeenCalledTimes(2);
      expect(create.mock.calls[1]?.[0]).toMatchObject({ input: "frozen input", store: false });
      expect(create.mock.calls[1]?.[0].instructions).toContain('"required": [');
      expect(create.mock.calls[1]?.[1]?.timeout).toBeLessThan(
        create.mock.calls[0]?.[1]?.timeout ?? 0,
      );
      expect(result.usage).toMatchObject({ input_tokens: 20, output_tokens: 10, total_tokens: 30 });
    },
  );

  it.each([408, 429, 500, 502, 503, 504])("recovers from a transient HTTP %i", async (status) => {
    vi.useFakeTimers();
    const create = vi
      .fn<OpenAiStructuredOutputClient["responses"]["create"]>()
      .mockRejectedValueOnce({ status })
      .mockResolvedValueOnce({ output_text: '{"answer":"ok"}', usage });
    const promise = runOpenAiStructuredOutput({ ...base, client: { responses: { create } } });
    await vi.runAllTimersAsync();
    expect((await promise).output).toEqual({ answer: "ok" });
    expect(create).toHaveBeenCalledTimes(2);
    expect((await promise).usage).toBeUndefined();
  });

  it.each([new APIConnectionError({}), { status: 503 }, { status: 429 }, maasError, readBodyError])(
    "recovers on the fifth retry without multiplying SDK retries: %j",
    async (error) => {
      vi.useFakeTimers();
      const create = vi.fn<OpenAiStructuredOutputClient["responses"]["create"]>();
      for (let i = 0; i < 5; i += 1) create.mockRejectedValueOnce(error);
      create.mockResolvedValue({ output_text: '{"answer":"ok"}', usage });
      const promise = runOpenAiStructuredOutput({ ...base, client: { responses: { create } } });
      await vi.runAllTimersAsync();
      expect((await promise).output).toEqual({ answer: "ok" });
      expect((await promise).usage).toBeUndefined();
      expect(create).toHaveBeenCalledTimes(6);
      const firstTimeout = create.mock.calls[0]?.[1]?.timeout ?? 0;
      expect(
        create.mock.calls
          .slice(1)
          .every(([body, options]) =>
            body === undefined
              ? false
              : options?.maxRetries === 0 && (options.timeout ?? Infinity) < firstTimeout,
          ),
      ).toBe(true);
      expect(create.mock.calls.every(([body]) => body.input === base.input)).toBe(true);
    },
  );

  it("stops after five transport retries even when failures persist", async () => {
    vi.useFakeTimers();
    const create = vi
      .fn<OpenAiStructuredOutputClient["responses"]["create"]>()
      .mockRejectedValue({ status: 503 });
    const promise = runOpenAiStructuredOutput({ ...base, client: { responses: { create } } }).catch(
      (error: unknown) => error,
    );
    await vi.runAllTimersAsync();
    expect(await promise).toMatchObject({ reason: "provider_network_error" });
    expect(create).toHaveBeenCalledTimes(6);
  });

  it.each([maasError, readBodyError])(
    "shares one budget across gateway and network failures and reports the original rejection: %j",
    async (terminalError) => {
      vi.useFakeTimers();
      const create = vi.fn<OpenAiStructuredOutputClient["responses"]["create"]>();
      for (const error of [
        { status: 503 },
        maasError,
        { status: 429 },
        readBodyError,
        { status: 503 },
        terminalError,
      ])
        create.mockRejectedValueOnce(error);
      const promise = runOpenAiStructuredOutput({
        ...base,
        client: { responses: { create } },
      }).catch((error: unknown) => error);
      await vi.runAllTimersAsync();
      expect(await promise).toMatchObject({
        reason: "provider_request_rejected",
        retryable: false,
        details: { provider_diagnostic: { http_status: 400, provider_error_code: "400001" } },
      });
      expect(create).toHaveBeenCalledTimes(6);
    },
  );

  it("shares network retries across the one format correction", async () => {
    vi.useFakeTimers();
    const create = vi
      .fn<OpenAiStructuredOutputClient["responses"]["create"]>()
      .mockRejectedValueOnce({ status: 503 })
      .mockRejectedValueOnce({ status: 503 })
      .mockResolvedValueOnce({ output_text: "broken", usage })
      .mockRejectedValueOnce({ status: 503 })
      .mockRejectedValueOnce({ status: 503 })
      .mockRejectedValueOnce({ status: 503 })
      .mockRejectedValue({ status: 503 });
    const promise = runOpenAiStructuredOutput({ ...base, client: { responses: { create } } }).catch(
      (error: unknown) => error,
    );
    await vi.runAllTimersAsync();
    expect(await promise).toMatchObject({ reason: "provider_network_error" });
    expect(create).toHaveBeenCalledTimes(7);
    expect(create.mock.calls[3]?.[0].instructions).not.toEqual(base.instructions);
  });

  it.each([
    { status: 400 },
    { status: 400, code: "400001" },
    { status: 401 },
    { status: 403 },
    { status: 404 },
    { status: 429, code: "insufficient_quota" },
    { status: 503, name: "AbortError" },
    new Error("unknown private exception"),
  ])("does not retry permanent/unknown failures: %j", async (error) => {
    const create = vi
      .fn<OpenAiStructuredOutputClient["responses"]["create"]>()
      .mockRejectedValue(error);
    await expect(
      runOpenAiStructuredOutput({ ...base, client: { responses: { create } } }),
    ).rejects.toBeDefined();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("does not exceed the deadline or shorten Retry-After", async () => {
    const create = vi
      .fn<OpenAiStructuredOutputClient["responses"]["create"]>()
      .mockRejectedValue({ status: 429, headers: new Headers({ "retry-after": "60" }) });
    await expect(
      runOpenAiStructuredOutput({ ...base, timeoutMs: 1_000, client: { responses: { create } } }),
    ).rejects.toMatchObject({ reason: "provider_rate_limited" });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("never accepts a refusal or an incomplete response containing valid-looking JSON", async () => {
    const create = vi
      .fn<OpenAiStructuredOutputClient["responses"]["create"]>()
      .mockResolvedValue({ output_text: '{"answer":"unsafe partial"}', status: "incomplete" });
    await expect(
      runOpenAiStructuredOutput({ ...base, maxAttempts: 1, client: { responses: { create } } }),
    ).rejects.toMatchObject({ invalidResponseKind: "incomplete_response" });
    create.mockResolvedValue({
      output: [{ type: "message", content: [{ type: "refusal", refusal: "private" }] }],
    });
    await expect(
      runOpenAiStructuredOutput({ ...base, client: { responses: { create } } }),
    ).rejects.toMatchObject({ reason: "provider_response_refused", retryable: false });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("caps an invalid retry count and never includes model text in diagnostic details", async () => {
    vi.useFakeTimers();
    const create = vi
      .fn<OpenAiStructuredOutputClient["responses"]["create"]>()
      .mockResolvedValue({ output_text: "private response" });
    const promise = runOpenAiStructuredOutput({
      ...base,
      maxAttempts: Infinity,
      client: { responses: { create } },
    }).catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect(JSON.stringify(await promise)).not.toContain("private response");
    expect(create).toHaveBeenCalledTimes(2);
  });
});
