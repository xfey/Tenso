import { isAbsolute } from "node:path";

import { REDACTION_LABELS, redactText } from "@tutti/shared/utils";

import type {
  CodexAppServerJsonRpcNotification,
  CodexAppServerJsonRpcServerRequest,
} from "./json-rpc.js";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isApiKeyAccount(value: unknown): value is { type: "apiKey" } {
  return isRecord(value) && value.type === "apiKey";
}

export function readThreadId(value: unknown): string | null {
  if (!isRecord(value) || !isRecord(value.thread) || typeof value.thread.id !== "string") {
    return null;
  }

  return value.thread.id;
}

export function readTurnStatus(value: unknown): string | null {
  if (!isRecord(value) || !isRecord(value.turn) || typeof value.turn.status !== "string") {
    return null;
  }

  return value.turn.status;
}

export function readTurnId(value: unknown): string | null {
  return isRecord(value) && isRecord(value.turn) && typeof value.turn.id === "string"
    ? value.turn.id
    : null;
}

const PROVIDER_ERROR_CODES = new Set([
  "insufficient_quota",
  "invalid_api_key",
  "model_not_found",
  "rate_limit_exceeded",
  "invalid_json_schema",
  "invalid_request_error",
]);

function structuredProviderErrorCode(message: unknown): string | undefined {
  // Some compatible gateways send a JSON error as the entire SSE error
  // message. Codex then reports the unit variant `other`, without HTTP facts.
  // Parse only this bounded envelope, never embedded JSON or arbitrary prose.
  if (typeof message !== "string" || message.length > 8192) return undefined;
  try {
    const body: unknown = JSON.parse(message);
    if (!isRecord(body) || !isRecord(body.error)) return undefined;
    for (const field of [body.error.code, body.error.type]) {
      if (typeof field === "string" && PROVIDER_ERROR_CODES.has(field)) return field;
    }
  } catch {
    // Unknown provider errors remain unknown; no guessing from message text.
  }
  return undefined;
}

export function readTurnError(value: unknown): {
  message?: string;
  code?: string;
  httpStatus?: number;
} {
  if (!isRecord(value) || !isRecord(value.turn) || !isRecord(value.turn.error)) {
    return {};
  }

  const error = value.turn.error;
  const details: {
    message?: string;
    code?: string;
    httpStatus?: number;
  } = {};

  if (typeof error.message === "string") {
    details.message = error.message;
  }
  if (typeof error.code === "string") {
    details.code = error.code;
  }

  if (error.codexErrorInfo === "usageLimitExceeded") {
    // Unit variants are strings in the app-server protocol, unlike variants
    // carrying HTTP metadata. Do not lose this explicit quota refusal.
    details.code = "usageLimitExceeded";
  } else if (isRecord(error.codexErrorInfo)) {
    const [firstKey] = Object.keys(error.codexErrorInfo);
    if (firstKey !== undefined) {
      details.code = firstKey;
      const nested = error.codexErrorInfo[firstKey];
      if (isRecord(nested) && typeof nested.httpStatusCode === "number") {
        details.httpStatus = nested.httpStatusCode;
      }
    }
  }

  if (details.code === undefined || details.code === "other") {
    const code = structuredProviderErrorCode(error.message);
    if (code !== undefined) details.code = code;
  }

  // New API exposes this pre-charge refusal as transport text rather than a JSON code.
  // Match its exact bounded error format only; model output and generic 403s are never classified.
  if (
    typeof error.message === "string" &&
    error.message.length <= 8192 &&
    /403 Forbidden: 预扣费额度失败, 用户剩余额度: [＄$][0-9.]+, 需要预扣费额度: [＄$][0-9.]+/u.test(
      error.message,
    )
  ) {
    details.code = "insufficient_quota";
    details.httpStatus = 403;
  }

  return details;
}

export function extractServerRequestMethod(value: CodexAppServerJsonRpcServerRequest): string {
  return value.method;
}

