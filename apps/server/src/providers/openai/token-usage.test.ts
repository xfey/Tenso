import { describe, expect, it } from "vitest";
import { extractCodexInvocationTokenUsage } from "./token-usage.js";
const usage = (input: number, output: number, cached = 0) => ({
  inputTokens: input,
  outputTokens: output,
  cachedInputTokens: cached,
  reasoningOutputTokens: 0,
  totalTokens: input + output,
});
const event = (
  turnId: string,
  total: ReturnType<typeof usage>,
  last: ReturnType<typeof usage>,
  threadId = "thread",
) => ({
  method: "thread/tokenUsage/updated",
  params: { threadId, turnId, tokenUsage: { total, last } },
});
describe("invocation usage on persistent Codex threads", () => {
  it("excludes the execution already counted before Finalize", () => {
    expect(
      extractCodexInvocationTokenUsage(
        [
          event("execute", usage(156826, 5593), usage(156826, 5593)),
          event("finalize", usage(180383, 5769), usage(23557, 176)),
        ],
        "thread",
        ["finalize"],
      )?.total_tokens,
    ).toBe(23733);
  });
  it("includes all tool rounds and format repair, deduplicating repeated totals", () => {
    const a = event("a", usage(1100, 110, 800), usage(100, 10, 50));
    const b = event("a", usage(1300, 130, 900), usage(200, 20, 100));
    const c = event("b", usage(1350, 140, 920), usage(50, 10, 20));
    expect(extractCodexInvocationTokenUsage([a, a, b, b, c], "thread", ["a", "b"])).toEqual({
      input_tokens: 350,
      output_tokens: 40,
      cached_input_tokens: 170,
      reasoning_output_tokens: 0,
      total_tokens: 390,
    });
  });
  it("ignores another thread and a prior turn restored during resume", () => {
    expect(
      extractCodexInvocationTokenUsage(
        [
          event("old", usage(1000, 100), usage(1000, 100)),
          event("new", usage(1500, 150), usage(500, 50), "another"),
          event("new", usage(1010, 102), usage(10, 2)),
        ],
        "thread",
        ["new"],
      )?.total_tokens,
    ).toBe(12);
  });
  it("does not turn missing or reset counters into a billable zero", () => {
    expect(extractCodexInvocationTokenUsage([], "thread", ["new"])).toBeUndefined();
    expect(
      extractCodexInvocationTokenUsage(
        [event("a", usage(1100, 110), usage(100, 10)), event("a", usage(20, 2), usage(20, 2))],
        "thread",
        ["a"],
      ),
    ).toBeUndefined();
    expect(
      extractCodexInvocationTokenUsage([event("a", usage(100, 10), usage(100, 10))], "thread", [
        "a",
        "missing",
      ]),
    ).toBeUndefined();
  });
  it("rejects incomplete counters, impossible subsets and unsafe integers", () => {
    for (const v of [
      { totalTokens: 42 },
      usage(10, 1, 20),
      usage(Number.MAX_SAFE_INTEGER + 1, 0),
    ]) {
      expect(
        extractCodexInvocationTokenUsage(
          [
            {
              method: "thread/tokenUsage/updated",
              params: { threadId: "thread", turnId: "a", tokenUsage: { total: v, last: v } },
            },
          ],
          "thread",
          ["a"],
        ),
      ).toBeUndefined();
    }
  });
});
