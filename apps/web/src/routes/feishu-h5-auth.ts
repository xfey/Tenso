import { FEISHU_H5_REQUIRED_USER_SCOPE } from "@tutti/shared/schemas/api";

const FEISHU_H5_SDK_URL = "https://lf1-cdn-tos.bytegoofy.com/goofy/lark/op/h5-js-sdk-1.5.48.js";
const DEFAULT_TIMEOUT_MS = 60_000;
export const FEISHU_H5_AUTHORIZATION_SCOPES = [FEISHU_H5_REQUIRED_USER_SCOPE] as const;

type FeishuRequestAccessResult = {
  code?: unknown;
  state?: unknown;
};

type FeishuRequestAccessFailure = {
  errno?: unknown;
  errCode?: unknown;
  errString?: unknown;
  errMsg?: unknown;
};

export type FeishuH5Sdk = {
  ready(callback: () => void): void;
  error(callback: (error: FeishuRequestAccessFailure) => void): void;
};

export type FeishuH5Client = {
  requestAccess?(options: {
    appID: string;
    scopeList: string[];
    state: string;
    success(result: FeishuRequestAccessResult): void;
    fail(error: FeishuRequestAccessFailure): void;
  }): void;
  requestAuthCode?(options: {
    appId: string;
    success(result: { code?: unknown }): void;
    fail(error: FeishuRequestAccessFailure): void;
  }): void;
};

export class FeishuH5AuthorizationError extends Error {
  constructor(
    readonly code: "client_unavailable" | "request_failed" | "state_mismatch",
    readonly stage?: "sdk" | "request_access" | "request_auth_code",
    readonly errno?: number,
    readonly platformDetail?: string,
  ) {
    super(code.replaceAll("_", " "));
    this.name = "FeishuH5AuthorizationError";
  }
}

function safePlatformDetail(error: FeishuRequestAccessFailure): string | undefined {
  const details: string[] = [];
  if (typeof error.errCode === "number" && Number.isSafeInteger(error.errCode)) {
    details.push(`errCode ${error.errCode}`);
  }
  for (const value of [error.errString, error.errMsg]) {
    if (typeof value !== "string") {
      continue;
    }
    const normalized = Array.from(value, (character) => {
      const code = character.charCodeAt(0);
      return code <= 31 || code === 127 ? " " : character;
    })
      .join("")
      .replace(/\s+/gu, " ")
      .trim();
    if (normalized !== "" && !details.includes(normalized)) {
      details.push(normalized);
    }
  }
  if (details.length === 0) {
    return undefined;
  }
  const joined = details.join(" · ");
  return joined.length <= 180 ? joined : `${joined.slice(0, 177)}...`;
}

function safeErrno(error: FeishuRequestAccessFailure): number | undefined {
  return typeof error.errno === "number" && Number.isSafeInteger(error.errno)
    ? error.errno
    : undefined;
}

