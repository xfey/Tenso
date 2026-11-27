import { describe, expect, it, vi } from "vitest";
import type { RelayAuthChallengeRef } from "@tutti/shared/ids";
import { verifyEmailLoginOrRestoreSession } from "./email-login.js";

const payload = {
  challenge_ref: "relay_auth_challenge_test" as RelayAuthChallengeRef,
  code: "123456",
};
const me = {
  account: { email: "member@example.test", profile_complete: true },
  account_session: { transport: "http_only_cookie" },
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("OTP response-loss recovery", () => {
  it.each(["lost", "consumed"])(
    "restores only an existing matching session after %s; never resends verify",
    async (mode) => {
      const fetch = vi
        .fn()
        .mockImplementationOnce(() =>
          mode === "lost"
            ? Promise.reject(new TypeError("network"))
            : Promise.resolve(
                json(
                  { error: { code: "conflict", details: { reason_code: "login_code_consumed" } } },
                  409,
                ),
              ),
        )
        .mockResolvedValueOnce(json(me));
      expect(
        await verifyEmailLoginOrRestoreSession(
          { relayBaseUrl: "https://relay.test", fetch },
          payload,
          " Member@Example.test ",
        ),
      ).toEqual(me);
      expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
        "/api/v1/auth/email/verify",
        "/api/v1/me",
      ]);
    },
  );
  it.each(["missing", "other_account"])(
    "does not fabricate successful authentication: %s",
    async (mode) => {
      const fetch = vi
        .fn()
        .mockRejectedValueOnce(new TypeError("lost"))
        .mockResolvedValueOnce(
          mode === "missing"
            ? json({ error: { code: "unauthorized" } }, 401)
            : json({ ...me, account: { email: "other@example.test" } }),
        );
      await expect(
        verifyEmailLoginOrRestoreSession(
          { relayBaseUrl: "https://relay.test", fetch },
          payload,
          "member@example.test",
        ),
      ).rejects.toMatchObject({
        code: "network_error",
        message: "Network request failed; the operation outcome is not confirmed",
      });
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );
  it("does not mask wrong-code or disabled-account errors with a preexisting session", async () => {
    for (const status of [403, 422]) {
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(
          json({ error: { code: "validation_failed", message: "rejected" } }, status),
        );
      await expect(
        verifyEmailLoginOrRestoreSession(
          { relayBaseUrl: "https://relay.test", fetch },
          payload,
          "member@example.test",
        ),
      ).rejects.toThrow("rejected");
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });
});
