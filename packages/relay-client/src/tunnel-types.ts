import type { HostConnectionRef, RelayProjectRef } from "@tutti/shared/ids";
import type {
  FeishuPlatformSessionContext,
  IntegrationDeliveryTunnelMetadata,
  RelaySessionContext,
} from "@tutti/shared/schemas/internal";

export type RelayTunnelHeaderValue = string | readonly string[];
export type RelayTunnelHeaders = Record<string, RelayTunnelHeaderValue>;

export type RelayHostTunnelRequest = {
  request_id: string;
  method: string;
  path: string;
  headers: RelayTunnelHeaders;
  body_base64?: string;
  metadata:
    | { relay_session_context: RelaySessionContext }
    | { feishu_platform_session_context: FeishuPlatformSessionContext }
    | { integration_delivery: IntegrationDeliveryTunnelMetadata };
};

export type RelayHostTunnelResponse = {
  request_id: string;
  status_code: number;
  headers?: RelayTunnelHeaders;
  body_base64?: string;
};

export type RelayHostTunnelStreamStart = {
  request_id: string;
  status_code: number;
  headers?: RelayTunnelHeaders;
};

export type RelayHostTunnelStreamSink = {
  signal: AbortSignal;
  start: (response: Omit<RelayHostTunnelStreamStart, "request_id">) => void;
  write: (chunk: Buffer | Uint8Array | string) => void;
  end: () => void;
  error: () => void;
};

export type RelayHostTunnelRequestHandler = (
  request: RelayHostTunnelRequest,
) => Promise<RelayHostTunnelResponse>;

export type RelayHostTunnelStreamRequestHandler = (
  request: RelayHostTunnelRequest,
  sink: RelayHostTunnelStreamSink,
) => Promise<void> | void;

export type RelayHostTunnelWebSocketLike = {
  on(event: "open", listener: () => void): void;
  on(event: "ping", listener: () => void): void;
  on(event: "message", listener: (data: unknown) => void): void;
  on(event: "close", listener: (code?: number, reason?: unknown) => void): void;
  on(event: "error", listener: (error: unknown) => void): void;
  send(data: string, callback?: (error?: Error) => void): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
};

export type RelayHostTunnelConnector = (options: {
  url: string;
  headers: Record<string, string>;
}) => RelayHostTunnelWebSocketLike;

export type RelayHostTunnelHandle = {
  connected: Promise<void>;
  closed: Promise<RelayHostTunnelCloseResult>;
  close: (code?: number, reason?: string) => void;
};

export type RelayHostTunnelCloseResult = {
  code?: number;
  reason?: string;
};

export type ConnectRelayHostTunnelOptions = {
  tunnelUrl: string;
  relayProjectRef: RelayProjectRef;
  hostConnectionRef: HostConnectionRef;
  hostConnectionToken: string;
  heartbeatIntervalMs: number;
  handleRequest: RelayHostTunnelRequestHandler;
  handleStreamRequest?: RelayHostTunnelStreamRequestHandler;
  connect?: RelayHostTunnelConnector;
};
