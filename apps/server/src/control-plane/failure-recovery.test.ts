import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import {
  createActivityRef,
  createProjectId,
  createWorkflowInvocationRef,
  type ClarificationRoundRef,
} from "@tutti/shared/ids";
import { openHostProjectStore, type HostProjectStore } from "../store/index.js";
import {
  applyTaskCompileProposal,
  captureTaskCompileContext,
  createMainChatMessage,
  createClarificationRoundMessage,
  markTaskRunStarted,
  markScratchpadRefreshStarted,
  openTaskCompileClarificationRound,
  readActiveClarificationProjection,
  readActiveTaskCompileContext,
  readClarificationRoundMessagesWindow,
  readClarificationRoundProjection,
  readScratchpadSourceState,
  readWorklistProjection,
  recordRunNeedsHumanResult,
  recordTaskCompileSubmission,
  submitClarificationRound,
  upsertScratchpadProjection,
} from "../collaboration-state/index.js";
import { ProcedureEngine } from "../procedure-engine/index.js";
import { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import { runControlPlaneTaskCompileProcedure } from "./task-compile-start.js";
import {
  readControlPlaneScratchpadSourceBatch,
  runControlPlaneScratchpadRefreshProcedure,
} from "./scratchpad-refresh-start.js";
import { startControlPlaneTaskCompileContinuation } from "./task-compile-continuation.js";
import { startControlPlaneTaskBoundFollowUpCheck } from "./follow-up-start.js";
import { reconcileFailedProcedures } from "./failure-reconciliation.js";
import { ScratchpadAutoRefreshScheduler } from "./scratchpad-auto-refresh.js";
import { recoverFailedFollowUps } from "./follow-up-recovery.js";
import { recoverFailedTaskCompileAdmissions } from "./task-compile-recovery.js";
import { enqueueControlPlaneIntent } from "./dispatch-intents.js";
import type { ProcedureWorkflowRunner } from "./workflows/index.js";

const now = () => new Date("2026-10-20T00:00:00Z");
const snapshot = {
  topic: "Photo blog",
  background_summary: "Create a minimal photo blog",
  current_consensus: ["A static site"],
  open_questions: [],
  task_changes: ["Create homepage"],
};
const ready = {
  decision: "ready" as const,
  proposal: {
    modules: [{ temp_key: "site", name: "Site" }],
    tasks: [
      {
        module_temp_key: "site",
        title: "Homepage",
        summary: "Create homepage",
        contract: { goal: "Create homepage", scope: ["index.html"] },
      },
    ],
  },
};
function runner(overrides: Partial<ProcedureWorkflowRunner> = {}): ProcedureWorkflowRunner {
  return {
    runScratchpadRefresh: () =>
      Promise.resolve({ decision: "ready", scratchpad_snapshot: snapshot }),
    runTaskCompile: () => Promise.resolve(ready),
    ...overrides,
  };
}
async function fixture(
  action: (store: HostProjectStore, events: WorkspaceEventBus) => Promise<void> | void,
) {
  const root = mkdtempSync(join(tmpdir(), "tenso-failure-audit-"));
  const store = openHostProjectStore({
    localStoreRoot: root,
    projectId: createProjectId(),
    migrationsDirectory: fileURLToPath(new URL("../../migrations", import.meta.url)),
    now,
  });
  try {
    await action(store, new WorkspaceEventBus({ now }));
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}
function primaryError() {
  return Object.assign(new Error("sensitive provider text"), {
    name: "CodexAppServerReadOnlyProcedureError",
    code: "turn_failed",
    details: { turn_error_http_status: 429, turn_error_code: "rate_limit_exceeded" },
  });
}
function seedCompile(store: HostProjectStore) {
  const workflowRef = createWorkflowInvocationRef();
  const activityRef = createActivityRef();
  upsertScratchpadProjection(store.db, { ...snapshot, now });
  recordTaskCompileSubmission(store.db, {
    workflow_ref: workflowRef,
    accepted_activity_ref: activityRef,
    source_window: {},
    now,
  });
  captureTaskCompileContext(store.db, {
    workflow_ref: workflowRef,
    captured_by_activity_ref: activityRef,
    now,
  });
  return { workflowRef, activityRef };
}
function failIntent(
  store: HostProjectStore,
  kind: "task_compile_start" | "task_compile_continuation" | "task_bound_follow_up",
  ownerRef: string,
) {
  const { intent } = enqueueControlPlaneIntent(store.db, {
    kind,
    ownerKind: kind === "task_compile_start" ? "task_compile" : "clarification_round",
    ownerRef,
    dedupeKey: kind + ":" + ownerRef,
    lane: "foreground",
    now,
  });
  store.db
    .prepare("UPDATE control_plane_intents SET state='failed',completed_at=? WHERE intent_id=?")
    .run(now().toISOString(), intent.intent_id);
}
function seedFollowUp(store: HostProjectStore) {
  const taskId = applyTaskCompileProposal(store.db, {
    workflow_ref: createWorkflowInvocationRef(),
    proposal: ready.proposal,
    now,
  }).changed_task_ids[0]!;
  const activity = createActivityRef();
  markTaskRunStarted(store.db, { task_id: taskId, activity_ref: activity, now });
  const opened = recordRunNeedsHumanResult(store.db, {
    task_id: taskId,
    activity_ref: activity,
    run_lineage: { kind: "initial", attempt: 1 },
    result: {
      result_kind: "needs_human",
      summary: "Choose a color",
      clarification_request_payload: { summary: "Color", request: "Which color?" },
    },
    now,
  });
  const roundId = opened.round.id as ClarificationRoundRef;
  createClarificationRoundMessage(store.db, {
    round_id: roundId,
    body: "Green",
    author: { kind: "human", display_name: "User" },
    now,
  });
  submitClarificationRound(store.db, {
    round_id: roundId,
    accepted_command_id: "cmd_fixture_answer",
    now,
  });
  return { taskId, roundId, threadId: opened.thread.id };
}

it.each([false, true])(
  "preserves original compile failure even when rollback and logging fail, continuation=%s",
  async (continuation) => {
    await fixture(async (store, events) => {
      const { workflowRef, activityRef } = seedCompile(store);
      const error = primaryError();
      const workflowRunner = runner({ runTaskCompile: () => Promise.reject(error) });
      const logger = {
        info: () => {
          throw new Error("log sink unavailable");
        },
      };
      let roundId: ClarificationRoundRef | undefined;
      if (continuation) {
        roundId = openTaskCompileClarificationRound(store.db, {
          workflow_ref: workflowRef,
          activity_ref: activityRef,
          request_payload: { summary: "Color", request: "Which color?" },
          now,
        }).round.id as ClarificationRoundRef;
        createClarificationRoundMessage(store.db, {
          round_id: roundId,
          body: "Green",
          author: { kind: "human", display_name: "User" },
          now,
        });
        submitClarificationRound(store.db, {
          round_id: roundId,
          accepted_command_id: "cmd_compile_answer",
          now,
        });
      }
      store.db.exec(
        "CREATE TRIGGER fail_rollback BEFORE UPDATE OF closed_at ON task_compile_requests WHEN NEW.closed_at IS NOT NULL BEGIN SELECT RAISE(ABORT,'rollback unavailable'); END",
      );
      if (roundId) {
        const engine = new ProcedureEngine({ now });
        const terminal = vi.fn();
        startControlPlaneTaskCompileContinuation({
          engine,
          store,
          events,
          owner: { kind: "task_compile", workflow_ref: workflowRef },
          roundId,
          resolveWorkflowRunner: () => ({ kind: "ready", runner: workflowRunner }),
          projectContext: undefined,
          logger,
          now,
          publishProcedureTransition: () => {
            throw new Error("notification unavailable");
          },
          onTasksAdded: () => undefined,
          onTerminal: terminal,
        });
        await engine.waitForIdle();
        expect(engine.getExecutionStatus().last_conclusion?.summary).toContain(
          "provider_rate_limited",
        );
        expect(terminal).toHaveBeenCalledWith({ state: "failed", errorCode: "procedure_failed" });
        expect(readClarificationRoundProjection(store.db, roundId)?.successor_status).toBe(
          "not_materialized",
        );
      } else {
        await expect(
          runControlPlaneTaskCompileProcedure({
            store,
            events,
            workflowRef,
            activityRef,
            runner: workflowRunner,
            projectContext: undefined,
            now,
            logger,
            onTasksAdded: () => undefined,
          }),
        ).rejects.toBe(error);
      }
      const saved = store.db
        .prepare<[], { facts_json: string }>("SELECT facts_json FROM procedure_failure_diagnostics")
        .get()!;
      expect(JSON.parse(saved.facts_json)).toMatchObject({
        error_code: "turn_failed",
        error_details: { turn_error_http_status: 429 },
      });
      expect(saved.facts_json).not.toContain("sensitive");
      failIntent(
        store,
        roundId ? "task_compile_continuation" : "task_compile_start",
        roundId ?? workflowRef,
      );
      store.db.exec("DROP TRIGGER fail_rollback");
      expect(recoverFailedTaskCompileAdmissions(store.db, now)).toBe(1);
      expect(readActiveTaskCompileContext(store.db)).toBeNull();
      expect(readWorklistProjection(store.db).modules).toHaveLength(0);
      if (roundId)
        expect(
          readClarificationRoundMessagesWindow(store.db, roundId)?.items.some(
            (m) => m.body === "Green",
          ),
        ).toBe(true);
    });
  },
);

it("releases Scratchpad in-flight ownership when model output cannot be saved", async () => {
  await fixture(async (store, events) => {
    createMainChatMessage(store.db, {
      body: "Create a photo blog",
      author: { kind: "human", display_name: "User" },
      now,
    });
    const sourceBatch = readControlPlaneScratchpadSourceBatch(store, { now });
    store.db.exec(
      "CREATE TRIGGER fail_snapshot BEFORE INSERT ON scratchpad BEGIN SELECT RAISE(ABORT,'snapshot unavailable'); END",
    );
    await expect(
      runControlPlaneScratchpadRefreshProcedure({
        runner: runner(),
        workflowRef: createWorkflowInvocationRef(),
        activityRef: createActivityRef(),
        store,
        events,
        sourceBatch,
        lane: "foreground",
        now,
      }),
    ).rejects.toThrow("snapshot unavailable");
    expect(readScratchpadSourceState(store.db)).toMatchObject({
      last_failed_at: now().toISOString(),
    });
    expect(readScratchpadSourceState(store.db).in_flight).toBeUndefined();
    expect(readScratchpadSourceState(store.db).refreshed_through_cursor).toBeUndefined();
    store.db.exec("DROP TRIGGER fail_snapshot");
    await expect(
      runControlPlaneScratchpadRefreshProcedure({
        runner: runner(),
        workflowRef: createWorkflowInvocationRef(),
        activityRef: createActivityRef(),
        store,
        events,
        sourceBatch,
        lane: "foreground",
        now,
      }),
    ).resolves.toMatchObject({ kind: "completed" });
  });
});

it("retains committed Tasks when a client disconnects and scheduler notification fails", async () => {
  await fixture(async (store, events) => {
    const { workflowRef, activityRef } = seedCompile(store);
    events.subscribe(() => {
      throw new Error("client disconnected");
    });
    const workflowRunner = runner();
    const model = vi.spyOn(workflowRunner, "runTaskCompile");
    await expect(
      runControlPlaneTaskCompileProcedure({
        store,
        events,
        workflowRef,
        activityRef,
        runner: workflowRunner,
        projectContext: undefined,
        now,
        onTasksAdded: () => {
          throw new Error("scheduler wake failed");
        },
      }),
    ).resolves.toMatchObject({ kind: "completed" });
    expect(readWorklistProjection(store.db).modules[0]?.tasks).toHaveLength(1);
    expect(store.db.prepare("SELECT * FROM scratchpad_receipts").all()).toHaveLength(1);
    expect(store.db.prepare("SELECT * FROM procedure_failure_diagnostics").all()).toHaveLength(0);
    expect(model).toHaveBeenCalledTimes(1);
  });
});

it.each([false, true])(
  "reopens a failed follow-up with immutable answers, startup recovery=%s",
  async (startup) => {
    await fixture(async (store, events) => {
      const { taskId, roundId, threadId } = seedFollowUp(store);
      const before = readClarificationRoundMessagesWindow(store.db, roundId);
      const run = vi.fn();
      if (startup) {
        failIntent(store, "task_bound_follow_up", roundId);
        expect(recoverFailedFollowUps({ store, events, now })).toBe(1);
      } else {
        const engine = new ProcedureEngine({ now });
        startControlPlaneTaskBoundFollowUpCheck({
          engine,
          store,
          events,
          owner: { kind: "task", task_id: taskId },
          threadId,
          roundId,
          resolveWorkflowRunner: () => ({
            kind: "ready",
            runner: runner({ runFollowUpCheck: () => Promise.reject(primaryError()) }),
          }),
          resolveRunPipeline: undefined,
          readMainlineStatus: undefined,
          logger: undefined,
          now,
          publishProcedureTransition: () => undefined,
          startRunForTask: run,
        });
        await engine.waitForIdle();
      }
      expect(readClarificationRoundMessagesWindow(store.db, roundId)).toEqual(before);
      expect(readClarificationRoundProjection(store.db, roundId)).toMatchObject({
        status: "sealed",
        successor_ref: { kind: "next_round" },
      });
      expect(readActiveClarificationProjection(store.db)).toMatchObject({
        state: "active",
        round: { status: "writable", request_payload: { request: "Which color?" } },
      });
      expect(run).not.toHaveBeenCalled();
      expect(recoverFailedFollowUps({ store, events, now })).toBe(0);
    });
  },
);

it("persists approved follow-up before handing off, even when terminal notification fails", async () => {
  await fixture(async (store, events) => {
    const { taskId, roundId, threadId } = seedFollowUp(store);
    const engine = new ProcedureEngine({ now });
    const terminal = vi.fn();
    startControlPlaneTaskBoundFollowUpCheck({
      engine,
      store,
      events,
      owner: { kind: "task", task_id: taskId },
      threadId,
      roundId,
      resolveWorkflowRunner: () => ({
        kind: "ready",
        runner: runner({
          runFollowUpCheck: () =>
            Promise.resolve({ decision: "resume", summary: "Green selected" }),
        }),
      }),
      resolveRunPipeline: undefined,
      readMainlineStatus: undefined,
      logger: undefined,
      now,
      publishProcedureTransition: () => {
        throw new Error("notification failed");
      },
      startRunForTask: () => {
        throw new Error("should dispatch later");
      },
      onTerminal: terminal,
    });
    await engine.waitForIdle();
    expect(terminal).toHaveBeenCalledWith({ state: "deferred" });
    expect(
      store.db
        .prepare("SELECT summary FROM collaboration_paused_followups WHERE round_ref=?")
        .get(roundId),
    ).toEqual({ summary: "Green selected" });
    expect(readClarificationRoundProjection(store.db, roundId)?.successor_status).toBe(
      "not_materialized",
    );
  });
});

it("reconciles only failed owners while keeping active Scratchpad work untouched", async () => {
  await fixture((store, events) => {
    const { workflowRef, activityRef } = seedCompile(store);
    const { intent } = enqueueControlPlaneIntent(store.db, {
      kind: "task_compile_start",
      ownerKind: "task_compile",
      ownerRef: workflowRef,
      dedupeKey: "task_compile_start:" + workflowRef,
      lane: "foreground",
      now,
    });
    markScratchpadRefreshStarted(store.db, { activityRef, intentId: intent.intent_id, now });
    expect(reconcileFailedProcedures({ store, events, now })).toBe(false);
    expect(readScratchpadSourceState(store.db).in_flight).toBeDefined();
    failIntent(store, "task_compile_start", workflowRef);
    expect(reconcileFailedProcedures({ store, events, now })).toBe(true);
    expect(readActiveTaskCompileContext(store.db)).toBeNull();
    expect(readScratchpadSourceState(store.db).in_flight).toBeUndefined();
    expect(reconcileFailedProcedures({ store, events, now })).toBe(false);
  });
});

it("backs off and resumes Scratchpad scheduling after an unexpected callback failure", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(now());
  try {
    await fixture(async (store) => {
      createMainChatMessage(store.db, {
        body: "Create the homepage",
        author: { kind: "human", display_name: "User" },
        now,
      });
      const start = vi
        .fn()
        .mockImplementationOnce(() => {
          throw new Error("storage temporarily unavailable");
        })
        .mockReturnValue({ disposition: { kind: "accepted" } });
      const scheduler = new ScratchpadAutoRefreshScheduler({
        store,
        now: () => new Date(),
        readScratchpadRefreshBlocker: () => null,
        startScratchpadRefresh: start,
        onError: () => {
          throw new Error("logger unavailable");
        },
      });
      try {
        scheduler.notifySourceChanged();
        await vi.advanceTimersByTimeAsync(5000);
        expect(start).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(60000);
        expect(start).toHaveBeenCalledTimes(2);
      } finally {
        scheduler.dispose();
      }
    });
  } finally {
    vi.useRealTimers();
  }
});
