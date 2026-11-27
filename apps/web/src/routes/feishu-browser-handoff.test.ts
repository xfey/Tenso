import { createRelayProjectRef, relayProjectRouteSegment } from "@tutti/shared/ids";
import { describe, expect, it, vi } from "vitest";

import {
  clearFeishuBrowserHandoffFragment,
  clearFeishuArtifactBrowserIntent,
  createFeishuSystemBrowserUrl,
  openFeishuSystemBrowserWindow,
  readFeishuBrowserEntry,
  readFeishuArtifactBrowserIntent,
} from "./feishu-browser-handoff.js";

describe("Feishu system-browser handoff", () => {
  it("accepts only an unambiguous Artifact menu intent without authority parameters", () => {
    expect(readFeishuArtifactBrowserIntent("?project=ABC&view=artifacts&open=browser")).toBe(true);
    for (const search of [
      "?view=artifacts",
      "?view=work&open=browser",
      "?open=browser",
      "?view=artifacts&open=browser&open=browser",
      "?view=artifacts&view=work&open=browser",
      "?view=artifacts&open=browser&authorize=docx",
      "?view=artifacts&open=browser&access_request=invalid",
      "?view=artifacts&open=browser&lk_jump_to_browser=true",
      "?view=artifacts&open=https://example.com",
    ]) {
      expect(readFeishuArtifactBrowserIntent(search)).toBe(false);
    }
  });

  it("consumes only the menu intent so refresh cannot reopen the browser automatically", () => {
    const replaceState = vi.fn();
    clearFeishuArtifactBrowserIntent(
      {
        origin: "https://tenso.work",
        pathname: "/feishu",
        search: "?project=ABC&view=artifacts&open=browser",
        hash: "",
      },
      { state: { existing: true }, replaceState },
    );
    expect(replaceState).toHaveBeenCalledWith(
      { existing: true },
      "",
      "/feishu?project=ABC&view=artifacts",
    );
  });
  it("builds the official desktop browser URL with the one-time token only in the fragment", () => {
    const relayProjectRef = createRelayProjectRef();
    const handoffToken = "h".repeat(43);
    const result = createFeishuSystemBrowserUrl({
      origin: "https://tenso.work",
      relayProjectRef,
      handoffToken,
    });
    const url = new URL(result);

    expect(url.pathname).toBe("/feishu");
    expect(url.searchParams.get("project")).toBe(relayProjectRouteSegment(relayProjectRef));
    expect(url.searchParams.get("lk_jump_to_browser")).toBe("true");
    expect(url.searchParams.get("view")).toBe("artifacts");
    expect(url.search).not.toContain(handoffToken);
    expect(url.hash).toBe(`#tutti_feishu_handoff=${handoffToken}`);
  });

  it("opens the final browser-jump URL directly instead of navigating a blank popup", () => {
    const handoffToken = "h".repeat(43);
    const openedWindow = { opener: {} } as Window;
    const openWindow = vi.fn(() => openedWindow);
    const url = `https://tenso.work/feishu?project=ABC&lk_jump_to_browser=true#tutti_feishu_handoff=${handoffToken}`;

    expect(openFeishuSystemBrowserWindow(url, openWindow)).toBe(true);
    expect(openWindow).toHaveBeenCalledWith(url, "_blank");
    expect(openedWindow.opener).toBeNull();
  });

  it("reports a blocked direct browser jump so the page can expose an anchor fallback", () => {
    const handoffToken = "h".repeat(43);
    const openWindow = vi.fn(() => null);
    const url = `https://tenso.work/feishu?project=ABC&lk_jump_to_browser=true#tutti_feishu_handoff=${handoffToken}`;

    expect(openFeishuSystemBrowserWindow(url, openWindow)).toBe(false);
    expect(openWindow).toHaveBeenCalledWith(url, "_blank");
  });

  it("rejects a direct popup URL without the official browser-jump parameter", () => {
    const handoffToken = "h".repeat(43);
    expect(() =>
      openFeishuSystemBrowserWindow(
        `https://tenso.work/feishu?project=ABC#tutti_feishu_handoff=${handoffToken}`,
        vi.fn(),
      ),
    ).toThrow("missing the browser jump parameter");
  });

  it("accepts only the exact bounded fragment and identifies a browser continuation", () => {
    const handoffToken = "a".repeat(43);
    expect(
      readFeishuBrowserEntry({
        origin: "https://tenso.work",
        pathname: "/feishu",
        search: "?project=ABC&lk_jump_to_browser=true",
        hash: `#tutti_feishu_handoff=${handoffToken}`,
      }),
    ).toEqual({ systemBrowser: true, handoffToken, shouldClearFragment: true });
    expect(
      readFeishuBrowserEntry({
        origin: "https://tenso.work",
        pathname: "/feishu",
        search: "?project=ABC&lk_jump_to_browser=true",
        hash: `#tutti_feishu_handoff=${handoffToken}&extra=value`,
      }),
    ).toEqual({ systemBrowser: true, shouldClearFragment: true });
  });

  it("removes the fragment without changing the canonical Feishu project route", () => {
    const replaceState = vi.fn();
    clearFeishuBrowserHandoffFragment(
      {
        origin: "https://tenso.work",
        pathname: "/feishu",
        search: "?project=ABC&lk_jump_to_browser=true",
        hash: `#tutti_feishu_handoff=${"a".repeat(43)}`,
      },
      { state: { existing: true }, replaceState },
    );
    expect(replaceState).toHaveBeenCalledWith(
      { existing: true },
      "",
      "/feishu?project=ABC&lk_jump_to_browser=true",
    );
  });
});
