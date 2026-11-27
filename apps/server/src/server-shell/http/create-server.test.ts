import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createProjectId } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import { createHostServer } from "./create-server.js";
import { RelaySessionInvalidError } from "../session/relay-session-context.js";

describe("host server shell", () => {
  it("awaits the asynchronous project lifecycle during Fastify close", async () => {
    let release!: () => void;
    const lifecycleClosed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const app = createHostServer({
      logger: false,
      lifecycle: {
        close: () => lifecycleClosed,
      },
    });

    let settled = false;
    const close = app.close().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    release();
    await close;
    expect(settled).toBe(true);
  });

  it("serves a redaction-safe health response", async () => {
    const app = createHostServer({
      logger: false,
      now: () => new Date("2026-04-30T00:00:00.000Z"),
      serviceVersion: "0.1.90",
    });

    const response = await app.inject({ method: "GET", url: "/health" });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      service: "tutti-host",
      status: "ok",
      version: "0.1.90",
      time: "2026-04-30T00:00:00.000Z",
      readiness: {
        api: "ready",
        store: "not_configured",
        relay: "not_connected",
      },
    });
  });

  it("serves injected health readiness", async () => {
    const app = createHostServer({
      logger: false,
      health: {
        readiness: {
          store: () => "ready",
          relay: () => "connected",
        },
      },
      now: () => new Date("2026-04-30T00:00:00.000Z"),
    });

    const response = await app.inject({ method: "GET", url: "/health" });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      readiness: {
        store: "ready",
        relay: "connected",
      },
    });
  });

  it("normalizes validation errors into the API error envelope", async () => {
    const app = createHostServer({ logger: false });
    app.post(
      "/validation-test",
      {
        schema: {
          body: {
            type: "object",
            required: ["name"],
            properties: {
              name: { type: "string" },
            },
            additionalProperties: false,
          },
        },
      },
      () => ({ ok: true }),
    );

    const response = await app.inject({
      method: "POST",
      url: "/validation-test",
      payload: { token: "sk-proj-example-secret" },
    });
    await app.close();

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      error: {
        code: "bad_request",
        retryable: false,
      },
    });
    expect(response.body).not.toContain("sk-proj-example-secret");
  });

  it("preserves relay_session_invalid error code", async () => {
    const app = createHostServer({ logger: false });
    app.get("/session-test", () => {
      throw new RelaySessionInvalidError();
    });

    const response = await app.inject({ method: "GET", url: "/session-test" });
    await app.close();

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({
      error: {
        code: "relay_session_invalid",
        retryable: false,
      },
    });
  });

  it("protects host-local shutdown behind the runtime token", async () => {
    let shutdownRequested = false;
    let reconnectRequested = false;
    const projectId = createProjectId();
    const app = createHostServer({
      logger: false,
      localControl: {
        token: "runtime-token",
        getLaunchStatus: () => ({
          project_id: projectId,
          relay_connection: { status: reconnectRequested ? "connected" : "unavailable" },
          relay: {
            relay_project_ref: "relay_project_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            host_connection_ref: "host_connection_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            join_url: "http://127.0.0.1:4370/join/visible-token",
            join_url_visibility: "visible_once",
            tunnel_url: "ws://127.0.0.1:4370/host-control/v1/tunnel",
            connected_at: "2026-05-12T00:00:00.000Z",
            feishu_setup: {
              state: "pairing_required",
              pairing_code: "ABCDEFGHJKLMNPQRSTUV",
              command: "/tenso connect ABCDEFGHJKLMNPQRSTUV",
              expires_at: "2026-05-12T00:10:00.000Z",
              visibility: "visible_once",
            },
          },
        }),
        requestShutdown: () => {
          shutdownRequested = true;
        },
        reconnectRelay: () => {
          reconnectRequested = true;
          return Promise.resolve({
            project_id: projectId,
            relay_connection: { status: "connected" },
          });
        },
      },
    });

    const rejected = await app.inject({
      method: "POST",
      url: "/host-local/v1/shutdown",
      headers: {
        authorization: "Bearer wrong-token",
      },
    });
    const accepted = await app.inject({
      method: "POST",
      url: "/host-local/v1/shutdown",
      headers: {
        authorization: "Bearer runtime-token",
      },
    });
    const status = await app.inject({
      method: "GET",
      url: "/host-local/v1/launch-status",
      headers: {
        authorization: "Bearer runtime-token",
      },
    });
    const invite = await app.inject({
      method: "POST",
      url: "/host-local/v1/invite/rotate",
      headers: {
        authorization: "Bearer runtime-token",
      },
    });
    const rejectedReconnect = await app.inject({
      method: "POST",
      url: "/host-local/v1/relay/reconnect",
      headers: {
        authorization: "Bearer wrong-token",
      },
    });
    const reconnected = await app.inject({
      method: "POST",
      url: "/host-local/v1/relay/reconnect",
      headers: {
        authorization: "Bearer runtime-token",
      },
    });
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    await app.close();

    expect(rejected.statusCode).toBe(401);
    expect(accepted.statusCode).toBe(202);
    expect(accepted.json()).toEqual({ ok: true });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({
      project_id: projectId,
      relay: {
        relay_project_ref: "relay_project_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        join_url_visibility: "visible_once",
        feishu_setup: {
          state: "pairing_required",
          command: "/tenso connect ABCDEFGHJKLMNPQRSTUV",
        },
      },
    });
    expect(invite.statusCode).toBe(200);
    expect(invite.json()).toMatchObject({
      relay: {
        join_url: "http://127.0.0.1:4370/join/visible-token",
      },
    });
    expect(rejectedReconnect.statusCode).toBe(401);
    expect(reconnected.statusCode).toBe(200);
    expect(reconnected.json()).toMatchObject({
      project_id: projectId,
      relay_connection: { status: "connected" },
    });
    expect(reconnectRequested).toBe(true);
    expect(shutdownRequested).toBe(true);
    expect(rejected.body).not.toContain("wrong-token");
  });

  it("only accepts an idle shutdown after mutations finish and drains new writes", async () => {
    let runtimeBusy = true;
    let shutdownRequested = false;
    let enterMutation = () => {};
    let releaseMutation = () => {};
    const mutationEntered = new Promise<void>((resolve) => {
      enterMutation = resolve;
    });
    const mutationReleased = new Promise<void>((resolve) => {
      releaseMutation = resolve;
    });
    const app = createHostServer({
      logger: false,
      localControl: {
        token: "runtime-token",
        getPackageUpdateReadiness: () => (runtimeBusy ? "busy" : "ready"),
        requestIdleShutdown: () => (runtimeBusy ? "busy" : "accepted"),
        requestShutdown: () => {
          shutdownRequested = true;
        },
      },
    });
    app.post("/test-mutation", async () => {
      enterMutation();
      await mutationReleased;
      return { ok: true };
    });

    const mutation = app.inject({ method: "POST", url: "/test-mutation" });
    await mutationEntered;
    const active = await app.inject({
      method: "POST",
      url: "/host-local/v1/shutdown-if-idle",
      headers: { authorization: "Bearer runtime-token" },
    });
    expect(active.json()).toEqual({ disposition: "busy" });
    const activeReadiness = await app.inject({
      method: "GET",
      url: "/host-local/v1/package-update-readiness",
      headers: { authorization: "Bearer runtime-token" },
    });
    expect(activeReadiness.json()).toEqual({ status: "busy" });

    releaseMutation();
    expect((await mutation).statusCode).toBe(200);
    const runtimeActive = await app.inject({
      method: "POST",
      url: "/host-local/v1/shutdown-if-idle",
      headers: { authorization: "Bearer runtime-token" },
    });
    expect(runtimeActive.json()).toEqual({ disposition: "busy" });

    runtimeBusy = false;
    const ready = await app.inject({
      method: "GET",
      url: "/host-local/v1/package-update-readiness",
      headers: { authorization: "Bearer runtime-token" },
    });
    expect(ready.json()).toEqual({ status: "ready" });
    const unauthorized = await app.inject({
      method: "POST",
      url: "/host-local/v1/shutdown-if-idle",
      headers: { authorization: "Bearer wrong-token" },
    });
    expect(unauthorized.statusCode).toBe(401);

    const accepted = await app.inject({
      method: "POST",
      url: "/host-local/v1/shutdown-if-idle",
      headers: { authorization: "Bearer runtime-token" },
    });
    expect(accepted.json()).toEqual({ disposition: "accepted" });
    const draining = await app.inject({ method: "POST", url: "/test-mutation" });
    expect(draining.statusCode).toBe(409);
    expect(draining.json()).toMatchObject({ error: { code: "conflict" } });

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(shutdownRequested).toBe(true);
    await app.close();
  });

  it("protects host-local provider config and accepts project setup payloads", async () => {
    let configuredBody: unknown;
    const app = createHostServer({
      logger: false,
      localControl: {
        token: "runtime-token",
        requestShutdown: () => {},
        providerConfig: {
          get: () => ({ status: "not_configured" }),
          configure: (input) => {
            configuredBody = input;
            return Promise.resolve({
              status: "configured",
              provider: "openai",
              auth_kind: "api_key",
              redacted_key: "sk-proj...CRET",
              default_model: "gpt-5.5",
              validated_at: "2026-06-01T00:00:00.000Z",
            });
          },
        },
      },
    });

    const rejected = await app.inject({
      method: "GET",
      url: "/host-local/v1/provider/config",
      headers: { authorization: "Bearer wrong-token" },
    });
    const initial = await app.inject({
      method: "GET",
      url: "/host-local/v1/provider/config",
      headers: { authorization: "Bearer runtime-token" },
    });
    const configured = await app.inject({
      method: "POST",
      url: "/host-local/v1/provider/config",
      headers: { authorization: "Bearer runtime-token" },
      payload: {
        api_key: "sk-proj-1234567890SECRET",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-5.5",
      },
    });
    await app.close();

    expect(rejected.statusCode).toBe(401);
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual({ status: "not_configured" });
    expect(configured.statusCode).toBe(200);
    expect(configured.json()).toMatchObject({
      status: "configured",
      redacted_key: "sk-proj...CRET",
    });
    expect(configuredBody).toEqual({
      api_key: "sk-proj-1234567890SECRET",
      base_url: "https://api.openai.com/v1",
      default_model: "gpt-5.5",
    });
    expect(rejected.body).not.toContain("wrong-token");
  });

  it("protects host-local project name and trims setup updates", async () => {
    let displayName = "tutti-default";
    const app = createHostServer({
      logger: false,
      localControl: {
        token: "runtime-token",
        requestShutdown: () => {},
        project: {
          get: () => ({ display_name: displayName }),
          update: (input) => {
            displayName = input.display_name;
            return { display_name: displayName };
          },
        },
      },
    });

    const rejected = await app.inject({
      method: "GET",
      url: "/host-local/v1/project",
      headers: { authorization: "Bearer wrong-token" },
    });
    const initial = await app.inject({
      method: "GET",
      url: "/host-local/v1/project",
      headers: { authorization: "Bearer runtime-token" },
    });
    const updated = await app.inject({
      method: "POST",
      url: "/host-local/v1/project",
      headers: { authorization: "Bearer runtime-token" },
      payload: { display_name: "  Photo Portfolio  " },
    });
    const blank = await app.inject({
      method: "POST",
      url: "/host-local/v1/project",
      headers: { authorization: "Bearer runtime-token" },
      payload: { display_name: "   " },
    });
    await app.close();

    expect(rejected.statusCode).toBe(401);
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual({ display_name: "tutti-default" });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toEqual({ display_name: "Photo Portfolio" });
    expect(displayName).toBe("Photo Portfolio");
    expect(blank.statusCode).toBe(422);
    expect(blank.json()).toMatchObject({
      error: {
        code: "validation_failed",
      },
    });
    expect(rejected.body).not.toContain("wrong-token");
  });

  it("serves packaged Web static assets without shadowing API routes", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "tutti-web-static-"));
    try {
      mkdirSync(join(tempDir, "assets"), { recursive: true });
      writeFileSync(
        join(tempDir, "index.html"),
        '<div id="root"></div><script type="module" src="/assets/app.js"></script>',
        "utf8",
      );
      writeFileSync(join(tempDir, "assets", "app.js"), "console.log('tutti');\n", "utf8");
      const app = createHostServer({
        logger: false,
        now: () => new Date("2026-04-30T00:00:00.000Z"),
        webStatic: {
          root: tempDir,
        },
      });

      const fallback = await app.inject({ method: "GET", url: "/projects/example/workspace" });
      const asset = await app.inject({ method: "GET", url: "/assets/app.js" });
      const health = await app.inject({ method: "GET", url: "/health" });
      const missingApi = await app.inject({ method: "GET", url: "/api/v1/missing" });
      for (const url of [
        "/internal",
        "/internal/agent-context",
        "/internal/agent-context/references/list",
        "/internal/agent-context/references/read?path=fixture",
        "/api",
        "/host-local",
      ]) {
        for (const method of ["GET", "HEAD"] as const) {
          const missing = await app.inject({ method, url });
          expect(missing.statusCode).toBe(404);
          expect(missing.headers["content-type"]).toContain("application/json");
          expect(missing.headers["cache-control"]).toBe("no-store");
          if (method === "GET")
            expect(missing.json<{ error: { code: string } }>().error.code).toBe("not_found");
        }
      }
      await app.close();

      expect(fallback.statusCode).toBe(200);
      expect(fallback.headers["content-type"]).toContain("text/html");
      expect(fallback.body).toContain('<div id="root"></div>');
      expect(asset.statusCode).toBe(200);
      expect(asset.body).toContain("console.log('tutti')");
      expect(health.statusCode).toBe(200);
      expect(health.json()).toMatchObject({ service: "tutti-host" });
      expect(missingApi.statusCode).toBe(404);
      expect(missingApi.headers["content-type"]).toContain("application/json");
      expect(missingApi.body).not.toContain('<div id="root"></div>');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
