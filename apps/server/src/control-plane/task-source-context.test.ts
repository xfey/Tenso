import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createProjectId, createWorkflowInvocationRef } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  createMainChatAgentMessage,
  createMainChatMessage,
  createMainChatSystemMessage,
  openTaskCompileClarificationRound,
} from "../collaboration-state/index.js";
import { openHostProjectStore, type HostProjectStore } from "../store/index.js";
import { materializePromptSourceMessages } from "./task-source-context.js";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));

function withTempStore<T>(fn: (store: HostProjectStore) => T): T {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-task-source-context-"));
  const store = openHostProjectStore({
    localStoreRoot: join(tempDir, "store"),
    projectId: createProjectId(),
    migrationsDirectory,
    now: () => new Date("2026-08-18T00:00:00.000Z"),
  });

  try {
    return fn(store);
  } finally {
    store.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("Task source context", () => {
  it("keeps opaque external source references in the frozen discussion used by Compile and Run", () => {
    withTempStore((store) => {
      const reference = {
        source_ref: `external_ref_${"a".repeat(32)}`,
        kind: "feishu_file" as const,
        name: "brief.txt",
        created_at: "2026-09-09T00:00:00.000Z",
      };
      const message = createMainChatMessage(store.db, {
        body: "Shared Reference: brief.txt",
        author: { kind: "human", display_name: "Ada" },
        refs: { external_references: [reference] },
      });
      const frozen = [{ message_id: message.id }];
      createMainChatMessage(store.db, {
        body: "Late update",
        author: { kind: "human", display_name: "Ada" },
      });
      expect(materializePromptSourceMessages(store.db, frozen)).toEqual([
        {
          role: "human",
          author_display_name: "Ada",
          text: "Shared Reference: brief.txt",
          external_references: [reference],
        },
      ]);
    });
  });
  it("preserves ordered main-chat message bodies and boundaries", () => {
    withTempStore((store) => {
      const first = createMainChatMessage(store.db, {
        body: "FAQ 1: Account setup\nFAQ 2: Billing",
        author: { kind: "human", display_name: "Ada" },
      });
      const second = createMainChatMessage(store.db, {
        body: "FAQ 4: Support\nFAQ 5: Privacy",
        author: { kind: "human", display_name: "Ada" },
      });
      const third = createMainChatAgentMessage(store.db, {
        body: "I noted that item 3 is still missing.",
      });

      expect(
        materializePromptSourceMessages(store.db, [
          { message_id: first.id },
          { message_id: second.id },
          { message_id: third.id },
        ]),
      ).toEqual([
        {
          role: "human",
          author_display_name: "Ada",
          text: "FAQ 1: Account setup\nFAQ 2: Billing",
        },
        {
          role: "human",
          author_display_name: "Ada",
          text: "FAQ 4: Support\nFAQ 5: Privacy",
        },
        {
          role: "assistant",
          author_display_name: "Tenso",
          text: "I noted that item 3 is still missing.",
        },
      ]);
    });
  });

  it("materializes Artifact feedback from semantic fields without audit selectors", () => {
    withTempStore((store) => {
      const feedback = createMainChatMessage(store.db, {
        body: "Fallback body that must not define model context.",
        author: { kind: "human", display_name: "Ada" },
        refs: {
          artifact_feedback: {
            kind: "artifact_feedback",
            version: 1,
            preview_generation: "generation-audit-only",
            artifact_title: "Team settings",
            inspector_version: 1,
            annotations: [
              {
                document_url: "/members",
                comment: "Make the Invite action easier to find.",
                target: {
                  snapshot: {
                    element_kind: "control",
                    tag_name: "button",
                    role: "button",
                    accessible_name: "Invite",
                    context: [{ tag_name: "section", accessible_name: "Members" }],
                  },
                  anchor: {
                    version: 1,
                    stable_attributes: { id: "audit-only-id" },
                    semantic_path: [{ role: "button", accessible_name: "Invite" }],
                    selector_path: [{ root: "document", selector: "#audit-only-id" }],
                  },
                },
              },
            ],
          },
        },
      });

      const [source] = materializePromptSourceMessages(store.db, [{ message_id: feedback.id }]);
      expect(source?.text).toContain("Artifact feedback: Team settings");
      expect(source?.text).toContain("Make the Invite action easier to find.");
      expect(source?.text).not.toContain("generation-audit-only");
      expect(source?.text).not.toContain("audit-only-id");
      expect(source?.text).not.toContain("selector_path");
      expect(source?.text).not.toContain("Fallback body");
    });
  });

  it("fails when a pinned source message is unavailable", () => {
    withTempStore((store) => {
      expect(() =>
        materializePromptSourceMessages(store.db, [
          { message_id: "msg_00000000000000000000000000" },
        ]),
      ).toThrow("Task source message is unavailable");
    });
  });

  it("rejects message kinds that cannot be represented as source discussion", () => {
    withTempStore((store) => {
      const systemMessage = createMainChatSystemMessage(store.db, {
        body: "Internal notification",
      });

      expect(() =>
        materializePromptSourceMessages(store.db, [{ message_id: systemMessage.id }]),
      ).toThrow("Task source message has an unsupported kind or author");
    });
  });

  it("rejects pinned messages outside main chat", () => {
    withTempStore((store) => {
      const opened = openTaskCompileClarificationRound(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        request_payload: {
          summary: "A decision is needed.",
          request: "Which option should be used?",
        },
      });

      expect(() =>
        materializePromptSourceMessages(store.db, [{ message_id: opened.opening_message.id }]),
      ).toThrow("Task source message is outside main chat");
    });
  });
});
