import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";

import { ID_PREFIXES, isPrefixedId, type ProjectId } from "@tutti/shared/ids";

import { createRuntimeEndpointProbe, type FetchLike } from "./host-runtime-endpoint.js";
import { formatCliErrorReason, LaunchError } from "./errors.js";
import {
  appendHostLogLine,
  getHostLogFilePath,
  readMachineProjectBinding,
  readMachineRuntimeEndpoint,
  type MachineRuntimeEndpointRecord,
} from "./machine-local.js";
import { readHostLocalLaunchStatus, rotateHostLocalInvite } from "./local-control-client.js";
import type { FeishuSetupProjection } from "@tutti/shared/schemas/internal";

export type ManagedHostReadyResult = {
  endpoint: MachineRuntimeEndpointRecord;
  join_url?: string;
  join_token_expires_at?: string;
  join_token_reusable?: boolean;
  feishu_setup?: FeishuSetupProjection;
};

const DEFAULT_READY_TIMEOUT_MS = 270_000;
const READY_POLL_INTERVAL_MS = 250;
const HOST_STARTUP_ATTEMPT_ENV = "TUTTI_HOST_STARTUP_ATTEMPT_REF";
const HOST_STARTUP_PROJECT_ENV = "TUTTI_HOST_STARTUP_PROJECT_ID";
const HOST_STARTUP_ATTEMPT_PATTERN =
  /^host_startup_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

// Private IPC carries only a bounded error code, never credentials or log text.
const pendingStartups = new Map<
  string,
  {
    child: ChildProcess;
    failed?: "relay_unavailable" | "relay_registration_failed" | "existing_server_unhealthy";
  }
>();

type DetachedHostStartupEvent = {
  startup_attempt_ref: string;
  project_id?: ProjectId;
  stage: "spawn" | "wait" | "internal_host_run";
  disposition: "started" | "waiting" | "ready" | "failed" | "timed_out";
  reason_code?: string;
  detail?: string;
  pid?: number;
  latency_ms?: number;
};

export type DetachedHostStartup = {
  startup_attempt_ref: string;
  pid?: number;
};

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => {
    setTimeout(resolveDelay, ms);
  });
}

function currentCliEntrypoint(): string {
  const entrypoint = process.argv[1];
  if (entrypoint === undefined || entrypoint.trim() === "") {
    throw new Error("Cannot locate the current Tenso CLI entrypoint.");
  }

  return resolve(entrypoint);
}

export function normalizeDetachedHostExecArgv(
  execArgv: readonly string[],
  resolveImport: (specifier: string) => string = (specifier) => import.meta.resolve(specifier),
): string[] {
  const normalized: string[] = [];
  for (let index = 0; index < execArgv.length; index += 1) {
    const argument = execArgv[index];
    if (argument === "--import" && execArgv[index + 1] === "tsx") {
      normalized.push(argument, resolveImport("tsx"));
      index += 1;
      continue;
    }
    if (argument === "--import=tsx") {
      normalized.push(`--import=${resolveImport("tsx")}`);
      continue;
    }
    if (argument !== undefined) {
      normalized.push(argument);
    }
  }
  return normalized;
}

function appendDetachedHostStartupEvent(tuttiHome: string, event: DetachedHostStartupEvent): void {
  try {
    appendHostLogLine(
      getHostLogFilePath(tuttiHome),
      JSON.stringify({
        level: event.disposition === "failed" || event.disposition === "timed_out" ? 50 : 30,
        time: Date.now(),
        service: "tutti-host-manager",
        component: "managed-host-startup",
        ...event,
      }),
    );
  } catch {
    // Logging must never turn a process lifecycle observation into a launch failure.
  }
}

function readStartupAttemptRef(env: NodeJS.ProcessEnv): string | undefined {
  const value = env[HOST_STARTUP_ATTEMPT_ENV];
  return value !== undefined && HOST_STARTUP_ATTEMPT_PATTERN.test(value) ? value : undefined;
}