export function requestFeishuH5AuthorizationCode(
  input: {
    appId: string;
    state: string;
    scopes?: readonly string[];
    allowLegacyFallback?: boolean;
  },
  bridge: { sdk?: FeishuH5Sdk; client: FeishuH5Client; timeoutMs?: number },
): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let legacyRequestStarted = false;
    let accessRequestStarted = false;
    const finish = (result: { code: string } | { error: FeishuH5AuthorizationError }) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if ("error" in result) {
        reject(result.error);
      } else {
        resolve(result.code);
      }
    };
    const timer = setTimeout(
      () => finish({ error: new FeishuH5AuthorizationError("client_unavailable") }),
      bridge.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );

    const requestLegacyCode = () => {
      if (legacyRequestStarted || settled) {
        return;
      }
      legacyRequestStarted = true;
      if (input.allowLegacyFallback === false) {
        finish({
          error: new FeishuH5AuthorizationError("request_failed", "request_access"),
        });
        return;
      }
      if (bridge.client.requestAuthCode === undefined) {
        finish({
          error: new FeishuH5AuthorizationError(
            accessRequestStarted ? "request_failed" : "client_unavailable",
            accessRequestStarted ? "request_access" : "request_auth_code",
          ),
        });
        return;
      }
      bridge.client.requestAuthCode({
        appId: input.appId,
        success: (result) => {
          if (typeof result.code !== "string" || result.code.trim() === "") {
            finish({
              error: new FeishuH5AuthorizationError("request_failed", "request_auth_code"),
            });
          } else {
            finish({ code: result.code });
          }
        },
        fail: (error) =>
          finish({
            error: new FeishuH5AuthorizationError(
              "request_failed",
              "request_auth_code",
              safeErrno(error),
              safePlatformDetail(error),
            ),
          }),
      });
    };

    const requestAccessCode = () => {
      if (accessRequestStarted || settled) {
        return;
      }
      accessRequestStarted = true;
      if (bridge.client.requestAccess === undefined) {
        requestLegacyCode();
        return;
      }
      bridge.client.requestAccess({
        appID: input.appId,
        scopeList: [...(input.scopes ?? FEISHU_H5_AUTHORIZATION_SCOPES)],
        state: input.state,
        success: (result) => {
          if (typeof result.code !== "string" || result.code.trim() === "") {
            finish({ error: new FeishuH5AuthorizationError("request_failed", "request_access") });
            return;
          }
          if (result.state !== undefined && result.state !== input.state) {
            finish({ error: new FeishuH5AuthorizationError("state_mismatch", "request_access") });
            return;
          }
          finish({ code: result.code });
        },
        fail: (error) => {
          const errno = safeErrno(error);
          if (errno === 103) {
            requestLegacyCode();
            return;
          }
          finish({
            error: new FeishuH5AuthorizationError(
              "request_failed",
              "request_access",
              errno,
              safePlatformDetail(error),
            ),
          });
        },
      });
    };

    if (bridge.sdk === undefined) {
      requestAccessCode();
    } else {
      bridge.sdk.error((error) => {
        finish({
          error: new FeishuH5AuthorizationError("request_failed", "sdk", safeErrno(error)),
        });
      });
      bridge.sdk.ready(requestAccessCode);
    }
  });
}

type FeishuWindow = Window & {
  h5sdk?: FeishuH5Sdk;
  tt?: FeishuH5Client;
};

type FeishuH5Bridge = { sdk?: FeishuH5Sdk; client: FeishuH5Client };

let sdkLoad: Promise<FeishuH5Bridge> | null = null;

function currentBridge(windowObject: FeishuWindow): FeishuH5Bridge | null {
  return windowObject.tt === undefined
    ? null
    : {
        client: windowObject.tt,
        ...(windowObject.h5sdk === undefined ? {} : { sdk: windowObject.h5sdk }),
      };
}

export function loadFeishuH5Bridge(
  windowObject: FeishuWindow = window,
  documentObject: Document = document,
): Promise<FeishuH5Bridge> {
  const existing = currentBridge(windowObject);
  if (existing !== null) {
    return Promise.resolve(existing);
  }
  if (sdkLoad !== null) {
    return sdkLoad;
  }

  const loading = new Promise<FeishuH5Bridge>((resolve, reject) => {
    const script = documentObject.createElement("script");
    const timer = setTimeout(() => {
      script.remove();
      reject(new FeishuH5AuthorizationError("client_unavailable"));
    }, DEFAULT_TIMEOUT_MS);
    script.async = true;
    script.crossOrigin = "anonymous";
    script.src = FEISHU_H5_SDK_URL;
    script.onload = () => {
      clearTimeout(timer);
      const bridge = currentBridge(windowObject);
      if (bridge === null) {
        reject(new FeishuH5AuthorizationError("client_unavailable"));
      } else {
        resolve(bridge);
      }
    };
    script.onerror = () => {
      clearTimeout(timer);
      reject(new FeishuH5AuthorizationError("client_unavailable"));
    };
    documentObject.head.append(script);
  });
  const result = loading.catch((error: unknown) => {
    sdkLoad = null;
    throw error;
  });
  sdkLoad = result;

  return result;
}

export async function authorizeFeishuH5(input: {
  appId: string;
  state: string;
  scopes?: readonly string[];
  allowLegacyFallback?: boolean;
}): Promise<string> {
  const bridge = await loadFeishuH5Bridge();
  return await requestFeishuH5AuthorizationCode(input, bridge);
}
