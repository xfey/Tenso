import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  RelayHostControlClientError,
  type RelayHostTunnelCloseResult,
  type RelayHostTunnelHandle,
} from "@tutti/relay-client";
import {
  createProjectId,
  createHostConnectionRef,
  createIdempotencyKey,
  createRelayProjectRef,
} from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import { readMainChatMessageWindow } from "../../collaboration-state/index.js";
import { createHostServer } from "../http/create-server.js";
import {
  formatLaunchLifecycleResult,
  startLaunchProject,
  type StartLaunchProjectOptions,
} from "./host-lifecycle.js";
import {
  getMachineRuntimeEndpointPath,
  getProjectLocalStoreRoot,
  readMachineProjectBinding,
  readMachineRuntimeEndpoint,
  writeMachineRuntimeEndpoint,
} from "./machine-local.js";
import { HOST_SERVER_VERSION } from "./host-server-runtime.js";
import { readProjectIdentity, writeProjectIdentity } from "./project-identity.js";

const HOST_LIFECYCLE_TEST_TIMEOUT_MS = 60_000;
const HOST_LIFECYCLE_TAKEOVER_TEST_TIMEOUT_MS = 60_000;

async function withTempDir<T>(fn: (tempDir: string) => T | Promise<T>): Promise<T> {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-host-lifecycle-"));
  try {
    return await fn(tempDir);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

async function getFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      server.close((error) => {
        if (error !== undefined) {
          reject(error);
          return;
        }

        resolve(address.port);
      });
    });
  });
}

function createWorkspace(root: string): void {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "README.md"), "# Target\n", "utf8");
}

function git(workspaceRoot: string, args: readonly string[]): string {
  const result = spawnSync("git", args, {
    cwd: workspaceRoot,
    encoding: "utf8",
    shell: false,
  });

  if (result.status !== 0) {
    throw new Error(result.stderr);
  }

  return result.stdout.trim();
}

function initializeWorkspaceIdentity(workspaceRoot: string, projectId = createProjectId()) {
  git(workspaceRoot, ["init", "-b", "tutti/mainline"]);
  writeProjectIdentity(workspaceRoot, projectId);
  return projectId;
}

const defaultRegisterRelayHostConnection: NonNullable<
  StartLaunchProjectOptions["registerRelayHostConnection"]
> = (input) => {
  const relayProjectRef = createRelayProjectRef();
  const surfaceProfile = input.surfaceProfile ?? { kind: "standalone", version: 1 };
  return Promise.resolve({
    command_id: input.commandId ?? createIdempotencyKey(),
    disposition: { kind: "registered" },
    result: {
      relay_project: {
        relay_project_ref: relayProjectRef,
        display_name: input.displayName,
        host_status: "online",
        surface_profile: surfaceProfile,
      },
      host_connection: {
        host_connection_ref: createHostConnectionRef(),
        relay_project_ref: relayProjectRef,
        status: "registered",
        heartbeat_interval_ms: 15000,
        tunnel_url: new URL("/host-control/v1/tunnel", input.relayUrl).toString(),
        connected_at: input.issuedAt?.toISOString() ?? "2026-05-12T00:00:00.000Z",
      },
      ...(surfaceProfile.kind === "standalone"
        ? {
            join_token: {
              join_url: new URL("/join/visible-token", input.relayUrl).toString(),
              expires_at: "2026-05-13T00:00:00.000Z",
              reusable: true,
              state: "active" as const,
              visibility: "visible_once" as const,
            },
          }
        : {}),
      host_connection_token: "host-connection-token",
    },
  });
};

