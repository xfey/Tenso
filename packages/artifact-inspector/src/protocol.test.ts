import { describe, expect, it } from "vitest";

import {
  createArtifactInspectorEnvelope,
  isArtifactElementTarget,
  isArtifactInspectorBridgeEvent,
  isArtifactInspectorConnectEnvelope,
  isArtifactInspectorControllerCommand,
  isSafeRelativeDocumentUrl,
} from "./protocol.js";

const target = {
  snapshot: {
    element_kind: "control",
    tag_name: "button",
    role: "button",
    accessible_name: "Invite",
    context: [],
    state: { disabled: false },
  },
  anchor: {
    version: 1,
    stable_attributes: { id: "invite-button" },
    semantic_path: [{ role: "button", accessible_name: "Invite" }],
    selector_path: [{ root: "document", selector: "#invite-button" }],
  },
} as const;

describe("artifact inspector protocol guards", () => {
  it("accepts only empty connect and lifecycle command payloads", () => {
    const connect = createArtifactInspectorEnvelope({
      channelId: "channel-1",
      type: "connect",
      payload: {},
    });
    expect(isArtifactInspectorConnectEnvelope(connect)).toBe(true);
    expect(isArtifactInspectorConnectEnvelope({ ...connect, payload: { token: "no" } })).toBe(
      false,
    );

    const activate = createArtifactInspectorEnvelope({
      channelId: "channel-1",
      type: "activate",
      payload: {},
    });
    expect(isArtifactInspectorControllerCommand(activate)).toBe(true);
    expect(
      isArtifactInspectorControllerCommand({ ...activate, payload: { unexpected: true } }),
    ).toBe(false);
  });

  it("validates target state, stable attributes, and selector bounds", () => {
    expect(isArtifactElementTarget(target)).toBe(true);
    expect(
      isArtifactElementTarget({
        ...target,
        snapshot: { ...target.snapshot, state: { disabled: "false" } },
      }),
    ).toBe(false);
    expect(
      isArtifactElementTarget({
        ...target,
        anchor: { ...target.anchor, stable_attributes: { href: "/secret" } },
      }),
    ).toBe(false);
    expect(
      isArtifactElementTarget({
        ...target,
        anchor: {
          ...target.anchor,
          selector_path: [{ root: "document", selector: "x".repeat(1_025) }],
        },
      }),
    ).toBe(false);
  });

  it("accepts bounded bridge events and rejects invalid URLs or candidate indexes", () => {
    const ready = createArtifactInspectorEnvelope({
      channelId: "channel-1",
      type: "ready",
      payload: { document_url: "/members?tab=active#invite", inspector_version: 1 },
    });
    expect(isArtifactInspectorBridgeEvent(ready)).toBe(true);
    expect(
      isArtifactInspectorBridgeEvent({
        ...ready,
        payload: { ...ready.payload, document_url: "https://outside.invalid" },
      }),
    ).toBe(false);

    const candidates = createArtifactInspectorEnvelope({
      channelId: "channel-1",
      type: "candidates",
      payload: {
        capture_id: "capture-1",
        recommended_index: 0,
        items: [{ ...target.snapshot, candidate_index: 0 }],
      },
    });
    expect(isArtifactInspectorBridgeEvent(candidates)).toBe(true);
    expect(
      isArtifactInspectorBridgeEvent({
        ...candidates,
        payload: { ...candidates.payload, recommended_index: 1 },
      }),
    ).toBe(false);
  });

  it("allows only same-origin relative document URLs", () => {
    expect(isSafeRelativeDocumentUrl("/settings?tab=members#invite")).toBe(true);
    expect(isSafeRelativeDocumentUrl("//outside.invalid/path")).toBe(false);
    expect(isSafeRelativeDocumentUrl("https://outside.invalid/path")).toBe(false);
    expect(isSafeRelativeDocumentUrl("settings")).toBe(false);
  });
});
