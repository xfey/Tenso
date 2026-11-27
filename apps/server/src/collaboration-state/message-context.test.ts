import { createMessageId } from "@tutti/shared/ids";
import type { MessageProjection } from "@tutti/shared/schemas/api";
import { describe, expect, it } from "vitest";

import { messageAuthorNameForModel, messageTextForModel } from "./message-context.js";

function source(): MessageProjection {
  return {
    id: createMessageId(),
    scope: { kind: "main_chat" },
    author: { kind: "human", display_name: "Tutti" },
    message_kind: "user_text",
    body: "项目叫 Tutti，文件是 tutti.artifact.json。",
    created_at: "2026-10-15T00:00:00.000Z",
  };
}

describe("model-facing message identity", () => {
  it("preserves a human named Tutti and labels legacy or unnamed assistants Tenso", () => {
    const human = source();
    expect(messageAuthorNameForModel(human)).toBe("Tutti");
    for (const displayName of ["Tutti", "tutti", "Tenso", undefined]) {
      const agent: MessageProjection = {
        ...human,
        message_kind: "agent_text",
        author: {
          kind: "agent",
          ref: "tutti",
          ...(displayName === undefined ? {} : { display_name: displayName }),
        },
      };
      expect(messageAuthorNameForModel(agent)).toBe("Tenso");
      expect(messageTextForModel(agent)).toBe(human.body);
      expect(agent.author.display_name).toBe(displayName);
    }
  });

  it("projects legacy quoted roles without altering the quotation or stored reply", () => {
    const message = source();
    message.refs = {
      reply_context: {
        status: "resolved",
        message_id: createMessageId(),
        role: "tutti",
        text: "tutti 已实地访问该站。",
        truncated: false,
        external_reference_sources: [],
      },
    };
    const before = structuredClone(message);
    const context = messageTextForModel(message);
    expect(context).toContain('"role":"assistant"');
    expect(context).toContain('"text":"tutti 已实地访问该站。"');
    expect(context).toContain(message.body);
    expect(message).toEqual(before);
  });
});