export function spawnDetachedHost(options: {
  tuttiHome: string;
  projectId: ProjectId;
  workspaceRoot: string;
  env?: NodeJS.ProcessEnv;
  inheritProcessEnv?: boolean;
}): DetachedHostStartup {
  const startupAttemptRef = `host_startup_${randomUUID()}`;
  const childEnv =
    options.inheritProcessEnv === false
      ? { ...(options.env ?? {}) }
      : {
          ...process.env,
          ...(options.env ?? {}),
        };
  childEnv.TUTTI_HOME = options.tuttiHome;
  childEnv[HOST_STARTUP_ATTEMPT_ENV] = startupAttemptRef;
  childEnv[HOST_STARTUP_PROJECT_ENV] = options.projectId;

  let child;
  try {
    child = spawn(
      process.execPath,
      [
        ...normalizeDetachedHostExecArgv(process.execArgv),
        currentCliEntrypoint(),
        "internal",
        "host-run",
        "--workspace",
        resolve(options.workspaceRoot),
        "--yes",
      ],
      {
        cwd: options.workspaceRoot,
        detached: true,
        env: childEnv,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      },
    );
  } catch (error) {
    appendDetachedHostStartupEvent(options.tuttiHome, {
      startup_attempt_ref: startupAttemptRef,
      project_id: options.projectId,
      stage: "spawn",
      disposition: "failed",
      reason_code: "spawn_failed",
      detail: formatCliErrorReason(error),
    });
    throw error;
  }
  const pending: {
    child: ChildProcess;
    failed?: "relay_unavailable" | "relay_registration_failed" | "existing_server_unhealthy";
  } = { child };
  pendingStartups.set(startupAttemptRef, pending);
  child.on("message", (message: unknown) => {
    if (typeof message !== "object" || message === null || !("startup_failure" in message)) return;
    const code = message.startup_failure;
    if (
      code === "relay_unavailable" ||
      code === "relay_registration_failed" ||
      code === "existing_server_unhealthy"
    )
      pending.failed = code;
  });
  child.once("exit", () => {
    pending.failed ??= "existing_server_unhealthy";
  });
  child.channel?.unref();
  child.once("error", (error) => {
    pending.failed = "existing_server_unhealthy";
    appendDetachedHostStartupEvent(options.tuttiHome, {
      startup_attempt_ref: startupAttemptRef,
      project_id: options.projectId,
      stage: "spawn",
      disposition: "failed",
      reason_code: "spawn_error",
      detail: formatCliErrorReason(error),
    });
  });
  appendDetachedHostStartupEvent(options.tuttiHome, {
    startup_attempt_ref: startupAttemptRef,
    project_id: options.projectId,
    stage: "spawn",
    disposition: "started",
    ...(child.pid === undefined ? {} : { pid: child.pid }),
  });
  child.unref();
  return {
    startup_attempt_ref: startupAttemptRef,
    ...(child.pid === undefined ? {} : { pid: child.pid }),
  };
}

export function recordInternalHostStartupFailure(options: {
  tuttiHome: string;
  error: unknown;
  env?: NodeJS.ProcessEnv;
}): void {
  const env = options.env ?? process.env;
  const startupAttemptRef = readStartupAttemptRef(env);
  if (startupAttemptRef === undefined) {
    return;
  }
  if (process.connected && process.send) {
    const code =
      options.error instanceof LaunchError && options.error.code === "relay_unavailable"
        ? "relay_unavailable"
        : options.error instanceof LaunchError && options.error.code === "relay_registration_failed"
          ? "relay_registration_failed"
          : "existing_server_unhealthy";
    process.send({ startup_failure: code }, () => {});
  }
  const projectIdValue = env[HOST_STARTUP_PROJECT_ENV];
  const projectId =
    projectIdValue !== undefined && isPrefixedId(projectIdValue, ID_PREFIXES.project)
      ? projectIdValue
      : undefined;
  appendDetachedHostStartupEvent(options.tuttiHome, {
    startup_attempt_ref: startupAttemptRef,
    ...(projectId === undefined ? {} : { project_id: projectId }),
    stage: "internal_host_run",
    disposition: "failed",
    reason_code: "host_startup_failed",
    detail: formatCliErrorReason(options.error),
  });
}

