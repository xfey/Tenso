import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createProjectId } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import { formatCliError } from "./errors.js";
import {
  normalizeDetachedHostExecArgv,
  recordInternalHostStartupFailure,
  waitForManagedHostReady,
} from "./managed-host.js";
import { ensureMachineProjectBinding, writeMachineRuntimeEndpoint } from "./machine-local.js";

async function withTempDir<T>(fn: (tempDir: string) => T | Promise<T>): Promise<T> {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-managed-host-"));
  try {
    return await fn(tempDir);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("managed host readiness", () => {
  it("resolves the source tsx loader before changing into the project workspace", () => {
    expect(
      normalizeDetachedHostExecArgv(
        ["--conditions=development", "--import", "tsx", "--trace-warnings"],
        () => "file:///opt/tutti/node_modules/tsx/dist/loader.mjs",
      ),
    ).toEqual([
      "--conditions=development",
      "--import",
      "file:///opt/tutti/node_modules/tsx/dist/loader.mjs",
      "--trace-warnings",
    ]);
    expect(
      normalizeDetachedHostExecArgv(["--import=tsx"], () => "file:///resolved/tsx.mjs"),
    ).toEqual(["--import=file:///resolved/tsx.mjs"]);
  });

  it("accepts a connected Feishu Host without rotating a Standalone invite", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot,
        surface: "feishu",
      });
      writeMachineRuntimeEndpoint({
        tuttiHome,
        projectId,
        pid: process.pid,
        baseUrl: "http://127.0.0.1:4399",
        token: "runtime-token",
        workspaceRoot,
      });
      const requests: string[] = [];
      const fetchImpl = (input: string | URL): Promise<Response> => {
        const url = input.toString();
        requests.push(url);
        if (url.endsWith("/health")) {
          return Promise.resolve(
            Response.json({
              service: "tutti-host",
              status: "ok",
              version: "0.1.103",
              readiness: { relay: "connected" },
            }),
          );
        }
        if (url.endsWith("/host-local/v1/launch-status")) {
          return Promise.resolve(
            Response.json({
              project_id: projectId,
              relay_connection: { status: "connected" },
              relay: {
                relay_project_ref: "relay_project_01ARZ3NDEKTSV4RRFFQ69G5FAV",
                host_connection_ref: "host_connection_01ARZ3NDEKTSV4RRFFQ69G5FAV",
                join_url_visibility: "not_recoverable",
                join_token_reusable: false,
                tunnel_url: "wss://relay.example/host-control/v1/tunnel",
                connected_at: "2026-08-26T00:00:00.000Z",
                feishu_setup: {
                  state: "pairing_required",
                  pairing_code: "ABCDEFGHJKLMNPQRSTUV",
                  command: "/tenso connect ABCDEFGHJKLMNPQRSTUV",
                  expires_at: "2026-08-26T00:10:00.000Z",
                  visibility: "visible_once",
                },
              },
            }),
          );
        }
        throw new Error(`Unexpected managed Host request: ${url}`);
      };

      const result = await waitForManagedHostReady({
        tuttiHome,
        projectId,
        workspaceRoot,
        fetchImpl,
        timeoutMs: 500,
      });

      expect(result).toMatchObject({ endpoint: { project_id: projectId } });
      expect(result.feishu_setup).toMatchObject({
        state: "pairing_required",
        command: "/tenso connect ABCDEFGHJKLMNPQRSTUV",
      });
      expect(result.join_url).toBeUndefined();
      expect(requests.some((url) => url.endsWith("/host-local/v1/invite/rotate"))).toBe(false);
    });
  });

  it("preserves the current invite while waiting for an updated Host", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      writeMachineRuntimeEndpoint({
        tuttiHome,
        projectId,
        pid: process.pid,
        baseUrl: "http://127.0.0.1:4399",
        token: "runtime-token",
        workspaceRoot,
      });
      const requests: string[] = [];
      const fetchImpl = (input: string | URL): Promise<Response> => {
        const url = input.toString();
        requests.push(url);
        if (url.endsWith("/health")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                service: "tutti-host",
                status: "ok",
                version: "0.1.36",
                readiness: { relay: "connected" },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        if (url.endsWith("/host-local/v1/launch-status")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                project_id: projectId,
                relay_connection: { status: "connected" },
                relay: {
                  relay_project_ref: "relay_project_01ARZ3NDEKTSV4RRFFQ69G5FAV",
                  host_connection_ref: "host_connection_01ARZ3NDEKTSV4RRFFQ69G5FAV",
                  join_url_visibility: "not_recoverable",
                  tunnel_url: "wss://relay.example/host-control/v1/tunnel",
                  connected_at: "2026-07-28T00:00:00.000Z",
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        throw new Error(`Unexpected managed Host request: ${url}`);
      };

      const result = await waitForManagedHostReady({
        tuttiHome,
        projectId,
        workspaceRoot,
        fetchImpl,
        inviteMode: "preserve",
        timeoutMs: 500,
      });

      expect(result).toMatchObject({ endpoint: { project_id: projectId } });
      expect(result.join_url).toBeUndefined();
      expect(requests.some((url) => url.endsWith("/host-local/v1/invite/rotate"))).toBe(false);
    });
  });

  it("formats startup timeout without embedding host log tail", async () => {
    await withTempDir(async (tempDir) => {
      let caught: unknown;
      try {
        await waitForManagedHostReady({
          tuttiHome: join(tempDir, "home"),
          projectId: createProjectId(),
          workspaceRoot: join(tempDir, "workspace"),
          timeoutMs: 0,
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toMatchObject({
        code: "existing_server_unhealthy",
      });
      const output = formatCliError(caught);
      expect(output).toContain("Run `tenso logs` for details");
      expect(output).not.toContain("Recent host log");
      expect(output).not.toContain("stack");
    });
  });

  it("correlates a readiness timeout with one redacted startup attempt", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const startupAttemptRef = "host_startup_00000000-0000-4000-8000-000000000001";
      let caught: unknown;
      try {
        await waitForManagedHostReady({
          tuttiHome,
          projectId: createProjectId(),
          workspaceRoot: join(tempDir, "workspace"),
          startupAttemptRef,
          timeoutMs: 0,
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toMatchObject({
        code: "existing_server_unhealthy",
        details: { startup_attempt_ref: startupAttemptRef },
      });
      const events = readFileSync(join(tuttiHome, "logs", "host.log"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(events).toEqual([
        expect.objectContaining({
          service: "tutti-host-manager",
          component: "managed-host-startup",
          startup_attempt_ref: startupAttemptRef,
          stage: "wait",
          disposition: "timed_out",
          reason_code: "runtime_endpoint_missing",
        }),
      ]);
    });
  });

  it("records internal startup failures without paths or provider secrets", async () => {
    await withTempDir((tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const projectId = createProjectId();
      const startupAttemptRef = "host_startup_00000000-0000-4000-8000-000000000002";
      recordInternalHostStartupFailure({
        tuttiHome,
        env: {
          TUTTI_HOST_STARTUP_ATTEMPT_REF: startupAttemptRef,
          TUTTI_HOST_STARTUP_PROJECT_ID: projectId,
        },
        error: new Error(
          "Startup failed under /Users/example/private/workspace with sk-proj-example-secret",
        ),
      });

      const log = readFileSync(join(tuttiHome, "logs", "host.log"), "utf8");
      const event = JSON.parse(log) as Record<string, unknown>;
      expect(event).toMatchObject({
        startup_attempt_ref: startupAttemptRef,
        project_id: projectId,
        stage: "internal_host_run",
        disposition: "failed",
        reason_code: "host_startup_failed",
      });
      expect(log).toContain("[REDACTED:local_path]");
      expect(log).toContain("[REDACTED:provider_api_key]");
      expect(log).not.toContain("/Users/example/private/workspace");
      expect(log).not.toContain("sk-proj-example-secret");
    });
  });
});
it("waits for the current connection before rotating an invite or accepting stale Relay metadata", async () => {
  await withTempDir(async (home) => {
    const projectId = createProjectId();
    ensureMachineProjectBinding({ tuttiHome: home, projectId, workspaceRoot: home });
    writeMachineRuntimeEndpoint({
      tuttiHome: home,
      projectId,
      workspaceRoot: home,
      pid: process.pid,
      baseUrl: "http://127.0.0.1:4399",
      token: "fixture-token",
    });
    let reads = 0;
    let rotations = 0;
    const result = await waitForManagedHostReady({
      tuttiHome: home,
      projectId,
      workspaceRoot: home,
      timeoutMs: 2000,
      fetchImpl: async (url) => {
        await Promise.resolve();
        if (String(url).endsWith("/health"))
          return Response.json({ service: "tutti-host", status: "ok" });
        if (String(url).endsWith("/launch-status")) {
          reads++;
          return Response.json({
            relay_connection: { status: reads === 1 ? "reconnecting" : "connected" },
            relay: reads === 1 ? { join_url: "https://stale.invalid" } : {},
          });
        }
        rotations++;
        expect(reads).toBe(2);
        return Response.json({
          relay_connection: { status: "connected" },
          relay: { join_url: "https://fixture.invalid/current" },
        });
      },
    });
    expect(result.join_url).toBe("https://fixture.invalid/current");
    expect(rotations).toBe(1);
  });
});
