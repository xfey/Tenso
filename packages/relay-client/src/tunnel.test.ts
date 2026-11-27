import {
  createHostConnectionRef,
  createRelayAccountRef,
  createRelayClientSessionId,
  createRelayPlatformSessionRef,
  createRelayProjectRef,
} from "@tutti/shared/ids";
import { afterEach, describe, expect, it, vi } from "vitest";

import { parseHostRequestFrame } from "./tunnel-frames.js";
import { connectRelayHostTunnel, type RelayHostTunnelWebSocketLike } from "./tunnel.js";

class FakeSocket implements RelayHostTunnelWebSocketLike {
  readonly sent: string[] = [];
  readonly listeners = new Map<string, Array<(...args: never[]) => void>>();
  closed = false;
  terminateCalls = 0;

  on(event: "open", listener: () => void): void;
  on(event: "ping", listener: () => void): void;
  on(event: "message", listener: (data: unknown) => void): void;
  on(event: "close", listener: (code?: number, reason?: unknown) => void): void;
  on(event: "error", listener: (error: unknown) => void): void;
  on(
    event: "open" | "ping" | "message" | "close" | "error",
    listener:
      | (() => void)
      | ((data: unknown) => void)
      | ((code?: number, reason?: unknown) => void),
  ): void {
    const listeners = this.listeners.get(event) ?? [];
    listeners.push(listener);
    this.listeners.set(event, listeners);
  }

  send(data: string, callback?: (error?: Error) => void): void {
    this.sent.push(data);
    callback?.();
  }

  close(): void {
    this.closed = true;
    this.emit("close");
  }

  terminate(): void {
    this.terminateCalls += 1;
    this.closed = true;
    this.emit("close", 1006);
  }

  emit(
    event: "open" | "ping" | "message" | "close" | "error",
    data?: unknown,
    reason?: unknown,
  ): void {
    for (const listener of this.listeners.get(event) ?? []) {
      (listener as (data?: unknown, reason?: unknown) => void)(data, reason);
    }
  }
}

function relayContext(relayProjectRef = createRelayProjectRef()) {
  return {
    account_ref: createRelayAccountRef(),
    display_name: "Ada",
    avatar: { kind: "initials" as const, initials: "AD", color: "green" as const },
    membership: {
      label: "member" as const,
      relay_project_ref: relayProjectRef,
      joined_at: "2026-05-12T12:00:00.000Z",
    },
    client_session_id: createRelayClientSessionId(),
    client_session_created_at: "2026-05-12T12:00:00.000Z",
  };
}

function feishuContext(relayProjectRef = createRelayProjectRef()) {
  return {
    platform_session_ref: createRelayPlatformSessionRef(),
    account_ref: createRelayAccountRef(),
    display_name: "Ada",
    avatar: { kind: "initials" as const, initials: "AD", color: "green" as const },
    membership: {
      label: "member" as const,
      relay_project_ref: relayProjectRef,
      joined_at: "2026-08-26T12:00:00.000Z",
    },
    binding_ref: "binding_fixture",
    installation_ref: "installation_fixture",
    external_subject_ref: "open_id:member_fixture",
    platform_session_created_at: "2026-08-26T12:00:01.000Z",
    platform_session_expires_at: "2026-08-27T00:00:01.000Z",
  };
}

function parseTunnelFrame(frame: string | undefined): Record<string, unknown> {
  return JSON.parse(frame ?? "{}") as Record<string, unknown>;
}

