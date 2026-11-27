import { useSyncExternalStore } from "react";
import { resolveFailureLocale } from "@tutti/shared/utils";

export type UserLanguage = "system" | "en" | "zh-Hans";
type NativeLanguageBridge = {
  capabilities?: readonly string[];
  languagePreference?: unknown;
  request: (message: { action: "set_language"; preference: UserLanguage }) => Promise<unknown>;
};
function nativeLanguageBridge(): NativeLanguageBridge | undefined {
  if (typeof window === "undefined") return undefined;
  const bridge = (window as Window & { tensoDesktop?: NativeLanguageBridge }).tensoDesktop;
  return bridge?.capabilities?.includes("language_preference") ? bridge : undefined;
}
function nativePreference(): UserLanguage {
  const value = nativeLanguageBridge()?.languagePreference;
  return value === "en" || value === "zh-Hans" ? value : "system";
}
const key = "tenso.user-language";
const event = "tenso-language-change";
let memory: UserLanguage | undefined;
let memoryOnly = false;

export function readUserLanguage(): UserLanguage {
  if (typeof window === "undefined") return "system";
  if (memoryOnly) return memory ?? "system";
  try {
    const value = window.localStorage.getItem(key);
    return value === "en" || value === "zh-Hans" || value === "system" ? value : nativePreference();
  } catch {
    return memory ?? nativePreference();
  }
}

export function setUserLanguage(value: UserLanguage) {
  memory = value;
  try {
    window.localStorage.setItem(key, value);
    memoryOnly = false;
  } catch {
    memoryOnly = true;
  }
  window.dispatchEvent(new Event(event));
  // Best effort native preference only; never opens a project or submits work.
  void nativeLanguageBridge()
    ?.request({ action: "set_language", preference: value })
    .catch(() => undefined);
}

function subscribe(listener: () => void) {
  window.addEventListener(event, listener);
  window.addEventListener("storage", listener);
  window.addEventListener("languagechange", listener);
  return () => {
    window.removeEventListener(event, listener);
    window.removeEventListener("storage", listener);
    window.removeEventListener("languagechange", listener);
  };
}

export function useUserLanguage() {
  const preference = useSyncExternalStore(subscribe, readUserLanguage, () => "system" as const);
  const locale = useSyncExternalStore(
    subscribe,
    () => resolveFailureLocale(readUserLanguage(), navigator.languages),
    () => "en" as const,
  );
  return { preference, locale, setLanguage: setUserLanguage };
}
