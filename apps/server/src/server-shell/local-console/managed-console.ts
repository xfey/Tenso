import { spawn, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

import { resolveTuttiHome } from "../../providers/openai/index.js";
import { readCliVersion } from "../cli/version.js";
import {
  createLocalConsoleInvocationContext,
  createDesktopLocalConsoleInvocationContext,
  createLocalConsoleServiceEnvironment,
  type LocalConsoleInvocationContext,
} from "./invocation-context.js";
import { withLocalConsoleLifecycleLock } from "./lifecycle-lock.js";
import {
  deleteLocalConsoleRuntimeEndpoint,
  readLocalConsoleRuntimeEndpoint,
  type LocalConsoleRuntimeEndpoint,
  type ReadableLocalConsoleRuntimeEndpoint,
} from "./runtime-endpoint.js";
import { LOCAL_CONSOLE_API_BASE } from "./server.js";

const READY_TIMEOUT_MS = 60_000;
const READY_POLL_MS = 150;
const STOP_TIMEOUT_MS = 15_000;
const CONSOLE_LOG_MAX_BYTES = 2 * 1024 * 1024;

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

type EndpointHealth = { kind: "ready"; identityVerified: boolean } | { kind: "stale" };

export type LocalConsoleServiceStatus =
  | { status: "stopped"; log_path: string }
  | {
      status: "stale";
      pid: number;
      base_url: string;
      started_at: string;
      log_path: string;
    }
  | {
      status: "running";
      pid: number;
      base_url: string;
      started_at: string;
      version: string;
      current_version: string;
      update_required: boolean;
      log_path: string;
    };

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

function cliEntrypoint(): string {
  const entrypoint = process.argv[1];
  if (entrypoint === undefined || entrypoint.trim() === "") {
    throw new Error("Cannot locate the Tenso CLI entrypoint.");
  }
  return resolve(entrypoint);
}

export function getLocalConsoleLogPath(tuttiHome: string): string {
  return join(tuttiHome, "logs", "console.log");
}

function prepareConsoleLog(tuttiHome: string): number {
  const path = getLocalConsoleLogPath(tuttiHome);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);
  if (existsSync(path) && statSync(path).size >= CONSOLE_LOG_MAX_BYTES) {
    const previousPath = `${path}.1`;
    if (existsSync(previousPath)) {
      unlinkSync(previousPath);
    }
    renameSync(path, previousPath);
  }
  const descriptor = openSync(path, "a", 0o600);
  chmodSync(path, 0o600);
  return descriptor;
}

async function endpointHealth(
  endpoint: ReadableLocalConsoleRuntimeEndpoint,
  fetchImpl: FetchLike,
): Promise<EndpointHealth> {
  try {
    const response = await fetchImpl(`${endpoint.base_url}${LOCAL_CONSOLE_API_BASE}/health`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      return { kind: "stale" };
    }
    const value = (await response.json()) as {
      status?: unknown;
      instance_id?: unknown;
      pid?: unknown;
    };
    if (value.status !== "ready") {
      return { kind: "stale" };
    }
    if (endpoint.schema_version === 1) {
      return { kind: "ready", identityVerified: false };
    }
    return {
      kind: "ready",
      identityVerified: value.instance_id === endpoint.instance_id && value.pid === endpoint.pid,
    };
  } catch {
    return { kind: "stale" };
  }
}

function endpointMatchesCurrentRuntime(endpoint: ReadableLocalConsoleRuntimeEndpoint): boolean {
  return (
    endpoint.schema_version === 2 &&
    endpoint.version === readCliVersion() &&
    resolve(endpoint.entrypoint) === cliEntrypoint()
  );
}

function spawnDetachedConsole(options: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  tuttiHome: string;
}): ChildProcess {
  const logDescriptor = prepareConsoleLog(options.tuttiHome);
  try {
    const child = spawn(
      process.execPath,
      [...process.execArgv, cliEntrypoint(), "internal", "console-run"],
      {
        cwd: options.cwd,
        detached: true,
        env: createLocalConsoleServiceEnvironment({
          env: options.env,
          tuttiHome: options.tuttiHome,
        }),
        stdio: ["ignore", logDescriptor, logDescriptor],
      },
    );
    child.on("error", () => undefined);
    child.unref();
    return child;
  } finally {
    closeSync(logDescriptor);
  }
}

