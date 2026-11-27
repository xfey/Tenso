import { describe, expect, it } from "vitest";
import { resolveFeishuApiBaseUrl } from "./feishu-api.js";

describe("dedicated Feishu API origin", () => {
  const relayBaseUrl = "https://tenso.work";
  it("uses the exact configured alias only while visiting that origin", () => {
    expect(
      resolveFeishuApiBaseUrl({
        relayBaseUrl,
        pageOrigin: "https://tutti.now",
        feishuWebUrl: "https://tutti.now/",
      }),
    ).toBe("https://tutti.now");
    for (const pageOrigin of [
      "https://tenso.work",
      "https://other.example",
      "https://sub.tutti.now",
      "http://tutti.now",
      "https://tutti.now:444",
    ]) {
      expect(
        resolveFeishuApiBaseUrl({ relayBaseUrl, pageOrigin, feishuWebUrl: "https://tutti.now" }),
      ).toBe(relayBaseUrl);
    }
    expect(
      resolveFeishuApiBaseUrl({
        relayBaseUrl,
        pageOrigin: "http://127.0.0.1:4382",
        feishuWebUrl: "http://127.0.0.1:4382",
      }),
    ).toBe("http://127.0.0.1:4382");
  });
  it("keeps configured Relay routing for absent, invalid or URL-bearing aliases", () => {
    for (const feishuWebUrl of [
      undefined,
      "",
      "invalid",
      "https://user@tutti.now",
      "https://tutti.now/feishu",
      "https://tutti.now?x=1",
      "https://tutti.now#x",
      "http://tutti.now",
    ]) {
      expect(
        resolveFeishuApiBaseUrl({ relayBaseUrl, pageOrigin: "https://tutti.now", feishuWebUrl }),
      ).toBe(relayBaseUrl);
    }
    expect(resolveFeishuApiBaseUrl({ relayBaseUrl, feishuWebUrl: "https://tutti.now" })).toBe(
      relayBaseUrl,
    );
  });
});
