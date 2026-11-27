import type { MessageProjection, WorklistProjection } from "@tutti/shared/schemas/api";
import { describe, expect, it } from "vitest";

import {
  compactScratchpadSourceMessages,
  compactScratchpadWorklist,
  truncateTextMiddle,
} from "./scratchpad-source-messages.js";

function humanMessage(index: number, body: string, displayName = "Ada"): MessageProjection {
  return {
    id: `msg_${String(index).padStart(26, "0")}`,
    scope: { kind: "main_chat" },
    author: { kind: "human", display_name: displayName },
    message_kind: "user_text",
    body,
    created_at: `2026-05-18T00:00:${String(index).padStart(2, "0")}.000Z`,
  };
}

describe("Scratchpad source context compaction", () => {
  it("identifies legacy and current assistant messages as Tenso without rewriting source text", () => {
    const human = humanMessage(1, '项目名叫 Tutti；保留引用「tutti 已访问该站」。', "Tutti");
    const legacy: MessageProjection = {
      ...humanMessage(2, "tutti 已实地访问该站并整理了风格要点。"),
      author: { kind: "agent", ref: "tutti", display_name: "Tutti" },
      message_kind: "agent_text",
    };
    const current: MessageProjection = {
      ...legacy,
      id: humanMessage(3, "").id,
      author: { kind: "agent", ref: "tutti", display_name: "Tenso" },
      body: "已记录后续调整。",
    };
    const original = structuredClone([human, legacy, current]);
    expect(compactScratchpadSourceMessages([human, legacy, current])).toEqual([
      { role: "human", author_display_name: "Tutti", text: human.body },
      {
        role: "assistant",
        author_display_name: "Tenso",
        text: `${legacy.body}\n\n--- next message ---\n\n${current.body}`,
      },
    ]);
    expect([human, legacy, current]).toEqual(original);
  });

  it("keeps the middle of a 100,000-character source exactly", () => {
    const body = "甲".repeat(49_990) + "必须保留中间的验收要求" + "乙".repeat(49_990);
    expect(compactScratchpadSourceMessages([humanMessage(1, body)])[0]?.text).toBe(body);
  });
  it("truncates the middle of each long message while preserving its correction tail", () => {
    const compacted = truncateTextMiddle(
      `Initial goal: build A. ${"x".repeat(4_000)} Final correction: build B instead.`,
      240,
    );

    expect(compacted).toContain("Initial goal: build A.");
    expect(compacted).toContain("...[middle omitted by Tenso]...");
    expect(compacted).toContain("Final correction: build B instead.");
    expect(compacted.length).toBeLessThanOrEqual(240);
  });

  it("keeps every consecutive source message behind an explicit boundary", () => {
    const compacted = compactScratchpadSourceMessages([
      humanMessage(1, "First intent."),
      humanMessage(2, "Second detail."),
      humanMessage(3, "Final correction."),
    ]);

    expect(compacted).toEqual([
      {
        role: "human",
        author_display_name: "Ada",
        text: ["First intent.", "Second detail.", "Final correction."].join(
          "\n\n--- next message ---\n\n",
        ),
      },
    ]);
  });

  it("retains every source beyond the former envelope budget", () => {
    const messages = Array.from({ length: 70 }, (_, index) =>
      humanMessage(index, `Message ${index}`),
    );

    const text = compactScratchpadSourceMessages(messages).map((message) => message.text).join("");
    for (const message of messages) expect(text).toContain(message.body);
  });

  it("projects only concise Worklist background fields", () => {
    const worklist = {
      modules: [
        {
          module: {
            id: "mod_internal",
            name: "Frontend",
            summary: "Internal module summary",
            order: 10,
            archived: false,
          },
          tasks: [
            {
              id: "task_internal",
              title: "Build page",
              summary: "Create the agreed page.",
              status: "done",
              order: 10,
              created_from_workflow_ref: "wf_internal",
            },
          ],
        },
        {
          module: {
            id: "mod_archived",
            name: "Archived",
            order: 20,
            archived: true,
          },
          tasks: [],
        },
      ],
    } as WorklistProjection;

    expect(compactScratchpadWorklist(worklist)).toEqual({
      modules: [
        {
          name: "Frontend",
          tasks: [
            {
              title: "Build page",
              summary: "Create the agreed page.",
              status: "done",
            },
          ],
        },
      ],
    });
  });
});