async function waitForConsoleEndpoint(options: {
  tuttiHome: string;
  fetchImpl: FetchLike;
}): Promise<LocalConsoleRuntimeEndpoint> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const endpoint = readLocalConsoleRuntimeEndpoint(options.tuttiHome);
    if (endpoint?.schema_version === 2 && endpointMatchesCurrentRuntime(endpoint)) {
      const health = await endpointHealth(endpoint, options.fetchImpl);
      if (health.kind === "ready" && health.identityVerified) {
        return endpoint;
      }
    }
    await delay(READY_POLL_MS);
  }
  throw new Error(
    `Tenso service did not become ready. Inspect ${getLocalConsoleLogPath(options.tuttiHome)}.`,
  );
}

async function waitForEndpointToStop(options: {
  endpoint: ReadableLocalConsoleRuntimeEndpoint;
  tuttiHome: string;
  fetchImpl: FetchLike;
}): Promise<boolean> {
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const current = readLocalConsoleRuntimeEndpoint(options.tuttiHome);
    if (current === null || current.control_token !== options.endpoint.control_token) {
      return true;
    }
    if ((await endpointHealth(options.endpoint, options.fetchImpl)).kind === "stale") {
      deleteLocalConsoleRuntimeEndpoint({
        tuttiHome: options.tuttiHome,
        expectedControlToken: options.endpoint.control_token,
      });
      return true;
    }
    await delay(100);
  }
  return false;
}

async function authenticateLegacyEndpoint(options: {
  endpoint: ReadableLocalConsoleRuntimeEndpoint;
  cwd: string;
  fetchImpl: FetchLike;
}): Promise<boolean> {
  try {
    const response = await options.fetchImpl(
      `${options.endpoint.base_url}${LOCAL_CONSOLE_API_BASE}/access-tokens`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.endpoint.control_token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ current_directory: options.cwd }),
        signal: AbortSignal.timeout(15_000),
      },
    );
    return response.ok;
  } catch {
    return false;
  }
}

async function stopEndpoint(options: {
  endpoint: ReadableLocalConsoleRuntimeEndpoint;
  tuttiHome: string;
  cwd: string;
  fetchImpl: FetchLike;
}): Promise<void> {
  const health = await endpointHealth(options.endpoint, options.fetchImpl);
  if (health.kind === "stale") {
    deleteLocalConsoleRuntimeEndpoint({
      tuttiHome: options.tuttiHome,
      expectedControlToken: options.endpoint.control_token,
    });
    return;
  }
  if (options.endpoint.schema_version === 2 && !health.identityVerified) {
    throw new Error("The running Tenso service identity does not match its endpoint record.");
  }

  let shutdownAccepted = false;
  try {
    const response = await options.fetchImpl(
      `${options.endpoint.base_url}${LOCAL_CONSOLE_API_BASE}/control/shutdown`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${options.endpoint.control_token}` },
        signal: AbortSignal.timeout(15_000),
      },
    );
    shutdownAccepted = response.ok;
  } catch {
    // A legacy service is handled by the authenticated SIGTERM fallback below.
  }

  if (!shutdownAccepted) {
    const authenticated = await authenticateLegacyEndpoint(options);
    if (!authenticated) {
      throw new Error("The running Tenso service identity could not be verified.");
    }
    process.kill(options.endpoint.pid, "SIGTERM");
  }

  if (!(await waitForEndpointToStop(options))) {
    throw new Error("The Tenso service did not stop before the shutdown timeout.");
  }
}

async function ensureConsoleEndpointUnlocked(options: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  tuttiHome: string;
  fetchImpl: FetchLike;
}): Promise<LocalConsoleRuntimeEndpoint> {
  const existing = readLocalConsoleRuntimeEndpoint(options.tuttiHome);
  if (existing !== null) {
    const health = await endpointHealth(existing, options.fetchImpl);
    if (
      health.kind === "ready" &&
      (existing.schema_version === 1 || health.identityVerified) &&
      endpointMatchesCurrentRuntime(existing)
    ) {
      return existing as LocalConsoleRuntimeEndpoint;
    }
    if (health.kind === "ready") {
      await stopEndpoint({ ...options, endpoint: existing });
    } else {
      deleteLocalConsoleRuntimeEndpoint({
        tuttiHome: options.tuttiHome,
        expectedControlToken: existing.control_token,
      });
    }
  }

  const child = spawnDetachedConsole(options);
  try {
    return await waitForConsoleEndpoint(options);
  } catch (error) {
    if (child.pid !== undefined) {
      try {
        process.kill(child.pid, "SIGTERM");
      } catch {
        // The process already exited.
      }
    }
    throw error;
  }
}

async function issueBrowserAccess(options: {
  endpoint: LocalConsoleRuntimeEndpoint;
  context: LocalConsoleInvocationContext;
  fetchImpl: FetchLike;
}): Promise<string> {
  const response = await options.fetchImpl(
    `${options.endpoint.base_url}${LOCAL_CONSOLE_API_BASE}/access-tokens`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${options.endpoint.control_token}`,
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: options.context.source,
        ...(options.context.source === "terminal"
          ? { current_directory: options.context.currentDirectory }
          : {}),
        environment: options.context.environment,
      }),
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok) {
    throw new Error("Tenso could not create a browser access link.");
  }
  const value = (await response.json()) as { access_token?: unknown };
  if (typeof value.access_token !== "string" || value.access_token.trim() === "") {
    throw new Error("Tenso returned an invalid browser access link.");
  }
  return `${options.endpoint.base_url}/console#access_token=${encodeURIComponent(value.access_token)}`;
}

