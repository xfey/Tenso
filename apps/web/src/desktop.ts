import { UserActionError } from "./action-errors.js";
import type { AppUpdateState } from "@tutti/ui";
import type { TuttiApiFetch } from "@tutti/api-client";

type DesktopRequest =
  | { action: "notification_permission" | "request_notifications" }
  | { action: "notification_account"; account: string }
  | {
      action: "show_notification";
      id: string;
      account: string;
      title: string;
      body: string;
      path: string;
    }
  | { action: "set_language"; preference: "system" | "en" | "zh-Hans" }
  | { action: "console_entry" }
  | { action: "open_external"; url: string }
  | { action: "app_settings" }
  | { action: "set_open_at_login"; enabled: boolean }
  | { action: "check_updates" }
  | { action: "update_status" }
  | { action: "perform_update" }
  | { action: "dismiss_update" }
  | { action: "cancel_update" }
  | { action: "quit_app" }
  | { action: "reveal_folder"; key: string }
  | { action: "drag_window" }
  | { action: "console_request"; path: string; port: number; token?: string; body?: string };
type NativeDesktop = {
  version: 1;
  languagePreference?: "system" | "en" | "zh-Hans";
  capabilities?: readonly string[];
  request: (request: DesktopRequest) => Promise<unknown>;
};

export type DesktopSettings = {
  version: string;
  build: string;
  open_at_login: boolean;
  login_approval_required: boolean;
  can_check_updates: boolean;
};

export function supportsDesktopCapability(capability: string): boolean {
  return nativeDesktop()?.capabilities?.includes(capability) === true;
}

export function dragDesktopWindow(): void {
  if (supportsDesktopCapability("drag_window"))
    void nativeDesktop()!
      .request({ action: "drag_window" })
      .catch(() => {});
}

export async function readDesktopSettings(enabled?: boolean): Promise<DesktopSettings> {
  const result = await nativeDesktop()?.request(
    enabled === undefined ? { action: "app_settings" } : { action: "set_open_at_login", enabled },
  );
  if (
    !result ||
    typeof result !== "object" ||
    !("version" in result) ||
    typeof result.version !== "string" ||
    !("build" in result) ||
    typeof result.build !== "string" ||
    !("open_at_login" in result) ||
    typeof result.open_at_login !== "boolean" ||
    !("login_approval_required" in result) ||
    typeof result.login_approval_required !== "boolean" ||
    !("can_check_updates" in result) ||
    typeof result.can_check_updates !== "boolean"
  )
    throw new UserActionError("desktop_settings_unavailable");
  return result as DesktopSettings;
}

export async function revealDesktopFolder(key: string): Promise<void> {
  if (!supportsDesktopCapability("reveal_folder"))
    throw new UserActionError("desktop_action_unavailable");
  await nativeDesktop()!.request({ action: "reveal_folder", key });
}

export async function checkDesktopUpdates(): Promise<void> {
  await nativeDesktop()!.request({ action: "check_updates" });
}

export type DesktopUpdateStage = AppUpdateState["stage"];

export async function readDesktopUpdateState(): Promise<AppUpdateState> {
  if (!supportsDesktopCapability("app_updates")) return { stage: "none" };
  const result = await nativeDesktop()!.request({ action: "update_status" });
  if (
    !result ||
    typeof result !== "object" ||
    !("stage" in result) ||
    typeof result.stage !== "string" ||
    ![
      "none",
      "checking",
      "current",
      "available",
      "downloading",
      "extracting",
      "ready",
      "waiting",
      "installing",
      "error",
      "unsupported",
    ].includes(result.stage)
  )
    throw new UserActionError("desktop_settings_unavailable");
  return {
    stage: result.stage as DesktopUpdateStage,
    ...("visible" in result && typeof result.visible === "boolean"
      ? { visible: result.visible }
      : {}),
    ...("can_cancel" in result && typeof result.can_cancel === "boolean"
      ? { can_cancel: result.can_cancel }
      : {}),
    ...("version" in result && typeof result.version === "string"
      ? { version: result.version.slice(0, 80) }
      : {}),
    ...("progress" in result &&
    typeof result.progress === "number" &&
    Number.isFinite(result.progress)
      ? { progress: Math.max(0, Math.min(100, result.progress)) }
      : {}),
  };
}

