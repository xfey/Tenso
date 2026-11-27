import type {
  HostLocalIdleShutdownDisposition,
  HostLocalLaunchStatus,
  HostLocalPackageUpdateReadiness,
  HostLocalProjectProjection,
  HostLocalProviderConfigBody,
} from "../http/routes/local-control.js";
import type { HostProviderConfigProjection } from "../http/routes/project-api/types.js";
import type { MachineRuntimeEndpointRecord } from "./machine-local.js";

export type LocalControlFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

const DEFAULT_TIMEOUT_MS = 10_000;

async function fetchWithTimeout(
  fetchImpl: LocalControlFetch,
  url: string | URL,
  init: Omit<RequestInit, "signal"> = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<Response> {
  return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

async function requestLocalJson<T>(options: {
  endpoint: MachineRuntimeEndpointRecord;
  path: string;
  method?: "GET" | "POST";
  body?: unknown;
  fetchImpl?: LocalControlFetch;
  timeoutMs?: number;
}): Promise<T> {
  const response = await fetchWithTimeout(
    options.fetchImpl ?? fetch,
    new URL(options.path, options.endpoint.base_url),
    {
      method: options.method ?? "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${options.endpoint.token}`,
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    },
    options.timeoutMs,
  );

  if (!response.ok) {
    throw new Error(`host-local ${options.path} returned HTTP ${response.status}`);
  }

  return (await response.json()) as T;
}

export async function readHostLocalLaunchStatus(options: {
  endpoint: MachineRuntimeEndpointRecord;
  fetchImpl?: LocalControlFetch;
}): Promise<HostLocalLaunchStatus> {
  return await requestLocalJson<HostLocalLaunchStatus>({
    ...options,
    path: "/host-local/v1/launch-status",
  });
}

export async function readHostLocalPackageUpdateReadiness(options: {
  endpoint: MachineRuntimeEndpointRecord;
  fetchImpl?: LocalControlFetch;
}): Promise<HostLocalPackageUpdateReadiness> {
  const response = await fetchWithTimeout(
    options.fetchImpl ?? fetch,
    new URL("/host-local/v1/package-update-readiness", options.endpoint.base_url),
    {
      headers: {
        accept: "application/json",
        authorization: `Bearer ${options.endpoint.token}`,
      },
    },
  );
  if (response.status === 404) {
    return "unsupported";
  }
  if (!response.ok) {
    throw new Error(`host-local package-update-readiness returned HTTP ${response.status}`);
  }
  const body = (await response.json()) as { status?: unknown };
  if (body.status !== "ready" && body.status !== "busy" && body.status !== "unsupported") {
    throw new Error("host-local package-update-readiness returned an invalid response");
  }
  return body.status;
}

export async function rotateHostLocalInvite(options: {
  endpoint: MachineRuntimeEndpointRecord;
  fetchImpl?: LocalControlFetch;
}): Promise<HostLocalLaunchStatus> {
  return await requestLocalJson<HostLocalLaunchStatus>({
    ...options,
    method: "POST",
    path: "/host-local/v1/invite/rotate",
    timeoutMs: 45_000,
  });
}

export async function reconnectHostLocalRelay(options: {
  endpoint: MachineRuntimeEndpointRecord;
  fetchImpl?: LocalControlFetch;
  timeoutMs?: number;
}): Promise<HostLocalLaunchStatus> {
  return await requestLocalJson<HostLocalLaunchStatus>({
    endpoint: options.endpoint,
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    timeoutMs: options.timeoutMs ?? 250_000,
    method: "POST",
    path: "/host-local/v1/relay/reconnect",
  });
}

export async function readHostLocalProject(options: {
  endpoint: MachineRuntimeEndpointRecord;
  fetchImpl?: LocalControlFetch;
}): Promise<HostLocalProjectProjection> {
  return await requestLocalJson<HostLocalProjectProjection>({
    ...options,
    path: "/host-local/v1/project",
  });
}

export async function readHostLocalProviderConfig(options: {
  endpoint: MachineRuntimeEndpointRecord;
  fetchImpl?: LocalControlFetch;
}): Promise<HostProviderConfigProjection> {
  return await requestLocalJson<HostProviderConfigProjection>({
    ...options,
    path: "/host-local/v1/provider/config",
  });
}

export async function writeHostLocalProviderConfig(options: {
  endpoint: MachineRuntimeEndpointRecord;
  body: HostLocalProviderConfigBody;
  fetchImpl?: LocalControlFetch;
}): Promise<HostProviderConfigProjection> {
  return await requestLocalJson<HostProviderConfigProjection>({
    endpoint: options.endpoint,
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    method: "POST",
    path: "/host-local/v1/provider/config",
    body: options.body,
  });
}

export async function requestHostLocalShutdown(options: {
  endpoint: MachineRuntimeEndpointRecord;
  fetchImpl?: LocalControlFetch;
}): Promise<void> {
  await requestLocalJson<{ ok: true }>({
    ...options,
    method: "POST",
    path: "/host-local/v1/shutdown",
  });
}

export async function requestHostLocalIdleShutdown(options: {
  endpoint: MachineRuntimeEndpointRecord;
  fetchImpl?: LocalControlFetch;
}): Promise<HostLocalIdleShutdownDisposition> {
  const response = await fetchWithTimeout(
    options.fetchImpl ?? fetch,
    new URL("/host-local/v1/shutdown-if-idle", options.endpoint.base_url),
    {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${options.endpoint.token}`,
      },
    },
  );
  if (response.status === 404) {
    return "unsupported";
  }
  if (!response.ok) {
    throw new Error(`host-local shutdown-if-idle returned HTTP ${response.status}`);
  }

  const body = (await response.json()) as { disposition?: unknown };
  if (
    body.disposition !== "accepted" &&
    body.disposition !== "busy" &&
    body.disposition !== "unsupported"
  ) {
    throw new Error("host-local shutdown-if-idle returned an invalid response");
  }
  return body.disposition;
}
