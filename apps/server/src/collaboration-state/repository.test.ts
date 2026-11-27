import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createActivityRef,
  createEventRef,
  createProjectId,
  createRecoverySummaryId,
  createRelayAccountRef,
  createRunResultId,
  createTaskId,
  createTaskModuleId,
  createWorkflowInvocationRef,
  type ClarificationRoundRef,
  type MessageId,
} from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import { openHostProjectStore, type HostProjectStore } from "../store/index.js";
import {
  applyTaskCompileProposal,
  captureTaskCompileContext,
  createIdleExecutionStatusProjection,
  createClarificationRoundMessage,
  createMainChatAgentMessage,
  createMainChatMessage,
  ensureInitialProjectWelcomeMessage,
  closeTaskBoundClarificationAsRetaskingRequired,
  deleteStaleClarificationSubmitReplayHints,
  hasMainChatWorklistFeedbackMessage,
  markTaskRunStarted,
  markReadStateScope,
  markScratchpadRefreshStarted,
  markScratchpadRefreshSucceeded,
  markScratchpadSourceDirty,
  materializeClarificationSuccessor,
  materializeTaskBoundRunSuccessor,
  openNextTaskBoundClarificationRound,
  openTaskCompileClarificationRound,
  readCompletedWorklistFeedbackTaskIds,
  readActiveClarificationProjection,
  readActiveTaskCompileContext,
  readClarificationRoundMessagesWindow,
  readSealedClarificationRoundsWithoutSuccessor,
  readNextRunnableTask,
  readMainChatMessageWindow,
  readPendingTaskCompileSubmission,
  readRecoverySummariesPage,
  readRecoverySummaryProjection,
  readReadStateSummary,
  readScratchpadProjection,
  readScratchpadSourceState,
  readTaskDetailProjection,
  readTaskProjection,
  readTaskRunResultsPage,
  readWorklistProjection,
  recoverStaleRunningTasksAsFailed,
  recordReadNotificationEvent,
  recordTaskCompileSubmission,
  recordRecoverySummary,
  recordRunNeedsHumanResult,
  recordRunResult,
  rollbackTaskCompileContext,
  submitClarificationRound,
  upsertScratchpadProjection,
} from "./index.js";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));