export function extractAgentText(notification: CodexAppServerJsonRpcNotification): string {
  if (!isRecord(notification.params)) {
    return "";
  }

  if (
    notification.method === "item/agentMessage/delta" &&
    typeof notification.params.delta === "string"
  ) {
    return notification.params.delta;
  }

  if (
    notification.method === "item/completed" &&
    isRecord(notification.params.item) &&
    notification.params.item.type === "agentMessage" &&
    typeof notification.params.item.text === "string"
  ) {
    return notification.params.item.text;
  }

  return "";
}

/** Ignore explicitly foreign identities; absent IDs retain legacy protocol compatibility. */
export function notificationMatchesTurn(
  notification: CodexAppServerJsonRpcNotification,
  scope: { threadId: string; turnId: string | null },
): boolean {
  if (!isRecord(notification.params)) return false;
  const params = notification.params;
  const turnId = typeof params.turnId === "string" ? params.turnId : readTurnId(params);
  return (
    (typeof params.threadId !== "string" || params.threadId === scope.threadId) &&
    (scope.turnId === null || turnId === null || turnId === scope.turnId)
  );
}

/** Completed items replace deltas; final-answer phase outranks later commentary. */
export function collectAgentText(
  notifications: readonly CodexAppServerJsonRpcNotification[],
  scope?: { threadId: string; turnId: string | null },
): string {
  const items = new Map<string, { text: string; phase: unknown; complete: boolean }>();
  for (const notification of notifications) {
    if (scope !== undefined && !notificationMatchesTurn(notification, scope)) continue;
    if (!isRecord(notification.params)) continue;
    const params = notification.params;
    const item = isRecord(params.item) ? params.item : undefined;
    if (notification.method === "item/agentMessage/delta" && typeof params.delta === "string") {
      const id = typeof params.itemId === "string" ? params.itemId : "legacy";
      const current = items.get(id) ?? { text: "", phase: null, complete: false };
      if (!current.complete) current.text += params.delta;
      items.set(id, current);
    } else if (
      (notification.method === "item/completed" || notification.method === "item/started") &&
      item?.type === "agentMessage"
    ) {
      const id = typeof item.id === "string" ? item.id : "legacy";
      const current = items.get(id) ?? { text: "", phase: null, complete: false };
      if (item.phase !== undefined) current.phase = item.phase;
      if (notification.method === "item/completed" && typeof item.text === "string") {
        current.text = item.text;
        current.complete = true;
      }
      items.set(id, current);
    }
  }
  const messages = [...items.values()];
  return (
    (
      messages.findLast((item) => item.phase === "final_answer") ??
      messages.findLast((item) => item.phase === null)
    )?.text ?? ""
  );
}

export function createCodexSpawnEnv(
  codexHome: string,
  baseEnv: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    CODEX_HOME: codexHome,
    // Codex calls the invocation-local transport. Native HTTP clients can
    // discover a system proxy even when proxy environment variables are absent.
    // Bypass loopback only; external destinations retain their proxy behavior.
    NO_PROXY: "127.0.0.1,localhost,::1",
    no_proxy: "127.0.0.1,localhost,::1",
  };

  if (baseEnv.PATH !== undefined) {
    env.PATH = baseEnv.PATH;
  }
  if (baseEnv.HOME !== undefined) {
    env.HOME = baseEnv.HOME;
  }

  return env;
}

export function redactWithKnownValues(value: string, sensitiveValues: readonly string[]): string {
  let redacted = redactText(value);
  const orderedSensitiveValues = [...sensitiveValues]
    .filter((sensitiveValue) => sensitiveValue !== "")
    .sort((left, right) => right.length - left.length);

  for (const sensitiveValue of orderedSensitiveValues) {
    redacted = redacted
      .split(sensitiveValue)
      .join(isAbsolute(sensitiveValue) ? REDACTION_LABELS.localPath : "[REDACTED]");
  }
  return redacted;
}

export function containsKnownSecret(value: string, secrets: readonly string[]): boolean {
  return secrets.some((secret) => secret !== "" && value.includes(secret));
}

export function compactText(value: string, maxLength: number): string {
  const normalized = value.replace(/\s+/gu, " ").trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, maxLength)}...`;
}

export { findJsonObjectCandidates } from "../structured-json.js";