export async function waitForManagedHostReady(options: {
  tuttiHome: string;
  projectId: ProjectId;
  workspaceRoot: string;
  fetchImpl?: FetchLike;
  inviteMode?: "required" | "preserve";
  timeoutMs?: number;
  startupAttemptRef?: string;
}): Promise<ManagedHostReadyResult> {
  const projectSurface =
    readMachineProjectBinding(options.tuttiHome, options.projectId)?.surface_profile.kind ??
    "standalone";
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_READY_TIMEOUT_MS);
  const probe = createRuntimeEndpointProbe(options.fetchImpl ?? fetch);
  let lastReason = "runtime endpoint was not written";
  let lastReasonCode = "runtime_endpoint_missing";
  let lastLoggedWaitState: string | undefined;
  const startedAt = Date.now();

  const logWaitState = (reasonCode: string, detail?: string): void => {
    if (options.startupAttemptRef === undefined || lastLoggedWaitState === reasonCode) {
      return;
    }
    lastLoggedWaitState = reasonCode;
    appendDetachedHostStartupEvent(options.tuttiHome, {
      startup_attempt_ref: options.startupAttemptRef,
      project_id: options.projectId,
      stage: "wait",
      disposition: "waiting",
      reason_code: reasonCode,
      ...(detail === undefined ? {} : { detail: formatCliErrorReason(detail) }),
      latency_ms: Date.now() - startedAt,
    });
  };
  const logReady = (): void => {
    if (options.startupAttemptRef === undefined) {
      return;
    }
    appendDetachedHostStartupEvent(options.tuttiHome, {
      startup_attempt_ref: options.startupAttemptRef,
      project_id: options.projectId,
      stage: "wait",
      disposition: "ready",
      latency_ms: Date.now() - startedAt,
    });
  };

  try {
    while (Date.now() < deadline) {
      const startup =
        options.startupAttemptRef === undefined
          ? undefined
          : pendingStartups.get(options.startupAttemptRef);
      if (startup?.failed)
        throw new LaunchError(
          startup.failed,
          "The project host could not start",
          "Check the connection and retry opening this project.",
        );
      const endpoint = readMachineRuntimeEndpoint(options.tuttiHome, options.projectId);
      if (endpoint === null) {
        logWaitState(lastReasonCode);
        await delay(READY_POLL_INTERVAL_MS);
        continue;
      }

      if (resolve(endpoint.workspace_root) !== resolve(options.workspaceRoot)) {
        lastReason = "runtime endpoint points at a different workspace";
        lastReasonCode = "runtime_endpoint_workspace_mismatch";
        logWaitState(lastReasonCode);
        await delay(READY_POLL_INTERVAL_MS);
        continue;
      }

      const health = await probe(endpoint);
      if (health.kind === "stale") {
        lastReason = health.reason;
        lastReasonCode = "runtime_endpoint_stale";
        logWaitState(lastReasonCode, health.reason);
        await delay(READY_POLL_INTERVAL_MS);
        continue;
      }

      try {
        let status = await readHostLocalLaunchStatus({
          endpoint,
          ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
        });
        if (
          (status.relay_connection === undefined ||
            status.relay_connection.status === "connected") &&
          status.relay !== undefined &&
          projectSurface === "standalone" &&
          status.relay?.join_url === undefined &&
          options.inviteMode !== "preserve"
        ) {
          status = await rotateHostLocalInvite({
            endpoint,
            ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
          });
        }
        if (
          status.relay_connection !== undefined &&
          status.relay_connection.status !== "connected"
        ) {
          lastReason = "host is connecting to Relay";
          lastReasonCode = "relay_connection_pending";
          logWaitState(lastReasonCode);
          await delay(READY_POLL_INTERVAL_MS);
          continue;
        }
        if (status.relay?.join_url !== undefined) {
          logReady();
          return {
            endpoint,
            join_url: status.relay.join_url,
            ...(status.relay.join_token_expires_at === undefined
              ? {}
              : { join_token_expires_at: status.relay.join_token_expires_at }),
            ...(status.relay.join_token_reusable === undefined
              ? {}
              : { join_token_reusable: status.relay.join_token_reusable }),
          };
        }
        if (options.inviteMode === "preserve" && status.relay !== undefined) {
          logReady();
          return { endpoint };
        }
        if (projectSurface === "feishu" && status.relay !== undefined) {
          logReady();
          return {
            endpoint,
            ...(status.relay.feishu_setup === undefined
              ? {}
              : { feishu_setup: status.relay.feishu_setup }),
          };
        }
        lastReason = "host is running but Relay invite is not visible yet";
        lastReasonCode = "relay_launch_status_not_ready";
        logWaitState(lastReasonCode);
      } catch (error) {
        lastReason = error instanceof Error ? error.message : "host-local launch status failed";
        lastReasonCode = "host_local_launch_status_failed";
        logWaitState(lastReasonCode, lastReason);
      }

      await delay(READY_POLL_INTERVAL_MS);
    }

    if (options.startupAttemptRef !== undefined) {
      appendDetachedHostStartupEvent(options.tuttiHome, {
        startup_attempt_ref: options.startupAttemptRef,
        project_id: options.projectId,
        stage: "wait",
        disposition: "timed_out",
        reason_code: lastReasonCode,
        detail: formatCliErrorReason(lastReason),
        latency_ms: Date.now() - startedAt,
      });
    }

    throw new LaunchError(
      "existing_server_unhealthy",
      `Tenso host did not become ready before timeout: ${lastReason}`,
      "Run `tenso logs` for details, then retry `tenso launch`.",
      options.startupAttemptRef === undefined
        ? {}
        : { startup_attempt_ref: options.startupAttemptRef },
    );
  } finally {
    if (options.startupAttemptRef !== undefined) {
      const startup = pendingStartups.get(options.startupAttemptRef);
      pendingStartups.delete(options.startupAttemptRef);
      if (startup?.child.connected) startup.child.disconnect();
    }
  }
}
