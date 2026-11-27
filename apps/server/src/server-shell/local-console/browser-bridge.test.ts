import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createLocalConsoleServer } from "./server.js";
import { isConsoleBridgeOperation } from "./browser-bridge.js";
import { getHostLogFilePath } from "../cli/machine-local.js";
import { createProjectId } from "@tutti/shared/ids";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
async function fixture() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "tutti-studio-bridge-")));
  let time = Date.parse("2026-09-16T00:00:00Z");
  const app = createLocalConsoleServer({
    cwd,
    defaultProjectsDirectory: join(cwd, "Tenso"),
    tuttiHome: join(cwd, "home"),
    env: {},
    webStaticRoot: false,
    controlToken: "test-control",
    now: () => new Date(time),
    packageUpdateService: {
      getStatus: () =>
        Promise.resolve({
          current_version: "0.1.123",
          status: "up_to_date",
          can_update: false,
        }),
      beginUpdate: () => Promise.reject(new Error("not used")),
    },
  });
  cleanup.push(async () => {
    await app.close();
    rmSync(cwd, { recursive: true, force: true });
  });
  const host = "127.0.0.1:49999",
    origin = "https://tenso.work";
  const native = await app.inject({
    method: "POST",
    url: "/local-console/v1/access-tokens",
    headers: { host, authorization: "Bearer test-control" },
    payload: { source: "desktop", environment: {} },
  });
  const access = native.json<{ access_token: string }>().access_token;
  const call = (path: string, token?: string, body?: Record<string, unknown>, caller = origin) =>
    app.inject({
      method: "POST",
      url: `/local-console/bridge/v1${path}`,
      headers: { host, origin: caller, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { payload: body }),
    });
  const connect = async () => {
    const exchange = await call("/session", undefined, { access_token: access });
    expect(exchange.statusCode).toBe(200);
    expect(exchange.headers["set-cookie"]).toBeUndefined();
    const token = exchange.json<{ bridge_token: string }>().bridge_token;
    return token;
  };
  const ready = async (token: string) => {
    const continuation = (await call("/account", token)).json<{ access_token: string }>()
      .access_token;
    expect(
      (
        await call("/account/complete", token, {
          access_token: continuation,
          account_display_name: "Test member",
        })
      ).statusCode,
    ).toBe(200);
    return continuation;
  };
  return {
    cwd,
    app,
    call,
    connect,
    ready,
    access,
    host,
    origin,
    logPath: getHostLogFilePath(join(cwd, "home")),
    advance: (ms: number) => {
      time += ms;
    },
  };
}

