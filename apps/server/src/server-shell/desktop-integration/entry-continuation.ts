import { createCipheriv, randomBytes } from "node:crypto";
import { desktopNavigationPath } from "@tutti/shared/utils";

import {
  DESKTOP_ENTRY_PAYLOAD_KEY_LENGTH,
  type SealedDesktopEntryPayload,
} from "@tutti/shared/schemas/api";

import type { TuttiDesktopIntent } from "./protocol.js";

const DESKTOP_ENTRY_COMPLETION_PATH = "/desktop-control/v1/entry-continuations/complete";
const DESKTOP_ENTRY_COMPLETION_TIMEOUT_MS = 30_000;

export type DesktopEntryContinuationIntent = Extract<
  TuttiDesktopIntent,
  { kind: "projects-continuation" }
>;

export type DesktopEntryCompletionFetch = (
  input: string | URL,
  init: RequestInit,
) => Promise<Response>;

function decodePayloadKey(value: string): Buffer {
  if (value.length !== DESKTOP_ENTRY_PAYLOAD_KEY_LENGTH || !/^[A-Za-z0-9_-]+$/u.test(value)) {
    throw new Error("Desktop entry payload key is invalid.");
  }
  const key = Buffer.from(value, "base64url");
  if (key.length !== 32) {
    throw new Error("Desktop entry payload key is invalid.");
  }
  return key;
}

export function sealDesktopEntryAccessUrl(
  accessUrl: string,
  payloadKey: string,
  options: { createIv?: () => Buffer } = {},
): SealedDesktopEntryPayload {
  const iv = (options.createIv ?? (() => randomBytes(12)))();
  if (iv.length !== 12) {
    throw new Error("Desktop entry payload IV is invalid.");
  }
  const cipher = createCipheriv("aes-256-gcm", decodePayloadKey(payloadKey), iv);
  const ciphertext = Buffer.concat([
    cipher.update(accessUrl, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return {
    iv: iv.toString("base64url"),
    ciphertext: ciphertext.toString("base64url"),
  };
}

function completionUrl(relayUrl: string): URL {
  const relay = new URL(relayUrl);
  const localHttp =
    relay.protocol === "http:" &&
    (relay.hostname === "127.0.0.1" || relay.hostname === "localhost");
  if (relay.protocol !== "https:" && !localHttp) {
    throw new Error("Desktop entry continuation requires HTTPS or a loopback Relay.");
  }
  return new URL(DESKTOP_ENTRY_COMPLETION_PATH, relay.origin);
}

export async function completeDesktopEntryContinuation(options: {
  intent: DesktopEntryContinuationIntent;
  accessUrl: string;
  relayUrl: string;
  fetchImpl?: DesktopEntryCompletionFetch;
  signal?: AbortSignal;
}): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(completionUrl(options.relayUrl), {
    method: "POST",
    headers: {
      accept: "application/json",
      authorization: `Bearer ${options.intent.completionToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      continuation_ref: options.intent.continuationRef,
      sealed_payload: sealDesktopEntryAccessUrl(options.accessUrl, options.intent.payloadKey),
    }),
    signal: options.signal ?? AbortSignal.timeout(DESKTOP_ENTRY_COMPLETION_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error("Relay did not accept the desktop entry continuation.");
  }
  const body = (await response.json()) as { status?: unknown };
  if (body.status !== "accepted") {
    throw new Error("Relay returned an invalid desktop entry continuation response.");
  }
}

export type ExecuteDesktopOpenResult =
  | { kind: "continued" }
  | { kind: "browser_opened" }
  | { kind: "browser_unavailable" };

export async function executeDesktopOpenIntent(options: {
  intent: TuttiDesktopIntent;
  accessUrl: string;
  relayUrl: string;
  complete?: typeof completeDesktopEntryContinuation;
  openBrowser: (url: string) => boolean;
}): Promise<ExecuteDesktopOpenResult> {
  if (options.intent.kind === "projects-navigation") {
    const navigation = options.intent.navigation;
    if (navigation.relayOrigin !== new URL(options.relayUrl).origin) {
      throw new Error("desktop_destination_mismatch");
    }
    return options.openBrowser(
      new URL(desktopNavigationPath(navigation), navigation.relayOrigin).href,
    )
      ? { kind: "browser_opened" }
      : { kind: "browser_unavailable" };
  }
  if (options.intent.kind === "projects-continuation") {
    try {
      await (options.complete ?? completeDesktopEntryContinuation)({
        intent: options.intent,
        accessUrl: options.accessUrl,
        relayUrl: options.relayUrl,
      });
      return { kind: "continued" };
    } catch {
      // The legacy browser opener remains the bounded availability fallback.
    }
  }

  return options.openBrowser(options.accessUrl)
    ? { kind: "browser_opened" }
    : { kind: "browser_unavailable" };
}
