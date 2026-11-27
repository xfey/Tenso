import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Value } from "@sinclair/typebox/value";
import {
  createActivityRef,
  createIdempotencyKey,
  createProjectId,
  createWorkflowInvocationRef,
  type ClarificationRoundRef,
} from "@tutti/shared/ids";
import { WorklistSubmissionStatusSchema } from "@tutti/shared/schemas/api";
import { openHostProjectStore, withHostStoreTransaction } from "../store/index.js";
import {
  captureTaskCompileContext,
  completeTaskCompileContext,
  recordTaskCompileSubmission,
  rollbackTaskCompileContext,
  upsertScratchpadProjection,
  openTaskCompileClarificationRound,
  submitClarificationRound,
  createClarificationRoundMessage,
  readClarificationRoundProjection,
  readActiveClarificationProjection,
} from "../collaboration-state/index.js";
import {
  readTaskCompileRequestStatus,
  readTaskCompileCommandRef,
} from "./task-compile-request-status.js";
import { executeIdempotentCommand } from "../server-shell/command-idempotency/index.js";
import { PROVIDER_FAILURE_CODES } from "../providers/failure-classification.js";
import { recoverFailedTaskCompileAdmissions } from "./task-compile-recovery.js";
import { enqueueControlPlaneIntent } from "./dispatch-intents.js";