describe("Studio Console bridge", () => {
  it("authenticates restore priority hints and cannot use them to launch new projects", async () => {
    const f = await fixture();
    const token = await f.connect();
    const path = `/projects/${createProjectId()}/restore-priority`;
    const input = { method: "POST", path, body: "{}" };
    expect((await f.call("/request", token, input)).statusCode).toBe(401);
    await f.ready(token);
    expect((await f.call("/request", token, input)).json()).toEqual({ status: "ok" });
    expect((await f.call("/request", token, { method: "GET", path: "/projects" })).json()).toEqual({
      projects: [],
      restoring: false,
    });
    // Unknown fields are rejected; a caller cannot force a new restore.
    expect((await f.call("/request", token, { ...input, body: '{"force":true}' })).statusCode).toBe(
      400,
    );
    expect((await f.call("/request", token, { method: "GET", path: "/projects" })).json()).toEqual({
      projects: [],
      restoring: false,
    });
    expect(isConsoleBridgeOperation("GET", path)).toBe(false);
    expect(isConsoleBridgeOperation("POST", path + "/extra")).toBe(false);
  });
  it("dispatches model changes only through an authenticated native account context", async () => {
    const f = await fixture();
    const token = await f.connect();
    const payload = {
      method: "POST",
      path: "/projects/prj_UNKNOWN/custom-endpoint",
      body: JSON.stringify({
        base_url: "https://models.example/v1",
        api_key: "private-model-key",
        model: "test-model",
      }),
    };
    expect((await f.call("/request", token, payload)).statusCode).toBe(401);
    await f.ready(token);
    const result = await f.call("/request", token, payload);
    expect(result.statusCode).toBe(422);
    expect(result.body).not.toContain("private-model-key");
    expect(readFileSync(f.logPath, "utf8")).not.toContain("private-model-key");
    expect(isConsoleBridgeOperation("GET", payload.path)).toBe(false);
    expect(isConsoleBridgeOperation("POST", payload.path + "/extra")).toBe(false);
  });
  it("requires native origin and single-use entry; cookie and account continuations cannot start a bridge", async () => {
    const f = await fixture();
    expect(
      (await f.call("/session", undefined, { access_token: f.access }, "https://evil.test"))
        .statusCode,
    ).toBe(403);
    const token = await f.connect();
    expect((await f.call("/session", undefined, { access_token: f.access })).statusCode).toBe(403);
    expect(
      (await f.call("/request", token, { method: "GET", path: "/projects" })).json<{
        error: { code: string };
      }>().error.code,
    ).toBe("bridge_account_required");
    const continuation = (await f.call("/account", token)).json<{ access_token: string }>()
      .access_token;
    expect((await f.call("/session", undefined, { access_token: continuation })).statusCode).toBe(
      403,
    );
    expect(
      (
        await f.call("/account/complete", token, {
          access_token: "a".repeat(43),
          account_display_name: "Test",
        })
      ).statusCode,
    ).toBe(400);
    await f.ready(token);
    const result = await f.call("/request", token, { method: "GET", path: "/bootstrap" });
    expect(result.json()).toMatchObject({
      csrf_token: "bridge",
      invocation: { source: "desktop" },
      account_gate: { status: "ready", account: { display_name: "Test member" } },
    });
    expect(result.headers["access-control-allow-origin"]).toBe(f.origin);
    expect(result.headers["access-control-allow-credentials"]).toBeUndefined();
    expect(
      (await f.call("/request", token, { method: "GET", path: "/projects" }, "https://evil.test"))
        .statusCode,
    ).toBe(401);
    const cookieOnly = await f.app.inject({
      method: "POST",
      url: "/local-console/bridge/v1/request",
      headers: { host: f.host, origin: f.origin, cookie: `tutti_local_console_session=${token}` },
      payload: { method: "GET", path: "/projects" },
    });
    expect(cookieOnly.statusCode).toBe(401);
    const native = await f.app.inject({
      method: "GET",
      url: "/local-console/v1/projects",
      headers: { host: f.host, cookie: `tutti_local_console_session=${token}` },
    });
    expect(native.statusCode).toBe(401);
    const log = readFileSync(f.logPath, "utf8");
    expect(log).toContain("console-bridge");
    expect(log).toContain("request_id");
    expect(log).not.toContain(f.access);
    expect(log).not.toContain(token);
    expect(log).not.toContain(continuation);
    expect(log).not.toContain("Test member");
    expect(log).not.toContain("evil.test");
  });
  it("negotiates restricted CORS, rejects unsafe operations and removes sessions on disconnect/expiry", async () => {
    const f = await fixture();
    const cors = await f.app.inject({
      method: "OPTIONS",
      url: "/local-console/bridge/v1/session",
      headers: {
        host: f.host,
        origin: f.origin,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type, authorization",
        "access-control-request-private-network": "true",
      },
    });
    expect(cors.statusCode).toBe(204);
    expect(cors.headers["access-control-allow-private-network"]).toBe("true");
    expect(
      (await f.call("/session", undefined, { access_token: f.access }, "null")).statusCode,
    ).toBe(403);
    const token = await f.connect();
    await f.ready(token);
    for (const path of [
      "/control/shutdown",
      "/session",
      "/account-continuations",
      "/projects?foo=bar",
      "/projects/../control/status",
      "https://evil.test",
      "/projects/prj_x%2Fstop",
      "/projects/prj_x/stop?x=1",
    ]) {
      expect((await f.call("/request", token, { method: "POST", path })).statusCode, path).toBe(
        400,
      );
    }
    expect(
      (
        await f.call("/request", token, {
          method: "GET",
          path: "/projects",
          headers: { arbitrary: "value" },
        })
      ).statusCode,
    ).toBe(400);
    const projects = await f.call("/request", token, { method: "GET", path: "/projects" });
    expect(projects.statusCode).toBe(200);
    expect(projects.json()).toEqual({ projects: [], restoring: false });
    expect((await f.call("/disconnect", token)).statusCode).toBe(200);
    expect((await f.call("/request", token, { method: "GET", path: "/projects" })).statusCode).toBe(
      401,
    );
    const g = await fixture();
    const expiring = await g.connect();
    await g.ready(expiring);
    g.advance(15 * 60_000);
    expect(
      (await g.call("/request", expiring, { method: "GET", path: "/heartbeat" })).statusCode,
    ).toBe(401);
  });
  it("allocates folders only after the bridge account gate and replays the same allocation", async () => {
    const f = await fixture();
    const token = await f.connect();
    const request = {
      method: "POST",
      path: "/folders/create",
      body: JSON.stringify({
        request_ref: "idem_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        display_name: "Bridge project",
      }),
    };
    expect((await f.call("/request", token, request)).statusCode).toBe(401);
    expect(existsSync(join(f.cwd, "Tenso"))).toBe(false);
    await f.ready(token);
    const result = await f.call("/request", token, request);
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({ workspace_path: join(f.cwd, "Tenso", "Bridge project") });
    expect((await f.call("/request", token, request)).json()).toEqual(result.json());
    expect(isConsoleBridgeOperation("GET", "/folders/create")).toBe(false);
    expect(isConsoleBridgeOperation("POST", "/folders/create?path=elsewhere")).toBe(false);
  });
  it("allows only bounded fixed method/path combinations", () => {
    expect(isConsoleBridgeOperation("GET", "/package-update?refresh=true")).toBe(true);
    expect(isConsoleBridgeOperation("POST", "/managed-projects/authorize")).toBe(true);
    expect(isConsoleBridgeOperation("POST", "/projects/prj_TEST123/stop")).toBe(true);
    for (const method of ["DELETE", "PATCH", "OPTIONS"])
      expect(isConsoleBridgeOperation(method, "/projects")).toBe(false);
    expect(isConsoleBridgeOperation("GET", "/projects/prj_TEST123/stop")).toBe(false);
  });
});
