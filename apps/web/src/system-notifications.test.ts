// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let stop: (() => void) | undefined;
beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  vi.stubGlobal("isSecureContext", true);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
});
afterEach(() => {
  stop?.();
  stop = undefined;
  Reflect.deleteProperty(window, "tensoDesktop");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function browser(permission: NotificationPermission = "default") {
  const requestPermission = vi.fn().mockResolvedValue("default");
  vi.stubGlobal("Notification", { permission, requestPermission });
  return requestPermission;
}
function gesture(event: Event = new MouseEvent("click"), target: EventTarget = window) {
  Object.defineProperty(event, "isTrusted", { value: true });
  target.dispatchEvent(event);
}

it("requests synchronously on the first real interaction, not on mount or synthetic clicks", async () => {
  const request = browser();
  const { requestNotificationPermissionOnInteraction } = await import("./system-notifications.js");
  stop = requestNotificationPermissionOnInteraction();
  window.dispatchEvent(new MouseEvent("click"));
  expect(request).not.toHaveBeenCalled();
  gesture();
  expect(request).toHaveBeenCalledTimes(1);
  gesture();
  expect(request).toHaveBeenCalledTimes(1);
});

it.each(["granted", "denied"] as const)(
  "does not prompt when browser permission is %s",
  async (permission) => {
    const request = browser(permission);
    const { requestNotificationPermissionOnInteraction } =
      await import("./system-notifications.js");
    stop = requestNotificationPermissionOnInteraction();
    gesture();
    expect(request).not.toHaveBeenCalled();
  },
);

it("remembers dismissal across a reload or account change without any server request", async () => {
  const request = browser();
  const fetch = vi.spyOn(globalThis, "fetch");
  let api = await import("./system-notifications.js");
  stop = api.requestNotificationPermissionOnInteraction();
  gesture();
  await Promise.resolve();
  stop();
  vi.resetModules();
  api = await import("./system-notifications.js");
  stop = api.requestNotificationPermissionOnInteraction();
  gesture();
  expect(request).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
});

it("ignores background clicks, typing and IME confirmation, but accepts keyboard activation", async () => {
  const request = browser();
  const { requestNotificationPermissionOnInteraction } = await import("./system-notifications.js");
  stop = requestNotificationPermissionOnInteraction();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  gesture();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  gesture(new KeyboardEvent("keydown", { key: "a" }));
  gesture(new KeyboardEvent("keydown", { key: "Enter", isComposing: true }));
  expect(request).not.toHaveBeenCalled();
  gesture(new KeyboardEvent("keydown", { key: " " }));
  expect(request).not.toHaveBeenCalled();
  const button = document.createElement("button");
  document.body.append(button);
  try {
    gesture(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }), button);
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    button.remove();
  }
});

it("cancels a pending prompt on sign-out or when notifications are turned off", async () => {
  const request = browser();
  const { requestNotificationPermissionOnInteraction } = await import("./system-notifications.js");
  stop = requestNotificationPermissionOnInteraction();
  stop();
  gesture();
  expect(request).not.toHaveBeenCalled();
  expect(localStorage.getItem("tenso.notification-permission-requested")).toBeNull();
});

it("does not retry or throw when the browser rejects the permission request", async () => {
  const request = browser().mockRejectedValue(new Error("permission prompt unavailable"));
  const { requestNotificationPermissionOnInteraction } = await import("./system-notifications.js");
  stop = requestNotificationPermissionOnInteraction();
  gesture();
  await Promise.resolve();
  stop = requestNotificationPermissionOnInteraction();
  gesture();
  expect(request).toHaveBeenCalledTimes(1);
});

it("keeps a memory fallback if storage is blocked", async () => {
  const request = browser();
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  const { requestNotificationPermissionOnInteraction } = await import("./system-notifications.js");
  stop = requestNotificationPermissionOnInteraction();
  gesture();
  stop = requestNotificationPermissionOnInteraction();
  gesture();
  expect(request).toHaveBeenCalledTimes(1);
});

it("uses native authorization once, without attempting browser permission", async () => {
  const request = browser();
  const listeners = vi.spyOn(window, "addEventListener");
  const nativeRequest = vi
    .fn<(input: { action: string }) => Promise<unknown>>()
    .mockResolvedValue("default");
  Object.defineProperty(window, "tensoDesktop", {
    configurable: true,
    value: { version: 1, capabilities: ["notifications"], request: nativeRequest },
  });
  const { requestNotificationPermissionOnInteraction } = await import("./system-notifications.js");
  stop = requestNotificationPermissionOnInteraction();
  await vi.waitFor(() =>
    expect(listeners).toHaveBeenCalledWith("click", expect.any(Function), true),
  );
  gesture();
  expect(nativeRequest).toHaveBeenCalledWith({ action: "request_notifications" });
  stop = requestNotificationPermissionOnInteraction();
  gesture();
  expect(
    nativeRequest.mock.calls.filter(([input]) => input.action === "request_notifications"),
  ).toHaveLength(1);
  expect(request).not.toHaveBeenCalled();
});

it("does not misidentify an older native bridge as a browser", async () => {
  const request = browser();
  Object.defineProperty(window, "tensoDesktop", {
    configurable: true,
    value: { version: 1, capabilities: [], request: vi.fn() },
  });
  const { requestNotificationPermissionOnInteraction } = await import("./system-notifications.js");
  stop = requestNotificationPermissionOnInteraction();
  gesture();
  expect(request).not.toHaveBeenCalled();
});
