import { createRequire } from "node:module";

import { redactAndTruncateText } from "@tutti/shared/utils";

import {
  chunkToBase64,
  internalErrorResponse,
  parseHostRequestFrame,
  parseHostStreamCancelFrame,
  sendFrame,
  sendResponse,
} from "./tunnel-frames.js";
import type {
  ConnectRelayHostTunnelOptions,
  RelayHostTunnelCloseResult,
  RelayHostTunnelHandle,
  RelayHostTunnelStreamSink,
  RelayHostTunnelWebSocketLike,
} from "./tunnel-types.js";

export type * from "./tunnel-types.js";

type WsConstructor = new (
  url: string,
  options: { headers: Record<string, string>; handshakeTimeout: number },
) => RelayHostTunnelWebSocketLike;

const loadNativeModule = createRequire(import.meta.url);
const HOST_LIVENESS_INTERVAL_MULTIPLIER = 4;

function defaultConnector(options: {
  url: string;
  headers: Record<string, string>;
}): RelayHostTunnelWebSocketLike {
  const wsModule = loadNativeModule("ws") as
    | WsConstructor
    | {
        WebSocket?: WsConstructor;
        default?: WsConstructor;
      };
  const WebSocketCtor =
    typeof wsModule === "function" ? wsModule : (wsModule.WebSocket ?? wsModule.default);
  if (WebSocketCtor === undefined) {
    throw new Error("ws WebSocket constructor is unavailable");
  }

  return new WebSocketCtor(options.url, { headers: options.headers, handshakeTimeout: 30_000 });
}

function tunnelUrl(options: ConnectRelayHostTunnelOptions): string {
  const url = new URL(options.tunnelUrl);
  url.searchParams.set("role", "host");
  url.searchParams.set("relay_project_ref", options.relayProjectRef);
  url.searchParams.set("host_connection_ref", options.hostConnectionRef);

  return url.toString();
}

export function connectRelayHostTunnel(
  options: ConnectRelayHostTunnelOptions,
): RelayHostTunnelHandle {
  if (!Number.isFinite(options.heartbeatIntervalMs) || options.heartbeatIntervalMs <= 0) {
    throw new TypeError("Relay heartbeat interval must be a positive finite number");
  }

  const socket = (options.connect ?? defaultConnector)({
    url: tunnelUrl(options),
    headers: {
      authorization: `Bearer ${options.hostConnectionToken}`,
    },
  });
  const livenessTimeoutMs = options.heartbeatIntervalMs * HOST_LIVENESS_INTERVAL_MULTIPLIER;

  let resolveConnected!: () => void;
  let rejectConnected!: (error: Error) => void;
  let connectedSettled = false;
  let opened = false;
  let ending = false;
  let socketClosed = false;
  let livenessTimer: ReturnType<typeof setTimeout> | undefined;
  const connected = new Promise<void>((resolve, reject) => {
    resolveConnected = () => {
      connectedSettled = true;
      resolve();
    };
    rejectConnected = (error) => {
      connectedSettled = true;
      reject(error);
    };
  });

  let resolveClosed!: (result: RelayHostTunnelCloseResult) => void;
  const closed = new Promise<RelayHostTunnelCloseResult>((resolve) => {
    resolveClosed = resolve;
  });
  const streamControllers = new Map<string, AbortController>();

  const clearLivenessDeadline = () => {
    if (livenessTimer !== undefined) {
      clearTimeout(livenessTimer);
      livenessTimer = undefined;
    }
  };
  const terminateSocket = () => {
    if (ending || socketClosed) {
      return;
    }

    ending = true;
    clearLivenessDeadline();
    socket.terminate();
  };
  const refreshLivenessDeadline = () => {
    if (!opened || ending || socketClosed) {
      return;
    }

    clearLivenessDeadline();
    livenessTimer = setTimeout(terminateSocket, livenessTimeoutMs);
    livenessTimer.unref?.();
  };

  socket.on("open", () => {
    opened = true;
    refreshLivenessDeadline();
    resolveConnected();
  });

  socket.on("ping", () => {
    refreshLivenessDeadline();
  });

  socket.on("message", (data) => {
    refreshLivenessDeadline();
    const cancelRequestId = parseHostStreamCancelFrame(data);
    if (cancelRequestId !== null) {
      streamControllers.get(cancelRequestId)?.abort();
      streamControllers.delete(cancelRequestId);
      return;
    }

    const streamRequest = parseHostRequestFrame(data, "host_stream_request");
    if (streamRequest !== null) {
      if (options.handleStreamRequest === undefined) {
        sendFrame(socket, {
          kind: "host_stream_error",
          request_id: streamRequest.request_id,
        });
        return;
      }

      const controller = new AbortController();
      streamControllers.set(streamRequest.request_id, controller);
      const sink: RelayHostTunnelStreamSink = {
        signal: controller.signal,
        start: (response) => {
          sendFrame(socket, {
            kind: "host_stream_start",
            request_id: streamRequest.request_id,
            ...response,
          });
        },
        write: (chunk) => {
          if (controller.signal.aborted) {
            return;
          }

          sendFrame(socket, {
            kind: "host_stream_chunk",
            request_id: streamRequest.request_id,
            body_base64: chunkToBase64(chunk),
          });
        },
        end: () => {
          streamControllers.delete(streamRequest.request_id);
          sendFrame(socket, {
            kind: "host_stream_end",
            request_id: streamRequest.request_id,
          });
        },
        error: () => {
          streamControllers.delete(streamRequest.request_id);
          sendFrame(socket, {
            kind: "host_stream_error",
            request_id: streamRequest.request_id,
          });
        },
      };

      void Promise.resolve()
        .then(() => options.handleStreamRequest?.(streamRequest, sink))
        .catch(() => {
          if (!controller.signal.aborted) {
            sink.error();
          }
        });
      return;
    }

    const request = parseHostRequestFrame(data, "host_request");
    if (request === null) {
      return;
    }

    void Promise.resolve()
      .then(() => options.handleRequest(request))
      .then((response) => {
        sendResponse(socket, request.request_id, response);
      })
      .catch(() => {
        sendResponse(socket, request.request_id, internalErrorResponse(request.request_id));
      });
  });

  socket.on("error", (error) => {
    if (!connectedSettled) {
      rejectConnected(error instanceof Error ? error : new Error("Relay host tunnel failed"));
      return;
    }

    if (opened) {
      terminateSocket();
    }
  });

  socket.on("close", (code, reason) => {
    if (socketClosed) {
      return;
    }

    socketClosed = true;
    ending = true;
    clearLivenessDeadline();
    for (const controller of streamControllers.values()) {
      controller.abort();
    }
    streamControllers.clear();
    if (!connectedSettled) {
      rejectConnected(new Error("Relay host tunnel closed before it opened"));
    }
    const normalizedReason =
      typeof reason === "string"
        ? reason
        : Buffer.isBuffer(reason)
          ? reason.toString("utf8")
          : undefined;
    resolveClosed({
      ...(code === undefined ? {} : { code }),
      ...(normalizedReason === undefined || normalizedReason === ""
        ? {}
        : { reason: redactAndTruncateText(normalizedReason, 120) }),
    });
  });

  return {
    connected,
    closed,
    close: (code = 1000, reason = "closed") => {
      if (ending || socketClosed) {
        return;
      }

      ending = true;
      clearLivenessDeadline();
      socket.close(code, reason);
    },
  };
}