async function startTestLaunch(options: {
  workspaceRoot: string;
  tuttiHome: string;
  port?: number;
  yes?: boolean;
  confirm?: StartLaunchProjectOptions["confirm"];
  registerRelayHostConnection?: StartLaunchProjectOptions["registerRelayHostConnection"];
  connectRelayHostTunnel?: StartLaunchProjectOptions["connectRelayHostTunnel"];
  reconnectWaitMs?: number;
  fetch?: StartLaunchProjectOptions["fetch"];
  projectSurface?: StartLaunchProjectOptions["projectSurface"];
}) {
  const env: NodeJS.ProcessEnv = {
    TUTTI_HOME: options.tuttiHome,
    TUTTI_RELAY_URL: "http://127.0.0.1:4370",
  };
  if (options.port !== undefined) {
    env.TUTTI_HOST_ENDPOINT_PORT = String(options.port);
  }

  const launchOptions: StartLaunchProjectOptions = {
    workspacePath: options.workspaceRoot,
    yes: options.yes ?? true,
    env,
    createServer: (serverOptions = {}) =>
      createHostServer({
        ...serverOptions,
        logger: false,
      }),
    connectRelayHostTunnel:
      options.connectRelayHostTunnel ??
      (() => {
        let resolveClosed!: (result: RelayHostTunnelCloseResult) => void;
        const closed = new Promise<RelayHostTunnelCloseResult>((resolve) => {
          resolveClosed = resolve;
        });
        return {
          connected: Promise.resolve(),
          closed,
          close: () => {
            resolveClosed({});
          },
        };
      }),
    registerRelayHostConnection:
      options.registerRelayHostConnection ?? defaultRegisterRelayHostConnection,
    ...(options.reconnectWaitMs === undefined ? {} : { reconnectWaitMs: options.reconnectWaitMs }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.projectSurface === undefined ? {} : { projectSurface: options.projectSurface }),
  };
  if (options.confirm !== undefined) {
    launchOptions.confirm = options.confirm;
  }

  return await startLaunchProject(launchOptions);
}

function createControlledTunnel(connectImmediately: boolean): RelayHostTunnelHandle & {
  open: () => void;
  disconnect: () => void;
} {
  let resolveConnected!: () => void;
  let resolveClosed!: (result: RelayHostTunnelCloseResult) => void;
  const connected = new Promise<void>((resolve) => {
    resolveConnected = resolve;
  });
  const closed = new Promise<RelayHostTunnelCloseResult>((resolve) => {
    resolveClosed = resolve;
  });
  if (connectImmediately) {
    resolveConnected();
  }

  return {
    connected,
    closed,
    open: resolveConnected,
    disconnect: () => {
      resolveClosed({ code: 1006, reason: "network changed" });
    },
    close: (code = 1000, reason = "closed") => {
      resolveClosed({ code, reason });
    },
  };
}

async function waitForCondition(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const startedAt = Date.now();
  while (!condition()) {
    if (Date.now() - startedAt >= timeoutMs) {
      throw new Error("condition was not met before timeout");
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 10);
    });
  }
}

