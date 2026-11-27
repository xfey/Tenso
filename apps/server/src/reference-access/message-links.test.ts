import { describe, expect, it } from "vitest";
import { createMessageId } from "@tutti/shared/ids";
import type { MessageProjection } from "@tutti/shared/schemas/api";
import { messageTextForModel } from "../collaboration-state/message-context.js";
import { referenceMessageLinks } from "./message-links.js";

const link = "https://my.feishu.cn/docx/AbCdEfGhIjKlMnOpQrStUvWxYz1";
function message(body: string): MessageProjection {
  return {
    id: createMessageId(),
    scope: { kind: "main_chat" },
    author: { kind: "human" },
    message_kind: "user_text",
    body,
    created_at: new Date().toISOString(),
  };
}
describe("authored material handles", () => {
  it("accepts bounded official links, removes punctuation and deduplicates", () => {
    const value = message(
      `请读取 [文档](${link})。 ${link} https://feishu.cn/wiki/Node， https://feishu.cn/file/FileToken`,
    );
    expect(referenceMessageLinks(value)).toEqual([
      link,
      "https://feishu.cn/wiki/Node",
      "https://feishu.cn/file/FileToken",
    ]);
    expect(messageTextForModel(value)).toContain(
      JSON.stringify({ message_id: value.id, link_index: 0 }),
    );
    expect(
      referenceMessageLinks(
        message(Array.from({ length: 30 }, (_, i) => `https://feishu.cn/wiki/Node${i}`).join(" ")),
      ),
    ).toHaveLength(16);
  });
  it("does not admit arbitrary hosts, guessed IDs or assistant-authored links", () => {
    expect(
      referenceMessageLinks(
        message(
          "https://feishu.cn.evil.test/wiki/Node https://feishu.cn@evil.test/wiki/Node http://feishu.cn/wiki/Node AbCdEfGhIjKlMnOpQrStUvWxYz1",
        ),
      ),
    ).toEqual([]);
    const value = { ...message(link), author: { kind: "agent" as const } };
    expect(referenceMessageLinks(value)).toEqual([]);
    expect(referenceMessageLinks({ ...value, refs: { development_operator: true } })).toEqual([
      link,
    ]);
    expect(messageTextForModel(message("No links here"))).toBe("No links here");
  });
});