export async function readDesktopUpdateStage(): Promise<DesktopUpdateStage> {
  return (await readDesktopUpdateState()).stage;
}

export async function dismissDesktopUpdate(cancel = false): Promise<void> {
  if (!supportsDesktopCapability("app_update_ui"))
    throw new UserActionError("desktop_action_unavailable");
  await nativeDesktop()!.request({ action: cancel ? "cancel_update" : "dismiss_update" });
}

export async function performDesktopUpdate(): Promise<void> {
  if (!supportsDesktopCapability("app_updates"))
    throw new UserActionError("desktop_action_unavailable");
  await nativeDesktop()!.request({ action: "perform_update" });
}

export async function quitDesktopApp(): Promise<void> {
  if (!supportsDesktopCapability("quit_app"))
    throw new UserActionError("desktop_action_unavailable");
  await nativeDesktop()!.request({ action: "quit_app" });
}

declare global {
  interface Window {
    tensoDesktop?: NativeDesktop;
  }
}

/** Detection is a presentation hint only; native frame/origin checks grant each capability. */
export function nativeDesktop(): NativeDesktop | null {
  return typeof window !== "undefined" &&
    window.tensoDesktop?.version === 1 &&
    typeof window.tensoDesktop.request === "function"
    ? window.tensoDesktop
    : null;
}

let pendingEntry: Promise<string> | null = null;
export function desktopConsoleEntry(): Promise<string> {
  // React remounts may cancel the consumer while the native pipe request is still running.
  // Share only that pending request; never retain an entry after it resolves.
  pendingEntry ??= requestConsoleEntry().finally(() => {
    pendingEntry = null;
  });
  return pendingEntry;
}

async function requestConsoleEntry(): Promise<string> {
  const result = await nativeDesktop()?.request({ action: "console_entry" });
  if (
    !result ||
    typeof result !== "object" ||
    !("access_url" in result) ||
    typeof result.access_url !== "string"
  )
    throw new UserActionError("console_bridge_unavailable");
  // The existing browser bridge separately validates the exact loopback entry and consumes it.
  return result.access_url;
}

export async function openDesktopBrowser(url: string): Promise<void> {
  if (!nativeDesktop()) return;
  await nativeDesktop()!.request({ action: "open_external", url });
}

/** Native resolves the private endpoint; this adapter can only address the fixed bridge. */
export const desktopConsoleFetch: TuttiApiFetch = async (input, init) => {
  const url = new URL(input);
  const prefix = "/local-console/bridge/v1";
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    !url.pathname.startsWith(prefix + "/") ||
    init?.method !== "POST"
  )
    throw new Error("Invalid Console operation.");
  init.signal?.throwIfAborted();
  const headers = new Headers(init.headers as HeadersInit | undefined);
  const authorization = headers.get("authorization");
  const request = nativeDesktop()!.request({
    action: "console_request",
    path: url.pathname.slice(prefix.length),
    port: Number(url.port),
    ...(authorization ? { token: authorization.replace(/^Bearer /u, "") } : {}),
    ...(init.body === undefined ? {} : { body: init.body }),
  });
  // Disposed connections ignore in-flight replies. Accepted Host operations keep their existing semantics.
  const result = await new Promise<unknown>((resolve, reject) => {
    const abort = () => reject(new DOMException("Console request aborted", "AbortError"));
    init.signal?.addEventListener("abort", abort, { once: true });
    void request
      .then(resolve, reject)
      .finally(() => init.signal?.removeEventListener("abort", abort));
  });
  init.signal?.throwIfAborted();
  if (
    !result ||
    typeof result !== "object" ||
    !("status" in result) ||
    typeof result.status !== "number" ||
    !("body" in result) ||
    typeof result.body !== "string"
  )
    throw new UserActionError("console_transport_unavailable");
  const body = result.body;
  return {
    ok: result.status >= 200 && result.status < 300,
    status: result.status,
    text: () => Promise.resolve(body),
  };
};
