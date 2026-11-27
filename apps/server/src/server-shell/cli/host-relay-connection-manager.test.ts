import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  RelayHostControlClientError,
  type RelayHostTunnelCloseResult,
  type RelayHostTunnelHandle,
} from "@tutti/relay-client";
import {
  createHostConnectionRef,
  createProjectId,
  createRelayProjectRef,
  type ProjectId,
} from "@tutti/shared/ids";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createHostRelayConnectionManager,
  type CreateHostRelayConnectionManagerOptions,
} from "./host-relay-connection-manager.js";
import { ensureMachineProjectBinding } from "./machine-local.js";
import type {
  HostLaunchRelaySummary,
  RegisteredRelayHostConnection,
} from "./relay-registration.js";
import { writeProjectIdentity } from "./project-identity.js";

const CONNECTION_TEST_TIMEOUT_MS = 30_000;

function withTempDir<T>(fn: (tempDir: string) => T | Promise<T>): Promise<T> {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-relay-manager-"));
  return Promise.resolve(fn(tempDir)).finally(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });
}

function initializeWorkspace(workspaceRoot: string, projectId: ProjectId): void {
  mkdirSync(workspaceRoot, { recursive: true });
  const result = spawnSync("git", ["init", "-b", "tutti/mainline"], {
    cwd: workspaceRoot,
    encoding: "utf8",
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error(result.stderr || "git init failed");
  }
  writeProjectIdentity(workspaceRoot, projectId);
}

class ControlledTunnel implements RelayHostTunnelHandle {
  readonly connected: Promise<void>;
  readonly closed: Promise<RelayHostTunnelCloseResult>;
  closeCalls: Array<{ code?: number; reason?: string }> = [];
  private resolveConnected!: () => void;
  private resolveClosed!: (result: RelayHostTunnelCloseResult) => void;

  constructor(connectImmediately = true) {
    this.connected = new Promise<void>((resolve) => {
      this.resolveConnected = resolve;
    });
    this.closed = new Promise<RelayHostTunnelCloseResult>((resolve) => {
      this.resolveClosed = resolve;
    });
    if (connectImmediately) {
      this.resolveConnected();
    }
  }

  open(): void {
    this.resolveConnected();
  }

  disconnect(result: RelayHostTunnelCloseResult = { code: 1006 }): void {
    this.resolveClosed(result);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({
      ...(code === undefined ? {} : { code }),
      ...(reason === undefined ? {} : { reason }),
    });
    this.resolveClosed({
      ...(code === undefined ? {} : { code }),
      ...(reason === undefined ? {} : { reason }),
    });
  }
}

function registeredConnection(options: {
  relayProjectRef: ReturnType<typeof createRelayProjectRef>;
  connectedAt: string;
  visibleJoinUrl?: string;
  expiresAt?: string;
  feishuSetup?: HostLaunchRelaySummary["feishu_setup"];
}): RegisteredRelayHostConnection {
  const summary: HostLaunchRelaySummary = {
    relay_project_ref: options.relayProjectRef,
    host_connection_ref: createHostConnectionRef(),
    ...(options.visibleJoinUrl === undefined ? {} : { join_url: options.visibleJoinUrl }),
    join_url_visibility: options.visibleJoinUrl === undefined ? "not_recoverable" : "visible_once",
    join_token_expires_at: options.expiresAt ?? "2026-07-18T00:00:00.000Z",
    join_token_reusable: true,
    tunnel_url: "ws://127.0.0.1:4370/host-control/v1/tunnel",
    connected_at: options.connectedAt,
    ...(options.feishuSetup === undefined ? {} : { feishu_setup: options.feishuSetup }),
  };
  return {
    summary,
    hostConnectionToken: `token-${summary.host_connection_ref}`,
    heartbeatIntervalMs: 15_000,
  };
}

function createFixture(options: {
  tempDir: string;
  registerConnection: CreateHostRelayConnectionManagerOptions["registerConnection"];
  connectTunnel: CreateHostRelayConnectionManagerOptions["connectTunnel"];
  retryDelaysMs?: readonly number[];
  workspaceCheckIntervalMs?: number;
  refreshJoinUrl?: CreateHostRelayConnectionManagerOptions["refreshJoinUrl"];
}) {
  const tuttiHome = join(options.tempDir, "home");
  const workspaceRoot = join(options.tempDir, "workspace");
  const projectId = createProjectId();
  initializeWorkspace(workspaceRoot, projectId);
  ensureMachineProjectBinding({
    tuttiHome,
    projectId,
    workspaceRoot,
    displayNameSnapshot: "Relay Manager",
  });
  const manager = createHostRelayConnectionManager({
    tuttiHome,
    projectId,
    workspaceRoot,
    registerConnection: options.registerConnection,
    connectTunnel: options.connectTunnel,
    retryDelaysMs: options.retryDelaysMs ?? [0, 1_000, 2_000],
    jitterRatio: 0,
    workspaceCheckIntervalMs: options.workspaceCheckIntervalMs ?? 60_000,
    ...(options.refreshJoinUrl === undefined ? {} : { refreshJoinUrl: options.refreshJoinUrl }),
  });

  return { manager, tuttiHome, workspaceRoot, projectId };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("host Relay connection manager", () => {
  it(
    "starts once for concurrent callers and stops the active tunnel",
    async () => {
      await withTempDir(async (tempDir) => {
        const relayProjectRef = createRelayProjectRef();
        const tunnel = new ControlledTunnel();
        const registrationModes: string[] = [];
        let refreshes = 0;
        const fixture = createFixture({
          tempDir,
          registerConnection: ({ joinTokenMode }) => {
            registrationModes.push(joinTokenMode);
            return Promise.resolve(
              registeredConnection({
                relayProjectRef,
                connectedAt: "2026-07-17T00:00:00.000Z",
                visibleJoinUrl: "http://127.0.0.1:4370/join/visible",
              }),
            );
          },
          connectTunnel: () => tunnel,
          refreshJoinUrl: (connection) => {
            refreshes += 1;
            return Promise.resolve({
              ...connection,
              join_url: "http://127.0.0.1:4370/join/refreshed",
            });
          },
        });

        const [first, second] = await Promise.all([
          fixture.manager.start(),
          fixture.manager.start(),
        ]);

        expect(first.host_connection_ref).toBe(second.host_connection_ref);
        expect(registrationModes).toEqual(["rotate"]);
        expect(fixture.manager.getState()).toEqual({ status: "connected", connection: first });
        const [refreshed, sameRefresh] = await Promise.all([
          fixture.manager.refreshJoinUrl(),
          fixture.manager.refreshJoinUrl(),
        ]);
        expect(refreshes).toBe(1);
        expect(refreshed.join_url).toContain("/join/refreshed");
        expect(sameRefresh).toEqual(refreshed);
        expect(fixture.manager.getState()).toEqual({
          status: "connected",
          connection: refreshed,
        });

        await fixture.manager.stop();
        expect(fixture.manager.getState()).toEqual({ status: "stopped" });
        expect(tunnel.closeCalls).toEqual([{ code: 1000, reason: "host stopping" }]);
      });
    },
    CONNECTION_TEST_TIMEOUT_MS,
  );

  it(
    "does not retry fatal registration failures",
    async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-17T00:00:00.000Z"));
      await withTempDir(async (tempDir) => {
        const relayProjectRef = createRelayProjectRef();
        const tunnels: ControlledTunnel[] = [];
        let registrations = 0;
        const fixture = createFixture({
          tempDir,
          registerConnection: () => {
            registrations += 1;
            if (registrations > 1) {
              return Promise.reject(
                new RelayHostControlClientError(
                  "relay_registration_failed",
                  "credential rejected",
                  false,
                  403,
                  "forbidden",
                ),
              );
            }
            return Promise.resolve(
              registeredConnection({
                relayProjectRef,
                connectedAt: "2026-07-17T00:00:00.000Z",
                visibleJoinUrl: "http://127.0.0.1:4370/join/visible",
              }),
            );
          },
          connectTunnel: () => {
            const tunnel = new ControlledTunnel();
            tunnels.push(tunnel);
            return tunnel;
          },
        });
        await fixture.manager.start();

        tunnels[0]?.disconnect();
        await vi.advanceTimersByTimeAsync(0);

        expect(registrations).toBe(2);
        expect(fixture.manager.getState()).toMatchObject({
          status: "unavailable",
          reason_code: "fatal_error",
          error_code: "forbidden",
        });
        await vi.advanceTimersByTimeAsync(60_000);
        expect(registrations).toBe(2);
        await fixture.manager.stop();
      });
    },
    CONNECTION_TEST_TIMEOUT_MS,
  );

  it(
    "pauses for a missing workspace and reconnects when the same project identity returns",
    async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-17T00:00:00.000Z"));
      await withTempDir(async (tempDir) => {
        const relayProjectRef = createRelayProjectRef();
        const tunnels: ControlledTunnel[] = [];
        const modes: string[] = [];
        const fixture = createFixture({
          tempDir,
          workspaceCheckIntervalMs: 100,
          registerConnection: ({ joinTokenMode }) => {
            modes.push(joinTokenMode);
            return Promise.resolve(
              registeredConnection({
                relayProjectRef,
                connectedAt: new Date().toISOString(),
                ...(modes.length === 1
                  ? { visibleJoinUrl: "http://127.0.0.1:4370/join/visible" }
                  : {}),
              }),
            );
          },
          connectTunnel: () => {
            const tunnel = new ControlledTunnel();
            tunnels.push(tunnel);
            return tunnel;
          },
        });
        await fixture.manager.start();
        rmSync(fixture.workspaceRoot, { recursive: true, force: true });

        await vi.advanceTimersByTimeAsync(100);
        expect(fixture.manager.getState()).toMatchObject({
          status: "unavailable",
          reason_code: "workspace_missing",
          next_retry_at: "2026-07-17T00:00:00.200Z",
        });
        expect(tunnels[0]?.closeCalls).toEqual([{ code: 1000, reason: "workspace unavailable" }]);

        initializeWorkspace(fixture.workspaceRoot, fixture.projectId);
        await vi.advanceTimersByTimeAsync(100);

        expect(modes).toEqual(["rotate", "reuse_active"]);
        expect(fixture.manager.getState().status).toBe("connected");
        await fixture.manager.stop();
      });
    },
    CONNECTION_TEST_TIMEOUT_MS,
  );

  it(
    "stops reconnecting when the workspace path now belongs to another project",
    async () => {
      vi.useFakeTimers();
      await withTempDir(async (tempDir) => {
        const relayProjectRef = createRelayProjectRef();
        const tunnel = new ControlledTunnel();
        let registrations = 0;
        const fixture = createFixture({
          tempDir,
          workspaceCheckIntervalMs: 100,
          registerConnection: () => {
            registrations += 1;
            return Promise.resolve(
              registeredConnection({
                relayProjectRef,
                connectedAt: "2026-07-17T00:00:00.000Z",
                visibleJoinUrl: "http://127.0.0.1:4370/join/visible",
              }),
            );
          },
          connectTunnel: () => tunnel,
        });
        await fixture.manager.start();
        rmSync(fixture.workspaceRoot, { recursive: true, force: true });
        initializeWorkspace(fixture.workspaceRoot, createProjectId());

        await vi.advanceTimersByTimeAsync(100);
        expect(fixture.manager.getState()).toMatchObject({
          status: "unavailable",
          reason_code: "workspace_replaced",
        });
        await vi.advanceTimersByTimeAsync(60_000);
        expect(registrations).toBe(1);
        await fixture.manager.stop();
      });
    },
    CONNECTION_TEST_TIMEOUT_MS,
  );

  it(
    "aborts an in-flight reconnect and cancels future retries during stop",
    async () => {
      vi.useFakeTimers();
      await withTempDir(async (tempDir) => {
        const relayProjectRef = createRelayProjectRef();
        const tunnel = new ControlledTunnel();
        let registrations = 0;
        let reconnectAborted = false;
        const fixture = createFixture({
          tempDir,
          registerConnection: ({ signal }) => {
            registrations += 1;
            if (registrations === 1) {
              return Promise.resolve(
                registeredConnection({
                  relayProjectRef,
                  connectedAt: "2026-07-17T00:00:00.000Z",
                  visibleJoinUrl: "http://127.0.0.1:4370/join/visible",
                }),
              );
            }
            return new Promise<RegisteredRelayHostConnection>((_resolve, reject) => {
              signal.addEventListener(
                "abort",
                () => {
                  reconnectAborted = true;
                  reject(new Error("aborted"));
                },
                { once: true },
              );
            });
          },
          connectTunnel: () => tunnel,
        });
        await fixture.manager.start();
        tunnel.disconnect();
        await vi.advanceTimersByTimeAsync(0);
        expect(registrations).toBe(2);

        await fixture.manager.stop();
        expect(reconnectAborted).toBe(true);
        expect(fixture.manager.getState()).toEqual({ status: "stopped" });
        await vi.advanceTimersByTimeAsync(60_000);
        expect(registrations).toBe(2);
      });
    },
    CONNECTION_TEST_TIMEOUT_MS,
  );

  it(
    "re-registers with reuse_active and preserves known visible-once capabilities",
    async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-17T00:00:00.000Z"));
      await withTempDir(async (tempDir) => {
        const relayProjectRef = createRelayProjectRef();
        const tunnels: ControlledTunnel[] = [];
        const registrationModes: string[] = [];
        const connectionRefs: string[] = [];
        let registrationAttempt = 0;
        const fixture = createFixture({
          tempDir,
          retryDelaysMs: [0, 1_000, 2_000],
          registerConnection: ({ joinTokenMode }) => {
            registrationModes.push(joinTokenMode);
            registrationAttempt += 1;
            if (registrationAttempt === 2) {
              return Promise.reject(
                new RelayHostControlClientError("relay_unavailable", "network down", true),
              );
            }
            const registered = registeredConnection({
              relayProjectRef,
              connectedAt:
                registrationAttempt === 1 ? "2026-07-17T00:00:00.000Z" : "2026-07-17T00:00:01.000Z",
              ...(registrationAttempt === 1
                ? { visibleJoinUrl: "http://127.0.0.1:4370/join/known" }
                : {}),
              feishuSetup:
                registrationAttempt === 1
                  ? {
                      state: "pairing_required",
                      pairing_code: "ABCDEFGHJKLMNPQRSTUV",
                      command: "/tenso connect ABCDEFGHJKLMNPQRSTUV",
                      expires_at: "2026-07-17T00:10:00.000Z",
                      visibility: "visible_once",
                    }
                  : {
                      state: "pairing_required",
                      expires_at: "2026-07-17T00:10:00.000Z",
                      visibility: "not_recoverable",
                    },
            });
            connectionRefs.push(registered.summary.host_connection_ref);
            return Promise.resolve(registered);
          },
          connectTunnel: () => {
            const tunnel = new ControlledTunnel();
            tunnels.push(tunnel);
            return tunnel;
          },
        });

        const initial = await fixture.manager.start();
        expect(initial.join_url).toContain("/join/known");
        tunnels[0]?.disconnect({ code: 1006, reason: "network changed" });

        await vi.advanceTimersByTimeAsync(0);
        expect(registrationAttempt).toBe(2);
        expect(fixture.manager.getState()).toMatchObject({
          status: "reconnecting",
          attempt: 2,
          next_retry_at: "2026-07-17T00:00:01.000Z",
        });

        await vi.advanceTimersByTimeAsync(999);
        expect(registrationAttempt).toBe(2);
        await vi.advanceTimersByTimeAsync(1);

        expect(registrationAttempt).toBe(3);
        expect(registrationModes).toEqual(["rotate", "reuse_active", "reuse_active"]);
        expect(connectionRefs).toHaveLength(2);
        expect(connectionRefs[0]).not.toBe(connectionRefs[1]);
        expect(fixture.manager.getState()).toMatchObject({
          status: "connected",
          connection: {
            host_connection_ref: connectionRefs[1],
            join_url: "http://127.0.0.1:4370/join/known",
            feishu_setup: {
              state: "pairing_required",
              command: "/tenso connect ABCDEFGHJKLMNPQRSTUV",
              visibility: "visible_once",
            },
          },
        });

        await fixture.manager.stop();
      });
    },
    CONNECTION_TEST_TIMEOUT_MS,
  );
});
