import { zhHans } from "./zh-Hans.js";

export type UiLocale = "en" | "zh-Hans";
export type UiValues = Readonly<Record<string, string | number>>;
export type UiTranslator = {
  (source: string, values?: UiValues): string;
  readonly locale: UiLocale;
};

/** Explicit product copy only; never apply this to an arbitrary API/user string. */
export function translateUi(locale: UiLocale, source: string, values?: UiValues): string {
  const pattern = locale === "zh-Hans" ? (zhHans[source] ?? source) : source;
  return pattern.replace(/\{([a-zA-Z0-9_]+)\}/gu, (token, key: string) => {
    const value = values?.[key];
    return value === undefined ? token : String(value);
  });
}

export function createUiTranslator(locale: UiLocale): UiTranslator {
  return Object.assign((source: string, values?: UiValues) => translateUi(locale, source, values), {
    locale,
  });
}
export const englishText = createUiTranslator("en");
export { zhHans };

/** Store UI copy separately from translated text when a notification outlives a render. */
export type UiCopy = { source: string; values?: UiValues };
