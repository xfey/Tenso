import type { RelayDesktopEntryContinuationRef } from "@tutti/shared/ids";
import { ID_PREFIXES, isPrefixedId } from "@tutti/shared/ids";
import {
  DESKTOP_ENTRY_COMPLETION_TOKEN_LENGTH,
  DESKTOP_ENTRY_PAYLOAD_KEY_LENGTH,
  DESKTOP_ENTRY_SEALED_IV_LENGTH,
  MAX_DESKTOP_ENTRY_SEALED_CIPHERTEXT_LENGTH,
  type CreateDesktopEntryContinuationResponse,
} from "@tutti/shared/schemas/api";
import { TuttiApiError } from "@tutti/api-client";

export const LEGACY_DESKTOP_PROJECTS_HREF = "tenso://projects";
export const DESKTOP_ENTRY_POLL_INTERVAL_MS = 500;
export const DESKTOP_ENTRY_POLL_TIMEOUT_MS = 120_000;
export const DESKTOP_ENTRY_REFRESH_LEAD_MS = 30_000;

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/u;
const LOCAL_CONSOLE_ACCESS_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

export type PreparedDesktopEntryContinuation = {
  continuationRef: RelayDesktopEntryContinuationRef;
  payloadKey: string;
  href: string;
  expiresAtMs: number;
};

export type DesktopEntryContinuationFailure =
  | "aborted"
  | "expired"
  | "invalid"
  | "timeout"
  | "unavailable";

export class DesktopEntryContinuationError extends Error {
  readonly reason: DesktopEntryContinuationFailure;

  constructor(reason: DesktopEntryContinuationFailure) {
    super("Tenso could not complete the desktop entry continuation.");
    this.name = "DesktopEntryContinuationError";
    this.reason = reason;
  }
}

function encodeBase64Url(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function decodeBase64Url(value: string, expectedLength?: number): Uint8Array<ArrayBuffer> {
  if (!BASE64URL_PATTERN.test(value)) {
    throw new DesktopEntryContinuationError("invalid");
  }
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(value.replaceAll("-", "+").replaceAll("_", "/") + padding);
  } catch {
    throw new DesktopEntryContinuationError("invalid");
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  if (
    (expectedLength !== undefined && bytes.length !== expectedLength) ||
    encodeBase64Url(bytes) !== value
  ) {
    throw new DesktopEntryContinuationError("invalid");
  }
  return bytes;
}

function validContinuationRef(value: unknown): value is RelayDesktopEntryContinuationRef {
  return (
    typeof value === "string" && isPrefixedId(value, ID_PREFIXES.relayDesktopEntryContinuation)
  );
}

function validCompletionToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length === DESKTOP_ENTRY_COMPLETION_TOKEN_LENGTH &&
    BASE64URL_PATTERN.test(value)
  );
}

export function createDesktopEntryPayloadKey(cryptoImpl: Crypto = globalThis.crypto): string {
  const bytes = new Uint8Array(32);
  cryptoImpl.getRandomValues(bytes);
  const key = encodeBase64Url(bytes);
  if (key.length !== DESKTOP_ENTRY_PAYLOAD_KEY_LENGTH) {
    throw new DesktopEntryContinuationError("invalid");
  }
  return key;
}

export function createDesktopEntryContinuationHref(options: {
  continuationRef: RelayDesktopEntryContinuationRef;
  completionToken: string;
  payloadKey: string;
}): string {
  if (
    !validContinuationRef(options.continuationRef) ||
    !validCompletionToken(options.completionToken) ||
    options.payloadKey.length !== DESKTOP_ENTRY_PAYLOAD_KEY_LENGTH
  ) {
    throw new DesktopEntryContinuationError("invalid");
  }
  decodeBase64Url(options.payloadKey, 32);

  const parameters = new URLSearchParams({
    continuation: options.continuationRef,
    completion_token: options.completionToken,
    payload_key: options.payloadKey,
  });
  return `${LEGACY_DESKTOP_PROJECTS_HREF}?${parameters.toString()}`;
}

export function prepareDesktopEntryContinuation(
  response: CreateDesktopEntryContinuationResponse,
  options: { cryptoImpl?: Crypto; nowMs?: number } = {},
): PreparedDesktopEntryContinuation {
  const expiresAtMs = Date.parse(response.expires_at);
  if (
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs <= (options.nowMs ?? Date.now()) ||
    !validContinuationRef(response.continuation_ref)
  ) {
    throw new DesktopEntryContinuationError("invalid");
  }
  const payloadKey = createDesktopEntryPayloadKey(options.cryptoImpl);
  return {
    continuationRef: response.continuation_ref,
    payloadKey,
    href: createDesktopEntryContinuationHref({
      continuationRef: response.continuation_ref,
      completionToken: response.completion_token,
      payloadKey,
    }),
    expiresAtMs,
  };
}

function validateSealedPayload(payload: unknown): {
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: Uint8Array<ArrayBuffer>;
} {
  if (typeof payload !== "object" || payload === null) {
    throw new DesktopEntryContinuationError("invalid");
  }
  const payloadRecord = payload as Record<string, unknown>;
  const iv = payloadRecord.iv;
  const ciphertext = payloadRecord.ciphertext;
  if (
    typeof iv !== "string" ||
    typeof ciphertext !== "string" ||
    iv.length !== DESKTOP_ENTRY_SEALED_IV_LENGTH ||
    ciphertext.length < 24 ||
    ciphertext.length > MAX_DESKTOP_ENTRY_SEALED_CIPHERTEXT_LENGTH
  ) {
    throw new DesktopEntryContinuationError("invalid");
  }
  return {
    iv: decodeBase64Url(iv, 12),
    ciphertext: decodeBase64Url(ciphertext),
  };
}

export function validateLocalConsoleAccessUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new DesktopEntryContinuationError("invalid");
  }
  const port = url.port;
  const portNumber = Number(port);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !/^[1-9]\d{0,4}$/u.test(port) ||
    !Number.isInteger(portNumber) ||
    portNumber > 65_535 ||
    url.pathname !== "/console" ||
    url.search !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    url.hash === ""
  ) {
    throw new DesktopEntryContinuationError("invalid");
  }

  const fragment = url.hash.slice(1);
  const parameters = new URLSearchParams(fragment);
  const accessToken = parameters.get("access_token") ?? "";
  if (
    parameters.size !== 1 ||
    parameters.getAll("access_token").length !== 1 ||
    !LOCAL_CONSOLE_ACCESS_TOKEN_PATTERN.test(accessToken) ||
    fragment !== new URLSearchParams({ access_token: accessToken }).toString()
  ) {
    throw new DesktopEntryContinuationError("invalid");
  }
  return url.toString();
}

export async function openDesktopEntrySealedPayload(
  payload: unknown,
  payloadKey: string,
  cryptoImpl: Crypto = globalThis.crypto,
): Promise<string> {
  const keyBytes = decodeBase64Url(payloadKey, 32);
  const sealed = validateSealedPayload(payload);
  try {
    const key = await cryptoImpl.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["decrypt"]);
    const plaintext = await cryptoImpl.subtle.decrypt(
      { name: "AES-GCM", iv: sealed.iv },
      key,
      sealed.ciphertext,
    );
    return validateLocalConsoleAccessUrl(
      new TextDecoder("utf-8", { fatal: true }).decode(plaintext),
    );
  } catch (error) {
    if (error instanceof DesktopEntryContinuationError) {
      throw error;
    }
    throw new DesktopEntryContinuationError("invalid");
  }
}

function parseExpiry(value: unknown): number {
  const expiresAtMs = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(expiresAtMs)) {
    throw new DesktopEntryContinuationError("invalid");
  }
  return expiresAtMs;
}

function waitForNextPoll(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DesktopEntryContinuationError("aborted"));
      return;
    }
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      reject(new DesktopEntryContinuationError("aborted"));
    };
    const timer = globalThis.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function resolveDesktopEntryContinuation(options: {
  prepared: PreparedDesktopEntryContinuation;
  read: (
    continuationRef: RelayDesktopEntryContinuationRef,
    signal: AbortSignal,
  ) => Promise<unknown>;
  signal: AbortSignal;
  cryptoImpl?: Crypto;
  nowMs?: () => number;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  pollIntervalMs?: number;
  timeoutMs?: number;
}): Promise<string> {
  const nowMs = options.nowMs ?? Date.now;
  const wait = options.wait ?? waitForNextPoll;
  const deadlineMs = nowMs() + (options.timeoutMs ?? DESKTOP_ENTRY_POLL_TIMEOUT_MS);

  while (!options.signal.aborted && nowMs() < deadlineMs) {
    let projection: unknown;
    try {
      projection = await options.read(options.prepared.continuationRef, options.signal);
    } catch (error) {
      if (options.signal.aborted) {
        throw new DesktopEntryContinuationError("aborted");
      }
      if (error instanceof TuttiApiError && !error.retryable) {
        throw new DesktopEntryContinuationError("unavailable");
      }
      const remainingMs = deadlineMs - nowMs();
      if (remainingMs <= 0) {
        break;
      }
      await wait(
        Math.min(options.pollIntervalMs ?? DESKTOP_ENTRY_POLL_INTERVAL_MS, remainingMs),
        options.signal,
      );
      continue;
    }

    if (typeof projection !== "object" || projection === null) {
      throw new DesktopEntryContinuationError("invalid");
    }
    const projectionRecord = projection as Record<string, unknown>;
    if (
      !validContinuationRef(projectionRecord.continuation_ref) ||
      projectionRecord.continuation_ref !== options.prepared.continuationRef
    ) {
      throw new DesktopEntryContinuationError("invalid");
    }
    const expiresAtMs = parseExpiry(projectionRecord.expires_at);
    if (expiresAtMs <= nowMs()) {
      throw new DesktopEntryContinuationError("expired");
    }
    if (projectionRecord.status === "ready") {
      return openDesktopEntrySealedPayload(
        projectionRecord.sealed_payload,
        options.prepared.payloadKey,
        options.cryptoImpl,
      );
    }
    if (projectionRecord.status !== "pending") {
      throw new DesktopEntryContinuationError("invalid");
    }

    const remainingMs = Math.min(deadlineMs, expiresAtMs) - nowMs();
    if (remainingMs <= 0) {
      break;
    }
    await wait(
      Math.min(options.pollIntervalMs ?? DESKTOP_ENTRY_POLL_INTERVAL_MS, remainingMs),
      options.signal,
    );
  }

  if (options.signal.aborted) {
    throw new DesktopEntryContinuationError("aborted");
  }
  throw new DesktopEntryContinuationError("timeout");
}
