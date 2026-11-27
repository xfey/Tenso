import { describe, expect, it } from "vitest";

import { LocalConsoleSessionRegistry } from "./session.js";

describe("Local Console session registry", () => {
  it("keeps isolated bridge sessions separate from the native browser default and account context", () => {
    const sessions = new LocalConsoleSessionRegistry();
    const context = { source: "desktop" as const, environment: {} };
    const browser = sessions.exchangeAccessToken(
      sessions.issueAccountContinuation(context).token,
      undefined,
      "Native account",
    )!;
    const isolated = sessions.exchangeAccessToken(
      sessions.issueAccessToken(context).token,
      browser.sessionToken,
      undefined,
      true,
    )!;
    expect(isolated.sessionToken).not.toBe(browser.sessionToken);
    expect(isolated.csrfToken).not.toBe(browser.csrfToken);
    expect(sessions.readSession(isolated.sessionToken)?.accountReady).toBe(false);
    expect(sessions.readSession(browser.sessionToken)?.accountDisplayName).toBe("Native account");
    const ready = sessions.exchangeAccessToken(
      sessions.issueAccountContinuation(context).token,
      undefined,
      "Studio account",
      true,
    )!;
    expect(ready.sessionToken).not.toBe(browser.sessionToken);
    sessions.revokeSession(isolated.sessionToken!);
    sessions.revokeSession(ready.sessionToken!);
    expect(sessions.readSession(isolated.sessionToken)).toBeNull();
    expect(sessions.readSession(ready.sessionToken)).toBeNull();
    expect(sessions.readSession(browser.sessionToken)?.accountDisplayName).toBe("Native account");
    const reused = sessions.exchangeAccessToken(sessions.issueAccessToken(context).token)!;
    expect(reused.sessionToken).toBe(browser.sessionToken);
  });

  it("retains the account continuation only in the account-ready server context", () => {
    const now = new Date("2026-08-26T00:00:00.000Z");
    const sessions = new LocalConsoleSessionRegistry({ now: () => now });
    const context = {
      source: "terminal" as const,
      currentDirectory: "/workspace/project",
      environment: {},
    };
    const initial = sessions.issueAccessToken(context);
    const exchangedInitial = sessions.exchangeAccessToken(initial.token);
    if (exchangedInitial?.sessionToken === undefined) {
      throw new Error("Expected initial browser session");
    }
    expect(
      sessions.readSession(exchangedInitial.sessionToken, exchangedInitial.contextToken),
    ).not.toHaveProperty("accountHandoff");

    const continuation = sessions.issueAccountContinuation(context);
    const accountReady = sessions.exchangeAccessToken(
      continuation.token,
      exchangedInitial.sessionToken,
      "Ada",
    );
    if (accountReady === null) {
      throw new Error("Expected account-ready continuation");
    }
    expect(sessions.readSession(exchangedInitial.sessionToken, accountReady.contextToken)).toEqual({
      accountReady: true,
      accountDisplayName: "Ada",
      accountHandoff: {
        token: continuation.token,
        expires_at: continuation.expires_at,
      },
      csrfToken: exchangedInitial.csrfToken,
      context,
    });
  });
});
