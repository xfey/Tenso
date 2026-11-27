import { afterEach, expect, it, vi } from "vitest";
import type { OpenAiCredentialLease } from "./execution-access.js";
import {
  createOpenAiStructuredOutputClient,
  runOpenAiStructuredOutput,
} from "./sdk-procedure-runner.js";

afterEach(() => vi.unstubAllGlobals());

it("uses a fresh bounded credential for each SDK attempt without SDK retries", async () => {
  const events: string[] = [];
  const durations: number[] = [];
  const fetchMock = vi.fn<typeof fetch>((_url, init) => {
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer sk-test-${events.length}`);
    const body: unknown = JSON.parse(init!.body as string);
    expect(body).not.toHaveProperty("max_output_tokens");
    expect(body).toMatchObject({ reasoning: { effort: "low" } });
    return Promise.resolve(
      Response.json({
        id: "resp_fixture",
        object: "response",
        status: "completed",
        output:
          events.length === 1
            ? []
            : [
                {
                  type: "message",
                  role: "assistant",
                  content: [{ type: "output_text", text: '{"ok":true}', annotations: [] }],
                },
              ],
      }),
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  const credentialLease: OpenAiCredentialLease = async (duration, invoke) => {
    expect(duration).toBeGreaterThan(0);
    expect(duration).toBeLessThanOrEqual(12_000);
    durations.push(duration);
    events.push("issue");
    try {
      return await invoke(`sk-test-${events.length}`);
    } finally {
      events.push("revoke");
    }
  };
  const client = createOpenAiStructuredOutputClient({
    credentialLease,
    apiBaseUrl: "https://managed.example.test/v1",
  });
  expect(events).toEqual([]);
  const result = await runOpenAiStructuredOutput({
    client,
    model: "tutti-light-v1",
    input: "test",
    instructions: "test",
    schema: {},
    schemaName: "test",
    timeoutMs: 12_000,
  });
  expect(result.output).toEqual({ ok: true });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(events).toEqual(["issue", "revoke", "issue", "revoke"]);
  expect(durations[1]).toBeLessThan(durations[0]!);
});

it("does not issue credentials when the configured SDK deadline is unbounded", async () => {
  const called = vi.fn();
  const lease: OpenAiCredentialLease = () => {
    called();
    return Promise.reject(new Error("must not issue"));
  };
  await expect(
    runOpenAiStructuredOutput({
      client: createOpenAiStructuredOutputClient({ credentialLease: lease }),
      model: "tutti-light-v1",
      input: "test",
      instructions: "test",
      schema: {},
      schemaName: "test",
      timeoutMs: Infinity,
    }),
  ).rejects.toThrow();
  expect(called).not.toHaveBeenCalled();
});
