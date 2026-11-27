import { apiOptions } from "./shared.js";

export function resolveFeishuApiBaseUrl(input: {
  relayBaseUrl: string;
  pageOrigin?: string;
  feishuWebUrl?: unknown;
}): string {
  if (typeof input.feishuWebUrl !== "string" || input.pageOrigin === undefined) {
    return input.relayBaseUrl;
  }
  try {
    const configured = new URL(input.feishuWebUrl);
    if (
      configured.username === "" &&
      configured.password === "" &&
      configured.pathname === "/" &&
      configured.search === "" &&
      configured.hash === "" &&
      (configured.protocol === "https:" ||
        (configured.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(configured.hostname))) &&
      configured.origin === input.pageOrigin
    )
      return configured.origin;
  } catch {
    /* An invalid optional alias never changes the normal API origin. */
  }
  return input.relayBaseUrl;
}

// Only Feishu route clients import this; account / Console clients keep apiOptions.
export const feishuApiOptions = {
  ...apiOptions,
  relayBaseUrl: resolveFeishuApiBaseUrl({
    relayBaseUrl: apiOptions.relayBaseUrl,
    ...(typeof window === "undefined" ? {} : { pageOrigin: window.location.origin }),
    feishuWebUrl: import.meta.env.VITE_TUTTI_FEISHU_WEB_URL,
  }),
};