describe("relay host tunnel client", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("connects with host tunnel query params and bearer token", async () => {
    const relayProjectRef = createRelayProjectRef();
    const hostConnectionRef = createHostConnectionRef();
    const socket = new FakeSocket();
    let connectOptions:
      | {
          url: string;
          headers: Record<string, string>;
        }
      | undefined;

    const tunnel = connectRelayHostTunnel({
      tunnelUrl: "ws://127.0.0.1:4370/host-control/v1/tunnel",
      relayProjectRef,
      hostConnectionRef,
      hostConnectionToken: "visible-once-token",
      heartbeatIntervalMs: 15_000,
      handleRequest: (request) =>
        Promise.resolve({
          request_id: request.request_id,
          status_code: 204,
        }),
      connect: (options) => {
        connectOptions = options;
        return socket;
      },
    });

    socket.emit("open");
    await tunnel.connected;

    expect(connectOptions?.headers).toEqual({
      authorization: "Bearer visible-once-token",
    });
    const url = new URL(connectOptions?.url ?? "");
    expect(url.pathname).toBe("/host-control/v1/tunnel");
    expect(url.searchParams.get("role")).toBe("host");
    expect(url.searchParams.get("relay_project_ref")).toBe(relayProjectRef);
    expect(url.searchParams.get("host_connection_ref")).toBe(hostConnectionRef);
  });

  it("reports a bounded close result without rejecting an established tunnel", async () => {
    const socket = new FakeSocket();
    const tunnel = connectRelayHostTunnel({
      tunnelUrl: "ws://127.0.0.1:4370/host-control/v1/tunnel",
      relayProjectRef: createRelayProjectRef(),
      hostConnectionRef: createHostConnectionRef(),
      hostConnectionToken: "visible-once-token",
      heartbeatIntervalMs: 15_000,
      handleRequest: (request) =>
        Promise.resolve({ request_id: request.request_id, status_code: 204 }),
      connect: () => socket,
    });
    socket.emit("open");
    await tunnel.connected;

    socket.emit("close", 1006, Buffer.from("network changed sk-proj-example-secret"));

    await expect(tunnel.closed).resolves.toEqual({
      code: 1006,
      reason: "network changed [REDACTED:provider_api_key]",
    });
  });

  it("dispatches host request frames and sends host responses", async () => {
    const relayProjectRef = createRelayProjectRef();
    const socket = new FakeSocket();
    const tunnel = connectRelayHostTunnel({
      tunnelUrl: "ws://127.0.0.1:4370/host-control/v1/tunnel",
      relayProjectRef,
      hostConnectionRef: createHostConnectionRef(),
      hostConnectionToken: "visible-once-token",
      heartbeatIntervalMs: 15_000,
      handleRequest: (request) => {
        expect(request.path).toBe("/api/v1/bootstrap");
        if (!("relay_session_context" in request.metadata)) {
          throw new Error("expected Relay session metadata");
        }
        expect(request.metadata.relay_session_context.membership.relay_project_ref).toBe(
          relayProjectRef,
        );

        return Promise.resolve({
          request_id: request.request_id,
          status_code: 200,
          headers: {
            "content-type": "application/json",
          },
          body_base64: Buffer.from(JSON.stringify({ ok: true }), "utf8").toString("base64"),
        });
      },
      connect: () => socket,
    });
    socket.emit("open");
    await tunnel.connected;

    socket.emit(
      "message",
      JSON.stringify({
        kind: "host_request",
        request_id: "request-1",
        method: "GET",
        path: "/api/v1/bootstrap",
        headers: {
          accept: "application/json",
        },
        metadata: {
          relay_session_context: relayContext(relayProjectRef),
        },
      }),
    );
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    expect(socket.sent).toHaveLength(1);
    expect(JSON.parse(socket.sent[0] ?? "{}")).toMatchObject({
      kind: "host_response",
      request_id: "request-1",
      status_code: 200,
      headers: {
        "content-type": "application/json",
      },
    });
  });

  it("turns handler failures into redacted internal errors", async () => {
    const socket = new FakeSocket();
    const tunnel = connectRelayHostTunnel({
      tunnelUrl: "ws://127.0.0.1:4370/host-control/v1/tunnel",
      relayProjectRef: createRelayProjectRef(),
      hostConnectionRef: createHostConnectionRef(),
      hostConnectionToken: "visible-once-token",
      heartbeatIntervalMs: 15_000,
      handleRequest: () => {
        throw new Error("provider secret leaked");
      },
      connect: () => socket,
    });
    socket.emit("open");
    await tunnel.connected;
    socket.emit(
      "message",
      JSON.stringify({
        kind: "host_request",
        request_id: "request-2",
        method: "GET",
        path: "/api/v1/bootstrap",
        headers: {},
        metadata: {
          relay_session_context: relayContext(),
        },
      }),
    );
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    const frame = JSON.parse(socket.sent[0] ?? "{}") as { body_base64?: string };
    const body = Buffer.from(frame.body_base64 ?? "", "base64").toString("utf8");
    expect(frame).toMatchObject({
      kind: "host_response",
      request_id: "request-2",
      status_code: 500,
    });
    expect(body).toContain("internal_error");
    expect(body).not.toContain("provider secret");
  });

  it("accepts the narrow trusted Integration delivery metadata union", async () => {
    const relayProjectRef = createRelayProjectRef();
    const socket = new FakeSocket();
    let observed = false;
    const tunnel = connectRelayHostTunnel({
      tunnelUrl: "ws://127.0.0.1:4370/host-control/v1/tunnel",
      relayProjectRef,
      hostConnectionRef: createHostConnectionRef(),
      hostConnectionToken: "visible-once-token",
      heartbeatIntervalMs: 15_000,
      handleRequest: (request) => {
        if (!("integration_delivery" in request.metadata)) {
          throw new Error("expected Integration delivery metadata");
        }
        observed = true;
        expect(request.metadata.integration_delivery).toMatchObject({
          relay_project_ref: relayProjectRef,
          binding_ref: "binding_fixture",
          receipt_key: "receipt_fixture",
        });
        return Promise.resolve({ request_id: request.request_id, status_code: 204 });
      },
      connect: () => socket,
    });
    socket.emit("open");
    await tunnel.connected;
    socket.emit(
      "message",
      JSON.stringify({
        kind: "host_request",
        request_id: "integration-request-1",
        method: "POST",
        path: "/internal/integration/v1/conversation-sources",
        headers: {},
        metadata: {
          integration_delivery: {
            protocol_version: 1,
            relay_project_ref: relayProjectRef,
            installation: {
              platform: "feishu",
              installation_ref: "installation_fixture",
            },
            binding_ref: "binding_fixture",
            receipt_key: "receipt_fixture",
            verified_at: "2026-08-25T12:00:02.000Z",
          },
        },
      }),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(observed).toBe(true);
    expect(JSON.parse(socket.sent[0] ?? "{}")).toMatchObject({
      kind: "host_response",
      request_id: "integration-request-1",
      status_code: 204,
    });
  });

  it("rejects tunnel metadata with mixed or additional authority fields", () => {
    const relayProjectRef = createRelayProjectRef();
    const integrationDelivery = {
      protocol_version: 1,
      relay_project_ref: relayProjectRef,
      installation: { platform: "feishu", installation_ref: "installation_fixture" },
      binding_ref: "binding_fixture",
      receipt_key: "receipt_fixture",
      verified_at: "2026-08-25T12:00:02.000Z",
    };
    const frame = (metadata: Record<string, unknown>) =>
      JSON.stringify({
        kind: "host_request",
        request_id: "integration-request-invalid",
        method: "POST",
        path: "/internal/integration/v1/conversation-sources",
        headers: {},
        metadata,
      });

    expect(
      parseHostRequestFrame(
        frame({
          integration_delivery: integrationDelivery,
          relay_session_context: relayContext(relayProjectRef),
        }),
        "host_request",
      ),
    ).toBeNull();
    expect(
      parseHostRequestFrame(
        frame({
          feishu_platform_session_context: feishuContext(relayProjectRef),
          relay_session_context: relayContext(relayProjectRef),
        }),
        "host_request",
      ),
    ).toBeNull();
    expect(
      parseHostRequestFrame(
        frame({ integration_delivery: integrationDelivery, unexpected_authority: true }),
        "host_request",
      ),
    ).toBeNull();
  });

  it("parses the dedicated Feishu platform session metadata variant", () => {
    const relayProjectRef = createRelayProjectRef();
    const context = feishuContext(relayProjectRef);
    const parsed = parseHostRequestFrame(
      JSON.stringify({
        kind: "host_request",
        request_id: "feishu-platform-request",
        method: "GET",
        path: "/api/v1/bootstrap",
        headers: {},
        metadata: { feishu_platform_session_context: context },
      }),
      "host_request",
    );

    expect(parsed?.metadata).toEqual({ feishu_platform_session_context: context });
  });

  it("dispatches host stream request frames as start, chunk, and end frames", async () => {
    const relayProjectRef = createRelayProjectRef();
    const socket = new FakeSocket();
    const tunnel = connectRelayHostTunnel({
      tunnelUrl: "ws://127.0.0.1:4370/host-control/v1/tunnel",
      relayProjectRef,
      hostConnectionRef: createHostConnectionRef(),
      hostConnectionToken: "visible-once-token",
      heartbeatIntervalMs: 15_000,
      handleRequest: (request) =>
        Promise.resolve({
          request_id: request.request_id,
          status_code: 204,
        }),
      handleStreamRequest: (_request, sink) => {
        sink.start({
          status_code: 200,
          headers: { "content-type": "text/event-stream" },
        });
        sink.write("event: connection.ready\n\n");
        sink.end();
      },
      connect: () => socket,
    });
    socket.emit("open");
    await tunnel.connected;

    socket.emit(
      "message",
      JSON.stringify({
        kind: "host_stream_request",
        request_id: "stream-1",
        method: "GET",
        path: "/api/v1/events",
        headers: {
          accept: "text/event-stream",
        },
        metadata: {
          relay_session_context: relayContext(relayProjectRef),
        },
      }),
    );
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    const sentFrames = socket.sent.map(parseTunnelFrame);
    expect(sentFrames.map((frame) => frame["kind"])).toEqual([
      "host_stream_start",
      "host_stream_chunk",
      "host_stream_end",
    ]);
    expect(sentFrames[0]).toMatchObject({
      request_id: "stream-1",
      status_code: 200,
      headers: { "content-type": "text/event-stream" },
    });
    const chunkBody = sentFrames[1]?.["body_base64"];
    expect(typeof chunkBody).toBe("string");
    if (typeof chunkBody !== "string") {
      throw new Error("expected stream chunk body");
    }
    expect(Buffer.from(chunkBody, "base64").toString("utf8")).toBe("event: connection.ready\n\n");
  });

  it("refreshes the passive liveness deadline on Relay ping and tunnel messages", async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const tunnel = connectRelayHostTunnel({
      tunnelUrl: "ws://127.0.0.1:4370/host-control/v1/tunnel",
      relayProjectRef: createRelayProjectRef(),
      hostConnectionRef: createHostConnectionRef(),
      hostConnectionToken: "visible-once-token",
      heartbeatIntervalMs: 1_000,
      handleRequest: (request) =>
        Promise.resolve({ request_id: request.request_id, status_code: 204 }),
      connect: () => socket,
    });
    socket.emit("open");
    await tunnel.connected;

    await vi.advanceTimersByTimeAsync(3_500);
    socket.emit("ping");
    await vi.advanceTimersByTimeAsync(3_500);
    socket.emit("message", "{}");
    await vi.advanceTimersByTimeAsync(3_999);

    expect(socket.terminateCalls).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.terminateCalls).toBe(1);
    await expect(tunnel.closed).resolves.toMatchObject({ code: 1006 });
  });

  it("terminates an established tunnel after four heartbeat intervals without a signal", async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const tunnel = connectRelayHostTunnel({
      tunnelUrl: "ws://127.0.0.1:4370/host-control/v1/tunnel",
      relayProjectRef: createRelayProjectRef(),
      hostConnectionRef: createHostConnectionRef(),
      hostConnectionToken: "visible-once-token",
      heartbeatIntervalMs: 1_000,
      handleRequest: (request) =>
        Promise.resolve({ request_id: request.request_id, status_code: 204 }),
      connect: () => socket,
    });
    socket.emit("open");
    await tunnel.connected;

    await vi.advanceTimersByTimeAsync(3_999);
    expect(socket.terminateCalls).toBe(0);
    await vi.advanceTimersByTimeAsync(1);

    expect(socket.terminateCalls).toBe(1);
    await expect(tunnel.closed).resolves.toMatchObject({ code: 1006 });
  });

  it("terminates an established tunnel when its socket reports an error", async () => {
    const socket = new FakeSocket();
    const tunnel = connectRelayHostTunnel({
      tunnelUrl: "ws://127.0.0.1:4370/host-control/v1/tunnel",
      relayProjectRef: createRelayProjectRef(),
      hostConnectionRef: createHostConnectionRef(),
      hostConnectionToken: "visible-once-token",
      heartbeatIntervalMs: 15_000,
      handleRequest: (request) =>
        Promise.resolve({ request_id: request.request_id, status_code: 204 }),
      connect: () => socket,
    });
    socket.emit("open");
    await tunnel.connected;

    socket.emit("error", new Error("network changed"));

    expect(socket.terminateCalls).toBe(1);
    await expect(tunnel.closed).resolves.toMatchObject({ code: 1006 });
  });

  it("clears the passive liveness deadline when the tunnel closes", async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const tunnel = connectRelayHostTunnel({
      tunnelUrl: "ws://127.0.0.1:4370/host-control/v1/tunnel",
      relayProjectRef: createRelayProjectRef(),
      hostConnectionRef: createHostConnectionRef(),
      hostConnectionToken: "visible-once-token",
      heartbeatIntervalMs: 1_000,
      handleRequest: (request) =>
        Promise.resolve({ request_id: request.request_id, status_code: 204 }),
      connect: () => socket,
    });
    socket.emit("open");
    await tunnel.connected;
    socket.emit("close", 1000, "closed");
    await tunnel.closed;

    await vi.advanceTimersByTimeAsync(8_000);
    expect(socket.terminateCalls).toBe(0);
  });
});
