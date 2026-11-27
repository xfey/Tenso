import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import { ArtifactFeedbackCommandSchema, ArtifactFeedbackRefSchema } from "./artifact-feedback.js";
import { SendMainChatMessagePayloadSchema } from "./messages.js";

const target = {
  snapshot: {
    element_kind: "control",
    tag_name: "button",
    role: "button",
    accessible_name: "Invite",
    context: [{ tag_name: "section", accessible_name: "Members" }],
    state: { disabled: false },
  },
  anchor: {
    version: 1,
    stable_attributes: { id: "invite-button" },
    semantic_path: [{ role: "button", accessible_name: "Invite" }],
    selector_path: [{ root: "document", selector: "#invite-button" }],
  },
} as const;

const command = {
  expected_preview_generation: "generation-one",
  summary: "Make member invitations easier to find.",
  annotations: [
    {
      document_url: "/members?tab=active#invite",
      comment: "Increase the visual priority of this action.",
      target,
    },
  ],
} as const;

describe("Artifact feedback API schema", () => {
  it("accepts a bounded feedback command and canonical message ref", () => {
    expect(Value.Check(ArtifactFeedbackCommandSchema, command)).toBe(true);
    expect(Value.Check(SendMainChatMessagePayloadSchema, { artifact_feedback: command })).toBe(
      true,
    );
    expect(
      Value.Check(ArtifactFeedbackRefSchema, {
        kind: "artifact_feedback",
        version: 1,
        preview_generation: command.expected_preview_generation,
        artifact_title: "Team settings",
        inspector_version: 1,
        summary: command.summary,
        annotations: command.annotations,
      }),
    ).toBe(true);
  });

  it("rejects mixed body payloads, extra selector data, and oversized annotation arrays", () => {
    expect(
      Value.Check(SendMainChatMessagePayloadSchema, {
        body: "drifting fallback",
        artifact_feedback: command,
      }),
    ).toBe(false);
    expect(
      Value.Check(ArtifactFeedbackCommandSchema, {
        ...command,
        annotations: [
          {
            ...command.annotations[0],
            target: {
              ...target,
              anchor: { ...target.anchor, href: "/not-allowed" },
            },
          },
        ],
      }),
    ).toBe(false);
    expect(
      Value.Check(ArtifactFeedbackCommandSchema, {
        ...command,
        annotations: Array.from({ length: 9 }, () => command.annotations[0]),
      }),
    ).toBe(true);
    expect(
      Value.Check(ArtifactFeedbackCommandSchema, {
        ...command,
        annotations: Array.from({ length: 201 }, () => command.annotations[0]),
      }),
    ).toBe(false);
  });
});
