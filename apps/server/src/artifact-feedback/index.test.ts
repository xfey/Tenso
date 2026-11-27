import { describe, expect, it } from "vitest";

import type { ArtifactFeedbackCommand } from "@tutti/shared/schemas/api";

import {
  ArtifactFeedbackValidationError,
  createArtifactFeedbackMessage,
  formatArtifactFeedbackForModel,
  normalizeArtifactFeedbackCommand,
} from "./index.js";
import { messageTextForTuttiMention } from "../collaboration-state/message-context.js";

function feedback(overrides: Partial<ArtifactFeedbackCommand> = {}): ArtifactFeedbackCommand {
  return {
    expected_preview_generation: "generation-one",
    summary: "Clarify the member invitation flow.",
    annotations: [
      {
        document_url: "/members?tab=active#invite",
        comment: "Make this primary action easier to see.",
        target: {
          snapshot: {
            element_kind: "control",
            tag_name: "button",
            role: "button",
            accessible_name: "Invite",
            context: [{ tag_name: "section", accessible_name: "Members" }],
            state: { expanded: false },
          },
          anchor: {
            version: 1,
            stable_attributes: { id: "invite-button" },
            semantic_path: [{ role: "button", accessible_name: "Invite" }],
            selector_path: [{ root: "document", selector: "#invite-button" }],
          },
        },
      },
    ],
    ...overrides,
  };
}

describe("Host Artifact feedback boundary", () => {
  it("accepts 200 long Chinese comments without losing their middle requirements", () => {
    const annotations = Array.from({ length: 200 }, (_, index) => ({ ...feedback().annotations[0]!, comment: `${index}:` + "改".repeat(2490) + "保留中间要求" + "动".repeat(2490) }));
    const normalized = normalizeArtifactFeedbackCommand(feedback({ annotations }));
    const message = createArtifactFeedbackMessage({ artifactTitle: "Large review", feedback: normalized });
    const text = formatArtifactFeedbackForModel(message.ref);
    expect(message.ref.annotations).toHaveLength(200);
    for (const annotation of annotations) expect(text).toContain(annotation.comment);
    expect(() => normalizeArtifactFeedbackCommand(feedback({ annotations: [...annotations, annotations[0]!] }))).toThrow();
  });

  it("normalizes authored text, redacts captured semantics, and preserves audit anchors", () => {
    const normalized = normalizeArtifactFeedbackCommand(
      feedback({
        summary: "  Clarify   this flow.  ",
        annotations: [
          {
            ...feedback().annotations[0]!,
            comment: "  Increase contrast.  ",
            target: {
              ...feedback().annotations[0]!.target,
              snapshot: {
                ...feedback().annotations[0]!.target.snapshot,
                accessible_name: "sk-proj-example-secret",
              },
            },
          },
        ],
      }),
    );
    expect(normalized.summary).toBe("Clarify this flow.");
    expect(normalized.annotations[0]?.comment).toBe("Increase contrast.");
    expect(normalized.annotations[0]?.target.snapshot.accessible_name).toBe(
      "[REDACTED:provider_api_key]",
    );
    expect(normalized.annotations[0]?.target.anchor.selector_path).toHaveLength(1);
  });

  it("rejects cross-origin and secret-bearing page URLs", () => {
    expect(() =>
      normalizeArtifactFeedbackCommand(
        feedback({
          annotations: [
            { ...feedback().annotations[0]!, document_url: "//outside.invalid/members" },
          ],
        }),
      ),
    ).toThrow(ArtifactFeedbackValidationError);
    expect(() =>
      normalizeArtifactFeedbackCommand(
        feedback({
          annotations: [
            {
              ...feedback().annotations[0]!,
              document_url: "/setup?token=example-runtime-token",
            },
          ],
        }),
      ),
    ).toThrow(/restricted data/u);
  });

  it("preserves complete comments in the model input and readable body", () => {
    const command = feedback({
      annotations: Array.from({ length: 16 }, (_, index) => ({
        ...feedback().annotations[0]!,
        document_url: `/members/${index}`,
        comment: `${index + 1}: ${"Long feedback ".repeat(70)}`,
      })),
    });
    const message = createArtifactFeedbackMessage({
      artifactTitle: "Team settings",
      feedback: command,
    });
    for (const annotation of command.annotations) expect(message.body).toContain(annotation.comment.trim());
    expect(message.body).toContain("1. Feedback:");
    expect(message.body).toContain("16. Feedback:");
    expect(message.body).not.toContain("selector_path");
    expect(message.ref.annotations[15]?.comment).toBe(command.annotations[15]?.comment);
    const modelText = formatArtifactFeedbackForModel(message.ref);
    for (const annotation of command.annotations) expect(modelText).toContain(annotation.comment);
    expect(modelText).toContain("1. /members/0");
    expect(modelText).toContain("16. /members/15");
    expect(modelText).not.toContain("generation-one");
    expect(modelText).not.toContain("selector_path");
    expect(modelText).not.toContain("invite-button");
  });

  it("uses only authored feedback text for @tenso mention detection", () => {
    const message = createArtifactFeedbackMessage({
      artifactTitle: "@tenso settings",
      feedback: feedback({
        annotations: [
          {
            ...feedback().annotations[0]!,
            document_url: "/@tenso",
            target: {
              ...feedback().annotations[0]!.target,
              snapshot: {
                ...feedback().annotations[0]!.target.snapshot,
                accessible_name: "@tenso invite",
              },
            },
          },
        ],
      }),
    });
    expect(
      messageTextForTuttiMention({
        id: "msg_test",
        scope: { kind: "main_chat" },
        author: { kind: "human" },
        message_kind: "user_text",
        body: message.body,
        refs: { artifact_feedback: message.ref },
        created_at: "2026-08-22T00:00:00.000Z",
      }),
    ).not.toContain("@tenso");
  });
});
