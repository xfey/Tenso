import { APIConnectionError } from "openai";
import { isRecoverableGatewayRejection } from "./gateway-request-rejection.js";

/** Five retries after the initial request, shared across output correction. */
export const MAX_PROVIDER_REQUEST_RETRIES = 5;

/** Transport recovery plus the narrow, bounded gateway rejection policy. */
export function transientRequestDelayMs(
  error: unknown,
  now = Date.now(),
  retriesUsed = 0,
): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const value = error as {
    code?: unknown;
    status?: unknown;
    headers?: unknown;
    name?: unknown;
    error?: unknown;
  };
  if (
    value.name === "AbortError" ||
    [
      "insufficient_quota",
      "billing_hard_limit_reached",
      "billing_not_active",
      "invalid_api_key",
      "model_not_found",
      "model_not_available",
    ].includes(String(value.code))
  )
    return undefined;
  if (
    !(error instanceof APIConnectionError) &&
    ![408, 429, 500, 502, 503, 504].includes(Number(value.status)) &&
    !(value.status === 400 && isRecoverableGatewayRejection(value.error))
  )
    return undefined;
  const delay =
    Math.min(16_000, (value.status === 429 ? 1_000 : 500) * 2 ** retriesUsed) +
    Math.floor(Math.random() * 250);
  let retryAfter: string | null = null;
  if (value.headers instanceof Headers) retryAfter = value.headers.get("retry-after");
  if (retryAfter !== null && retryAfter.trim() !== "") {
    const seconds = Number(retryAfter);
    const wait = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - now;
    if (Number.isFinite(wait) && wait >= 0) return Math.max(delay, wait);
  }
  return delay;
}

/** A retry shares the original deadline. Never shorten a provider's Retry-After. */
export async function waitForRequestRetry(waitMs: number, deadline: number): Promise<boolean> {
  if (waitMs + 1 >= deadline - Date.now()) return false;
  await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
  return Date.now() < deadline;
}
