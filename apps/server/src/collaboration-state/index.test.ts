import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createActivityRef,
  createClarificationThreadRef,
  createEventRef,
  createProjectId,
  createRunResultId,
  createTaskId,
  createTaskModuleId,
  createWorkflowInvocationRef,
  type ClarificationRoundRef,
  type MessageId,
  type TaskId,
} from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import { openHostProjectStore, type HostProjectStore } from "../store/index.js";
import {
  applyTaskCompileProposal,
  captureTaskCompileContext,
  completeTaskCompileContext,
  createClarificationRoundMessage,
  createIdleExecutionStatusProjection,
  createMainChatMessage,
  materializeClarificationSuccessor,
  openNextTaskCompileClarificationRound,
  openTaskCompileClarificationRound,
  readMainChatMessageWindow,
  readActiveClarificationProjection,
  readClarificationRoundMessagesWindow,
  readScratchpadProjection,
  readScratchpadReceiptSourceRefs,
  readTaskCompileClarificationRoundsByWorkflowRef,
  readTaskDetailProjection,
  readTaskProjection,
  readTaskRunResultsPage,
  readWorklistProjection,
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

describe("collaboration-state repository", () => {
  it("projects empty collaboration state and creates main chat messages", () => {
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
        createIdleExecutionStatusProjection(() => new Date("2026-05-18T00:01:00.000Z")),
      ).toEqual({
        status: "idle",
        summary: "Idle",
        updated_at: "2026-05-18T00:01:00.000Z",
      });

      const message = createMainChatMessage(store.db, {
        body: "Prepare the Phase 4 worklist.",
        author: {
          kind: "human",
          ref: "relay_account_01HZX38AAABBBCCCDDDEEEFFFF",
          display_name: "Ada",
        },
        now: () => new Date("2026-05-18T00:02:00.000Z"),
      });

      expect(message).toMatchObject({
        scope: { kind: "main_chat" },
        author: {
          kind: "human",
          ref: "relay_account_01HZX38AAABBBCCCDDDEEEFFFF",
          display_name: "Ada",
        },
        message_kind: "user_text",
        body: "Prepare the Phase 4 worklist.",
        created_at: "2026-05-18T00:02:00.000Z",
      });
      expect(readMainChatMessageWindow(store.db)).toEqual({
        items: [message],
        window: {
          has_older: false,
          has_newer: false,
          limit: 100,
        },
      });
    });
  });

  it("pages main chat windows with opaque cursors", () => {
    withTempStore((store) => {
      const first = createMainChatMessage(store.db, {
        body: "First",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T00:00:01.000Z"),
      });
      const second = createMainChatMessage(store.db, {
        body: "Second",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T00:00:02.000Z"),
      });
      const third = createMainChatMessage(store.db, {
        body: "Third",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T00:00:03.000Z"),
      });

      const latest = readMainChatMessageWindow(store.db, { limit: 2 });
      expect(latest.items.map((message) => message.id)).toEqual([second.id, third.id]);
      expect(latest.window.has_older).toBe(true);
      expect(latest.window.has_newer).toBe(false);
      expect(latest.window.older_cursor).toBeDefined();
      const olderCursor = latest.window.older_cursor;
      if (olderCursor === undefined) {
        throw new Error("expected older cursor");
      }

      const older = readMainChatMessageWindow(store.db, {
        limit: 2,
        before: olderCursor,
      });
      expect(older.items.map((message) => message.id)).toEqual([first.id]);
      expect(older.window.has_older).toBe(false);
      expect(older.window.has_newer).toBe(true);
      expect(older.window.newer_cursor).toBeDefined();
      const newerCursor = older.window.newer_cursor;
      if (newerCursor === undefined) {
        throw new Error("expected newer cursor");
      }

      const newer = readMainChatMessageWindow(store.db, {
        limit: 2,
        after: newerCursor,
      });
      expect(newer.items.map((message) => message.id)).toEqual([second.id, third.id]);
      expect(newer.window.has_older).toBe(true);
      expect(newer.window.has_newer).toBe(false);
    });
  });

  it("maps worklist, task detail, and run result projections from canonical rows", () => {
    withTempStore((store) => {
      const moduleId = createTaskModuleId();
      const taskId = createTaskId();
      const workflowRef = createWorkflowInvocationRef();
      const activityRef = createActivityRef();
      const eventRef = createEventRef();
      const runResultId = createRunResultId();
      const createdAt = "2026-05-18T01:00:00.000Z";
      const updatedAt = "2026-05-18T01:05:00.000Z";

      store.db
        .prepare<[string, string, string, number, string, string]>(
          `
            INSERT INTO task_modules (
              id, name, summary, sort_order, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?)
          `,
        )
        .run(moduleId, "Collaboration Core", "Phase 4 state foundation", 10, createdAt, updatedAt);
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
          "Expose collaboration state",
          "Map canonical rows into API projections.",
          "done",
          20,
          workflowRef,
          createdAt,
          updatedAt,
        );
      store.db
        .prepare<[TaskId, string, string, string, string]>(
          `
            INSERT INTO task_details (
              task_id,
              contract_json,
              result_json,
              frozen_contract_since_activity_ref,
              updated_at
            )
            VALUES (?, ?, ?, ?, ?)
          `,
        )
        .run(
          taskId,
          JSON.stringify({
            goal: "Expose collaboration state",
            scope: ["messages", "worklist"],
          }),
          JSON.stringify({
            latest_run_result_id: runResultId,
            result_kind: "finished",
            outcome: "completed",
            summary: "Repository mapping complete.",
            checks: "passed",
            docs: "updated",
            updated_at: "2026-05-18T01:10:00.000Z",
          }),
          activityRef,
          "2026-05-18T01:10:00.000Z",
        );
      store.db
        .prepare<[string, string, string, string, string, string, string, string]>(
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
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `,
        )
        .run(
          runResultId,
          activityRef,
          taskId,
          eventRef,
          JSON.stringify({ attempt: 1, kind: "initial" }),
          "finished",
          JSON.stringify({
            outcome: "completed",
            summary: "Repository mapping complete.",
            checks: "passed",
            docs: "updated",
          }),
          "2026-05-18T01:12:00.000Z",
        );
      store.db
        .prepare<[string, string]>(
          `
            UPDATE tasks
            SET latest_run_result_id = ?
            WHERE id = ?
          `,
        )
        .run(runResultId, taskId);

      expect(readTaskProjection(store.db, taskId)).toMatchObject({
        id: taskId,
        module_id: moduleId,
        title: "Expose collaboration state",
        status: "done",
        latest_run_result_id: runResultId,
      });
      expect(readWorklistProjection(store.db)).toMatchObject({
        modules: [
          {
            module: {
              id: moduleId,
              name: "Collaboration Core",
              order: 10,
              archived: false,
            },
            tasks: [
              {
                id: taskId,
                module_id: moduleId,
                title: "Expose collaboration state",
                order: 20,
                latest_run_result_id: runResultId,
              },
            ],
          },
        ],
        updated_at: updatedAt,
      });
      expect(readTaskDetailProjection(store.db, taskId)).toMatchObject({
        task: {
          id: taskId,
          latest_run_result_id: runResultId,
        },
        detail: {
          task_id: taskId,
          contract: {
            goal: "Expose collaboration state",
          },
          result: {
            latest_run_result_id: runResultId,
            result_kind: "finished",
            outcome: "completed",
            summary: "Repository mapping complete.",
          },
          frozen_contract_since_activity_ref: activityRef,
          updated_at: "2026-05-18T01:10:00.000Z",
        },
      });
      expect(readTaskRunResultsPage(store.db, taskId)).toEqual({
        items: [
          {
            id: runResultId,
            activity_ref: activityRef,
            task_id: taskId,
            run_lineage: { attempt: 1, kind: "initial" },
            result_kind: "finished",
            outcome: "completed",
            summary: "Repository mapping complete.",
            checks: "passed",
            docs: "updated",
            created_at: "2026-05-18T01:12:00.000Z",
          },
        ],
        page: {
          has_more: false,
          limit: 100,
        },
      });
    });
  });

  it("reads a main chat window around an anchor message", () => {
    withTempStore((store) => {
      const first = createMainChatMessage(store.db, {
        body: "First",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T00:00:01.000Z"),
      });
      const second = createMainChatMessage(store.db, {
        body: "Second",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T00:00:02.000Z"),
      });
      const third = createMainChatMessage(store.db, {
        body: "Third",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T00:00:03.000Z"),
      });
      const fourth = createMainChatMessage(store.db, {
        body: "Fourth",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T00:00:04.000Z"),
      });

      const anchored = readMainChatMessageWindow(store.db, { around: third.id, limit: 3 });
      expect(anchored.items.map((message) => message.id)).toEqual([
        second.id,
        third.id,
        fourth.id,
      ]);
      expect(anchored.window.has_older).toBe(true);
      expect(anchored.window.has_newer).toBe(false);

      const missing = readMainChatMessageWindow(store.db, {
        around: "msg_missing",
        limit: 3,
      });
      expect(missing.items).toEqual([]);
      expect(missing.window).toEqual({ has_older: false, has_newer: false, limit: 3 });
      expect(first.id).toMatch(/^msg_/u);
    });
  });

  it("upserts scratchpad snapshots and appends task_compile proposals", () => {
    withTempStore((store) => {
      const sourceMessage = createMainChatMessage(store.db, {
        body: "We should add a project setup task.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T02:00:00.000Z"),
      });
      const activityRef = createActivityRef();
      const scratchpad = upsertScratchpadProjection(store.db, {
        topic: "Phase 5 planning",
        background_summary: "The team wants the first taskized workflow.",
        current_consensus: ["Start with Scratchpad refresh"],
        open_questions: ["Which docs are canonical?"],
        task_changes: ["Compile Worklist after Scratchpad is ready"],
        source_refs: [
          {
            message_id: sourceMessage.id as MessageId,
            source_scope: "main_chat",
            created_at: sourceMessage.created_at,
          },
        ],
        updated_by_activity_ref: activityRef,
        now: () => new Date("2026-05-18T02:05:00.000Z"),
      });

      expect(scratchpad).toMatchObject({
        state: "ready",
        topic: "Phase 5 planning",
        updated_by_activity_ref: activityRef,
        updated_at: "2026-05-18T02:05:00.000Z",
      });

      const workflowRef = createWorkflowInvocationRef();
      const context = captureTaskCompileContext(store.db, {
        workflow_ref: workflowRef,
        captured_by_activity_ref: activityRef,
        now: () => new Date("2026-05-18T02:05:30.000Z"),
      });
      expect(context).toMatchObject({
        workflow_ref: workflowRef,
        scratchpad_snapshot: { topic: "Phase 5 planning" },
        sources: [
          {
            message_id: sourceMessage.id,
            created_at: "2026-05-18T02:00:00.000Z",
          },
        ],
      });
      expect(readScratchpadReceiptSourceRefs(store.db, workflowRef)).toEqual([]);

      const result = applyTaskCompileProposal(store.db, {
        workflow_ref: workflowRef,
        now: () => new Date("2026-05-18T02:06:00.000Z"),
        proposal: {
          modules: [
            {
              temp_key: "procedure_core",
              name: "Procedure Core",
            },
          ],
          tasks: [
            {
              module_temp_key: "procedure_core",
              title: "Implement Scratchpad refresh",
              summary: "Run structured output and update canonical Scratchpad.",
              contract: {
                goal: "Refresh Scratchpad",
                scope: ["scratchpad_refresh"],
              },
            },
          ],
        },
      });

      const moduleIdFromProposal = result.changed_module_ids[0];
      if (moduleIdFromProposal === undefined) {
        throw new Error("expected module id");
      }

      const secondResult = applyTaskCompileProposal(store.db, {
        workflow_ref: workflowRef,
        now: () => new Date("2026-05-18T02:07:00.000Z"),
        proposal: {
          modules: [],
          tasks: [
            {
              existing_module_key: moduleIdFromProposal,
              title: "Add follow-up task",
              summary: "Append to the existing module without rewriting it.",
              contract: {
                goal: "Append task",
                scope: ["worklist"],
              },
            },
          ],
        },
      });
      expect(secondResult.changed_module_ids).toHaveLength(0);
      expect(secondResult.changed_task_ids).toHaveLength(1);
      expect(secondResult.worklist.modules[0]?.tasks).toHaveLength(2);
      completeTaskCompileContext(store.db, {
        workflow_ref: workflowRef,
        activity_ref: activityRef,
        now: () => new Date("2026-05-18T02:07:30.000Z"),
      });
      expect(readScratchpadReceiptSourceRefs(store.db, workflowRef)).toEqual([
        {
          message_id: sourceMessage.id,
          source_scope: "main_chat",
          created_at: "2026-05-18T02:00:00.000Z",
        },
      ]);

      expect(result.changed_module_ids).toHaveLength(1);
      expect(result.changed_task_ids).toHaveLength(1);
      expect(result.worklist.modules[0]?.module).toMatchObject({
        name: "Procedure Core",
        order: 10,
        archived: false,
      });
      expect(result.worklist.modules[0]?.tasks[0]).toMatchObject({
        title: "Implement Scratchpad refresh",
        status: "todo",
        created_from_workflow_ref: workflowRef,
      });
      const createdTaskId = result.changed_task_ids[0];
      if (createdTaskId === undefined) {
        throw new Error("expected task id");
      }
      const followUpTaskId = secondResult.changed_task_ids[0];
      if (followUpTaskId === undefined) {
        throw new Error("expected follow-up task id");
      }
      expect(readScratchpadProjection(store.db).receipts[0]?.compiled_tasks).toMatchObject([
        {
          task_id: createdTaskId,
          title: "Implement Scratchpad refresh",
          module_name: "Procedure Core",
          status: "todo",
        },
        {
          task_id: followUpTaskId,
          title: "Add follow-up task",
          module_name: "Procedure Core",
          status: "todo",
        },
      ]);
      expect(readTaskDetailProjection(store.db, createdTaskId)?.detail.contract).toMatchObject({
        goal: "Refresh Scratchpad",
      });
      store.db
        .prepare<[string, TaskId], never>(
          `
            UPDATE task_details
            SET contract_json = ?
            WHERE task_id = ?
          `,
        )
        .run(
          JSON.stringify({
            goal: "Legacy contract",
            background: "This field existed in older task details.",
            scope: ["legacy scope"],
          }),
          createdTaskId,
        );
      expect(readTaskDetailProjection(store.db, createdTaskId)?.detail.contract).toEqual({
        goal: "Legacy contract",
        scope: ["legacy scope"],
      });
    });
  });

  it("opens, reads, seals, and materializes workflow-bound clarification rounds", () => {
    withTempStore((store) => {
      const workflowRef = createWorkflowInvocationRef();
      const activityRef = createActivityRef();
      expect(readTaskCompileClarificationRoundsByWorkflowRef(store.db, workflowRef)).toEqual([]);
      const opened = openTaskCompileClarificationRound(store.db, {
        workflow_ref: workflowRef,
        activity_ref: activityRef,
        request_payload: {
          title: "Task compile needs scope",
          summary: "The workflow needs one missing scope decision.",
          request: "Which part should be compiled first?",
        },
        now: () => new Date("2026-05-18T03:00:00.000Z"),
      });
      const roundId = opened.round.id as ClarificationRoundRef;

      expect(opened.thread).toMatchObject({
        owner: { kind: "task_compile", workflow_ref: workflowRef },
        status: "active",
        current_round_id: opened.round.id,
        created_from_activity_ref: activityRef,
      });
      expect(opened.round).toMatchObject({
        status: "writable",
        request_payload: {
          title: "Task compile needs scope",
          summary: "The workflow needs one missing scope decision.",
        },
        capabilities: { send_message: true, submit: true },
      });
      expect(opened.card_message.clarification_card).toMatchObject({
        thread_id: opened.thread.id,
        round_id: roundId,
        status: "writable",
        is_current_round: true,
      });
      expect(readActiveClarificationProjection(store.db)).toMatchObject({
        state: "active",
        thread: { id: opened.thread.id },
        round: { id: opened.round.id },
      });

      const reply = createClarificationRoundMessage(store.db, {
        round_id: roundId,
        body: "Start with the Procedure Core module.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T03:01:00.000Z"),
      });
      expect(readClarificationRoundMessagesWindow(store.db, roundId)?.items).toMatchObject([
        { id: opened.opening_message.id, message_kind: "clarification_request" },
        { id: reply.id, body: "Start with the Procedure Core module." },
      ]);

      const sealed = submitClarificationRound(store.db, {
        round_id: roundId,
        accepted_command_id: "idem_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        now: () => new Date("2026-05-18T03:02:00.000Z"),
      });
      expect(sealed).toMatchObject({
        id: opened.round.id,
        status: "sealed",
        successor_status: "not_materialized",
        submitted_message_refs: [opened.opening_message.id, reply.id],
      });
      expect(() =>
        createClarificationRoundMessage(store.db, {
          round_id: roundId,
          body: "This should not be accepted.",
          author: { kind: "human", display_name: "Ada" },
          now: () => new Date("2026-05-18T03:02:30.000Z"),
        }),
      ).toThrow(/sealed clarification round/u);

      const materialized = materializeClarificationSuccessor(store.db, {
        round_id: roundId,
        successor_ref: {
          kind: "proposal_applied",
          workflow_ref: workflowRef,
        },
        close_thread: true,
        now: () => new Date("2026-05-18T03:03:00.000Z"),
      });
      expect(materialized).toMatchObject({
        id: opened.round.id,
        successor_status: "materialized",
        successor_ref: {
          kind: "proposal_applied",
          workflow_ref: workflowRef,
        },
      });
      expect(readActiveClarificationProjection(store.db)).toEqual({ state: "none" });
      expect(readTaskCompileClarificationRoundsByWorkflowRef(store.db, workflowRef)).toMatchObject([
        {
          id: roundId,
          round_index: 1,
          status: "sealed",
          submitted_message_refs: [opened.opening_message.id, reply.id],
        },
      ]);

      store.db
        .prepare<
          [string, string, string, string],
          never
        >(
          `
            INSERT INTO clarification_threads (
              id,
              owner_kind,
              owner_workflow_ref,
              owner_task_id,
              status,
              current_round_id,
              closed_reason,
              created_at,
              updated_at
            )
            VALUES (?, 'task_compile', ?, NULL, 'closed', NULL, 'resolved', ?, ?)
          `,
        )
        .run(
          createClarificationThreadRef(),
          workflowRef,
          "2026-05-18T03:04:00.000Z",
          "2026-05-18T03:04:00.000Z",
        );
      expect(() =>
        readTaskCompileClarificationRoundsByWorkflowRef(store.db, workflowRef),
      ).toThrow("Task Compile workflow has multiple clarification threads");
    });
  });

  it("continues workflow-bound clarification in the same chain", () => {
    withTempStore((store) => {
      const workflowRef = createWorkflowInvocationRef();
      const opened = openTaskCompileClarificationRound(store.db, {
        workflow_ref: workflowRef,
        request_payload: {
          title: "First question",
          summary: "The workflow needs a first answer.",
          request: "Which module should go first?",
        },
        now: () => new Date("2026-05-18T03:00:00.000Z"),
      });
      const firstRoundId = opened.round.id as ClarificationRoundRef;
      submitClarificationRound(store.db, {
        round_id: firstRoundId,
        now: () => new Date("2026-05-18T03:01:00.000Z"),
      });

      const next = openNextTaskCompileClarificationRound(store.db, {
        continue_from_round_id: firstRoundId,
        workflow_ref: workflowRef,
        request_payload: {
          title: "Second question",
          summary: "The workflow needs one more answer.",
          request: "What acceptance criteria should be used?",
        },
        now: () => new Date("2026-05-18T03:02:00.000Z"),
      });
      const secondRoundId = next.round.id as ClarificationRoundRef;

      expect(next.thread).toMatchObject({
        id: opened.thread.id,
        status: "active",
        current_round_id: secondRoundId,
      });
      expect(next.previous_round).toMatchObject({
        id: firstRoundId,
        successor_status: "materialized",
        successor_ref: {
          kind: "next_round",
          clarification_round_ref: secondRoundId,
        },
      });
      expect(next.round).toMatchObject({
        thread_id: opened.thread.id,
        round_index: 2,
        status: "writable",
        request_payload: {
          title: "Second question",
        },
      });
      expect(readActiveClarificationProjection(store.db)).toMatchObject({
        state: "active",
        thread: { id: opened.thread.id },
        round: { id: secondRoundId, round_index: 2 },
      });
      expect(readClarificationRoundMessagesWindow(store.db, secondRoundId)?.items).toMatchObject([
        {
          id: next.opening_message.id,
          message_kind: "clarification_request",
          body: "What acceptance criteria should be used?",
        },
      ]);

      const secondReply = createClarificationRoundMessage(store.db, {
        round_id: secondRoundId,
        body: "Require all relevant server tests to pass.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T03:03:00.000Z"),
      });
      submitClarificationRound(store.db, {
        round_id: secondRoundId,
        now: () => new Date("2026-05-18T03:04:00.000Z"),
      });
      materializeClarificationSuccessor(store.db, {
        round_id: secondRoundId,
        successor_ref: {
          kind: "proposal_applied",
          workflow_ref: workflowRef,
        },
        close_thread: true,
        now: () => new Date("2026-05-18T03:05:00.000Z"),
      });

      expect(readTaskCompileClarificationRoundsByWorkflowRef(store.db, workflowRef)).toMatchObject([
        {
          id: firstRoundId,
          round_index: 1,
          status: "sealed",
        },
        {
          id: secondRoundId,
          round_index: 2,
          status: "sealed",
          submitted_message_refs: [next.opening_message.id, secondReply.id],
        },
      ]);
    });
  });
});
