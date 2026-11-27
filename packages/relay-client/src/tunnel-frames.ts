import {
  isIntegrationDeliveryTunnelMetadata,
  parseFeishuPlatformSessionContext,
  parseRelaySessionContext,
} from "@tutti/shared/schemas/internal";

import type {
  RelayHostTunnelRequest,
  RelayHostTunnelResponse,
  RelayHostTunnelWebSocketLike,
  RelayTunnelHeaders,
} from "./tunnel-types.js";

function bufferFromWsMessage(data: unknown): Buffer {
  if (typeof data === "string") {
    return Buffer.from(data, "utf8");
  }

  if (Buffer.isBuffer(data)) {
    return data;
  }

  if (data instanceof ArrayBuffer) {
    return Buffer.from(data);
  }

  if (Array.isArray(data)) {
    return Buffer.concat(data.map((entry) => bufferFromWsMessage(entry)));
  }

  return Buffer.from(String(data), "utf8");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTunnelHeaders(value: unknown): RelayTunnelHeaders | null {
  if (!isRecord(value)) {
    return null;
  }

  const headers: RelayTunnelHeaders = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") {
      headers[key] = entry;
      continue;
    }

    if (Array.isArray(entry) && entry.every((item) => typeof item === "string")) {
      headers[key] = entry;
      continue;
    }

    return null;
  }

  return headers;
}

export function parseHostRequestFrame(
  data: unknown,
  expectedKind: "host_request" | "host_stream_request",
): RelayHostTunnelRequest | null {
  let value: unknown;
  try {
    value = JSON.parse(bufferFromWsMessage(data).toString("utf8")) as unknown;
  } catch {
    return null;
  }

  if (!isRecord(value) || value.kind !== expectedKind) {
    return null;
  }

  const headers = parseTunnelHeaders(value.headers);
  const metadata = isRecord(value.metadata) ? value.metadata : null;
  const metadataKeys = metadata === null ? [] : Object.keys(metadata);
  const hasRelaySessionContext =
    metadata !== null && Object.hasOwn(metadata, "relay_session_context");
  const hasFeishuPlatformSessionContext =
    metadata !== null && Object.hasOwn(metadata, "feishu_platform_session_context");
  const hasIntegrationDelivery =
    metadata !== null && Object.hasOwn(metadata, "integration_delivery");
  const relaySessionContext =
    !hasRelaySessionContext || metadata === null
      ? null
      : parseRelaySessionContext(metadata.relay_session_context);
  const feishuPlatformSessionContext =
    !hasFeishuPlatformSessionContext || metadata === null
      ? null
      : parseFeishuPlatformSessionContext(metadata.feishu_platform_session_context);
  const integrationDelivery =
    !hasIntegrationDelivery ||
    metadata === null ||
    !isIntegrationDeliveryTunnelMetadata(metadata.integration_delivery)
      ? null
      : metadata.integration_delivery;
  if (
    typeof value.request_id !== "string" ||
    typeof value.method !== "string" ||
    typeof value.path !== "string" ||
    headers === null ||
    metadataKeys.length !== 1 ||
    Number(hasRelaySessionContext) +
      Number(hasFeishuPlatformSessionContext) +
      Number(hasIntegrationDelivery) !==
      1 ||
    Number(relaySessionContext !== null) +
      Number(feishuPlatformSessionContext !== null) +
      Number(integrationDelivery !== null) !==
      1 ||
    (value.body_base64 !== undefined && typeof value.body_base64 !== "string")
  ) {
    return null;
  }

  const request: RelayHostTunnelRequest = {
    request_id: value.request_id,
    method: value.method,
    path: value.path,
    headers,
    metadata:
      relaySessionContext !== null
        ? { relay_session_context: relaySessionContext }
        : feishuPlatformSessionContext !== null
          ? { feishu_platform_session_context: feishuPlatformSessionContext }
          : {
              integration_delivery: integrationDelivery as NonNullable<typeof integrationDelivery>,
            },
  };
  if (value.body_base64 !== undefined) {
    request.body_base64 = value.body_base64;
  }

  return request;
}

export function parseHostStreamCancelFrame(data: unknown): string | null {
  let value: unknown;
  try {
    value = JSON.parse(bufferFromWsMessage(data).toString("utf8")) as unknown;
  } catch {
    return null;
  }

  if (
    !isRecord(value) ||
    value.kind !== "host_stream_cancel" ||
    typeof value.request_id !== "string"
  ) {
    return null;
  }

  return value.request_id;
}

function encodeJsonBody(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64");
}

export function internalErrorResponse(requestId: string): RelayHostTunnelResponse {
  return {
    request_id: requestId,
    status_code: 500,
    headers: {
      "content-type": "application/json; charset=utf-8",
    },
    body_base64: encodeJsonBody({
      error: {
        code: "internal_error",
        message: "Internal server error",
        retryable: true,
      },
    }),
  };
}

export function sendResponse(
  socket: RelayHostTunnelWebSocketLike,
  requestId: string,
  response: RelayHostTunnelResponse,
): void {
  socket.send(
    JSON.stringify({
      kind: "host_response",
      ...response,
      request_id: requestId,
    }),
  );
}

export function sendFrame(
  socket: RelayHostTunnelWebSocketLike,
  frame: Record<string, unknown>,
): void {
  socket.send(JSON.stringify(frame));
}

export function chunkToBase64(chunk: Buffer | Uint8Array | string): string {
  if (typeof chunk === "string") {
    return Buffer.from(chunk, "utf8").toString("base64");
  }

  return Buffer.from(chunk).toString("base64");
}
