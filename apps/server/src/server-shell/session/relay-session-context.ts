import { randomUUID } from "node:crypto";

import {
  parseFeishuPlatformSessionContext,
  parseRelaySessionContext,
  type FeishuPlatformSessionContext,
  type RelaySessionContext,
} from "@tutti/shared/schemas/internal";

export const RELAY_SESSION_CONTEXT_METADATA_KEY = "relay_session_context";
export const FEISHU_PLATFORM_SESSION_CONTEXT_METADATA_KEY = "feishu_platform_session_context";
export const TRUSTED_RELAY_METADATA_REQUEST_HEADER = "x-tutti-internal-relay-metadata-id";

export type RelaySessionContextReadResult =
  | { kind: "present"; context: RelaySessionContext }
  | { kind: "missing" }
  | { kind: "invalid" };

export type FeishuPlatformSessionContextReadResult =
  | { kind: "present"; context: FeishuPlatformSessionContext }
  | { kind: "missing" }
  | { kind: "invalid" };

export class RelaySessionInvalidError extends Error {
  readonly statusCode = 401;
  readonly code = "relay_session_invalid";

  constructor(message = "Relay session context is missing or invalid") {
    super(message);
    this.name = "RelaySessionInvalidError";
  }
}

export class TrustedRelaySessionMetadataStore {
  readonly #entries = new Map<string, unknown>();

  stage(metadata: unknown): string {
    const requestId = randomUUID();
    this.#entries.set(requestId, metadata);
    return requestId;
  }

  consume(requestId: string): unknown {
    const metadata = this.#entries.get(requestId);
    this.#entries.delete(requestId);
    return metadata;
  }
}

export function createTrustedRelaySessionMetadataStore(): TrustedRelaySessionMetadataStore {
  return new TrustedRelaySessionMetadataStore();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readRelaySessionContext(metadata: unknown): RelaySessionContextReadResult {
  if (!isRecord(metadata) || !(RELAY_SESSION_CONTEXT_METADATA_KEY in metadata)) {
    return { kind: "missing" };
  }

  const context = parseRelaySessionContext(metadata[RELAY_SESSION_CONTEXT_METADATA_KEY]);
  if (context === null) {
    return { kind: "invalid" };
  }

  return { kind: "present", context };
}

export function requireRelaySessionContext(metadata: unknown): RelaySessionContext {
  const result = readRelaySessionContext(metadata);
  if (result.kind !== "present") {
    throw new RelaySessionInvalidError();
  }

  return result.context;
}

export function readFeishuPlatformSessionContext(
  metadata: unknown,
): FeishuPlatformSessionContextReadResult {
  if (!isRecord(metadata) || !(FEISHU_PLATFORM_SESSION_CONTEXT_METADATA_KEY in metadata)) {
    return { kind: "missing" };
  }

  const context = parseFeishuPlatformSessionContext(
    metadata[FEISHU_PLATFORM_SESSION_CONTEXT_METADATA_KEY],
  );
  if (context === null) {
    return { kind: "invalid" };
  }

  return { kind: "present", context };
}

export function requireFeishuPlatformSessionContext(
  metadata: unknown,
): FeishuPlatformSessionContext {
  const result = readFeishuPlatformSessionContext(metadata);
  if (result.kind !== "present") {
    throw new RelaySessionInvalidError();
  }

  return result.context;
}
