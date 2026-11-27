import { englishText, type UiTranslator } from "@tutti/shared/i18n";
export const UI_LOCALE = "en-US";

export function formatDate(value: string | undefined, t: UiTranslator = englishText): string {
  if (value === undefined) {
    return t("Never");
  }

  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return value;
  }

  return date.toLocaleString(t.locale === "en" ? "en-US" : "zh-CN", {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatCalendarDate(
  value: string | undefined,
  t: UiTranslator = englishText,
): string {
  if (value === undefined) {
    return t("Unknown");
  }

  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return t("Unknown");
  }

  return date.toLocaleDateString(t.locale === "en" ? "en-US" : "zh-CN", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function formatScratchpadUpdatedAt(
  value: string,
  now = new Date(),
  t: UiTranslator = englishText,
): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return value;
  }

  const sameLocalDate =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (sameLocalDate) {
    const elapsedMinutes = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 60_000));
    if (elapsedMinutes < 1) {
      return t("now");
    }
    if (elapsedMinutes < 60) {
      return t("{0}m", { "0": elapsedMinutes });
    }
    return t("{0}h", { "0": Math.floor(elapsedMinutes / 60) });
  }

  return date.toLocaleString(t.locale === "en" ? "en-US" : "zh-CN", {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function padTwo(value: number): string {
  return value.toString().padStart(2, "0");
}

export function formatTimelineDateTime(
  value: string | undefined,
  t: UiTranslator = englishText,
): string {
  if (value === undefined) {
    return t("Never");
  }

  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return value;
  }

  return `${date.getFullYear()}-${padTwo(date.getMonth() + 1)}-${padTwo(date.getDate())} ${padTwo(
    date.getHours(),
  )}:${padTwo(date.getMinutes())}`;
}

export function shortTime(value: string, t: UiTranslator = englishText): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return "";
  }

  return date.toLocaleTimeString(t.locale === "en" ? "en-US" : "zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function hostStatusLabel(
  status: "online" | "offline" | "unknown",
  t: UiTranslator = englishText,
): string {
  switch (status) {
    case "online":
      return t("Host online");
    case "offline":
      return t("Host offline");
    case "unknown":
      return t("Host unknown");
  }
}
