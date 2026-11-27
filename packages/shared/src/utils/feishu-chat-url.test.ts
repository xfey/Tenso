import { describe, expect, it } from "vitest";
import { Value } from "@sinclair/typebox/value";
import { FeishuSetupProjectionSchema } from "../schemas/internal/platform-integration.js";
import { buildFeishuGroupChatUrl, normalizeFeishuGroupChatUrl } from "./feishu-chat-url.js";

const group = "oc_41e7bdf4877cfc316136f4ccf6c32613";
const correctUrl = `https://applink.feishu.cn/client/chat/open?openChatId=${group}`;

describe("Feishu group chat AppLink", () => {
  it("uses the documented openChatId parameter for Open API chat IDs", () => {
    expect(buildFeishuGroupChatUrl(group)).toBe(correctUrl);
    expect(
      Value.Check(FeishuSetupProjectionSchema, { state: "connected", group_url: correctUrl }),
    ).toBe(true);
  });

  it("repairs older Host projections before navigation, preserving the same group", () => {
    const legacyUrl = `https://applink.feishu.cn/client/chat/open?chatId=${group}`;
    expect(
      Value.Check(FeishuSetupProjectionSchema, { state: "connected", group_url: legacyUrl }),
    ).toBe(true);
    expect(normalizeFeishuGroupChatUrl(legacyUrl)).toBe(correctUrl);
    expect(normalizeFeishuGroupChatUrl(correctUrl)).toBe(correctUrl);
  });

  it("does not turn malformed IDs or arbitrary navigation targets into group links", () => {
    for (const ref of [
      "",
      "123456",
      "oc_",
      "oc_" + "x".repeat(129),
      "oc_fixture&openId=other",
      "https://untrusted.example",
    ]) {
      expect(buildFeishuGroupChatUrl(ref)).toBeUndefined();
    }
    for (const url of [
      undefined,
      "",
      "https://untrusted.example/?openChatId=" + group,
      correctUrl + "&openId=other",
      correctUrl + "#other",
      correctUrl.replace("https:", "http:"),
    ]) {
      expect(normalizeFeishuGroupChatUrl(url)).toBeUndefined();
    }
  });
});
