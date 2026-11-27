import { webcrypto } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  completeDesktopEntryContinuation,
  executeDesktopOpenIntent,
  sealDesktopEntryAccessUrl,
} from "./entry-continuation.js";
import type { TuttiDesktopIntent } from "./protocol.js";

const continuationIntent: TuttiDesktopIntent = {
  kind: "projects-continuation",
  continuationRef: "relay_desktop_entry_continuation_01K6NW6J2J9VEJ2FDE9YFSJZ9A",
  completionToken: "c".repeat(43),
  payloadKey: Buffer.alloc(32, 7).toString("base64url"),
};
const accessUrl = `http://127.0.0.1:4399/console#access_token=${"a".repeat(43)}`;

function fromBase64Url(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, "base64url"));
}

describe("desktop entry continuation completion", () => {
  it("seals a Local Console URL with WebCrypto-compatible AES-GCM", async () => {
    if (continuationIntent.kind !== "projects-continuation") {
      throw new Error("Expected continuation intent");
    }
    const sealed = sealDesktopEntryAccessUrl(accessUrl, continuationIntent.payloadKey, {
      createIv: () => Buffer.alloc(12, 3),
    });
    expect(sealed).toEqual({
      iv: "AwMDAwMDAwMDAwMD",
      ciphertext:
        "TYrXc2AHcXNId21sxWfRPdcI09aNuvcfQa3o3YbGIdvSwg5RxI_KK6vmdmTsr4YkRkVypejjXBZNSU_CX03pCZaCWhnOxxVwKIfW5rX2pVKcy6gUawIvaOFzrLp2tnCwCXJxtgz-",
    });
    const key = await webcrypto.subtle.importKey(
      "raw",
      fromBase64Url(continuationIntent.payloadKey),
      "AES-GCM",
      false,
      ["decrypt"],
    );
    const plaintext = await webcrypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64Url(sealed.iv) },
      key,
      fromBase64Url(sealed.ciphertext),
    );

    expect(new TextDecoder().decode(plaintext)).toBe(accessUrl);
  });

  it("posts only a sealed payload to the configured Relay origin", async () => {
    if (continuationIntent.kind !== "projects-continuation") {
      throw new Error("Expected continuation intent");
    }
    const requests: Array<[string | URL, RequestInit]> = [];
    const fetchImpl = vi.fn((input: string | URL, init: RequestInit) => {
      requests.push([input, init]);
      return Promise.resolve(
        new Response(JSON.stringify({ status: "accepted" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    await completeDesktopEntryContinuation({
      intent: continuationIntent,
      accessUrl,
      relayUrl: "https://tenso.work/untrusted/path?ignored=true",
      fetchImpl,
    });

    const [url, init] = requests[0]!;
    expect(url.toString()).toBe(
      "https://tenso.work/desktop-control/v1/entry-continuations/complete",
    );
    expect(init.headers).toMatchObject({ authorization: `Bearer ${"c".repeat(43)}` });
    expect(init.body).not.toContain(accessUrl);
    expect(init.body).not.toContain("access_token");
  });

  it("keeps the current tab on success and opens a browser only as fallback", async () => {
    const openBrowser = vi.fn(() => true);
    const completed = await executeDesktopOpenIntent({
      intent: continuationIntent,
      accessUrl,
      relayUrl: "https://tenso.work",
      complete: vi.fn(() => Promise.resolve()),
      openBrowser,
    });
    expect(completed).toEqual({ kind: "continued" });
    expect(openBrowser).not.toHaveBeenCalled();

    const fallback = await executeDesktopOpenIntent({
      intent: continuationIntent,
      accessUrl,
      relayUrl: "https://tenso.work",
      complete: vi.fn(() => Promise.reject(new Error("offline"))),
      openBrowser,
    });
    expect(fallback).toEqual({ kind: "browser_opened" });
    expect(openBrowser).toHaveBeenCalledWith(accessUrl);
  });
});

describe("navigation without Console authority", () => {
  it("opens only the configured product and never completes a credential handoff", async () => {
    const openBrowser = vi.fn(() => true);
    const complete = vi.fn();
    const intent: TuttiDesktopIntent = {
      kind: "projects-navigation",
      navigation: { kind: "create", relayOrigin: "https://tenso.work" },
    };
    await executeDesktopOpenIntent({
      intent,
      accessUrl,
      relayUrl: "https://tenso.work",
      complete,
      openBrowser,
    });
    expect(openBrowser).toHaveBeenCalledWith("https://tenso.work/projects?create=1");
    expect(complete).not.toHaveBeenCalled();
    openBrowser.mockClear();
    await expect(
      executeDesktopOpenIntent({
        intent,
        accessUrl,
        relayUrl: "https://another.test",
        complete,
        openBrowser,
      }),
    ).rejects.toThrow("desktop_destination_mismatch");
    expect(openBrowser).not.toHaveBeenCalled();
  });
});
