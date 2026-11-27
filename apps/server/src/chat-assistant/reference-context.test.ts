import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createEventRef, createProjectId } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";
import { createMainChatMessage, readMainChatMessageWindow } from "../collaboration-state/index.js";
import { openHostProjectStore } from "../store/index.js";
import { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import {
  recordExternalReferenceRead,
  readExternalReferenceReadSources,
} from "../reference-access/read-evidence.js";
import { externalReferenceMessageContext } from "../reference-access/message-context.js";
import { ReadOnlyChatAssistant } from "./index.js";
import { labelsPriorReferenceAsUnverified } from "./reference-freshness-smoke.js";

describe("chat external source context", () => {
  it("distinguishes an explicit historical disclaimer from an unverified current claim in the smoke fixture", () => {
    expect(
      labelsPriorReferenceAsUnverified("无法确认最新内容；不能以先前的 BIRCH_61 作为当前结果。"),
    ).toBe(true);
    expect(labelsPriorReferenceAsUnverified("当前标记是 BIRCH_61。权限不足。")).toBe(false);
    expect(labelsPriorReferenceAsUnverified("先前是 BIRCH_61，现在也是 BIRCH_61。")).toBe(false);
  });
  it("persists only this invocation's actual reads and restores hints in a new assistant", async () => {
    const root = mkdtempSync(join(tmpdir(), "tutti-chat-references-"));
    const projectId = createProjectId();
    const store = openHostProjectStore({
      projectId,
      localStoreRoot: root,
      migrationsDirectory: fileURLToPath(new URL("../../migrations", import.meta.url)),
    });
    const sources = Array.from(
      { length: 18 },
      (_, i) => `external_ref_${i.toString(16).padStart(32, "0")}`,
    );
    const oldInvocation = createEventRef();
    const invocation = createEventRef();
    const record = (invocationRef: string, sourceRef: string) =>
      recordExternalReferenceRead(
        store.db,
        { reference_invocation_ref: invocationRef, expires_at: "2099-01-01T00:00:00.000Z" },
        {
          source_ref: sourceRef,
          revision: "57",
          sha256: "a".repeat(64),
          size_bytes: 12,
          checked_at: "2026-09-09T12:00:00.000Z",
          path: "docs/reference/.tutti-cache/private.bin",
          media_type: "text/plain",
        },
      );
    let clock = Date.parse("2026-09-09T12:00:00.000Z");
    const now = () => new Date(clock++);
    const options = {
      project: { project_id: projectId, display_name: "Test" },
      store,
      now,
      workspaceRoot: root,
      events: new WorkspaceEventBus(),
    };
    try {
      record(oldInvocation, sources[17]!);
      const first = new ReadOnlyChatAssistant({
        ...options,
        model: {
          answer: (input) => {
            input.onProgress?.({ stage: "context_ready", invocation_ref: invocation });
            record(invocation, sources[1]!);
            record(invocation, sources[0]!);
            record(invocation, sources[0]!);
            return Promise.resolve({ answer: "The document has been read." });
          },
        },
      });
      first.enqueue({
        message: createMainChatMessage(store.db, {
          author: { kind: "human" },
          body: "@tenso Read the current document.",
          now,
        }),
      });
      await first.waitForIdle();
      const reply = readMainChatMessageWindow(store.db).items.at(-1)!;
      expect(reply.refs?.external_reference_reads).toEqual(sources.slice(0, 2));
      expect(JSON.stringify(reply.refs)).not.toContain("private.bin");
      expect(JSON.stringify(reply.refs)).not.toContain("57");
      createMainChatMessage(store.db, {
        author: { kind: "human" },
        body: "I renamed and updated it.",
        now,
      });
      let nextPrompt = "";
      const next = new ReadOnlyChatAssistant({
        ...options,
        model: {
          answer: (input) => {
            nextPrompt = input.prompt;
            input.onProgress?.({ stage: "context_ready", invocation_ref: createEventRef() });
            return Promise.resolve({
              answer: `A textual claim about ${sources[0]} is not reading evidence.`,
            });
          },
        },
      });
      next.enqueue({
        message: createMainChatMessage(store.db, {
          author: { kind: "human" },
          body: "@tenso Reread that document and check the current content.",
          now,
        }),
      });
      await next.waitForIdle();
      const context = JSON.parse(nextPrompt.slice(nextPrompt.lastIndexOf("\n{"))) as {
        recent_messages: Array<{ external_reference_sources?: string[] }>;
      };
      expect(
        context.recent_messages.flatMap((message) => message.external_reference_sources ?? []),
      ).toEqual(sources.slice(0, 2));
      expect(nextPrompt).not.toContain(sources[17]);
      expect(
        readMainChatMessageWindow(store.db).items.at(-1)?.refs?.external_reference_reads,
      ).toBeUndefined();
      for (const source of sources) record(invocation, source);
      expect(readExternalReferenceReadSources(store.db, invocation)).toEqual(sources.slice(0, 16));
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("combines safe registered/read hints without exposing descriptor metadata", () => {
    const source = `external_ref_${"a".repeat(32)}`;
    expect(
      externalReferenceMessageContext({
        external_reference_reads: [source],
        external_references: [
          {
            source_ref: source,
            kind: "feishu_docx",
            name: "private title",
            created_at: "2026-09-09T00:00:00.000Z",
          },
        ],
      }),
    ).toEqual({ external_reference_sources: [source] });
    expect(externalReferenceMessageContext(undefined)).toEqual({});
  });
});
