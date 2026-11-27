import { webcrypto } from "node:crypto";

import type { RelayDesktopEntryContinuationRef } from "@tutti/shared/ids";
import type { GetDesktopEntryContinuationResponse } from "@tutti/shared/schemas/api";
import { describe, expect, it } from "vitest";

import {
  DesktopEntryContinuationError,
  createDesktopEntryContinuationHref,
  openDesktopEntrySealedPayload,
  prepareDesktopEntryContinuation,
  resolveDesktopEntryContinuation,
  validateLocalConsoleAccessUrl,
} from "./project-center-desktop-continuation.js";

const continuationRef =
  "relay_desktop_entry_continuation_01K6NW6J2J9VEJ2FDE9YFSJZ9A" as RelayDesktopEntryContinuationRef;
const completionToken = "c".repeat(43);
const payloadKey = Buffer.alloc(32, 7).toString("base64url");
const accessToken = "a".repeat(43);
const accessUrl = `http://127.0.0.1:4399/console#access_token=${accessToken}`;

describe("Project Center desktop entry continuation", () => {
  it("builds only the strict package-owned desktop intent", () => {
    const href = new URL(
      createDesktopEntryContinuationHref({ continuationRef, completionToken, payloadKey }),
    );

    expect(href.protocol).toBe("tenso:");
    expect(href.hostname).toBe("projects");
    expect(href.searchParams.get("continuation")).toBe(continuationRef);
    expect(href.searchParams.get("completion_token")).toBe(completionToken);
    expect(href.searchParams.get("payload_key")).toBe(payloadKey);
    expect(href.searchParams.size).toBe(3);
    expect(href.hash).toBe("");
  });

  it("prepares a fresh bounded key without accepting expired server state", () => {
    const cryptoImpl = {
      ...webcrypto,
      getRandomValues: <T extends ArrayBufferView | null>(array: T): T => {
        if (array instanceof Uint8Array) {
          array.fill(7);
        }
        return array;
      },
    } as Crypto;
    const prepared = prepareDesktopEntryContinuation(
      {
        continuation_ref: continuationRef,
        completion_token: completionToken,
        expires_at: "2026-08-17T00:02:00.000Z",
      },
      { cryptoImpl, nowMs: Date.parse("2026-08-17T00:00:00.000Z") },
    );

    expect(prepared.payloadKey).toBe(payloadKey);
    expect(prepared.href).toContain(`payload_key=${payloadKey}`);
    expect(() =>
      prepareDesktopEntryContinuation(
        {
          continuation_ref: continuationRef,
          completion_token: completionToken,
          expires_at: "2026-08-17T00:00:00.000Z",
        },
        { cryptoImpl, nowMs: Date.parse("2026-08-17T00:00:00.000Z") },
      ),
    ).toThrow(DesktopEntryContinuationError);
  });

  it("opens the Node-sealed AES-GCM fixture and rejects unsafe local URLs", async () => {
    const sealedPayload = {
      iv: "AwMDAwMDAwMDAwMD",
      ciphertext:
        "TYrXc2AHcXNId21sxWfRPdcI09aNuvcfQa3o3YbGIdvSwg5RxI_KK6vmdmTsr4YkRkVypejjXBZNSU_CX03pCZaCWhnOxxVwKIfW5rX2pVKcy6gUawIvaOFzrLp2tnCwCXJxtgz-",
    };

    await expect(
      openDesktopEntrySealedPayload(sealedPayload, payloadKey, webcrypto as Crypto),
    ).resolves.toBe(accessUrl);
    for (const unsafe of [
      `https://127.0.0.1:4399/console#access_token=${accessToken}`,
      `http://localhost:4399/console#access_token=${accessToken}`,
      `http://127.0.0.1:4399/other#access_token=${accessToken}`,
      `http://127.0.0.1:4399/console?next=/projects#access_token=${accessToken}`,
      `http://127.0.0.1:4399/console#access_token=${accessToken}&extra=true`,
      `http://127.0.0.1/console#access_token=${accessToken}`,
    ]) {
      expect(() => validateLocalConsoleAccessUrl(unsafe)).toThrow(DesktopEntryContinuationError);
    }
  });

  it("polls only to ready, then decrypts and validates before returning", async () => {
    let nowMs = Date.parse("2026-08-17T00:00:00.000Z");
    const prepared = {
      continuationRef,
      payloadKey,
      href: "tenso://projects",
      expiresAtMs: nowMs + 120_000,
    };
    const projections: GetDesktopEntryContinuationResponse[] = [
      {
        continuation_ref: continuationRef,
        status: "pending",
        expires_at: "2026-08-17T00:02:00.000Z",
      },
      {
        continuation_ref: continuationRef,
        status: "ready",
        expires_at: "2026-08-17T00:02:00.000Z",
        sealed_payload: {
          iv: "AwMDAwMDAwMDAwMD",
          ciphertext:
            "TYrXc2AHcXNId21sxWfRPdcI09aNuvcfQa3o3YbGIdvSwg5RxI_KK6vmdmTsr4YkRkVypejjXBZNSU_CX03pCZaCWhnOxxVwKIfW5rX2pVKcy6gUawIvaOFzrLp2tnCwCXJxtgz-",
        },
      },
    ];
    const controller = new AbortController();

    await expect(
      resolveDesktopEntryContinuation({
        prepared,
        read: () => Promise.resolve(projections.shift()!),
        signal: controller.signal,
        cryptoImpl: webcrypto as Crypto,
        nowMs: () => nowMs,
        wait: (ms) => {
          nowMs += ms;
          return Promise.resolve();
        },
      }),
    ).resolves.toBe(accessUrl);
    expect(projections).toHaveLength(0);
  });

  it("bounds an incomplete handoff and honors cancellation", async () => {
    let nowMs = 0;
    const prepared = {
      continuationRef,
      payloadKey,
      href: "tenso://projects",
      expiresAtMs: 120_000,
    };
    const pending = (): Promise<GetDesktopEntryContinuationResponse> =>
      Promise.resolve({
        continuation_ref: continuationRef,
        status: "pending",
        expires_at: new Date(120_000).toISOString(),
      });

    await expect(
      resolveDesktopEntryContinuation({
        prepared,
        read: pending,
        signal: new AbortController().signal,
        nowMs: () => nowMs,
        wait: (ms) => {
          nowMs += ms;
          return Promise.resolve();
        },
        timeoutMs: 1_000,
      }),
    ).rejects.toMatchObject({ reason: "timeout" });

    const controller = new AbortController();
    controller.abort();
    await expect(
      resolveDesktopEntryContinuation({
        prepared,
        read: pending,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ reason: "aborted" });
  });

  it("rejects malformed network projections before reading their fields", async () => {
    const prepared = {
      continuationRef,
      payloadKey,
      href: "tenso://projects",
      expiresAtMs: Date.now() + 120_000,
    };

    for (const projection of [
      null,
      { continuation_ref: continuationRef, status: "unknown", expires_at: "soon" },
      {
        continuation_ref: continuationRef,
        status: "ready",
        expires_at: new Date(Date.now() + 120_000).toISOString(),
      },
    ]) {
      await expect(
        resolveDesktopEntryContinuation({
          prepared,
          read: () => Promise.resolve(projection),
          signal: new AbortController().signal,
          cryptoImpl: webcrypto as Crypto,
        }),
      ).rejects.toMatchObject({ reason: "invalid" });
    }
  });
});
