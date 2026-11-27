import { describe, expect, it, vi } from "vitest";

import { createArtifactInspectorEnvelope } from "@tutti/artifact-inspector";

import { ArtifactInspectorController } from "./artifact-inspector-controller.js";

class FakePort {
  listener: ((event: MessageEvent) => void) | null = null;
  readonly posted: unknown[] = [];
  closed = false;

  addEventListener(_type: "message", listener: (event: MessageEvent) => void): void {
    this.listener = listener;
  }

  removeEventListener(): void {
    this.listener = null;
  }

  start(): void {}

  postMessage(value: unknown): void {
    this.posted.push(value);
  }

  close(): void {
    this.closed = true;
  }

  emit(value: unknown): void {
    this.listener?.({ data: value } as MessageEvent);
  }
}

function setup() {
  const parentPort = new FakePort();
  const bridgePort = new FakePort();
  const postMessage = vi.fn();
  const iframe = {
    contentWindow: { postMessage },
  } as unknown as HTMLIFrameElement;
  const events: unknown[] = [];
  const controller = new ArtifactInspectorController({
    iframe,
    targetOrigin: "https://preview.example.test",
    createChannelId: () => "channel_1",
    createMessageChannel: () =>
      ({ port1: parentPort, port2: bridgePort }) as unknown as MessageChannel,
    setTimeoutFn: () => 1,
    clearTimeoutFn: vi.fn(),
    onEvent: (event) => events.push(event),
  });
  return { controller, parentPort, bridgePort, postMessage, events };
}

describe("ArtifactInspectorController", () => {
  it("connects only to the exact iframe origin and accepts its private channel", () => {
    const { controller, parentPort, bridgePort, postMessage, events } = setup();

    controller.connect();
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "connect", channel_id: "channel_1" }),
      "https://preview.example.test",
      [bridgePort],
    );
    parentPort.emit(
      createArtifactInspectorEnvelope({
        channelId: "channel_1",
        type: "ready",
        payload: { document_url: "/settings", inspector_version: 1 },
      }),
    );

    expect(controller.ready).toBe(true);
    expect(events).toHaveLength(1);
  });

  it("ignores stale channel events after reconnect", () => {
    const first = new FakePort();
    const second = new FakePort();
    const bridge = new FakePort();
    let channelIndex = 0;
    const controller = new ArtifactInspectorController({
      iframe: { contentWindow: { postMessage: vi.fn() } } as unknown as HTMLIFrameElement,
      targetOrigin: "https://preview.example.test",
      createChannelId: () => `channel_${++channelIndex}`,
      createMessageChannel: () =>
        ({
          port1: channelIndex === 1 ? first : second,
          port2: bridge,
        }) as unknown as MessageChannel,
      setTimeoutFn: () => 1,
      clearTimeoutFn: vi.fn(),
    });

    controller.connect();
    controller.connect();
    first.emit(
      createArtifactInspectorEnvelope({
        channelId: "channel_1",
        type: "ready",
        payload: { document_url: "/old", inspector_version: 1 },
      }),
    );
    expect(controller.ready).toBe(false);
    second.emit(
      createArtifactInspectorEnvelope({
        channelId: "channel_2",
        type: "ready",
        payload: { document_url: "/new", inspector_version: 1 },
      }),
    );
    expect(controller.ready).toBe(true);
  });

  it("correlates selection responses and rejects invalid origins", async () => {
    const { controller, parentPort } = setup();
    controller.connect();
    parentPort.emit(
      createArtifactInspectorEnvelope({
        channelId: "channel_1",
        type: "ready",
        payload: { document_url: "/", inspector_version: 1 },
      }),
    );

    const selection = controller.confirmCandidate("capture_1", 0);
    const request = parentPort.posted.at(-1) as { request_id: string };
    const target = {
      snapshot: {
        element_kind: "control" as const,
        tag_name: "button",
        role: "button",
        accessible_name: "Invite",
        context: [],
      },
      anchor: {
        version: 1 as const,
        semantic_path: [{ role: "button", accessible_name: "Invite" }],
        selector_path: [{ root: "document" as const, selector: "#invite" }],
      },
    };
    parentPort.emit(
      createArtifactInspectorEnvelope({
        channelId: "channel_1",
        requestId: request.request_id,
        type: "selection",
        payload: { target },
      }),
    );
    await expect(selection).resolves.toEqual(target);

    expect(
      () =>
        new ArtifactInspectorController({
          iframe: {} as HTMLIFrameElement,
          targetOrigin: "https://preview.example.test/path",
        }),
    ).toThrow("must be exact");
  });
});