export async function ensureLocalConsole(
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: FetchLike;
    source?: "terminal" | "desktop";
  } = {},
): Promise<{ url: string; endpoint: LocalConsoleRuntimeEndpoint }> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const tuttiHome = resolveTuttiHome(env.TUTTI_HOME, cwd);
  const endpoint = await withLocalConsoleLifecycleLock({
    tuttiHome,
    run: async () => await ensureConsoleEndpointUnlocked({ cwd, env, tuttiHome, fetchImpl }),
  });
  const context =
    options.source === "desktop"
      ? createDesktopLocalConsoleInvocationContext({ env })
      : createLocalConsoleInvocationContext({ cwd, env });
  return {
    endpoint,
    url: await issueBrowserAccess({ endpoint, context, fetchImpl }),
  };
}

export async function readLocalConsoleServiceStatus(
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: FetchLike;
  } = {},
): Promise<LocalConsoleServiceStatus> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const env = options.env ?? process.env;
  const tuttiHome = resolveTuttiHome(env.TUTTI_HOME, cwd);
  const logPath = getLocalConsoleLogPath(tuttiHome);
  const endpoint = readLocalConsoleRuntimeEndpoint(tuttiHome);
  if (endpoint === null) {
    return { status: "stopped", log_path: logPath };
  }
  const health = await endpointHealth(endpoint, options.fetchImpl ?? fetch);
  if (health.kind === "stale" || (endpoint.schema_version === 2 && !health.identityVerified)) {
    return {
      status: "stale",
      pid: endpoint.pid,
      base_url: endpoint.base_url,
      started_at: endpoint.started_at,
      log_path: logPath,
    };
  }
  const currentVersion = readCliVersion();
  return {
    status: "running",
    pid: endpoint.pid,
    base_url: endpoint.base_url,
    started_at: endpoint.started_at,
    version: endpoint.schema_version === 2 ? endpoint.version : "unknown",
    current_version: currentVersion,
    update_required: !endpointMatchesCurrentRuntime(endpoint),
    log_path: logPath,
  };
}

export async function stopLocalConsoleService(
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: FetchLike;
  } = {},
): Promise<"stopped" | "already_stopped"> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const tuttiHome = resolveTuttiHome(env.TUTTI_HOME, cwd);
  return await withLocalConsoleLifecycleLock({
    tuttiHome,
    run: async () => {
      const endpoint = readLocalConsoleRuntimeEndpoint(tuttiHome);
      if (endpoint === null) {
        return "already_stopped";
      }
      await stopEndpoint({ endpoint, tuttiHome, cwd, fetchImpl });
      return "stopped";
    },
  });
}

export async function restartLocalConsoleService(
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: FetchLike;
  } = {},
): Promise<LocalConsoleRuntimeEndpoint> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const tuttiHome = resolveTuttiHome(env.TUTTI_HOME, cwd);
  return await withLocalConsoleLifecycleLock({
    tuttiHome,
    run: async () => {
      const endpoint = readLocalConsoleRuntimeEndpoint(tuttiHome);
      if (endpoint !== null) {
        await stopEndpoint({ endpoint, tuttiHome, cwd, fetchImpl });
      }
      return await ensureConsoleEndpointUnlocked({ cwd, env, tuttiHome, fetchImpl });
    },
  });
}