describe("launch host lifecycle", () => {
  it(
    "starts a Feishu project without exposing Standalone join guidance",
    async () => {
      await withTempDir(async (tempDir) => {
        const workspaceRoot = join(tempDir, "feishu-workspace");
        const tuttiHome = join(tempDir, "home");
        createWorkspace(workspaceRoot);

        const result = await startTestLaunch({
          workspaceRoot,
          tuttiHome,
          projectSurface: "feishu",
        });
        expect(result.kind).toBe("hosting");
        if (result.kind !== "hosting") {
          return;
        }

        expect(
          readMachineProjectBinding(tuttiHome, result.summary.project_id)?.surface_profile,
        ).toEqual({ kind: "feishu", version: 1 });
        expect(result.summary.relay).toMatchObject({
          surface_profile: { kind: "feishu", version: 1 },
          join_url_visibility: "not_recoverable",
          join_token_reusable: false,
        });
        expect(result.summary.relay?.join_url).toBeUndefined();
        const output = formatLaunchLifecycleResult(result);
        expect(output).toContain("Collaboration surface: Feishu");
        expect(output).not.toContain("Join URL:");
        expect(output).not.toContain("rotate a fresh invite");

        await expect(
          startTestLaunch({
            workspaceRoot,
            tuttiHome,
            projectSurface: "standalone",
          }),
        ).rejects.toMatchObject({ code: "project_surface_conflict" });

        const existing = await startTestLaunch({
          workspaceRoot,
          tuttiHome,
          projectSurface: "feishu",
        });
        expect(existing.kind).toBe("connected");
        expect(existing.summary.surface_profile).toEqual({ kind: "feishu", version: 1 });
        expect(formatLaunchLifecycleResult(existing)).toContain("Collaboration surface: Feishu");
        expect(formatLaunchLifecycleResult(existing)).not.toContain("Join URL:");

        await result.host.close();
      });
    },
    HOST_LIFECYCLE_TEST_TIMEOUT_MS,
  );

  it(
    "starts a foreground host server, writes runtime endpoint, and cleans it on close",
    async () => {
      await withTempDir(async (tempDir) => {
        const workspaceRoot = join(tempDir, "workspace");
        const tuttiHome = join(tempDir, "home");
        createWorkspace(workspaceRoot);

        const result = await startTestLaunch({ workspaceRoot, tuttiHome });
        expect(result.kind).toBe("hosting");
        if (result.kind !== "hosting") {
          return;
        }

        const endpoint = readMachineRuntimeEndpoint(tuttiHome, result.summary.project_id);
        const actualPort = Number(new URL(result.summary.local_diagnostic_endpoint).port);
        expect(result.summary.status).toBe("created");
        expect(actualPort).toBeGreaterThan(0);
        expect(result.summary.local_diagnostic_endpoint).not.toBe("http://127.0.0.1:0");
        expect(endpoint).toMatchObject({
          base_url: result.summary.local_diagnostic_endpoint,
          workspace_root: workspaceRoot,
        });
        expect(result.host.store.database_path).toBe(
          join(tuttiHome, "projects", result.summary.project_id, "tutti.sqlite"),
        );
        expect(result.host.log_file_path).toBe(join(tuttiHome, "logs", "host.log"));
        expect(existsSync(result.host.log_file_path)).toBe(true);
        expect(existsSync(result.host.store.database_path)).toBe(true);
        expect(result.host.store.metadata.project_id).toBe(result.summary.project_id);
        const health = await result.host.app.inject({ method: "GET", url: "/health" });
        expect(health.statusCode).toBe(200);
        expect(health.json()).toMatchObject({ version: HOST_SERVER_VERSION });
        const welcomeMessages = readMainChatMessageWindow(result.host.store.db).items;
        expect(welcomeMessages).toHaveLength(1);
        expect(welcomeMessages[0]).toMatchObject({
          author: { kind: "agent", ref: "tutti", display_name: "Tenso" },
          message_kind: "agent_text",
          refs: { scratchpad_source: "exclude" },
        });
        expect(welcomeMessages[0]?.body).toContain("Welcome to workspace 👋");
        expect(welcomeMessages[0]?.body).toContain("click Run");
        expect(result.host.store.applied_migrations.map((migration) => migration.version)).toEqual([
          "0001_init",
          "0002_allow_sealed_round_successor_note",
          "0003_drop_scratchpad_source_message_refs",
          "0004_read_state",
          "0005_provider_usage",
          "0006_scratchpad_source_state",
          "0007_workspace_signal_read_state_scopes",
          "0008_provider_usage_anchors",
          "0009_project_timeline_events",
          "0010_project_brief",
          "0011_message_author_avatar",
          "0012_scratchpad_receipts",
          "0013_scratchpad_receipt_sources",
          "0014_scratchpad_task_compile_context",
          "0015_control_plane_intents",
          "0016_external_source_mappings",
          "0017_platform_outbound_intents",
          "0018_platform_outbound_events",
          "0019_platform_outbound_card_content",
          "0020_managed_reference_sources",
          "0021_external_reference_reads",
          "0022_clarification_projection_cursors",
          "0023_communication_language",
          "0024_chat_requests",
          "0025_task_compile_requests",
          "0026_context_sync_and_chat_locale",
          "0027_task_compile_provider_failure",
          "0028_collaboration_lifecycle",
          "0029_platform_answer_segments",
          "0030_procedure_failure_diagnostics",
          "0031_project_notifications",
        ]);
        const output = formatLaunchLifecycleResult(result);
        expect(output.split("\n")).toHaveLength(4);
        expect(output).toContain("Tenso is running. Press Ctrl-C to stop.");
        expect(output).toContain(
          `Setup URL: ${result.summary.local_diagnostic_endpoint}/setup?token=`,
        );
        expect(output).toContain("Join URL: http://127.0.0.1:4370/join/visible-token");
        expect(output).toContain("Join link valid until: 2026-05-13T00:00:00.000Z");
        expect(output).not.toContain("Provider:");
        expect(output).not.toContain("Workspace:");
        expect(output).not.toContain("Local diagnostic endpoint:");
        expect(formatLaunchLifecycleResult(result, { hyperlinks: true })).toContain("\u001B]8;;");
        expect(
          readMachineProjectBinding(tuttiHome, result.summary.project_id)?.relay_project_ref,
        ).toBe(result.summary.relay?.relay_project_ref);

        await result.host.close();
        expect(
          existsSync(getMachineRuntimeEndpointPath(tuttiHome, result.summary.project_id)),
        ).toBe(false);
      });
    },
    HOST_LIFECYCLE_TEST_TIMEOUT_MS,
  );

  it(
    "connects to an existing host for the same workspace without validating provider again",
    async () => {
      await withTempDir(async (tempDir) => {
        const workspaceRoot = join(tempDir, "workspace");
        const tuttiHome = join(tempDir, "home");
        const port = await getFreePort();
        createWorkspace(workspaceRoot);

        const first = await startTestLaunch({ workspaceRoot, tuttiHome, port });
        expect(first.kind).toBe("hosting");
        if (first.kind !== "hosting") {
          return;
        }

        const second = await startTestLaunch({
          workspaceRoot,
          tuttiHome,
          port,
        });

        expect(second.kind).toBe("connected");
        expect(second.summary.status).toBe("connected");
        expect(second.summary.relay?.join_url).toBe(first.summary.relay?.join_url);
        expect(formatLaunchLifecycleResult(second)).toContain("Tenso is already running.");
        expect(formatLaunchLifecycleResult(second)).toContain(first.summary.relay?.join_url ?? "");
        expect(formatLaunchLifecycleResult(second).split("\n")).toHaveLength(4);

        await first.host.close();
      });
    },
    HOST_LIFECYCLE_TEST_TIMEOUT_MS,
  );

  it(
    "keeps the host running and restores Relay health after an unexpected tunnel close",
    async () => {
      await withTempDir(async (tempDir) => {
        const workspaceRoot = join(tempDir, "workspace");
        const tuttiHome = join(tempDir, "home");
        createWorkspace(workspaceRoot);
        const tunnels: Array<ReturnType<typeof createControlledTunnel>> = [];
        const registrationModes: Array<string | undefined> = [];
        const commandIds: string[] = [];
        const hostConnectionRefs: string[] = [];
        const tunnelHeartbeatIntervals: number[] = [];
        const register: NonNullable<
          StartLaunchProjectOptions["registerRelayHostConnection"]
        > = async (input) => {
          registrationModes.push(input.joinToken?.mode);
          commandIds.push(input.commandId ?? "missing");
          const response = await defaultRegisterRelayHostConnection(input);
          const hostConnectionRef = response.result?.host_connection.host_connection_ref;
          if (hostConnectionRef !== undefined) {
            hostConnectionRefs.push(hostConnectionRef);
          }
          if (
            input.joinToken?.mode === "reuse_active" &&
            response.result?.join_token !== undefined
          ) {
            const joinToken = { ...response.result.join_token };
            delete joinToken.join_url;
            response.result.join_token = {
              ...joinToken,
              visibility: "not_recoverable",
            };
          }
          return response;
        };

        const result = await startTestLaunch({
          workspaceRoot,
          tuttiHome,
          registerRelayHostConnection: register,
          connectRelayHostTunnel: (tunnelOptions) => {
            tunnelHeartbeatIntervals.push(tunnelOptions.heartbeatIntervalMs);
            const tunnel = createControlledTunnel(tunnels.length === 0);
            tunnels.push(tunnel);
            return tunnel;
          },
        });
        expect(result.kind).toBe("hosting");
        if (result.kind !== "hosting") {
          return;
        }
        const initialJoinUrl = result.summary.relay?.join_url;
        expect(initialJoinUrl).toContain("/join/visible-token");

        tunnels[0]?.disconnect();
        await waitForCondition(() => tunnels.length === 2);
        const reconnectingHealth = await result.host.app.inject({ method: "GET", url: "/health" });
        expect(reconnectingHealth.json()).toMatchObject({
          readiness: { relay: "not_connected" },
        });
        const reconnectingStatus = await result.host.app.inject({
          method: "GET",
          url: "/host-local/v1/launch-status",
          headers: {
            authorization: `Bearer ${result.host.runtime_endpoint.token}`,
          },
        });
        expect(reconnectingStatus.json()).toMatchObject({
          project_id: result.summary.project_id,
          relay_connection: { status: "reconnecting" },
        });

        tunnels[1]?.open();
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
        const connectedHealth = await result.host.app.inject({ method: "GET", url: "/health" });
        expect(connectedHealth.json()).toMatchObject({ readiness: { relay: "connected" } });
        const connectedStatus = await result.host.app.inject({
          method: "GET",
          url: "/host-local/v1/launch-status",
          headers: {
            authorization: `Bearer ${result.host.runtime_endpoint.token}`,
          },
        });
        expect(connectedStatus.json()).toMatchObject({
          relay_connection: { status: "connected" },
          relay: {
            host_connection_ref: hostConnectionRefs[1],
            join_url: initialJoinUrl,
          },
        });
        expect(registrationModes).toEqual(["rotate", "reuse_active"]);
        expect(tunnelHeartbeatIntervals).toEqual([15_000, 15_000]);
        expect(commandIds[0]).not.toBe(commandIds[1]);
        expect(
          existsSync(getMachineRuntimeEndpointPath(tuttiHome, result.summary.project_id)),
        ).toBe(true);

        await result.host.close();
      });
    },
    HOST_LIFECYCLE_TEST_TIMEOUT_MS,
  );

  it(
    "reuses the existing host when repeated launch manually recovers a fatal Relay disconnect",
    async () => {
      await withTempDir(async (tempDir) => {
        const workspaceRoot = join(tempDir, "workspace");
        const tuttiHome = join(tempDir, "home");
        createWorkspace(workspaceRoot);
        const relayProjectRef = createRelayProjectRef();
        const tunnels: Array<ReturnType<typeof createControlledTunnel>> = [];
        const registrationModes: Array<string | undefined> = [];
        const commandIds: string[] = [];
        const hostConnectionRefs: string[] = [];
        let registrations = 0;
        const register: NonNullable<
          StartLaunchProjectOptions["registerRelayHostConnection"]
        > = async (input) => {
          registrations += 1;
          registrationModes.push(input.joinToken?.mode);
          commandIds.push(input.commandId ?? "missing");
          if (registrations === 2) {
            throw new RelayHostControlClientError(
              "relay_registration_failed",
              "credential rejected",
              false,
              403,
              "forbidden",
            );
          }
          const response = await defaultRegisterRelayHostConnection(input);
          if (response.result !== undefined) {
            response.result.relay_project.relay_project_ref = relayProjectRef;
            response.result.host_connection.relay_project_ref = relayProjectRef;
            hostConnectionRefs.push(response.result.host_connection.host_connection_ref);
            if (
              input.joinToken?.mode === "reuse_active" &&
              response.result.join_token !== undefined
            ) {
              const joinToken = { ...response.result.join_token };
              delete joinToken.join_url;
              response.result.join_token = {
                ...joinToken,
                visibility: "not_recoverable",
              };
            }
          }
          return response;
        };
        const connectTunnel: NonNullable<
          StartLaunchProjectOptions["connectRelayHostTunnel"]
        > = () => {
          const tunnel = createControlledTunnel(true);
          tunnels.push(tunnel);
          return tunnel;
        };

        const first = await startTestLaunch({
          workspaceRoot,
          tuttiHome,
          registerRelayHostConnection: register,
          connectRelayHostTunnel: connectTunnel,
        });
        expect(first.kind).toBe("hosting");
        if (first.kind !== "hosting") {
          return;
        }
        const initialEndpoint = readMachineRuntimeEndpoint(tuttiHome, first.summary.project_id);
        const initialJoinUrl = first.summary.relay?.join_url;
        tunnels[0]?.disconnect();
        await waitForCondition(() => registrations === 2);
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
        const unavailableStatus = await first.host.app.inject({
          method: "GET",
          url: "/host-local/v1/launch-status",
          headers: { authorization: `Bearer ${first.host.runtime_endpoint.token}` },
        });
        expect(unavailableStatus.json()).toMatchObject({
          relay_connection: { status: "unavailable", reason_code: "fatal_error" },
        });

        const second = await startTestLaunch({
          workspaceRoot,
          tuttiHome,
          registerRelayHostConnection: register,
          connectRelayHostTunnel: connectTunnel,
          reconnectWaitMs: 10_000,
        });

        expect(second.kind).toBe("connected");
        expect(second.summary.relay).toMatchObject({
          host_connection_ref: hostConnectionRefs[1],
          join_url: initialJoinUrl,
        });
        expect(registrationModes).toEqual(["rotate", "reuse_active", "reuse_active"]);
        expect(new Set(commandIds).size).toBe(3);
        expect(tunnels).toHaveLength(2);
        expect(readMachineRuntimeEndpoint(tuttiHome, first.summary.project_id)).toEqual(
          initialEndpoint,
        );
        expect(existsSync(getProjectLocalStoreRoot(tuttiHome, first.summary.project_id))).toBe(
          true,
        );

        await first.host.close();
      });
    },
    HOST_LIFECYCLE_TEST_TIMEOUT_MS,
  );

  it(
    "preserves the existing host and endpoint when repeated launch reconnect fails",
    async () => {
      await withTempDir(async (tempDir) => {
        const workspaceRoot = join(tempDir, "workspace");
        const tuttiHome = join(tempDir, "home");
        createWorkspace(workspaceRoot);
        const tunnels: Array<ReturnType<typeof createControlledTunnel>> = [];
        const registrationModes: Array<string | undefined> = [];
        let registrations = 0;
        const register: NonNullable<
          StartLaunchProjectOptions["registerRelayHostConnection"]
        > = async (input) => {
          registrations += 1;
          registrationModes.push(input.joinToken?.mode);
          if (registrations > 1) {
            throw new RelayHostControlClientError(
              "relay_registration_failed",
              "credential rejected",
              false,
              403,
              "forbidden",
            );
          }
          return await defaultRegisterRelayHostConnection(input);
        };
        const connectTunnel: NonNullable<
          StartLaunchProjectOptions["connectRelayHostTunnel"]
        > = () => {
          const tunnel = createControlledTunnel(true);
          tunnels.push(tunnel);
          return tunnel;
        };

        const first = await startTestLaunch({
          workspaceRoot,
          tuttiHome,
          registerRelayHostConnection: register,
          connectRelayHostTunnel: connectTunnel,
        });
        expect(first.kind).toBe("hosting");
        if (first.kind !== "hosting") {
          return;
        }
        const initialEndpoint = readMachineRuntimeEndpoint(tuttiHome, first.summary.project_id);
        tunnels[0]?.disconnect();
        await waitForCondition(() => registrations === 2);
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });

        await expect(
          startTestLaunch({
            workspaceRoot,
            tuttiHome,
            registerRelayHostConnection: register,
            connectRelayHostTunnel: connectTunnel,
            reconnectWaitMs: 1_000,
          }),
        ).rejects.toMatchObject({ code: "relay_unavailable" });
        expect(registrationModes).toEqual(["rotate", "reuse_active", "reuse_active"]);
        expect(readMachineRuntimeEndpoint(tuttiHome, first.summary.project_id)).toEqual(
          initialEndpoint,
        );
        expect(existsSync(getProjectLocalStoreRoot(tuttiHome, first.summary.project_id))).toBe(
          true,
        );
        const health = await first.host.app.inject({ method: "GET", url: "/health" });
        expect(health.statusCode).toBe(200);

        await first.host.close();
      });
    },
    HOST_LIFECYCLE_TEST_TIMEOUT_MS,
  );

  it(
    "rejects an existing endpoint whose host reports another project identity",
    async () => {
      await withTempDir(async (tempDir) => {
        const workspaceRoot = join(tempDir, "workspace");
        const tuttiHome = join(tempDir, "home");
        createWorkspace(workspaceRoot);
        const first = await startTestLaunch({ workspaceRoot, tuttiHome });
        expect(first.kind).toBe("hosting");
        if (first.kind !== "hosting") {
          return;
        }
        const initialEndpoint = readMachineRuntimeEndpoint(tuttiHome, first.summary.project_id);
        const otherProjectId = createProjectId();

        await expect(
          startTestLaunch({
            workspaceRoot,
            tuttiHome,
            fetch: (input, init) => {
              const url = input instanceof URL ? input : new URL(input);
              if (url.pathname === "/host-local/v1/launch-status") {
                return Promise.resolve(
                  Response.json({
                    project_id: otherProjectId,
                    relay_connection: { status: "connected" },
                  }),
                );
              }
              return fetch(input, init);
            },
          }),
        ).rejects.toMatchObject({ code: "existing_server_unhealthy" });
        expect(readMachineRuntimeEndpoint(tuttiHome, first.summary.project_id)).toEqual(
          initialEndpoint,
        );
        const health = await first.host.app.inject({ method: "GET", url: "/health" });
        expect(health.statusCode).toBe(200);

        await first.host.close();
      });
    },
    HOST_LIFECYCLE_TEST_TIMEOUT_MS,
  );

  it(
    "removes a stale endpoint and recovers the same project identity",
    async () => {
      await withTempDir(async (tempDir) => {
        const workspaceRoot = join(tempDir, "workspace");
        const tuttiHome = join(tempDir, "home");
        const port = await getFreePort();
        createWorkspace(workspaceRoot);
        const projectId = initializeWorkspaceIdentity(workspaceRoot);
        writeMachineRuntimeEndpoint({
          tuttiHome,
          projectId,
          pid: 1234,
          baseUrl: `http://127.0.0.1:${port}`,
          token: "stale-token",
          workspaceRoot,
        });

        const result = await startTestLaunch({ workspaceRoot, tuttiHome, port });
        expect(result.kind).toBe("hosting");
        if (result.kind !== "hosting") {
          return;
        }

        expect(result.summary.status).toBe("recovered");
        expect(result.summary.project_id).toBe(projectId);
        expect(readMachineRuntimeEndpoint(tuttiHome, projectId)?.token).not.toBe("stale-token");

        await result.host.close();
      });
    },
    HOST_LIFECYCLE_TEST_TIMEOUT_MS,
  );

  it(
    "requires confirmation before taking over a different workspace binding",
    async () => {
      await withTempDir(async (tempDir) => {
        const oldWorkspaceRoot = join(tempDir, "old-workspace");
        const newWorkspaceRoot = join(tempDir, "new-workspace");
        const tuttiHome = join(tempDir, "home");
        const port = await getFreePort();
        createWorkspace(oldWorkspaceRoot);
        createWorkspace(newWorkspaceRoot);

        const first = await startTestLaunch({
          workspaceRoot: oldWorkspaceRoot,
          tuttiHome,
          port,
        });
        expect(first.kind).toBe("hosting");
        if (first.kind !== "hosting") {
          return;
        }

        const identity = readProjectIdentity(oldWorkspaceRoot);
        if (identity.kind !== "present") {
          throw new Error("expected old workspace identity");
        }
        initializeWorkspaceIdentity(newWorkspaceRoot, identity.project_id);

        await expect(
          startTestLaunch({
            workspaceRoot: newWorkspaceRoot,
            tuttiHome,
            port,
            yes: false,
            confirm: () => false,
          }),
        ).rejects.toMatchObject({
          code: "takeover_rejected",
        });
        expect(readMachineProjectBinding(tuttiHome, identity.project_id)?.workspace_root).toBe(
          oldWorkspaceRoot,
        );

        await first.host.close();
      });
    },
    HOST_LIFECYCLE_TEST_TIMEOUT_MS,
  );

  it(
    "can take over an existing host on the same machine after confirmation",
    async () => {
      await withTempDir(async (tempDir) => {
        const oldWorkspaceRoot = join(tempDir, "old-workspace");
        const newWorkspaceRoot = join(tempDir, "new-workspace");
        const tuttiHome = join(tempDir, "home");
        const port = await getFreePort();
        createWorkspace(oldWorkspaceRoot);
        createWorkspace(newWorkspaceRoot);

        const first = await startTestLaunch({
          workspaceRoot: oldWorkspaceRoot,
          tuttiHome,
          port,
        });
        expect(first.kind).toBe("hosting");
        if (first.kind !== "hosting") {
          return;
        }

        const identity = readProjectIdentity(oldWorkspaceRoot);
        if (identity.kind !== "present") {
          throw new Error("expected old workspace identity");
        }
        initializeWorkspaceIdentity(newWorkspaceRoot, identity.project_id);

        const second = await startTestLaunch({
          workspaceRoot: newWorkspaceRoot,
          tuttiHome,
          port,
          yes: true,
        });
        expect(second.kind).toBe("hosting");
        if (second.kind !== "hosting") {
          return;
        }

        expect(second.summary.status).toBe("taken_over");
        expect(readMachineProjectBinding(tuttiHome, identity.project_id)?.workspace_root).toBe(
          newWorkspaceRoot,
        );
        await first.host.closed;
        await second.host.close();
      });
    },
    HOST_LIFECYCLE_TAKEOVER_TEST_TIMEOUT_MS,
  );

  it(
    "stops a replaced project host before launching a new project at the same path",
    async () => {
      await withTempDir(async (tempDir) => {
        const workspaceRoot = join(tempDir, "reused-workspace");
        const tuttiHome = join(tempDir, "home");
        const port = await getFreePort();
        createWorkspace(workspaceRoot);

        const first = await startTestLaunch({ workspaceRoot, tuttiHome, port });
        expect(first.kind).toBe("hosting");
        if (first.kind !== "hosting") {
          return;
        }
        const oldProjectId = first.summary.project_id;
        const oldStoreRoot = getProjectLocalStoreRoot(tuttiHome, oldProjectId);
        expect(existsSync(join(oldStoreRoot, "tutti.sqlite"))).toBe(true);

        rmSync(workspaceRoot, { recursive: true, force: true });
        createWorkspace(workspaceRoot);
        const newProjectId = initializeWorkspaceIdentity(workspaceRoot);

        const second = await startTestLaunch({ workspaceRoot, tuttiHome, port });
        expect(second.kind).toBe("hosting");
        if (second.kind !== "hosting") {
          return;
        }

        expect(second.summary.project_id).toBe(newProjectId);
        await first.host.closed;
        expect(readMachineRuntimeEndpoint(tuttiHome, oldProjectId)).toBeNull();
        expect(readMachineProjectBinding(tuttiHome, oldProjectId)).toMatchObject({
          project_id: oldProjectId,
          workspace_root: workspaceRoot,
        });
        expect(existsSync(join(oldStoreRoot, "tutti.sqlite"))).toBe(true);

        await second.host.close();
      });
    },
    HOST_LIFECYCLE_TAKEOVER_TEST_TIMEOUT_MS,
  );

  it(
    "stops the foreground host and clears the runtime endpoint when Relay registration fails",
    async () => {
      await withTempDir(async (tempDir) => {
        const workspaceRoot = join(tempDir, "workspace");
        const tuttiHome = join(tempDir, "home");
        const port = await getFreePort();
        createWorkspace(workspaceRoot);

        await expect(
          startTestLaunch({
            workspaceRoot,
            tuttiHome,
            port,
            registerRelayHostConnection: () =>
              Promise.reject(
                new RelayHostControlClientError("relay_unavailable", "Cannot reach Relay", true),
              ),
          }),
        ).rejects.toMatchObject({
          code: "relay_unavailable",
        });

        const identity = readProjectIdentity(workspaceRoot);
        if (identity.kind !== "present") {
          throw new Error("expected workspace identity after failed Relay registration");
        }

        expect(existsSync(getMachineRuntimeEndpointPath(tuttiHome, identity.project_id))).toBe(
          false,
        );
      });
    },
    HOST_LIFECYCLE_TEST_TIMEOUT_MS,
  );
});
