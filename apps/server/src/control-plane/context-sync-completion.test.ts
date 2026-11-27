import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { createProjectId, createWorkflowInvocationRef } from "@tutti/shared/ids";
import {
  applyTaskCompileProposal,
  createMainChatMessage,
  readMainChatMessageWindow,
} from "../collaboration-state/index.js";
import { openHostProjectStore } from "../store/index.js";
import { ReadOnlyChatAssistant } from "../chat-assistant/index.js";
import { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import { Phase5ControlPlane } from "./index.js";

async function fixture(test: (f: ReturnType<typeof runtime>) => Promise<void>) {
  vi.useFakeTimers();
  const f = runtime();
  try {
    await test(f);
  } finally {
    await f.close();
    vi.useRealTimers();
  }
}

function runtime() {
  const root = mkdtempSync(join(tmpdir(), "tutti-maintenance-chat-"));
  const projectId = createProjectId();
  const open = () =>
    openHostProjectStore({
      localStoreRoot: root,
      projectId,
      migrationsDirectory: fileURLToPath(new URL("../../migrations", import.meta.url)),
    });
  let store = open();
  const events = new WorkspaceEventBus();
  const releases: Array<() => void> = [];
  const sync = vi.fn(() =>
    Promise.resolve({ summary: "No document changes needed.", updates: [] }),
  );
  const answer = vi.fn(() => Promise.resolve({ answer: "Read-only answer." }));
  const info = vi.fn();
  const makePlane = () =>
    new Phase5ControlPlane({
      store,
      events,
      resolveWorkflowRunner: () => ({
        kind: "ready",
        runner: {
          runScratchpadRefresh: () =>
            Promise.resolve({
              decision: "ready",
              scratchpad_snapshot: {
                topic: "Planning",
                background_summary: "Discussion",
                current_consensus: [],
                open_questions: [],
                task_changes: [],
              },
            }),
          runTaskCompile: () =>
            Promise.resolve({ decision: "ready", proposal: { modules: [], tasks: [] } }),
          runContextSync: sync,
        },
      }),
      resolveRunPipeline: () => ({
        kind: "ready",
        runner: {
          runTask: () =>
            Promise.resolve({
              result_kind: "finished",
              outcome: "completed",
              summary: "Done",
              checks: "passed",
              docs: "checked_no_change",
            }),
        },
      }),
    });
  let plane = makePlane();
  const assistants: ReadOnlyChatAssistant[] = [];
  const makeChat = () => {
    const chat = new ReadOnlyChatAssistant({
      store,
      events,
      project: { project_id: projectId, display_name: "Test" },
      workspaceRoot: root,
      model: { answer },
      logger: { info, warn: info },
      waitForInspectionAvailability: (onBlocked) => plane.waitForRepoInspectionIdle(onBlocked),
    });
    assistants.push(chat);
    return chat;
  };
  return {
    get store() {
      return store;
    },
    get plane() {
      return plane;
    },
    sync,
    answer,
    info,
    makeChat,
    holdAnswer() {
      const held = Promise.withResolvers<{ answer: string }>();
      answer.mockImplementationOnce(() => held.promise);
      const release = () => held.resolve({ answer: "Read-only answer." });
      releases.push(release);
      return release;
    },
    holdSync() {
      const held = Promise.withResolvers<{ summary: string; updates: [] }>();
      sync.mockImplementationOnce(() => held.promise);
      const release = () => held.resolve({ summary: "No changes.", updates: [] });
      releases.push(release);
      return release;
    },
    message() {
      return createMainChatMessage(store.db, { body: "@tenso explain", author: { kind: "human" } });
    },
    async completeTask() {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "module", name: "Module" }],
          tasks: [
            {
              module_temp_key: "module",
              title: "Finish task",
              summary: "Finish",
              contract: { goal: "Finish", scope: ["test"] },
            },
          ],
        },
      });
      expect(plane.runSchedulerNow().disposition.kind).toBe("scheduled");
      await vi.advanceTimersByTimeAsync(0);
      await plane.waitForIdle();
      return applied.changed_task_ids[0]!;
    },
    async reopen() {
      for (const chat of assistants) {
        chat.stopAccepting();
        await chat.waitForIdle();
      }
      await plane.dispose();
      store.close();
      store = open();
      plane = makePlane();
    },
    async close() {
      plane.beginShutdown();
      for (const chat of assistants) chat.stopAccepting();
      for (const release of releases) release();
      await Promise.all([plane.dispose(), ...assistants.map((chat) => chat.waitForIdle())]);
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

describe("optional document maintenance", () => {
  it("does not schedule maintenance after completed tasks, new chat, refresh, or a store reopen", () =>
    fixture(async (f) => {
      await f.completeTask();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.sync).not.toHaveBeenCalled();
      f.message();
      f.plane.startScratchpadRefresh();
      await vi.advanceTimersByTimeAsync(60_000);
      await f.reopen();
      await vi.advanceTimersByTimeAsync(60_000);
      await f.completeTask();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.sync).not.toHaveBeenCalled();
      expect(f.plane.getExecutionStatus().status).toBe("idle");
    }));

  it("answers queued Chat after task completion without starting document work", () =>
    fixture(async (f) => {
      await f.completeTask();
      const release = f.holdAnswer();
      const chat = f.makeChat();
      chat.enqueue({ message: f.message() });
      chat.enqueue({ message: f.message() });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.sync).not.toHaveBeenCalled();
      expect(f.answer).toHaveBeenCalledTimes(1);
      release();
      await chat.waitForIdle();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.answer).toHaveBeenCalledTimes(2);
      expect(f.sync).not.toHaveBeenCalled();
      expect(
        readMainChatMessageWindow(f.store.db).items.filter((m) => m.body === "Read-only answer."),
      ).toHaveLength(2);
    }));

  it("preserves the repository inspection boundary for explicitly requested maintenance", () =>
    fixture(async (f) => {
      const release = f.holdSync();
      await f.completeTask();
      expect(f.plane.startContextSyncAnalysis().disposition.kind).toBe("accepted");
      await vi.advanceTimersByTimeAsync(0);
      const chat = f.makeChat();
      chat.enqueue({ message: f.message() });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(f.answer).not.toHaveBeenCalled();
      expect(f.info).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: "inspection_blocked",
          workflow_kind: "context_sync",
        }),
        "Chat assistant progress",
      );
      release();
      await chat.waitForIdle();
      expect(f.answer).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.sync).toHaveBeenCalledTimes(1);
    }));

  it("does not replay failed manual maintenance after restart or change the completed task", () =>
    fixture(async (f) => {
      const taskId = await f.completeTask();
      f.sync.mockRejectedValueOnce(new Error("fixture provider unavailable"));
      expect(f.plane.startContextSyncAnalysis().disposition.kind).toBe("accepted");
      await f.plane.waitForIdle();
      await f.reopen();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.sync).toHaveBeenCalledTimes(1);
      expect(f.store.db.prepare("SELECT status FROM tasks WHERE id = ?").get(taskId)).toEqual({
        status: "done",
      });
      expect(f.plane.startContextSyncAnalysis().disposition.kind).toBe("accepted");
      await f.plane.waitForIdle();
      expect(f.sync).toHaveBeenCalledTimes(2);
    }));
});
