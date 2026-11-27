import { describe, expect, it } from "vitest";

import {
  createLocalConsoleAccountGateUrl,
  createLocalConsoleAccountReturnUrl,
  parseLocalConsoleAccountContinuation,
  parseLocalConsoleAccountReturn,
} from "./local-console-account-continuation.js";

const accessToken = "a".repeat(43);

describe("Local Console account continuation", () => {
  it("keeps the one-time token in fragments across the account gate round trip", () => {
    const gateUrl = new URL(
      createLocalConsoleAccountGateUrl({
        accessToken,
        localOrigin: "http://127.0.0.1:4399",
        webBaseUrl: "https://tenso.work",
      }),
    );

    expect(gateUrl.origin).toBe("https://tenso.work");
    expect(gateUrl.pathname).toBe("/account/local-console");
    expect(gateUrl.search).toBe("");
    expect(gateUrl.hash).toContain(`access_token=${accessToken}`);
    expect(gateUrl.hash).toContain("local_port=4399");

    const continuation = parseLocalConsoleAccountContinuation(gateUrl.hash);
    expect(continuation).toEqual({ accessToken, localPort: 4399, intent: "authenticate" });
    const returnUrl = createLocalConsoleAccountReturnUrl(continuation!, " Ada ");
    expect(returnUrl).toBe(
      `http://127.0.0.1:4399/console#access_token=${accessToken}&account_display_name=Ada`,
    );
    expect(parseLocalConsoleAccountReturn(new URL(returnUrl).hash)).toEqual({
      accessToken,
      accountDisplayName: "Ada",
    });
  });

  it("uses the same bounded continuation for an explicit sign-out gate", () => {
    const gateUrl = new URL(
      createLocalConsoleAccountGateUrl({
        accessToken,
        localOrigin: "http://127.0.0.1:4399",
        webBaseUrl: "https://tenso.work",
        intent: "sign_out",
      }),
    );

    expect(parseLocalConsoleAccountContinuation(gateUrl.hash)).toEqual({
      accessToken,
      localPort: 4399,
      intent: "sign_out",
    });
  });

  it("rejects non-loopback origins, malformed ports, duplicate values, and invalid tokens", () => {
    expect(() =>
      createLocalConsoleAccountGateUrl({
        accessToken,
        localOrigin: "http://localhost:4399",
        webBaseUrl: "https://tenso.work",
      }),
    ).toThrow("exact loopback origin");
    expect(parseLocalConsoleAccountContinuation(`#access_token=${accessToken}&local_port=0`)).toBe(
      null,
    );
    expect(
      parseLocalConsoleAccountContinuation(
        `#access_token=${accessToken}&access_token=${accessToken}&local_port=4399`,
      ),
    ).toBe(null);
    expect(parseLocalConsoleAccountContinuation("#access_token=short&local_port=4399")).toBe(null);
    expect(
      parseLocalConsoleAccountContinuation(
        `#access_token=${accessToken}&local_port=4399&intent=unknown`,
      ),
    ).toBe(null);
    expect(
      parseLocalConsoleAccountReturn(
        `#access_token=${accessToken}&account_display_name=&unknown=value`,
      ),
    ).toBe(null);
  });
});
