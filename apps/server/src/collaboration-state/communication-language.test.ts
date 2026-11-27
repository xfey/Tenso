import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createActivityRef,
  createProjectId,
  createWorkflowInvocationRef,
  type MessageId,
} from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";
import { openHostProjectStore } from "../store/index.js";
import { applyScratchpadRefreshOutput } from "../control-plane/scratchpad-refresh.js";
import { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import {
  captureTaskCompileContext,
  createMainChatMessage,
  readMainChatMessageWindow,
  upsertScratchpadProjection,
  readScratchpadProjection,
} from "./index.js";
import { readCommunicationLanguage, writeCommunicationLanguage } from "./communication-language.js";
import { createLanguageContext } from "../communication-language/index.js";
import {
  recordScratchpadLanguage,
  workflowLanguageContext,
} from "../control-plane/communication-language.js";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));
const now = () => new Date("2026-09-16T10:00:00Z");
const language = {
  locale: "zh-Hans",
  preference: "auto" as const,
  basis: "discussion" as const,
  evidence_index: 0,
};

describe("communication language persistence", () => {
  it("commits matching snapshot language before events and never pins a stale snapshot", () => {
    const root = mkdtempSync(join(tmpdir(), "tutti-language-atomic-"));
    const store = openHostProjectStore({
      localStoreRoot: root,
      projectId: createProjectId(),
      migrationsDirectory,
      now,
    });
    const events = new WorkspaceEventBus({ now });
    try {
      const message = createMainChatMessage(store.db, {
        author: { kind: "human" },
        body: "创建一个中文说明。",
        now,
      });
      const sourceRefs = [
        {
          message_id: message.id as MessageId,
          created_at: message.created_at,
          source_scope: "main_chat" as const,
        },
      ];
      const activityRef = createActivityRef();
      let observed = false;
      events.subscribe(() => {
        observed = true;
        expect(store.db.inTransaction).toBe(false);
        expect(
          readCommunicationLanguage(store.db, { kind: "scratchpad", ref: "current" })?.activity_ref,
        ).toBe(activityRef);
      });
      const snapshot = {
        topic: "说明",
        background_summary: "创建文档。",
        current_consensus: [],
        open_questions: [],
        task_changes: ["创建说明"],
      };
      applyScratchpadRefreshOutput({
        store,
        events,
        output: {
          decision: "ready",
          scratchpad_snapshot: snapshot,
          communication_language: language,
        },
        languageContext: createLanguageContext({
          scope: "scratchpad",
          messages: [{ role: "human", text: message.body }],
        }),
        workflowRef: createWorkflowInvocationRef(),
        activityRef,
        cursorUpdate: {},
        sourceRefs,
        now,
      });
      expect(observed).toBe(true);
      expect(readScratchpadProjection(store.db)).not.toHaveProperty("communication_language");
      // A legacy/injected refresh without metadata must not copy the prior activity's locale.
      upsertScratchpadProjection(store.db, {
        ...snapshot,
        source_refs: sourceRefs,
        updated_by_activity_ref: createActivityRef(),
        now,
      });
      const workflow = createWorkflowInvocationRef();
      captureTaskCompileContext(store.db, {
        workflow_ref: workflow,
        captured_by_activity_ref: createActivityRef(),
        now,
      });
      expect(readCommunicationLanguage(store.db, { kind: "workflow", ref: workflow })).toBeNull();
      expect(readCommunicationLanguage(store.db)?.locale).toBe("zh-Hans");
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("captures snapshot language and preserves it across project changes and restart", () => {
    const root = mkdtempSync(join(tmpdir(), "tutti-language-store-"));
    const projectId = createProjectId();
    const open = () =>
      openHostProjectStore({ localStoreRoot: root, projectId, migrationsDirectory, now });
    let store = open();
    try {
      const message = createMainChatMessage(store.db, {
        author: { kind: "human", display_name: "Test" },
        body: "请为团队制作一个英文官网，协作说明保持中文。",
        now,
      });
      const activityRef = createActivityRef();
      const context = createLanguageContext({
        scope: "scratchpad",
        messages: [{ role: "human", text: message.body }],
      });
      recordScratchpadLanguage(store.db, {
        language,
        context,
        sourceMessages: [message],
        activityRef,
        snapshot: true,
        now,
      });
      upsertScratchpadProjection(store.db, {
        topic: "官网",
        background_summary: "英文官网。",
        current_consensus: [],
        open_questions: [],
        task_changes: ["实现官网"],
        source_refs: [
          {
            message_id: message.id as MessageId,
            source_scope: "main_chat",
            created_at: message.created_at,
          },
        ],
        updated_by_activity_ref: activityRef,
        now,
      });
      const workflowRef = createWorkflowInvocationRef();
      captureTaskCompileContext(store.db, {
        workflow_ref: workflowRef,
        captured_by_activity_ref: createActivityRef(),
        now,
      });
      writeCommunicationLanguage(store.db, {
        owner: { kind: "project", ref: "current" },
        language: { locale: "en", preference: "fixed", basis: "explicit" },
        sourceCursor: { message_id: "later", created_at: "2026-09-16T11:00:00.000Z" },
        now,
      });
      const before = readMainChatMessageWindow(store.db);
      store.close();
      store = open();
      expect(readMainChatMessageWindow(store.db)).toEqual(before);
      expect(readCommunicationLanguage(store.db)?.locale).toBe("en");
      expect(
        workflowLanguageContext(store.db, {
          workflowRef,
          sources: [{ role: "human", text: "Later English conversation" }],
        }),
      ).toMatchObject({ pinned: true, inherited: { locale: "zh-Hans" }, evidence: [] });
      // Delayed old observations may not overwrite a newer project choice.
      recordScratchpadLanguage(store.db, {
        language,
        context,
        sourceMessages: [message],
        activityRef,
        snapshot: false,
        now,
      });
      expect(readCommunicationLanguage(store.db)?.locale).toBe("en");
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not persist operator-only or inherited choices as human project preferences", () => {
    const root = mkdtempSync(join(tmpdir(), "tutti-language-operator-"));
    const store = openHostProjectStore({
      localStoreRoot: root,
      projectId: createProjectId(),
      migrationsDirectory,
      now,
    });
    try {
      const context = createLanguageContext({
        scope: "scratchpad",
        messages: [{ role: "operator", text: "中文测试" }],
      });
      recordScratchpadLanguage(store.db, {
        language,
        context,
        sourceMessages: [],
        activityRef: createActivityRef(),
        snapshot: true,
        now,
      });
      expect(readCommunicationLanguage(store.db)).toBeNull();
      expect(
        readCommunicationLanguage(store.db, { kind: "scratchpad", ref: "current" })?.locale,
      ).toBe("zh-Hans");
      expect(
        workflowLanguageContext(store.db, {
          workflowRef: createWorkflowInvocationRef(),
          sources: [{ role: "human", text: "旧任务的中文来源" }],
        }),
      ).toMatchObject({
        pinned: false,
        inherited: null,
        evidence: [{ role: "human", text: "旧任务的中文来源" }],
      });
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
