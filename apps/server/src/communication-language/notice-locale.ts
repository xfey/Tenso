/** Small static notice catalog, not language detection or a UI locale setting. */
export type NoticeLocale = "en" | "zh-Hans" | "zh-Hant";

export function noticeLocale(locale?: string | null): NoticeLocale {
  if (locale === undefined || locale === null) return "en";
  try {
    const parsed = new Intl.Locale(locale);
    if (parsed.language !== "zh") return "en";
    return parsed.maximize().script === "Hant" ? "zh-Hant" : "zh-Hans";
  } catch {
    return "en";
  }
}
