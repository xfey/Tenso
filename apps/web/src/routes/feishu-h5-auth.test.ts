import { describe, expect, it, vi } from "vitest";

import {
  FEISHU_H5_AUTHORIZATION_SCOPES,
  FeishuH5AuthorizationError,
  requestFeishuH5AuthorizationCode,
  type FeishuH5Client,
  type FeishuH5Sdk,
} from "./feishu-h5-auth.js";

function bridge(options: { result?: { code?: unknown; state?: unknown }; fail?: boolean }): {
  sdk: FeishuH5Sdk;
  client: FeishuH5Client;
} {
  return {
    sdk: {
      ready: (callback) => callback(),
      error: vi.fn(),
    },
    client: {
      requestAccess: (request) => {
        expect(request.appID).toBe("cli_fixture");
        expect(request.scopeList).toEqual(FEISHU_H5_AUTHORIZATION_SCOPES);
        expect(request.state).toBe("state_fixture");
        if (options.fail === true) {
          request.fail({ errno: 1 });
        } else {
          request.success(options.result ?? { code: "code_fixture", state: "state_fixture" });
        }
      },
    },
  };
}

describe("Feishu H5 authorization bridge", () => {
  it("requests the least-privilege conversation membership scope and exact state", async () => {
    await expect(
      requestFeishuH5AuthorizationCode(
        { appId: "cli_fixture", state: "state_fixture" },
        bridge({}),
      ),
    ).resolves.toBe("code_fixture");
  });

  it("requests an explicit scope without falling back to the scope-less legacy API", async () => {
    const requestAuthCode = vi.fn();
    const requestAccess = vi.fn(
      (request: Parameters<NonNullable<FeishuH5Client["requestAccess"]>>[0]) => {
        expect(request.scopeList).toEqual(["docx:document:readonly", "offline_access"]);
        request.fail({ errno: 103 });
      },
    );

    const error = await requestFeishuH5AuthorizationCode(
      {
        appId: "cli_fixture",
        state: "state_fixture",
        scopes: ["docx:document:readonly", "offline_access"],
        allowLegacyFallback: false,
      },
      { client: { requestAccess, requestAuthCode } },
    ).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ code: "request_failed", stage: "request_access" });
    expect(requestAccess).toHaveBeenCalledOnce();
    expect(requestAuthCode).not.toHaveBeenCalled();
  });

  it("accepts the official success shape when Feishu omits the optional state echo", async () => {
    await expect(
      requestFeishuH5AuthorizationCode(
        { appId: "cli_fixture", state: "state_fixture" },
        bridge({ result: { code: "code_fixture" } }),
      ),
    ).resolves.toBe("code_fixture");
  });

  it("falls back to requestAuthCode only when requestAccess is unavailable or unsupported", async () => {
    for (const client of [
      {
        requestAuthCode: vi.fn(
          (request: Parameters<NonNullable<FeishuH5Client["requestAuthCode"]>>[0]) =>
            request.success({ code: "legacy_code" }),
        ),
      },
      {
        requestAccess: vi.fn(
          (request: Parameters<NonNullable<FeishuH5Client["requestAccess"]>>[0]) =>
            request.fail({ errno: 103 }),
        ),
        requestAuthCode: vi.fn(
          (request: Parameters<NonNullable<FeishuH5Client["requestAuthCode"]>>[0]) =>
            request.success({ code: "legacy_code" }),
        ),
      },
    ] satisfies FeishuH5Client[]) {
      await expect(
        requestFeishuH5AuthorizationCode(
          { appId: "cli_fixture", state: "state_fixture" },
          { client },
        ),
      ).resolves.toBe("legacy_code");
      expect(client.requestAuthCode).toHaveBeenCalledOnce();
    }
  });

  it("preserves requestAccess failures instead of masking them with the legacy API", async () => {
    const requestAuthCode = vi.fn(
      (request: Parameters<NonNullable<FeishuH5Client["requestAuthCode"]>>[0]) =>
        request.fail({ errno: 2602002 }),
    );
    const error = await requestFeishuH5AuthorizationCode(
      { appId: "cli_fixture", state: "state_fixture" },
      {
        client: {
          requestAccess: (request) =>
            request.fail({
              errno: 2700002,
              errCode: 20009,
              errString: "Authorization failed\nfor this application",
            }),
          requestAuthCode,
        },
      },
    ).catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      code: "request_failed",
      stage: "request_access",
      errno: 2700002,
      platformDetail: "errCode 20009 · Authorization failed for this application",
    });
    expect(requestAuthCode).not.toHaveBeenCalled();
  });

  it("bounds platform diagnostics and strips control characters", async () => {
    const error = await requestFeishuH5AuthorizationCode(
      { appId: "cli_fixture", state: "state_fixture" },
      {
        client: {
          requestAccess: (request) =>
            request.fail({ errno: 2700002, errString: `detail\u0000${"x".repeat(240)}` }),
        },
      },
    ).catch((caught: unknown) => caught);

    if (!(error instanceof FeishuH5AuthorizationError)) {
      throw error;
    }
    expect(error.platformDetail).toHaveLength(180);
    expect(error.platformDetail).not.toContain("\u0000");
    expect(error.platformDetail).toMatch(/\.\.\.$/u);
  });

  it("waits for h5sdk.ready before calling requestAccess", async () => {
    let ready: (() => void) | undefined;
    const requestAccess = vi.fn(
      (request: Parameters<NonNullable<FeishuH5Client["requestAccess"]>>[0]) =>
        request.success({ code: "code_fixture", state: "state_fixture" }),
    );
    const result = requestFeishuH5AuthorizationCode(
      { appId: "cli_fixture", state: "state_fixture" },
      {
        sdk: {
          ready: (callback) => {
            ready = callback;
          },
          error: vi.fn(),
        },
        client: { requestAccess },
      },
    );

    expect(requestAccess).not.toHaveBeenCalled();
    ready?.();
    await expect(result).resolves.toBe("code_fixture");
    expect(requestAccess).toHaveBeenCalledOnce();
  });

  it("keeps a bounded errno when the SDK or legacy request rejects authorization", async () => {
    const sdkError = await requestFeishuH5AuthorizationCode(
      { appId: "cli_fixture", state: "state_fixture" },
      {
        sdk: {
          ready: vi.fn(),
          error: (callback) => callback({ errno: 2700002 }),
        },
        client: {},
      },
    ).catch((caught: unknown) => caught);
    expect(sdkError).toMatchObject({ code: "request_failed", stage: "sdk", errno: 2700002 });

    const legacyError = await requestFeishuH5AuthorizationCode(
      { appId: "cli_fixture", state: "state_fixture" },
      {
        client: {
          requestAuthCode: (request) => request.fail({ errno: 106 }),
        },
      },
    ).catch((caught: unknown) => caught);
    expect(legacyError).toMatchObject({
      code: "request_failed",
      stage: "request_auth_code",
      errno: 106,
    });
  });

  it("rejects missing code, failed access, and mismatched state with stable errors", async () => {
    for (const [input, code] of [
      [{ result: { state: "state_fixture" } }, "request_failed"],
      [{ fail: true }, "request_failed"],
      [{ result: { code: "code_fixture", state: "wrong" } }, "state_mismatch"],
    ] as const) {
      const error = await requestFeishuH5AuthorizationCode(
        { appId: "cli_fixture", state: "state_fixture" },
        bridge(input),
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(FeishuH5AuthorizationError);
      expect(error).toMatchObject({ code });
    }
  });
});