function withTempStore<T>(fn: (store: HostProjectStore) => T): T {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-collaboration-state-"));
  const store = openHostProjectStore({
    localStoreRoot: join(tempDir, "store"),
    projectId: createProjectId(),
    migrationsDirectory,
    now: () => new Date("2026-05-18T00:00:00.000Z"),
  });
  try {
    return fn(store);
  } finally {
    store.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("collaboration-state repositories", () => {
  it("seeds one inert Tenso welcome message for an empty project chat", () => {
    withTempStore((store) => {
      const welcome = ensureInitialProjectWelcomeMessage(store.db, {
        projectName: "Launch [Room]",
        now: () => new Date("2026-05-18T00:01:00.000Z"),
      });

      expect(welcome).toMatchObject({
        author: { kind: "agent", ref: "tutti", display_name: "Tenso" },
        message_kind: "agent_text",
        refs: { scratchpad_source: "exclude" },
      });
      expect(welcome?.body).toContain("Welcome to Launch \\[Room\\] 👋");
      expect(welcome?.body).toContain("shape ideas, align on goals");
      expect(welcome?.body).toContain("click Run");
      expect(welcome?.body).toContain("`@tenso`");
      expect(readMainChatMessageWindow(store.db).items).toEqual([welcome]);
      expect(readScratchpadSourceState(store.db)).toEqual({});
      expect(
        readReadStateSummary(store.db, {
          account_ref: createRelayAccountRef(),
          session_created_at: "2026-05-18T00:00:00.000Z",
          now: () => new Date("2026-05-18T00:02:00.000Z"),
        }).scopes.chat,
      ).toMatchObject({ latest_event_cursor: 0, read_event_cursor: 0, has_unread: false });

      expect(
        ensureInitialProjectWelcomeMessage(store.db, {
          projectName: "Launch Room",
          now: () => new Date("2026-05-18T00:03:00.000Z"),
        }),
      ).toBeNull();
      expect(readMainChatMessageWindow(store.db).items).toHaveLength(1);
    });
  });

  it("preserves recorded author names and text across the product rename", () => {
    withTempStore((store) => {
      const historical = createMainChatMessage(store.db, {
        body: "Ask @tutti about this project.",
        author: { kind: "agent", ref: "tutti", display_name: "Tutti" },
        now: () => new Date("2026-05-18T00:01:00.000Z"),
      });
      expect(ensureInitialProjectWelcomeMessage(store.db, { projectName: "Existing" })).toBeNull();
      const current = createMainChatAgentMessage(store.db, {
        body: "Tenso is ready.",
        now: () => new Date("2026-05-18T00:02:00.000Z"),
      });
      expect(current.author).toEqual({ kind: "agent", ref: "tutti", display_name: "Tenso" });
      expect(readMainChatMessageWindow(store.db).items).toEqual([historical, current]);
    });
  });

  it("does not add onboarding copy after a project chat has started", () => {
    withTempStore((store) => {
      const discussion = createMainChatMessage(store.db, {
        body: "Keep this as the first message.",
        author: {
          kind: "human",
          ref: createRelayAccountRef(),
          display_name: "Ada",
        },
        now: () => new Date("2026-05-18T00:01:00.000Z"),
      });

      expect(
        ensureInitialProjectWelcomeMessage(store.db, { projectName: "Launch Room" }),
      ).toBeNull();
      expect(readMainChatMessageWindow(store.db).items).toEqual([discussion]);
    });
  });

  it("returns empty Phase 4 projections and persists main chat messages", () => {
    withTempStore((store) => {
      expect(readScratchpadProjection(store.db)).toEqual({
        id: "current",
        state: "empty",
        topic: "",
        background_summary: "",
        current_consensus: [],
        open_questions: [],
        task_changes: [],
        receipts: [],
      });
      expect(readWorklistProjection(store.db)).toEqual({ modules: [] });
      expect(
        createIdleExecutionStatusProjection(() => new Date("2026-05-18T00:00:00.000Z")),
      ).toEqual({
        status: "idle",
        summary: "Idle",
        updated_at: "2026-05-18T00:00:00.000Z",
      });

      const message = createMainChatMessage(store.db, {
        body: "Start Phase 4.",
        author: {
          kind: "human",
          ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          display_name: "Ada",
        },
        now: () => new Date("2026-05-18T00:01:00.000Z"),
      });

      expect(message).toMatchObject({
        scope: { kind: "main_chat" },
        message_kind: "user_text",
        body: "Start Phase 4.",
      });
      expect(readMainChatMessageWindow(store.db).items).toEqual([message]);
    });
  });

  it("detects main chat worklist feedback messages by feedback key", () => {
    withTempStore((store) => {
      expect(hasMainChatWorklistFeedbackMessage(store.db, "worklist-completed:test")).toBe(false);
      const reportedTaskId = createTaskId();

      createMainChatAgentMessage(store.db, {
        body: "Completed 1 task",
        refs: {
          scratchpad_source: "exclude",
          worklist_feedback: {
            kind: "worklist_terminal",
            status: "completed",
            reason: "all_tasks_done",
            title: "Completed 1 task",
            feedback_key: "worklist-completed:test",
            counters: {
              completed: 1,
              failed: 0,
              remaining: 0,
            },
            items: [
              {
                task_id: reportedTaskId,
                title: "Finish repository helper",
                status: "done",
                summary: "Helper exists.",
              },
            ],
          },
        },
        now: () => new Date("2026-05-18T00:02:00.000Z"),
      });

      expect(hasMainChatWorklistFeedbackMessage(store.db, "worklist-completed:test")).toBe(true);
      expect(hasMainChatWorklistFeedbackMessage(store.db, "worklist-completed:other")).toBe(false);
      expect([...readCompletedWorklistFeedbackTaskIds(store.db)]).toEqual([reportedTaskId]);
    });
  });

  it("tracks read state for chat and worklist scopes", () => {
    withTempStore((store) => {
      const adaRef = createRelayAccountRef();
      const graceRef = createRelayAccountRef();
      const sessionCreatedAt = "2026-05-18T00:00:00.000Z";

      expect(
        readReadStateSummary(store.db, {
          account_ref: adaRef,
          session_created_at: sessionCreatedAt,
          now: () => new Date("2026-05-18T00:00:00.000Z"),
        }),
      ).toMatchObject({
        scopes: {
          chat: { has_unread: false, latest_event_cursor: 0, read_event_cursor: 0 },
          worklist: { has_unread: false, latest_event_cursor: 0, read_event_cursor: 0 },
          references: { has_unread: false, latest_event_cursor: 0, read_event_cursor: 0 },
          skills: { has_unread: false, latest_event_cursor: 0, read_event_cursor: 0 },
        },
      });

      createMainChatMessage(store.db, {
        body: "Ada starts the discussion.",
        author: {
          kind: "human",
          ref: adaRef,
          display_name: "Ada",
        },
        now: () => new Date("2026-05-18T00:01:00.000Z"),
      });

      expect(
        readReadStateSummary(store.db, {
          account_ref: adaRef,
          session_created_at: sessionCreatedAt,
        }).scopes.chat,
      ).toMatchObject({ has_unread: false, latest_event_cursor: 1, read_event_cursor: 0 });
      expect(
        readReadStateSummary(store.db, {
          account_ref: graceRef,
          session_created_at: sessionCreatedAt,
        }).scopes.chat,
      ).toMatchObject({ has_unread: true, latest_event_cursor: 1, read_event_cursor: 0 });

      expect(
        markReadStateScope(store.db, {
          account_ref: graceRef,
          session_created_at: sessionCreatedAt,
          scope: "chat",
        }).read_state.scopes.chat,
      ).toMatchObject({ has_unread: false, latest_event_cursor: 1, read_event_cursor: 1 });

      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "web", name: "Web" }],
          tasks: [
            {
              module_temp_key: "web",
              title: "Implement sidebar badge support",
              summary: "Prepare unread state for sidebar badges.",
              contract: {
                goal: "Expose read state.",
                scope: [],
              },
            },
          ],
        },
        now: () => new Date("2026-05-18T00:02:00.000Z"),
      });
      expect(applied.changed_task_ids).toHaveLength(1);
      expect(
        readReadStateSummary(store.db, {
          account_ref: adaRef,
          session_created_at: sessionCreatedAt,
        }).scopes.worklist,
      ).toMatchObject({ has_unread: true, latest_event_cursor: 2, read_event_cursor: 0 });

      expect(
        markReadStateScope(store.db, {
          account_ref: adaRef,
          session_created_at: sessionCreatedAt,
          scope: "worklist",
        }).read_state.scopes.worklist,
      ).toMatchObject({ has_unread: false, latest_event_cursor: 2, read_event_cursor: 2 });

      recordReadNotificationEvent(store.db, {
        scope: "references",
        source_kind: "reference_file",
        source_ref: "docs/reference/files/spec.md",
        actor: {
          kind: "human",
          ref: adaRef,
        },
        occurred_at: "2026-05-18T00:03:00.000Z",
      });
      expect(
        readReadStateSummary(store.db, {
          account_ref: adaRef,
          session_created_at: sessionCreatedAt,
        }).scopes.references,
      ).toMatchObject({ has_unread: true, latest_event_cursor: 3, read_event_cursor: 0 });
      expect(
        markReadStateScope(store.db, {
          account_ref: adaRef,
          session_created_at: sessionCreatedAt,
          scope: "references",
        }).read_state.scopes.references,
      ).toMatchObject({ has_unread: false, latest_event_cursor: 3, read_event_cursor: 3 });
    });
  });

  it("preserves Scratchpad dirty source changes that arrive during an in-flight refresh", () => {
    withTempStore((store) => {
      markScratchpadSourceDirty(store.db, {
        now: () => new Date("2026-05-18T00:00:00.000Z"),
      });
      markScratchpadRefreshStarted(store.db, {
        activityRef: createActivityRef(),
        now: () => new Date("2026-05-18T00:01:00.000Z"),
      });
      markScratchpadSourceDirty(store.db, {
        now: () => new Date("2026-05-18T00:02:00.000Z"),
      });

      const state = markScratchpadRefreshSucceeded(store.db, {
        now: () => new Date("2026-05-18T00:03:00.000Z"),
      });

      expect(state.dirty_since).toBe("2026-05-18T00:02:00.000Z");
      expect(state.in_flight).toBeUndefined();
      expect(state.last_completed_at).toBe("2026-05-18T00:03:00.000Z");
      expect(readScratchpadSourceState(store.db).dirty_since).toBe("2026-05-18T00:02:00.000Z");
    });
  });

  it("clears Scratchpad dirty source changes when a refresh covers all current sources", () => {
    withTempStore((store) => {
      markScratchpadSourceDirty(store.db, {
        now: () => new Date("2026-05-18T00:00:00.000Z"),
      });
      markScratchpadRefreshStarted(store.db, {
        activityRef: createActivityRef(),
        now: () => new Date("2026-05-18T00:01:00.000Z"),
      });

      const state = markScratchpadRefreshSucceeded(store.db, {
        now: () => new Date("2026-05-18T00:02:00.000Z"),
      });

      expect(state.dirty_since).toBeUndefined();
      expect(state.in_flight).toBeUndefined();
      expect(state.last_completed_at).toBe("2026-05-18T00:02:00.000Z");
    });
  });

  it("tracks only the refreshed-through main-chat cursor without clearing later dirty state", () => {
    withTempStore((store) => {
      const message = createMainChatMessage(store.db, {
        body: "Prepare the next task.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T00:00:00.000Z"),
      });
      markScratchpadSourceDirty(store.db, {
        now: () => new Date("2026-05-18T00:00:00.000Z"),
      });
      markScratchpadRefreshStarted(store.db, {
        activityRef: createActivityRef(),
        now: () => new Date("2026-05-18T00:01:00.000Z"),
      });
      markScratchpadSourceDirty(store.db, {
        now: () => new Date("2026-05-18T00:01:30.000Z"),
      });

      const state = markScratchpadRefreshSucceeded(store.db, {
        refreshed_through_cursor: {
          created_at: message.created_at,
          message_id: message.id as MessageId,
        },
        now: () => new Date("2026-05-18T00:02:00.000Z"),
      });

      expect(state.refreshed_through_cursor).toEqual({
        created_at: message.created_at,
        message_id: message.id,
      });
      expect(state.dirty_since).toBe("2026-05-18T00:01:30.000Z");
      expect(state.last_completed_at).toBe("2026-05-18T00:02:00.000Z");
    });
  });

  it("captures one immutable Task Compile Context with ordered main-chat sources", () => {
    withTempStore((store) => {
      const first = createMainChatMessage(store.db, {
        body: "Build project A.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T00:00:00.000Z"),
      });
      const refreshActivityRef = createActivityRef();
      upsertScratchpadProjection(store.db, {
        topic: "Project A",
        background_summary: "The group wants project A.",
        current_consensus: ["Build A first"],
        open_questions: [],
        task_changes: ["Build project A"],
        source_refs: [
          {
            message_id: first.id as MessageId,
            source_scope: "main_chat",
            created_at: first.created_at,
          },
        ],
        updated_by_activity_ref: refreshActivityRef,
        now: () => new Date("2026-05-18T00:01:00.000Z"),
      });
      markScratchpadRefreshSucceeded(store.db, {
        refreshed_through_cursor: {
          created_at: first.created_at,
          message_id: first.id as MessageId,
        },
        now: () => new Date("2026-05-18T00:01:00.000Z"),
      });

      const workflowRef = createWorkflowInvocationRef();
      const captureActivityRef = createActivityRef();
      const context = captureTaskCompileContext(store.db, {
        workflow_ref: workflowRef,
        captured_by_activity_ref: captureActivityRef,
        now: () => new Date("2026-05-18T00:02:00.000Z"),
      });
      expect(context).toMatchObject({
        workflow_ref: workflowRef,
        captured_by_activity_ref: captureActivityRef,
        submitted_at: "2026-05-18T00:02:00.000Z",
        scratchpad_snapshot: {
          topic: "Project A",
          task_changes: ["Build project A"],
        },
        source_window: {
          through: {
            created_at: first.created_at,
            message_id: first.id,
          },
        },
        sources: [{ message_id: first.id, created_at: first.created_at }],
      });
      expect(readScratchpadSourceState(store.db).cycle_start_cursor).toEqual({
        created_at: first.created_at,
        message_id: first.id,
      });

      upsertScratchpadProjection(store.db, {
        topic: "Project B",
        background_summary: "The group moved to B.",
        current_consensus: ["Build B next"],
        open_questions: [],
        task_changes: ["Build project B"],
        now: () => new Date("2026-05-18T00:03:00.000Z"),
      });
      expect(readActiveTaskCompileContext(store.db, workflowRef)?.scratchpad_snapshot.topic).toBe(
        "Project A",
      );
      expect(() =>
        captureTaskCompileContext(store.db, {
          workflow_ref: createWorkflowInvocationRef(),
          captured_by_activity_ref: createActivityRef(),
        }),
      ).toThrow("An active Task Compile Context already exists");
    });
  });

  it("pins and consumes the accepted Task Compile submission source boundary", () => {
    withTempStore((store) => {
      const first = createMainChatMessage(store.db, {
        body: "Submit this decision.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T00:00:00.000Z"),
      });
      const later = createMainChatMessage(store.db, {
        body: "This arrived after Submit.",
        author: { kind: "human", display_name: "Grace" },
        now: () => new Date("2026-05-18T00:01:00.000Z"),
      });
      upsertScratchpadProjection(store.db, {
        topic: "Pinned submission",
        background_summary: "Only the accepted boundary belongs to this compile.",
        current_consensus: [],
        open_questions: [],
        task_changes: ["Compile the pinned source"],
        source_refs: [first, later].map((message) => ({
          message_id: message.id as MessageId,
          source_scope: "main_chat" as const,
          created_at: message.created_at,
        })),
        now: () => new Date("2026-05-18T00:02:00.000Z"),
      });

      const workflowRef = createWorkflowInvocationRef();
      recordTaskCompileSubmission(store.db, {
        workflow_ref: workflowRef,
        accepted_activity_ref: createActivityRef(),
        source_window: {
          through: {
            created_at: first.created_at,
            message_id: first.id as MessageId,
          },
        },
        now: () => new Date("2026-05-18T00:03:00.000Z"),
      });
      expect(readPendingTaskCompileSubmission(store.db, workflowRef)).toMatchObject({
        requested_at: "2026-05-18T00:03:00.000Z",
        source_window: { through: { message_id: first.id } },
      });

      const context = captureTaskCompileContext(store.db, {
        workflow_ref: workflowRef,
        captured_by_activity_ref: createActivityRef(),
        now: () => new Date("2026-05-18T00:04:00.000Z"),
      });
      expect(context.sources).toEqual([{ message_id: first.id, created_at: first.created_at }]);
      expect(context.source_window.through?.message_id).toBe(first.id);
      expect(readPendingTaskCompileSubmission(store.db)).toBeNull();
    });
  });

  it("rolls a failed Task Compile Context back without refreshing unchanged sources", () => {
    withTempStore((store) => {
      const source = createMainChatMessage(store.db, {
        body: "Build project A.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T00:00:00.000Z"),
      });
      upsertScratchpadProjection(store.db, {
        topic: "Project A",
        background_summary: "A is ready to submit.",
        current_consensus: [],
        open_questions: [],
        task_changes: ["Build A"],
        source_refs: [
          {
            message_id: source.id as MessageId,
            source_scope: "main_chat",
            created_at: source.created_at,
          },
        ],
        now: () => new Date("2026-05-18T00:01:00.000Z"),
      });
      const workflowRef = createWorkflowInvocationRef();
      captureTaskCompileContext(store.db, {
        workflow_ref: workflowRef,
        captured_by_activity_ref: createActivityRef(),
        now: () => new Date("2026-05-18T00:02:00.000Z"),
      });

      expect(
        rollbackTaskCompileContext(store.db, {
          workflow_ref: workflowRef,
          now: () => new Date("2026-05-18T00:03:00.000Z"),
        }),
      ).toBe(true);
      expect(readActiveTaskCompileContext(store.db)).toBeNull();
      expect(readScratchpadSourceState(store.db)).toMatchObject({
        refreshed_through_cursor: {
          created_at: source.created_at,
          message_id: source.id,
        },
      });
      expect(readScratchpadSourceState(store.db).dirty_since).toBeUndefined();
      expect(readScratchpadSourceState(store.db).cycle_start_cursor).toBeUndefined();
    });
  });

  it("marks a rolled-back Task Compile cycle dirty when newer sources were refreshed", () => {
    withTempStore((store) => {
      const first = createMainChatMessage(store.db, {
        body: "Build project A.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T00:00:00.000Z"),
      });
      upsertScratchpadProjection(store.db, {
        topic: "Project A",
        background_summary: "A is ready to submit.",
        current_consensus: [],
        open_questions: [],
        task_changes: ["Build A"],
        source_refs: [
          {
            message_id: first.id as MessageId,
            source_scope: "main_chat",
            created_at: first.created_at,
          },
        ],
        now: () => new Date("2026-05-18T00:01:00.000Z"),
      });
      markScratchpadRefreshSucceeded(store.db, {
        refreshed_through_cursor: {
          created_at: first.created_at,
          message_id: first.id as MessageId,
        },
        now: () => new Date("2026-05-18T00:01:00.000Z"),
      });
      const workflowRef = createWorkflowInvocationRef();
      captureTaskCompileContext(store.db, {
        workflow_ref: workflowRef,
        captured_by_activity_ref: createActivityRef(),
        now: () => new Date("2026-05-18T00:02:00.000Z"),
      });

      const second = createMainChatMessage(store.db, {
        body: "Also include project B.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T00:03:00.000Z"),
      });
      markScratchpadSourceDirty(store.db, {
        now: () => new Date("2026-05-18T00:03:00.000Z"),
      });
      markScratchpadRefreshSucceeded(store.db, {
        refreshed_through_cursor: {
          created_at: second.created_at,
          message_id: second.id as MessageId,
        },
        now: () => new Date("2026-05-18T00:04:00.000Z"),
      });

      expect(
        rollbackTaskCompileContext(store.db, {
          workflow_ref: workflowRef,
          now: () => new Date("2026-05-18T00:05:00.000Z"),
        }),
      ).toBe(true);
      expect(readScratchpadSourceState(store.db)).toMatchObject({
        dirty_since: "2026-05-18T00:05:00.000Z",
      });
      expect(readScratchpadSourceState(store.db).cycle_start_cursor).toBeUndefined();
      expect(readScratchpadSourceState(store.db).refreshed_through_cursor).toBeUndefined();
    });
  });

  it("reads worklist, task detail, and run result projections", () => {
    withTempStore((store) => {
      const moduleId = createTaskModuleId();
      const taskId = createTaskId();
      const workflowRef = createWorkflowInvocationRef();
      const activityRef = createActivityRef();
      const runResultId = createRunResultId();
      const eventRef = createEventRef();

      store.db
        .prepare<[string, string, string, number, string]>(
          `
            INSERT INTO task_modules (
              id, name, summary, sort_order, archived, created_at
            )
            VALUES (?, ?, ?, ?, 0, ?)
          `,
        )
        .run(
          moduleId,
          "Collaboration State",
          "Shared collaboration records.",
          1,
          "2026-05-18T00:00:00.000Z",
        );
      store.db
        .prepare<[string, string, string, string, string, number, string, string, string]>(
          `
            INSERT INTO tasks (
              id,
              module_id,
              title,
              summary,
              status,
              sort_order,
              created_from_workflow_ref,
              created_at,
              updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `,
        )
        .run(
          taskId,
          moduleId,
          "Implement repository",
          "Read and write canonical collaboration records.",
          "todo",
          1,
          workflowRef,
          "2026-05-18T00:01:00.000Z",
          "2026-05-18T00:01:00.000Z",
        );
      store.db
        .prepare<[string, string, string, string]>(
          `
            INSERT INTO task_details (
              task_id, contract_json, result_json, updated_at
            )
            VALUES (?, ?, ?, ?)
          `,
        )
        .run(
          taskId,
          JSON.stringify({
            goal: "Create repository layer",
            scope: ["messages", "worklist"],
          }),
          "{}",
          "2026-05-18T00:01:00.000Z",
        );
      store.db
        .prepare<[string, string, string, string, string, string, string]>(
          `
            INSERT INTO run_results (
              id,
              activity_ref,
              task_id,
              source_event_ref,
              run_lineage_json,
              result_kind,
              result_json,
              created_at
            )
            VALUES (?, ?, ?, ?, ?, 'finished', ?, ?)
          `,
        )
        .run(
          runResultId,
          activityRef,
          taskId,
          eventRef,
          JSON.stringify({ attempt: 1, kind: "initial" }),
          JSON.stringify({
            outcome: "completed",
            summary: "Repository projections are readable.",
            checks: "passed",
            docs: "updated",
          }),
          "2026-05-18T00:02:00.000Z",
        );

      expect(readWorklistProjection(store.db)).toMatchObject({
        modules: [
          {
            module: {
              id: moduleId,
              name: "Collaboration State",
              order: 1,
              archived: false,
            },
            tasks: [
              {
                id: taskId,
                module_id: moduleId,
                title: "Implement repository",
                status: "todo",
              },
            ],
          },
        ],
      });
      expect(readTaskProjection(store.db, taskId)).toMatchObject({
        id: taskId,
        created_from_workflow_ref: workflowRef,
      });
      expect(readTaskDetailProjection(store.db, taskId)?.detail.contract).toMatchObject({
        goal: "Create repository layer",
      });
      expect(readTaskRunResultsPage(store.db, taskId)?.items).toMatchObject([
        {
          id: runResultId,
          result_kind: "finished",
          outcome: "completed",
          summary: "Repository projections are readable.",
        },
      ]);
    });
  });

  it("starts and records a task Run transaction", () => {
    withTempStore((store) => {
      const workflowRef = createWorkflowInvocationRef();
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: workflowRef,
        proposal: {
          modules: [
            { temp_key: "second", name: "Second" },
            { temp_key: "first", name: "First" },
          ],
          tasks: [
            {
              module_temp_key: "second",
              title: "First task",
              summary: "Runs first.",
              contract: {
                goal: "First",
                scope: [],
              },
            },
            {
              module_temp_key: "first",
              title: "Later task",
              summary: "Runs later.",
              contract: {
                goal: "Later",
                scope: [],
              },
            },
          ],
        },
        now: () => new Date("2026-05-25T00:00:00.000Z"),
      });
      const firstTaskId = applied.changed_task_ids[0];
      if (firstTaskId === undefined) {
        throw new Error("expected task id");
      }

      expect(readNextRunnableTask(store.db)).toMatchObject({
        kind: "found",
        task: {
          id: firstTaskId,
          title: "First task",
        },
        queued_task_ids: applied.changed_task_ids,
      });

      const activityRef = createActivityRef();
      expect(
        markTaskRunStarted(store.db, {
          task_id: firstTaskId,
          activity_ref: activityRef,
          now: () => new Date("2026-05-25T00:01:00.000Z"),
        }),
      ).toMatchObject({
        kind: "started",
        task: {
          id: firstTaskId,
          status: "running",
          current_activity_ref: activityRef,
        },
      });

      const recorded = recordRunResult(store.db, {
        activity_ref: activityRef,
        task_id: firstTaskId,
        run_lineage: { attempt: 1, kind: "initial" },
        result: {
          result_kind: "finished",
          outcome: "completed",
          summary: "Implemented first task.",
          checks: "passed",
          docs: "checked_no_change",
          changed_paths: ["src/main.ts"],
          promotion: {
            status: "promoted",
            summary: "Fast-forwarded mainline.",
            commit_oid: "1234567890abcdef",
          },
        },
        now: () => new Date("2026-05-25T00:02:00.000Z"),
      });

      expect(recorded.task).toMatchObject({
        id: firstTaskId,
        status: "done",
        latest_run_result_id: recorded.run_result.id,
      });
      expect(recorded.task.current_activity_ref).toBeUndefined();
      expect(recorded.task_detail.detail.result).toMatchObject({
        latest_run_result_id: recorded.run_result.id,
        result_kind: "finished",
        outcome: "completed",
        checks: "passed",
        docs: "checked_no_change",
        changed_paths: ["src/main.ts"],
        promotion: {
          status: "promoted",
        },
      });
      expect(readTaskProjection(store.db, firstTaskId)).toMatchObject({
        status: "done",
        latest_run_result_id: recorded.run_result.id,
      });
      expect(readTaskRunResultsPage(store.db, firstTaskId)?.items).toMatchObject([
        {
          id: recorded.run_result.id,
          result_kind: "finished",
          outcome: "completed",
          summary: "Implemented first task.",
          checks: "passed",
          docs: "checked_no_change",
        },
      ]);
      expect(readMainChatMessageWindow(store.db).items).toEqual([]);
    });
  });

  it("records a needs-human Run result with an active task-bound clarification", () => {
    withTempStore((store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "phase_8", name: "Phase 8" }],
          tasks: [
            {
              module_temp_key: "phase_8",
              title: "Resolve product choice",
              summary: "Needs a product decision.",
              contract: {
                goal: "Implement one of two valid approaches.",
                scope: ["src/choice.ts"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-25T01:00:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }
      const activityRef = createActivityRef();
      markTaskRunStarted(store.db, {
        task_id: taskId,
        activity_ref: activityRef,
        now: () => new Date("2026-05-25T01:01:00.000Z"),
      });

      const recorded = recordRunNeedsHumanResult(store.db, {
        activity_ref: activityRef,
        task_id: taskId,
        run_lineage: { attempt: 1, kind: "initial" },
        result: {
          result_kind: "needs_human",
          summary: "A product choice is required before editing.",
          clarification_request_payload: {
            title: "Choose implementation direction",
            summary: "The Run needs one product decision.",
            request: "Should this task use approach A or approach B?",
          },
          changed_paths: ["src/choice.ts"],
        },
        now: () => new Date("2026-05-25T01:02:00.000Z"),
      });

      expect(recorded.run_result).toMatchObject({
        result_kind: "needs_human",
        summary: "A product choice is required before editing.",
        clarification_thread_ref: recorded.thread.id,
      });
      expect(recorded.task).toMatchObject({
        id: taskId,
        status: "pending",
        active_clarification_thread_ref: recorded.thread.id,
        latest_run_result_id: recorded.run_result.id,
      });
      expect(recorded.task.current_activity_ref).toBeUndefined();
      expect(recorded.task_detail.detail.result).toMatchObject({
        latest_run_result_id: recorded.run_result.id,
        result_kind: "needs_human",
        clarification_thread_ref: recorded.thread.id,
        summary: "A product choice is required before editing.",
        changed_paths: ["src/choice.ts"],
      });
      expect(recorded.thread).toMatchObject({
        owner: { kind: "task", task_id: taskId },
        status: "active",
        current_round_id: recorded.round.id,
        created_from_activity_ref: activityRef,
      });
      expect(recorded.round).toMatchObject({
        status: "writable",
        request_payload: {
          title: "Choose implementation direction",
          summary: "The Run needs one product decision.",
          request: "Should this task use approach A or approach B?",
        },
      });
      expect(recorded.card_message).toMatchObject({
        message_kind: "clarification_card",
        body: "The Run needs one product decision.",
        clarification_card: {
          thread_id: recorded.thread.id,
          round_id: recorded.round.id,
          status: "writable",
          is_current_round: true,
        },
      });
      expect(readActiveClarificationProjection(store.db)).toMatchObject({
        state: "active",
        thread: {
          owner: { kind: "task", task_id: taskId },
        },
        round: {
          id: recorded.round.id,
        },
      });
      expect(
        readClarificationRoundMessagesWindow(store.db, recorded.round.id as ClarificationRoundRef)
          ?.items,
      ).toMatchObject([
        {
          id: recorded.opening_message.id,
          message_kind: "clarification_request",
          body: "Should this task use approach A or approach B?",
        },
      ]);
      expect(readTaskRunResultsPage(store.db, taskId)?.items).toMatchObject([
        {
          id: recorded.run_result.id,
          result_kind: "needs_human",
          clarification_thread_ref: recorded.thread.id,
        },
      ]);
    });
  });

  it("materializes a sealed task-bound clarification into a continuation Run successor", () => {
    withTempStore((store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "phase_8", name: "Phase 8" }],
          tasks: [
            {
              module_temp_key: "phase_8",
              title: "Continue after answer",
              summary: "Needs a human answer before continuing.",
              contract: {
                goal: "Continue after a task-bound clarification.",
                scope: ["src/continue.ts"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-25T02:00:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }

      const initialActivityRef = createActivityRef();
      markTaskRunStarted(store.db, {
        task_id: taskId,
        activity_ref: initialActivityRef,
        now: () => new Date("2026-05-25T02:01:00.000Z"),
      });
      const recorded = recordRunNeedsHumanResult(store.db, {
        activity_ref: initialActivityRef,
        task_id: taskId,
        run_lineage: { attempt: 1, kind: "initial" },
        result: {
          result_kind: "needs_human",
          summary: "A user answer is required.",
          clarification_request_payload: {
            title: "Choose continuation",
            summary: "The Run needs one answer.",
            request: "Should the task continue with option A?",
          },
        },
        now: () => new Date("2026-05-25T02:02:00.000Z"),
      });
      const reply = createClarificationRoundMessage(store.db, {
        round_id: recorded.round.id as ClarificationRoundRef,
        body: "Use option A.",
        author: {
          kind: "human",
          ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          display_name: "Ada",
        },
        now: () => new Date("2026-05-25T02:03:00.000Z"),
      });
      const sealed = submitClarificationRound(store.db, {
        round_id: recorded.round.id as ClarificationRoundRef,
        accepted_command_id: "idem_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        now: () => new Date("2026-05-25T02:04:00.000Z"),
      });

      expect(sealed).toMatchObject({
        id: recorded.round.id,
        status: "sealed",
        successor_status: "not_materialized",
        submitted_message_refs: [recorded.opening_message.id, reply.id],
      });

      const continuationActivityRef = createActivityRef();
      const materialized = materializeTaskBoundRunSuccessor(store.db, {
        round_id: recorded.round.id as ClarificationRoundRef,
        activity_ref: continuationActivityRef,
        now: () => new Date("2026-05-25T02:05:00.000Z"),
      });

      expect(materialized).toMatchObject({
        kind: "materialized",
        thread: {
          id: recorded.thread.id,
          status: "closed",
          closed_reason: "resolved",
        },
        round: {
          id: recorded.round.id,
          successor_status: "materialized",
          successor_ref: {
            kind: "run",
            activity_ref: continuationActivityRef,
          },
        },
        task: {
          id: taskId,
          status: "running",
          current_activity_ref: continuationActivityRef,
        },
      });
      expect(readActiveClarificationProjection(store.db)).toEqual({ state: "none" });
      expect(readTaskProjection(store.db, taskId)).toMatchObject({
        status: "running",
        current_activity_ref: continuationActivityRef,
      });
      expect(readTaskProjection(store.db, taskId)?.active_clarification_thread_ref).toBeUndefined();

      const duplicate = materializeTaskBoundRunSuccessor(store.db, {
        round_id: recorded.round.id as ClarificationRoundRef,
        activity_ref: createActivityRef(),
        now: () => new Date("2026-05-25T02:06:00.000Z"),
      });
      expect(duplicate).toMatchObject({
        kind: "already_materialized",
        round: {
          successor_ref: {
            kind: "run",
            activity_ref: continuationActivityRef,
          },
        },
        task: {
          status: "running",
          current_activity_ref: continuationActivityRef,
        },
      });
    });
  });

  it("opens the next round for a blocked task-bound clarification", () => {
    withTempStore((store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "phase_8", name: "Phase 8" }],
          tasks: [
            {
              module_temp_key: "phase_8",
              title: "Ask another question",
              summary: "Needs more human input.",
              contract: {
                goal: "Continue after enough input.",
                scope: ["src/blocked.ts"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-25T03:00:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }

      const activityRef = createActivityRef();
      markTaskRunStarted(store.db, {
        task_id: taskId,
        activity_ref: activityRef,
        now: () => new Date("2026-05-25T03:01:00.000Z"),
      });
      const recorded = recordRunNeedsHumanResult(store.db, {
        activity_ref: activityRef,
        task_id: taskId,
        run_lineage: { attempt: 1, kind: "initial" },
        result: {
          result_kind: "needs_human",
          summary: "Need input.",
          clarification_request_payload: {
            title: "Choose option",
            summary: "The Run needs input.",
            request: "Which option should be used?",
          },
        },
        now: () => new Date("2026-05-25T03:02:00.000Z"),
      });
      submitClarificationRound(store.db, {
        round_id: recorded.round.id as ClarificationRoundRef,
        now: () => new Date("2026-05-25T03:03:00.000Z"),
      });

      const next = openNextTaskBoundClarificationRound(store.db, {
        continue_from_round_id: recorded.round.id as ClarificationRoundRef,
        request_payload: {
          title: "More detail needed",
          summary: "The answer did not resolve the blocker.",
          request: "Which file should own the behavior?",
        },
        now: () => new Date("2026-05-25T03:04:00.000Z"),
      });

      expect(next.previous_round).toMatchObject({
        id: recorded.round.id,
        successor_status: "materialized",
        successor_ref: {
          kind: "next_round",
          clarification_round_ref: next.round.id,
        },
      });
      expect(next.round).toMatchObject({
        round_index: 2,
        status: "writable",
        request_payload: {
          title: "More detail needed",
          request: "Which file should own the behavior?",
        },
      });
      expect(next.task).toMatchObject({
        id: taskId,
        status: "pending",
        active_clarification_thread_ref: next.thread.id,
      });
      expect(readActiveClarificationProjection(store.db)).toMatchObject({
        state: "active",
        thread: { id: next.thread.id },
        round: { id: next.round.id },
      });
      expect(() =>
        openNextTaskBoundClarificationRound(store.db, {
          continue_from_round_id: recorded.round.id as ClarificationRoundRef,
          request_payload: {
            summary: "Duplicate.",
            request: "Duplicate?",
          },
        }),
      ).toThrow("successor is already materialized");
    });
  });

  it("closes a task-bound clarification as retasking required and fails the task", () => {
    withTempStore((store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "phase_8", name: "Phase 8" }],
          tasks: [
            {
              module_temp_key: "phase_8",
              title: "Keep original contract",
              summary: "The answer changes the task contract.",
              contract: {
                goal: "Implement the original goal.",
                scope: ["src/original.ts"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-25T04:00:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }

      const activityRef = createActivityRef();
      markTaskRunStarted(store.db, {
        task_id: taskId,
        activity_ref: activityRef,
        now: () => new Date("2026-05-25T04:01:00.000Z"),
      });
      const recorded = recordRunNeedsHumanResult(store.db, {
        activity_ref: activityRef,
        task_id: taskId,
        run_lineage: { attempt: 1, kind: "initial" },
        result: {
          result_kind: "needs_human",
          summary: "Need input.",
          clarification_request_payload: {
            title: "Confirm scope",
            summary: "The Run needs a scope decision.",
            request: "Should this task keep the original scope?",
          },
          changed_paths: ["src/original.ts"],
        },
        now: () => new Date("2026-05-25T04:02:00.000Z"),
      });
      submitClarificationRound(store.db, {
        round_id: recorded.round.id as ClarificationRoundRef,
        now: () => new Date("2026-05-25T04:03:00.000Z"),
      });

      const closed = closeTaskBoundClarificationAsRetaskingRequired(store.db, {
        round_id: recorded.round.id as ClarificationRoundRef,
        summary: "The answer changed the task scope.",
        now: () => new Date("2026-05-25T04:04:00.000Z"),
      });

      expect(closed).toMatchObject({
        kind: "closed",
        thread: {
          id: recorded.thread.id,
          status: "closed",
          closed_reason: "contract_changed",
        },
        round: {
          successor_status: "materialized",
          successor_ref: { kind: "chain_closed" },
        },
        task: {
          id: taskId,
          status: "failed",
        },
        task_detail: {
          detail: {
            result: {
              result_kind: "failed",
              outcome: "failed",
              error_code: "retasking_required",
              retryable: false,
              changed_paths: ["src/original.ts"],
            },
          },
        },
        message: {
          body: "Retasking required: Keep original contract. The answer changed the task scope.",
        },
      });
      expect(readActiveClarificationProjection(store.db)).toEqual({ state: "none" });
      expect(readTaskProjection(store.db, taskId)?.active_clarification_thread_ref).toBeUndefined();
      expect(readMainChatMessageWindow(store.db).items.at(-1)).toMatchObject({
        author: { kind: "system" },
        body: "Retasking required: Keep original contract. The answer changed the task scope.",
      });
    });
  });

  it("recovers stale running tasks as failed Run results", () => {
    withTempStore((store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "core", name: "Core" }],
          tasks: [
            {
              module_temp_key: "core",
              title: "Recover stale run",
              summary: "Run should not stay running after restart.",
              contract: {
                goal: "Recover stale run",
                scope: ["src/recover.ts"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-18T01:00:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }
      const activityRef = createActivityRef();
      expect(
        markTaskRunStarted(store.db, {
          task_id: taskId,
          activity_ref: activityRef,
          now: () => new Date("2026-05-18T01:01:00.000Z"),
        }).kind,
      ).toBe("started");

      const recovered = recoverStaleRunningTasksAsFailed(store.db, {
        now: () => new Date("2026-05-18T01:02:00.000Z"),
      });

      expect(recovered.recovered_runs).toHaveLength(1);
      expect(recovered.recovered_runs[0]).toMatchObject({
        activity_ref: activityRef,
        run_result: {
          activity_ref: activityRef,
          task_id: taskId,
          result_kind: "failed",
          error_code: "run_interrupted_by_restart",
          retryable: true,
        },
        task: {
          status: "failed",
          latest_run_result_id: recovered.recovered_runs[0]?.run_result.id,
        },
        task_detail: {
          detail: {
            result: {
              result_kind: "failed",
              error_code: "run_interrupted_by_restart",
              run_lineage: { kind: "initial", attempt: 1 },
            },
            frozen_contract_since_activity_ref: activityRef,
          },
        },
      });
      const task = readTaskProjection(store.db, taskId);
      expect(task).toMatchObject({ status: "failed" });
      expect(task?.current_activity_ref).toBeUndefined();
      expect(readTaskRunResultsPage(store.db, taskId)?.items).toHaveLength(1);
    });
  });

  it("finds sealed clarification rounds needing successor replay", () => {
    withTempStore((store) => {
      const workflowRef = createWorkflowInvocationRef();
      const opened = openTaskCompileClarificationRound(store.db, {
        workflow_ref: workflowRef,
        request_payload: {
          summary: "Need clarification",
          request: "Please clarify the Worklist scope.",
        },
        now: () => new Date("2026-05-18T01:00:00.000Z"),
      });
      createClarificationRoundMessage(store.db, {
        round_id: opened.round.id as ClarificationRoundRef,
        body: "Use the scoped version.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T01:01:00.000Z"),
      });
      submitClarificationRound(store.db, {
        round_id: opened.round.id as ClarificationRoundRef,
        accepted_command_id: "cmd_submit_replay",
        now: () => new Date("2026-05-18T01:02:00.000Z"),
      });

      expect(readSealedClarificationRoundsWithoutSuccessor(store.db)).toMatchObject([
        {
          thread: { id: opened.thread.id },
          round: {
            id: opened.round.id,
            status: "sealed",
            successor_status: "not_materialized",
          },
        },
      ]);
      expect(deleteStaleClarificationSubmitReplayHints(store.db)).toBe(0);

      materializeClarificationSuccessor(store.db, {
        round_id: opened.round.id as ClarificationRoundRef,
        successor_ref: { kind: "chain_closed" },
        close_thread: true,
        now: () => new Date("2026-05-18T01:03:00.000Z"),
      });

      expect(readSealedClarificationRoundsWithoutSuccessor(store.db)).toEqual([]);
    });
  });

  it("records recovery summaries without writing main chat messages", () => {
    withTempStore((store) => {
      const activityRef = createActivityRef();

      const recorded = recordRecoverySummary(store.db, {
        summary: "Startup recovery completed: 1 stale Run marked failed.",
        affected_activities: [activityRef],
        now: () => new Date("2026-05-18T01:02:00.000Z"),
      });

      expect(recorded.recovery_summary).toMatchObject({
        summary: "Startup recovery completed: 1 stale Run marked failed.",
        affected_activities: [activityRef],
        affected_activity_count: 1,
      });
      expect(readMainChatMessageWindow(store.db).items).toEqual([]);
    });
  });

  it("reads recovery summary list and detail projections", () => {
    withTempStore((store) => {
      const olderRecoveryId = createRecoverySummaryId();
      const newerRecoveryId = createRecoverySummaryId();
      const olderActivityRef = createActivityRef();
      const newerActivityRef = createActivityRef();

      store.db
        .prepare<[string, string, string, string]>(
          `
            INSERT INTO recovery_summaries (
              id, affected_activities_json, summary, created_at
            )
            VALUES (?, ?, ?, ?)
          `,
        )
        .run(
          olderRecoveryId,
          JSON.stringify([olderActivityRef]),
          "Recovered an older interrupted activity.",
          "2026-05-25T00:00:00.000Z",
        );
      store.db
        .prepare<[string, string, string, string]>(
          `
            INSERT INTO recovery_summaries (
              id, affected_activities_json, summary, created_at
            )
            VALUES (?, ?, ?, ?)
          `,
        )
        .run(
          newerRecoveryId,
          JSON.stringify([newerActivityRef]),
          "Recovered a newer interrupted activity.",
          "2026-05-26T00:00:00.000Z",
        );

      const firstPage = readRecoverySummariesPage(store.db, { limit: 1 });
      expect(firstPage.items).toMatchObject([
        {
          recovery_summary_id: newerRecoveryId,
          summary: "Recovered a newer interrupted activity.",
          affected_activities: [newerActivityRef],
          affected_activity_count: 1,
        },
      ]);
      expect(firstPage.page).toMatchObject({ has_more: true, limit: 1 });
      expect(firstPage.page.next_cursor).toBeDefined();
      const nextCursor = firstPage.page.next_cursor;
      if (nextCursor === undefined) {
        throw new Error("expected next cursor");
      }

      const secondPage = readRecoverySummariesPage(store.db, {
        limit: 1,
        cursor: nextCursor,
      });
      expect(secondPage.items).toMatchObject([
        {
          recovery_summary_id: olderRecoveryId,
          affected_activities: [olderActivityRef],
        },
      ]);
      expect(secondPage.page).toMatchObject({ has_more: false, limit: 1 });

      expect(readRecoverySummaryProjection(store.db, newerRecoveryId)).toMatchObject({
        recovery_summary_id: newerRecoveryId,
        affected_activities: [newerActivityRef],
        affected_activity_count: 1,
      });
      expect(readRecoverySummaryProjection(store.db, createRecoverySummaryId())).toBeNull();
    });
  });
});
