import type { HostLocalLaunchStatus } from "../http/routes/local-control.js";
import { LaunchError } from "./errors.js";
import type { MachineRuntimeEndpointRecord } from "./machine-local.js";

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export type HostRuntimeEndpointProbeResult =
  | {
      kind: "alive";
      version?: string;
      readiness?: {
        relay?: "not_connected" | "connected";
      };
    }
  | { kind: "stale"; reason: string };

export type HostRuntimeEndpointProbe = (
  endpoint: MachineRuntimeEndpointRecord,
) => Promise<HostRuntimeEndpointProbeResult>;

const DEFAULT_PROBE_TIMEOUT_MS = 5_000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function parseHostHealthPayload(value: unknown): {
  version?: string;
  relay?: "not_connected" | "connected";
} | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }

  const record = value as Record<string, unknown>;
  if (record.service !== "tutti-host" || record.status !== "ok") {
    return null;
  }

  const version = typeof record.version === "string" ? record.version : undefined;
  if (
    typeof record.readiness !== "object" ||
    record.readiness === null ||
    Array.isArray(record.readiness)
  ) {
    return version === undefined ? {} : { version };
  }

  const readiness = record.readiness as Record<string, unknown>;
  return {
    ...(version === undefined ? {} : { version }),
    ...(readiness.relay === "connected" || readiness.relay === "not_connected"
      ? { relay: readiness.relay }
      : {}),
  };
}

async function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string | URL,
  init: Omit<RequestInit, "signal"> = {},
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
): Promise<Response> {
  return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

export function createRuntimeEndpointProbe(fetchImpl: FetchLike = fetch): HostRuntimeEndpointProbe {
  return async (endpoint) => {
    try {
      const response = await fetchWithTimeout(fetchImpl, new URL("/health", endpoint.base_url), {
        headers: {
          accept: "application/json",
        },
      });
      if (!response.ok) {
        return { kind: "stale", reason: `health returned HTTP ${response.status}` };
      }

      const readiness = parseHostHealthPayload(await response.json());
      if (readiness === null) {
        return { kind: "stale", reason: "health response is not a Tenso host" };
      }

      return {
        kind: "alive",
        ...(readiness.version === undefined ? {} : { version: readiness.version }),
        ...(readiness.relay === undefined ? {} : { readiness: { relay: readiness.relay } }),
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "health check failed";
      return { kind: "stale", reason };
    }
  };
}

export async function requestExistingHostShutdown(options: {
  endpoint: MachineRuntimeEndpointRecord;
  fetchImpl: FetchLike;
  probeRuntimeEndpoint: HostRuntimeEndpointProbe;
  shutdownWaitMs: number;
}): Promise<void> {
  let response: Response;
  try {
    response = await fetchWithTimeout(
      options.fetchImpl,
      new URL("/host-local/v1/shutdown", options.endpoint.base_url),
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.endpoint.token}`,
        },
      },
    );
  } catch {
    throw new LaunchError(
      "takeover_failed",
      "The existing host server did not accept the takeover shutdown request",
      "Stop the existing host server manually, then run `tenso launch` again.",
    );
  }

  if (!response.ok) {
    throw new LaunchError(
      "takeover_failed",
      `The existing host server rejected takeover shutdown with HTTP ${response.status}`,
      "Stop the existing host server manually, then run `tenso launch` again.",
    );
  }

  await waitForHostShutdown(options);
}

export async function waitForHostShutdown(options: {
  endpoint: MachineRuntimeEndpointRecord;
  probeRuntimeEndpoint: HostRuntimeEndpointProbe;
  shutdownWaitMs: number;
}): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < options.shutdownWaitMs) {
    const probe = await options.probeRuntimeEndpoint(options.endpoint);
    if (probe.kind === "stale") {
      return;
    }

    await delay(50);
  }

  throw new LaunchError(
    "takeover_failed",
    "The existing host server did not stop before the takeover timeout",
    "Stop the existing host server manually, then run `tenso launch` again.",
  );
}

function isLaunchStatusPayload(value: unknown): value is HostLocalLaunchStatus {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;
  if (record.project_id !== undefined && typeof record.project_id !== "string") {
    return false;
  }
  if (record.relay_connection !== undefined) {
    if (
      typeof record.relay_connection !== "object" ||
      record.relay_connection === null ||
      Array.isArray(record.relay_connection)
    ) {
      return false;
    }
    const connection = record.relay_connection as Record<string, unknown>;
    if (
      connection.status !== "connecting" &&
      connection.status !== "connected" &&
      connection.status !== "reconnecting" &&
      connection.status !== "unavailable" &&
      connection.status !== "stopped"
    ) {
      return false;
    }
    if (
      (connection.attempt !== undefined &&
        (!Number.isInteger(connection.attempt) || (connection.attempt as number) < 0)) ||
      (connection.next_retry_at !== undefined && typeof connection.next_retry_at !== "string") ||
      (connection.last_connected_at !== undefined &&
        typeof connection.last_connected_at !== "string") ||
      (connection.reason_code !== undefined && typeof connection.reason_code !== "string")
    ) {
      return false;
    }
  }
  if (record.relay === undefined) {
    return true;
  }
  if (typeof record.relay !== "object" || record.relay === null || Array.isArray(record.relay)) {
    return false;
  }

  const relay = record.relay as Record<string, unknown>;
  const visibility = relay.join_url_visibility;
  const feishuSetup = relay.feishu_setup;
  const validFeishuSetup =
    feishuSetup === undefined ||
    (typeof feishuSetup === "object" &&
      feishuSetup !== null &&
      !Array.isArray(feishuSetup) &&
      ((feishuSetup as Record<string, unknown>).state === "account_handoff_required" ||
        (feishuSetup as Record<string, unknown>).state === "connected" ||
        ((feishuSetup as Record<string, unknown>).state === "pairing_required" &&
          (((feishuSetup as Record<string, unknown>).visibility === "visible_once" &&
            typeof (feishuSetup as Record<string, unknown>).pairing_code === "string" &&
            typeof (feishuSetup as Record<string, unknown>).command === "string" &&
            typeof (feishuSetup as Record<string, unknown>).expires_at === "string") ||
            ((feishuSetup as Record<string, unknown>).visibility === "not_recoverable" &&
              ((feishuSetup as Record<string, unknown>).expires_at === undefined ||
                typeof (feishuSetup as Record<string, unknown>).expires_at === "string"))))));
  return (
    typeof relay.relay_project_ref === "string" &&
    typeof relay.host_connection_ref === "string" &&
    (relay.join_url === undefined || typeof relay.join_url === "string") &&
    (visibility === "visible_once" || visibility === "not_recoverable") &&
    (relay.join_token_expires_at === undefined ||
      typeof relay.join_token_expires_at === "string") &&
    (relay.join_token_reusable === undefined || typeof relay.join_token_reusable === "boolean") &&
    typeof relay.tunnel_url === "string" &&
    typeof relay.connected_at === "string" &&
    validFeishuSetup
  );
}

export async function readExistingHostLaunchStatus(options: {
  endpoint: MachineRuntimeEndpointRecord;
  fetchImpl: FetchLike;
}): Promise<HostLocalLaunchStatus> {
  try {
    const response = await fetchWithTimeout(
      options.fetchImpl,
      new URL("/host-local/v1/launch-status", options.endpoint.base_url),
      {
        headers: {
          accept: "application/json",
          authorization: `Bearer ${options.endpoint.token}`,
        },
      },
    );
    if (!response.ok) {
      return {};
    }

    const payload = await response.json();
    return isLaunchStatusPayload(payload) ? payload : {};
  } catch {
    return {};
  }
}
