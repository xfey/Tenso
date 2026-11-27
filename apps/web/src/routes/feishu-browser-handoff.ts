import { feishuProjectPath } from "@tutti/api-client";
import type { RelayProjectRef } from "@tutti/shared/ids";

const HANDOFF_FRAGMENT_KEY = "tutti_feishu_handoff";
const HANDOFF_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

export type FeishuBrowserEntry = {
  systemBrowser: boolean;
  handoffToken?: string;
  shouldClearFragment: boolean;
};

type BrowserLocation = Pick<Location, "hash" | "origin" | "pathname" | "search">;
type BrowserHistory = Pick<History, "replaceState" | "state">;
type BrowserWindowOpen = (url: string, target: string) => Window | null;

/** A stable menu intent, never a session or a pre-issued preview capability. */
export function readFeishuArtifactBrowserIntent(search: string): boolean {
  const params = new URLSearchParams(search);
  const views = params.getAll("view");
  const actions = params.getAll("open");
  return (
    views.length === 1 &&
    views[0] === "artifacts" &&
    actions.length === 1 &&
    actions[0] === "browser" &&
    !params.has("authorize") &&
    !params.has("access_request") &&
    !params.has("lk_jump_to_browser")
  );
}

export function clearFeishuArtifactBrowserIntent(
  location: BrowserLocation,
  history: BrowserHistory,
): void {
  const url = new URL(`${location.pathname}${location.search}${location.hash}`, location.origin);
  url.searchParams.delete("open");
  history.replaceState(history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

export function readFeishuBrowserEntry(location: BrowserLocation): FeishuBrowserEntry {
  const prefix = `#${HANDOFF_FRAGMENT_KEY}=`;
  const fragmentValue = location.hash.startsWith(prefix)
    ? location.hash.slice(prefix.length)
    : undefined;
  const handoffToken =
    fragmentValue !== undefined && HANDOFF_TOKEN_PATTERN.test(fragmentValue)
      ? fragmentValue
      : undefined;
  return {
    systemBrowser:
      new URLSearchParams(location.search).get("lk_jump_to_browser") === "true" ||
      handoffToken !== undefined,
    ...(handoffToken === undefined ? {} : { handoffToken }),
    shouldClearFragment: fragmentValue !== undefined,
  };
}

export function clearFeishuBrowserHandoffFragment(
  location: BrowserLocation,
  history: BrowserHistory,
): void {
  history.replaceState(history.state, "", `${location.pathname}${location.search}`);
}

export function createFeishuSystemBrowserUrl(input: {
  origin: string;
  relayProjectRef: RelayProjectRef;
  handoffToken: string;
  resultId?: string;
  file?: string;
}): string {
  if (!HANDOFF_TOKEN_PATTERN.test(input.handoffToken)) {
    throw new TypeError("Feishu browser handoff token is invalid");
  }
  const url = new URL(feishuProjectPath(input.relayProjectRef), input.origin);
  url.searchParams.set("lk_jump_to_browser", "true");
  url.searchParams.set("view", "artifacts");
  if (input.resultId !== undefined) {
    url.searchParams.set("result", input.resultId);
    url.searchParams.set("mode", "result");
    if (input.file !== undefined) url.searchParams.set("file", input.file);
  }
  url.hash = `${HANDOFF_FRAGMENT_KEY}=${input.handoffToken}`;
  return url.toString();
}

export function openFeishuSystemBrowserWindow(
  url: string,
  openWindow: BrowserWindowOpen = (targetUrl, target) => window.open(targetUrl, target),
): boolean {
  const target = new URL(url);
  if (target.searchParams.get("lk_jump_to_browser") !== "true") {
    throw new TypeError("Feishu system-browser URL is missing the browser jump parameter");
  }

  const opened = openWindow(url, "_blank");
  if (opened === null) {
    return false;
  }
  opened.opener = null;
  return true;
}
