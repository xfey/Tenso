import { describe, expect, it } from "vitest";
import { parseStructuredJson, StructuredJsonError } from "./structured-json.js";
import { collectAgentText, notificationMatchesTurn } from "./app-server/runtime-helpers.js";

describe("model result framing", () => {
  it.each([
    '{"answer":"完整回答，包含 {括号}、\\"引号\\" 和换行\\n第二行"}',
    '```json\n{"answer":"ok"}\n```',
    'Final result:\n```json\n{"answer":"ok"}\n```',
  ])("accepts a complete unambiguous answer: %s", (text) => {
    expect(parseStructuredJson(text)).toHaveProperty("answer");
  });
  it.each([
    'Example: {"answer":"old"}\nFinal: {"answer":"new"}',
    '{"answer":"example"}\n{"answer":"unfinished',
    '{"answer": "unfinished',
    '{"outer": {"answer":"nested"}',
    "not json",
    '{"answer":"bad",}',
    '[{"answer":"nested"}',
  ])("rejects ambiguity/truncation rather than recovering a nested example: %s", (text) => {
    expect(() => parseStructuredJson(text)).toThrow(StructuredJsonError);
  });
  it("keeps a valid wrong envelope intact for schema validation", () => {
    expect(parseStructuredJson('[{"answer":"nested"}]')).toEqual([{ answer: "nested" }]);
    expect(parseStructuredJson('"a string"')).toBe("a string");
  });
});

describe("current turn answer selection", () => {
  const scope = { threadId: "thread", turnId: "turn" };
  const item = (id: string, text: string, phase: string | null = null, turnId = "turn") => ({
    method: "item/completed",
    params: { threadId: "thread", turnId, item: { id, type: "agentMessage", text, phase } },
  });
  it("uses final answer, replaces deltas, ignores foreign turns and later commentary", () => {
    expect(
      collectAgentText(
        [
          item("progress", '{"answer":"example"}', "commentary"),
          {
            method: "item/agentMessage/delta",
            params: { ...scope, itemId: "final", delta: '{"answer":' },
          },
          item("final", '{"answer":"correct"}', "final_answer"),
          item("late", '{"answer":"wrong"}', "commentary"),
          item("old", '{"answer":"old turn"}', "final_answer", "old-turn"),
        ],
        scope,
      ),
    ).toBe('{"answer":"correct"}');
  });
  it("does not combine different streamed messages or mistake commentary for a result", () => {
    expect(collectAgentText([item("x", '{"answer":"not final"}', "commentary")], scope)).toBe("");
    expect(
      collectAgentText(
        [
          {
            method: "item/agentMessage/delta",
            params: { ...scope, itemId: "progress", delta: "Progress" },
          },
          {
            method: "item/agentMessage/delta",
            params: { ...scope, itemId: "final", delta: '{"answer":' },
          },
          {
            method: "item/agentMessage/delta",
            params: { ...scope, itemId: "final", delta: '"ok"}' },
          },
        ],
        scope,
      ),
    ).toBe('{"answer":"ok"}');
  });
  it("keeps legacy unknown phases and rejects unrelated completion identities", () => {
    expect(collectAgentText([item("one", "first"), item("two", "last")], scope)).toBe("last");
    expect(
      notificationMatchesTurn(
        { method: "turn/completed", params: { threadId: "thread", turn: { id: "old" } } },
        scope,
      ),
    ).toBe(false);
    expect(
      notificationMatchesTurn(
        { method: "turn/completed", params: { threadId: "foreign", turn: { id: "turn" } } },
        scope,
      ),
    ).toBe(false);
  });
});
