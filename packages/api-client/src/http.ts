import { TuttiApiError, parseApiError } from "./errors.js";
import { appendQueryParams, joinApiUrl, type QueryParams } from "./url.js";
import {
  FEISHU_DIAGNOSTIC_ID_HEADER,
  FEISHU_WEB_RELEASE_HEADER,
  isFeishuDiagnosticId,
  isFeishuWebRelease,
} from "@tutti/shared/utils";

export type TuttiApiRequestInput = string | URL;
export type TuttiApiRequestCredentials = "include" | "omit" | "same-origin";
export type TuttiApiHeadersInit =
  | Record<string, string>
  | Array<[string, string]>
  | {
      forEach: (callback: (value: string, key: string) => void) => void;
    };
export type TuttiApiRequestInit = {
  method?: string;
  credentials?: TuttiApiRequestCredentials;
  headers?: TuttiApiHeadersInit;
  body?: string;
  signal?: AbortSignal;
};
export type TuttiApiResponse = {
  ok: boolean;
  status: number;
  headers?: {
    get: (name: string) => string | null;
  };
  text: () => Promise<string>;
};
export type TuttiApiFetch = (
  input: TuttiApiRequestInput,
  init?: TuttiApiRequestInit,
) => Promise<TuttiApiResponse>;

export type ApiClientTransport = {
  baseUrl: string;
  fetch?: TuttiApiFetch;
  credentials?: TuttiApiRequestCredentials;
  headers?: TuttiApiHeadersInit;
};

export type RequestJsonOptions = {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  query?: QueryParams;
  body?: unknown;
  headers?: TuttiApiHeadersInit;
  credentials?: TuttiApiRequestCredentials;
  signal?: AbortSignal;
  requireJsonResponse?: boolean;
};

const FORBIDDEN_BROWSER_HEADER_NAMES = new Set(["forwarded", "x-real-ip"]);
const FORBIDDEN_BROWSER_HEADER_PREFIXES = ["x-tutti-", "x-forwarded-"] as const;

function readFetch(fetchImpl?: TuttiApiFetch): TuttiApiFetch {
  if (fetchImpl !== undefined) {
    return fetchImpl;
  }

  if (globalThis.fetch === undefined) {
    throw new TuttiApiError({
      message: "No fetch implementation is available",
      statusCode: 0,
      code: "network_error",
      retryable: true,
    });
  }

  return globalThis.fetch.bind(globalThis) as TuttiApiFetch;
}

function isHeadersLike(
  value: TuttiApiHeadersInit | undefined,
): value is { forEach: (callback: (value: string, key: string) => void) => void } {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "forEach" in value &&
    typeof value.forEach === "function"
  );
}

function headerEntries(headers: TuttiApiHeadersInit | undefined): Array<[string, string]> {
  if (headers === undefined) {
    return [];
  }
  if (isHeadersLike(headers)) {
    const entries: Array<[string, string]> = [];
    headers.forEach((value, key) => entries.push([key, value]));
    return entries;
  }
  if (Array.isArray(headers)) {
    return headers.map(([key, value]) => [key, value]);
  }

  return Object.entries(headers);
}

function isAllowedFeishuDiagnosticHeader(name: string, value: string): boolean {
  const normalized = name.toLowerCase();
  if (normalized === FEISHU_DIAGNOSTIC_ID_HEADER) {
    return isFeishuDiagnosticId(value);
  }
  if (normalized === FEISHU_WEB_RELEASE_HEADER) {
    return isFeishuWebRelease(value);
  }
  return false;
}

function isForbiddenBrowserHeader(name: string, value: string): boolean {
  const normalized = name.toLowerCase();
  if (isAllowedFeishuDiagnosticHeader(normalized, value)) {
    return false;
  }
  return (
    FORBIDDEN_BROWSER_HEADER_NAMES.has(normalized) ||
    FORBIDDEN_BROWSER_HEADER_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  );
}

function mergeHeaders(
  ...headersList: Array<TuttiApiHeadersInit | undefined>
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const headersInit of headersList) {
    for (const [name, value] of headerEntries(headersInit)) {
      if (!isForbiddenBrowserHeader(name, value)) {
        headers[name] = value;
      }
    }
  }

  return headers;
}

async function readJson(
  response: TuttiApiResponse,
  options: { required: boolean; signal?: AbortSignal },
): Promise<unknown> {
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    if (isRequestAborted(error, options.signal)) throw requestAbortedError();
    throw new TuttiApiError({
      message: "The response body could not be read",
      statusCode: response.status,
      code: "response_read_error",
      retryable: true,
    });
  }
  if (text.trim() === "") {
    if (options.required && response.ok) {
      throw new TuttiApiError({
        message: "The response body was empty",
        statusCode: response.status,
        code: "response_parse_error",
        retryable: true,
        details: { reason_code: "empty_response" },
      });
    }
    return undefined;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new TuttiApiError({
      message: "The response body was not valid JSON",
      statusCode: response.status,
      code: "response_parse_error",
      retryable: true,
      details: { reason_code: "invalid_json_response" },
    });
  }
}

export async function requestJson<TResponse>(
  transport: ApiClientTransport,
  path: string,
  request: RequestJsonOptions = {},
): Promise<TResponse> {
  const headers = mergeHeaders({ accept: "application/json" }, transport.headers, request.headers);
  const init: TuttiApiRequestInit = {
    method: request.method ?? "GET",
    credentials: request.credentials ?? transport.credentials ?? "include",
    headers,
    ...(request.signal === undefined ? {} : { signal: request.signal }),
  };

  if (request.body !== undefined) {
    if (!Object.keys(headers).some((name) => name.toLowerCase() === "content-type")) {
      headers["content-type"] = "application/json";
    }
    init.body = JSON.stringify(request.body);
  }

  const url = appendQueryParams(joinApiUrl(transport.baseUrl, path), request.query);
  let response: TuttiApiResponse;
  try {
    response = await readFetch(transport.fetch)(url, init);
  } catch (error) {
    if (isRequestAborted(error, request.signal)) throw requestAbortedError();
    throw new TuttiApiError({
      message: "Network request failed; the operation outcome is not confirmed",
      statusCode: 0,
      code: "network_error",
      retryable: true,
    });
  }

  const value = await readJson(response, {
    required: request.requireJsonResponse === true,
    ...(request.signal === undefined ? {} : { signal: request.signal }),
  });
  if (!response.ok) {
    throw parseApiError(response.status, value);
  }

  return value as TResponse;
}

function isRequestAborted(error: unknown, signal?: AbortSignal): boolean {
  return signal?.aborted === true || (error instanceof Error && error.name === "AbortError");
}

function requestAbortedError(): TuttiApiError {
  return new TuttiApiError({
    message: "Request observation cancelled; operation outcome is unknown",
    statusCode: 0,
    code: "request_aborted",
    retryable: false,
  });
}