const now = () => new Date("2026-09-17T00:00:00.000Z");
const idle = { status: "idle" as const, summary: "Idle", updated_at: now().toISOString() };
function fixture(legacy = false) {
  const root = mkdtempSync(join(tmpdir(), "tutti-submit-status-"));
  const projectId = createProjectId();
  const latestMigrations = fileURLToPath(new URL("../../migrations", import.meta.url));
  let migrationsDirectory = latestMigrations;
  if (legacy) {
    migrationsDirectory = join(root, "legacy-migrations");
    mkdirSync(migrationsDirectory);
    for (const file of readdirSync(latestMigrations).filter((file) => file < "0030"))
      copyFileSync(join(latestMigrations, file), join(migrationsDirectory, file));
  }
  const open = () =>
    openHostProjectStore({
      localStoreRoot: root,
      projectId,
      migrationsDirectory,
    });
  let store = open();
  const workflow = createWorkflowInvocationRef();
  const activity = createActivityRef();
  upsertScratchpadProjection(store.db, {
    topic: "Test",
    background_summary: "Plan",
    current_consensus: [],
    open_questions: [],
    task_changes: [],
    now,
  });
  return {
    get db() {
      return store.db;
    },
    workflow,
    activity,
    submit: () =>
      recordTaskCompileSubmission(store.db, {
        workflow_ref: workflow,
        accepted_activity_ref: activity,
        source_window: {},
        now,
      }),
    capture: () =>
      captureTaskCompileContext(store.db, {
        workflow_ref: workflow,
        captured_by_activity_ref: activity,
        now,
      }),
    status: () => readTaskCompileRequestStatus(store.db, idle, workflow),
    reopen: () => {
      store.close();
      migrationsDirectory = latestMigrations;
      store = open();
    },
    close: () => {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
it.each(PROVIDER_FAILURE_CODES)("persists %s without leaving compilation stuck", (code) => {
  const f = fixture();
  try {
    f.submit();
    f.capture();
    rollbackTaskCompileContext(f.db, { workflow_ref: f.workflow, now, failure_code: code });
    f.reopen();
    expect(f.status()).toMatchObject({
      status: "failed",
      failure: { code, diagnostic_id: f.workflow },
    });
    expect(f.db.prepare("SELECT * FROM active_task_compile_context").all()).toEqual([]);
    expect(f.db.prepare("SELECT * FROM pending_task_compile_submissions").all()).toEqual([]);
  } finally {
    f.close();
  }
});
describe("Submit request evidence", () => {
  it("upgrades a real legacy CHECK failure and releases its retained context without losing Scratchpad", () => {
    const f = fixture(true);
    try {
      f.submit();
      f.capture();
      const scratchpad = f.db.prepare("SELECT * FROM scratchpad").get();
      enqueueControlPlaneIntent(f.db, {
        kind: "task_compile_start",
        ownerKind: "task_compile",
        ownerRef: f.workflow,
        dedupeKey: `task_compile_start:${f.workflow}`,
        lane: "foreground",
        priority: 30,
        now,
      });
      expect(() =>
        rollbackTaskCompileContext(f.db, {
          workflow_ref: f.workflow,
          now,
          failure_code: "provider_request_rejected",
        }),
      ).toThrow(/CHECK constraint failed/);
      f.db
        .prepare("UPDATE control_plane_intents SET state='failed',completed_at=? WHERE owner_ref=?")
        .run(now().toISOString(), f.workflow);
      expect(f.db.prepare("SELECT * FROM active_task_compile_context").all()).toHaveLength(1);
      f.reopen();
      expect(recoverFailedTaskCompileAdmissions(f.db, now)).toBe(1);
      expect(f.status()?.status).toBe("failed");
      expect(f.db.prepare("SELECT * FROM active_task_compile_context").all()).toEqual([]);
      expect(f.db.prepare("SELECT * FROM scratchpad").get()).toEqual(scratchpad);
      expect(f.db.pragma("foreign_key_check")).toEqual([]);
    } finally {
      f.close();
    }
  });
  it("releases a legacy stuck admission only with a durable failed intent, preserving Scratchpad", () => {
    const f = fixture();
    try {
      f.submit();
      f.capture();
      const scratchpad = f.db.prepare("SELECT * FROM scratchpad").get();
      enqueueControlPlaneIntent(f.db, {
        kind: "task_compile_start",
        ownerKind: "task_compile",
        ownerRef: f.workflow,
        dedupeKey: `task_compile_start:${f.workflow}`,
        lane: "foreground",
        priority: 30,
        now,
      });
      expect(recoverFailedTaskCompileAdmissions(f.db, now)).toBe(0);
      f.db
        .prepare("UPDATE control_plane_intents SET state='failed',completed_at=? WHERE owner_ref=?")
        .run(now().toISOString(), f.workflow);
      expect(recoverFailedTaskCompileAdmissions(f.db, now)).toBe(1);
      expect(recoverFailedTaskCompileAdmissions(f.db, now)).toBe(0);
      expect(f.status()).toMatchObject({
        status: "failed",
        failure: { code: "task_compile_failed" },
      });
      expect(f.db.prepare("SELECT * FROM scratchpad").get()).toEqual(scratchpad);
    } finally {
      f.close();
    }
  });
  it("releases a failed pre-capture admission without moving the source boundary", () => {
    const f = fixture();
    try {
      f.submit();
      const before = f.db.prepare("SELECT * FROM scratchpad_source_state").all();
      expect(rollbackTaskCompileContext(f.db, { workflow_ref: f.workflow, now })).toBe(true);
      expect(f.status()?.status).toBe("failed");
      expect(f.db.prepare("SELECT * FROM scratchpad_source_state").all()).toEqual(before);
      expect(f.db.prepare("SELECT * FROM pending_task_compile_submissions").all()).toEqual([]);
      expect(rollbackTaskCompileContext(f.db, { workflow_ref: f.workflow, now })).toBe(false);
    } finally {
      f.close();
    }
  });
  it("keeps accepted identity across context capture, restart and receipt despite a new Scratchpad cycle", () => {
    const f = fixture();
    try {
      expect(f.status()).toBeNull();
      f.submit();
      expect(f.status()).toMatchObject({ status: "running", phase: "preparing" });
      f.reopen();
      f.capture();
      expect(Value.Check(WorklistSubmissionStatusSchema, f.status())).toBe(true);
      completeTaskCompileContext(f.db, { workflow_ref: f.workflow, activity_ref: f.activity, now });
      upsertScratchpadProjection(f.db, {
        topic: "Next cycle",
        background_summary: "Different",
        current_consensus: [],
        open_questions: [],
        task_changes: [],
        now,
      });
      f.reopen();
      expect(f.status()).toMatchObject({ status: "succeeded", operation: { ref: f.workflow } });
    } finally {
      f.close();
    }
  });
  it("projects human input from the owning round, not idle or another workflow", () => {
    const f = fixture();
    try {
      f.submit();
      f.capture();
      const opened = openTaskCompileClarificationRound(f.db, {
        workflow_ref: f.workflow,
        activity_ref: f.activity,
        request_payload: { title: "Question", summary: "Choose", request: "Which?" },
        now,
      });
      expect(f.status()).toMatchObject({ status: "waiting_input", round_id: opened.round.id });
      expect(Value.Check(WorklistSubmissionStatusSchema, f.status())).toBe(true);
    } finally {
      f.close();
    }
  });
  it("archives failure atomically with rollback; absence alone remains unknown", () => {
    const f = fixture();
    try {
      f.submit();
      f.capture();
      expect(() =>
        withHostStoreTransaction(f.db, (tx) => {
          rollbackTaskCompileContext(tx, { workflow_ref: f.workflow, now });
          throw new Error("abort");
        }),
      ).toThrow("abort");
      expect(f.status()?.status).toBe("running");
      rollbackTaskCompileContext(f.db, { workflow_ref: f.workflow, now });
      f.reopen();
      expect(f.status()).toMatchObject({
        status: "failed",
        failure: { code: "task_compile_failed", diagnostic_id: f.workflow },
      });
      expect(Value.Check(WorklistSubmissionStatusSchema, f.status())).toBe(true);
      f.db.prepare("UPDATE task_compile_requests SET failure_code = NULL, closed_at = NULL").run();
      expect(f.status()?.status).toBe("unknown");
    } finally {
      f.close();
    }
  });
  it("preserves command linkage across response loss and rejects changed replay payload", () => {
    const f = fixture();
    const command = createIdempotencyKey();
    try {
      const execute = () =>
        executeIdempotentCommand({
          db: f.db,
          command_id: command,
          command_name: "worklist.submit",
          target_ref: "scratchpad:current",
          payload: {},
          execute: (tx) => {
            f.submit();
            tx.prepare("INSERT INTO task_compile_request_commands VALUES (?, ?)").run(
              command,
              f.workflow,
            );
            return { disposition: { kind: "accepted" } };
          },
        });
      expect(execute().replayed).toBe(false);
      f.reopen();
      expect(execute().replayed).toBe(true);
      expect(readTaskCompileCommandRef(f.db, command)).toBe(f.workflow);
      expect(() =>
        executeIdempotentCommand({
          db: f.db,
          command_id: command,
          command_name: "worklist.submit",
          target_ref: "scratchpad:current",
          payload: { changed: true },
          execute: () => ({ disposition: { kind: "accepted" } }),
        }),
      ).toThrow();
    } finally {
      f.close();
    }
  });
});

it("keeps safe provider failure facts across rollback and Host restart", () => {
  const f = fixture();
  try {
    f.submit();
    f.capture();
    rollbackTaskCompileContext(f.db, {
      workflow_ref: f.workflow,
      now,
      failure_code: "provider_quota_or_billing_required",
    });
    f.reopen();
    expect(f.status()).toMatchObject({
      status: "failed",
      failure: {
        code: "provider_quota_or_billing_required",
        category: "access",
        recovery: "check_provider",
        diagnostic_id: f.workflow,
      },
    });
  } finally {
    f.close();
  }
});

it.each(["failed", "pending"] as const)(
  "recovers only a confirmed %s continuation, keeping sealed answers",
  (state) => {
    const f = fixture();
    try {
      f.submit();
      f.capture();
      const opened = openTaskCompileClarificationRound(f.db, {
        workflow_ref: f.workflow,
        activity_ref: f.activity,
        request_payload: { summary: "Choose", request: "Which style?" },
        now,
      });
      const roundId = opened.round.id as ClarificationRoundRef;
      createClarificationRoundMessage(f.db, {
        round_id: roundId,
        body: "Minimal",
        author: { kind: "human", display_name: "User" },
        now,
      });
      submitClarificationRound(f.db, { round_id: roundId, now });
      const before = f.db.prepare("SELECT * FROM messages").all();
      const { intent } = enqueueControlPlaneIntent(f.db, {
        kind: "task_compile_continuation",
        ownerKind: "clarification_round",
        ownerRef: roundId,
        dedupeKey: `continue:${roundId}`,
        lane: "foreground",
        now,
      });
      if (state === "failed")
        f.db
          .prepare(
            "UPDATE control_plane_intents SET state='failed',completed_at=? WHERE intent_id=?",
          )
          .run(now().toISOString(), intent.intent_id);
      f.reopen();
      expect(recoverFailedTaskCompileAdmissions(f.db, now)).toBe(state === "failed" ? 1 : 0);
      expect(f.db.prepare("SELECT * FROM messages").all()).toEqual(before);
      if (state === "failed") {
        expect(f.status()?.status).toBe("failed");
        expect(readActiveClarificationProjection(f.db).state).toBe("none");
        expect(readClarificationRoundProjection(f.db, roundId)).toMatchObject({
          status: "sealed",
          successor_status: "materialized",
          successor_ref: { kind: "chain_closed" },
        });
      } else expect(f.status()?.status).toBe("running");
      expect(recoverFailedTaskCompileAdmissions(f.db, now)).toBe(0);
    } finally {
      f.close();
    }
  },
);
