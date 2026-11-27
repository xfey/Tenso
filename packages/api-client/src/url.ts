import { relayProjectRouteSegment, type RelayProjectRef } from "@tutti/shared/ids";

export type QueryParamValue = string | number | boolean | null | undefined;
export type QueryParams = Record<string, QueryParamValue>;

function normalizePath(path: string): string {
  return path.startsWith("/") ? path : `/${path}`;
}

export function joinApiUrl(baseUrl: string, path: string): string {
  const normalizedBase = baseUrl.replace(/\/+$/u, "");
  const normalizedPath = normalizePath(path);
  if (normalizedBase === "") {
    return normalizedPath;
  }

  return `${normalizedBase}${normalizedPath}`;
}

export function appendQueryParams(url: string, query?: QueryParams): string {
  if (query === undefined) {
    return url;
  }

  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) {
      search.set(key, String(value));
    }
  }

  const encoded = search.toString();
  if (encoded === "") {
    return url;
  }

  return `${url}${url.includes("?") ? "&" : "?"}${encoded}`;
}

export function relayUrl(relayBaseUrl: string, path: string, query?: QueryParams): string {
  return appendQueryParams(joinApiUrl(relayBaseUrl, path), query);
}

export function workspacePath(relayProjectRef: RelayProjectRef): string {
  return `/projects/${encodeURIComponent(relayProjectRouteSegment(relayProjectRef))}/workspace`;
}

export function projectOpenPath(relayProjectRef: RelayProjectRef): string {
  return `/projects?open=${encodeURIComponent(relayProjectRouteSegment(relayProjectRef))}`;
}

export function feishuProjectPath(relayProjectRef: RelayProjectRef): string {
  return `/feishu?project=${encodeURIComponent(relayProjectRouteSegment(relayProjectRef))}`;
}

export function feishuPlatformSessionApiPath(relayProjectRef: RelayProjectRef, path = ""): string {
  const normalizedPath = path === "" ? "" : normalizePath(path);
  return `/api/v1/platform-sessions/feishu/projects/${encodeURIComponent(relayProjectRef)}${normalizedPath}`;
}

export function feishuHostProjectApiPath(relayProjectRef: RelayProjectRef, path = ""): string {
  const normalizedPath = path === "" ? "" : normalizePath(path);
  return `${feishuPlatformSessionApiPath(relayProjectRef, "/host/api/v1")}${normalizedPath}`;
}

export function hostProjectApiPath(relayProjectRef: RelayProjectRef, path = ""): string {
  const normalizedPath = path === "" ? "" : normalizePath(path);
  return `/projects/${encodeURIComponent(relayProjectRef)}/host/api/v1${normalizedPath}`;
}

export function hostProjectApiUrl(
  relayBaseUrl: string,
  relayProjectRef: RelayProjectRef,
  path = "",
  query?: QueryParams,
): string {
  return relayUrl(relayBaseUrl, hostProjectApiPath(relayProjectRef, path), query);
}
