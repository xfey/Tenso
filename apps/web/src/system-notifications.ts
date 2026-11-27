import { nativeDesktop, supportsDesktopCapability } from "./desktop.js";

export type NotificationPermissionState = NotificationPermission | "unsupported";
export async function notificationPermission(
  request = false,
): Promise<NotificationPermissionState> {
  if (nativeDesktop()) {
    if (!supportsDesktopCapability("notifications")) return "unsupported";
    const value = await nativeDesktop()!.request({
      action: request ? "request_notifications" : "notification_permission",
    });
    return value === "granted" || value === "denied" || value === "default" ? value : "unsupported";
  }
  if (!("Notification" in window) || !window.isSecureContext) return "unsupported";
  return request ? Notification.requestPermission() : Notification.permission;
}

const permissionAttemptKey = "tenso.notification-permission-requested";
let browserPermissionAttempted = false;
let nativePermissionAttempted = false;
function browserPermissionWasAttempted() {
  if (browserPermissionAttempted) return true;
  try {
    return localStorage.getItem(permissionAttemptKey) === "1";
  } catch {
    return false;
  }
}

/** Register only while an account is signed in with notifications enabled.
 * Browser permission must be requested synchronously inside a real user gesture.
 * A dismissal is final too: changing tabs, signing in again or toggling the
 * account preference must not bring back the permission prompt. */
export function requestNotificationPermissionOnInteraction(): () => void {
  let closed = false;
  const native = nativeDesktop() !== null;
  const cleanup = () => {
    closed = true;
    window.removeEventListener("click", request, true);
    window.removeEventListener("keydown", request, true);
  };
  const browserCanRequest = () =>
    !native &&
    window.top === window &&
    window.isSecureContext &&
    "Notification" in window &&
    typeof Notification.requestPermission === "function" &&
    Notification.permission === "default" &&
    !browserPermissionWasAttempted();
  function request(event: Event) {
    const target = event.target instanceof Element ? event.target : null;
    if (
      closed ||
      !event.isTrusted ||
      document.visibilityState !== "visible" ||
      target?.closest('[role="switch"]') ||
      (event instanceof KeyboardEvent &&
        (event.isComposing ||
          event.repeat ||
          !["Enter", " "].includes(event.key) ||
          !target?.closest('button, a[href], [role="button"], input[type="submit"]')))
    )
      return;
    cleanup();
    if (native) {
      if (nativePermissionAttempted) return;
      nativePermissionAttempted = true;
    } else {
      if (!browserCanRequest()) return;
      browserPermissionAttempted = true;
      try {
        localStorage.setItem(permissionAttemptKey, "1");
      } catch {
        // In-memory fallback; permission remains owned by the browser.
      }
    }
    // Do not await a read/fetch first: that loses Safari/Firefox user activation.
    // Permission errors never invalidate the page or change account/profile state.
    void notificationPermission(true).catch(() => {});
  }
  const listen = () => {
    if (closed) return;
    window.addEventListener("click", request, true);
    window.addEventListener("keydown", request, true);
  };
  if (native) {
    if (supportsDesktopCapability("notifications") && !nativePermissionAttempted)
      void notificationPermission()
        .then((permission) => {
          if (permission === "default") listen();
        })
        .catch(() => {});
  } else if (browserCanRequest()) listen();
  return cleanup;
}

const browserNotices = new Set<Notification>();
export async function showSystemNotification(
  input: { id: string; account: string; title: string; body: string; path: string },
  onClick: () => void,
  isCurrent: () => boolean = () => true,
) {
  if ((await notificationPermission()) !== "granted" || !isCurrent()) return;
  if (nativeDesktop()) {
    await nativeDesktop()!.request({ action: "show_notification", ...input });
    return;
  }
  const notification = new Notification(input.title, {
    body: input.body,
    tag: input.id,
    icon: "/favicon.svg",
  });
  if (browserNotices.size >= 100) {
    browserNotices.values().next().value?.close();
    browserNotices.delete(browserNotices.values().next().value!);
  }
  browserNotices.add(notification);
  notification.onclose = () => browserNotices.delete(notification);
  notification.onclick = () => {
    window.focus();
    onClick();
    notification.close();
  };
}
export async function setNotificationAccount(account: string | null) {
  for (const notification of browserNotices) notification.close();
  browserNotices.clear();
  if (supportsDesktopCapability("notifications"))
    await nativeDesktop()!.request({ action: "notification_account", account: account ?? "" });
}
