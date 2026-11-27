import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { createIdempotencyKey } from "@tutti/shared/ids";
import { registerLocalConsoleManagedProjectRoutes } from "./managed-project-routes.js";
import type { LocalConsoleManagedProjectService } from "./managed-project-service.js";
import type { ReadLocalConsoleSession } from "./session.js";
import { getHostLogFilePath } from "../cli/machine-local.js";

it("credit read uses private context, rejects body/query identity, and does not return a switched context's balance", async () => {
  const tuttiHome = mkdtempSync(join(tmpdir(), "tutti-usage-routes-"));
  const app = Fastify({ logger: false });
  const session: ReadLocalConsoleSession = {
    accountReady: true,
    csrfToken: "fixture",
    accountHandoff: { token: "private-console-fixture", expires_at: "2026-09-14T00:00:00Z" },
    context: { source: "desktop", environment: {} },
  };
  const usage = {
    state: "ready",
    unit: "newapi_quota",
    remaining: 12345,
    used: 0,
    request_count: 0,
  };
  const readAccountUsage = vi.fn(() => Promise.resolve(usage));
  const requireSession = vi.fn(() => session);
  registerLocalConsoleManagedProjectRoutes(app, {
    service: { readAccountUsage } as unknown as LocalConsoleManagedProjectService,
    tuttiHome,
    requireSession,
  });
  const url = "/local-console/v1/account/managed-usage";
  try {
    expect(
      (await app.inject({ method: "POST", url, payload: { account_ref: "forged" } })).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: "POST", url: url + "?token=forged", payload: {} })).statusCode,
    ).toBe(400);
    expect(readAccountUsage).not.toHaveBeenCalled();
    const result = await app.inject({ method: "POST", url, payload: {} });
    expect(result.json()).toEqual(usage);
    expect(readAccountUsage).toHaveBeenCalledExactlyOnceWith(
      session.context,
      "private-console-fixture",
    );
    expect(requireSession).toHaveBeenLastCalledWith(expect.anything(), true);
    requireSession
      .mockReturnValueOnce(session)
      .mockReturnValueOnce({
        ...session,
        accountHandoff: { token: "different", expires_at: "2026-09-16T00:00:00Z" },
      });
    const switched = await app.inject({ method: "POST", url, payload: {} });
    expect(switched.json()).toHaveProperty("error.code", "console_setup_access_invalid");
    expect(switched.body).not.toContain("12345");
    expect(readFileSync(getHostLogFilePath(tuttiHome), "utf8")).not.toContain(
      "private-console-fixture",
    );
  } finally {
    await app.close();
    rmSync(tuttiHome, { recursive: true, force: true });
  }
});

it("takes setup identity only from the authenticated private context and rejects browser injection", async () => {
  const tuttiHome = mkdtempSync(join(tmpdir(), "tutti-confirm-routes-"));
  const app = Fastify({ logger: false });
  const session: ReadLocalConsoleSession = {
    accountReady: true,
    csrfToken: "fixture",
    accountHandoff: { token: "private-console-fixture", expires_at: "2026-09-14T00:00:00Z" },
    context: { source: "desktop", environment: {} },
  };
  const authorize = vi.fn(() => Promise.resolve({ state: "fixture" }));
  const requireSession = vi.fn(() => session);
  registerLocalConsoleManagedProjectRoutes(app, {
    service: { authorize } as unknown as LocalConsoleManagedProjectService,
    tuttiHome,
    requireSession,
  });
  const body = { request_ref: createIdempotencyKey(), trial_consent: "trial-project-v1" };
  const url = "/local-console/v1/managed-projects/authorize";
  try {
    for (const payload of [
      { request_ref: body.request_ref },
      { ...body, trial_consent: "payment" },
      { ...body, console_token: "forged" },
      { ...body, account_ref: "forged" },
    ]) {
      expect((await app.inject({ method: "POST", url, payload })).statusCode).toBe(400);
    }
    expect(
      (await app.inject({ method: "POST", url: url + "?account=forged", payload: body }))
        .statusCode,
    ).toBe(400);
    expect(authorize).not.toHaveBeenCalled();
    const confirmed = await app.inject({ method: "POST", url, payload: body });
    expect(confirmed.statusCode).toBe(200);
    expect(requireSession).toHaveBeenLastCalledWith(expect.anything(), true);
    expect(authorize).toHaveBeenCalledExactlyOnceWith(
      body.request_ref,
      session.context,
      "private-console-fixture",
    );
    // The old Feishu handoff expiry is not the independent Relay setup expiry.
    expect(confirmed.body).not.toContain("private-console-fixture");
    expect(readFileSync(getHostLogFilePath(tuttiHome), "utf8")).not.toContain(
      "private-console-fixture",
    );
  } finally {
    await app.close();
    rmSync(tuttiHome, { recursive: true, force: true });
  }
});
