import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createActivityRef,
  createIdempotencyKey,
  createProjectId,
  createWorkflowInvocationRef,
  type ClarificationRoundRef,
  type IdempotencyKey,
  type RunResultId,
  type TaskId,
} from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  applyTaskCompileProposal,
  markTaskRunStarted,
  materializeClarificationSuccessor,
  materializeTaskRetryRun,
  openTaskCompileClarificationRound,
  readRecoverableScheduledRun,
  recordRunResult,
  submitClarificationRound,
} from "../collaboration-state/index.js";
import {
  openHostProjectStore,
  recoverInProgressCommandIdempotencyRecords,
  type HostProjectStore,
} from "../store/index.js";
import { resolveControlPlaneCommandRecovery } from "./command-recovery.js";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));

function withTempStore<T>(fn: (store: HostProjectStore) => T): T {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-command-recovery-"));
  const store = openHostProjectStore({
    localStoreRoot: join(tempDir, "store"),
    projectId: createProjectId(),
    migrationsDirectory,
    now: () => new Date("2026-05-30T00:00:00.000Z"),
  });

  try {
    return fn(store);
  } finally {
    store.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function insertInProgressCommand(
  store: HostProjectStore,
  input: {
    command_id?: IdempotencyKey;
    command_name: string;
    target_ref: string | null;
  },
): IdempotencyKey {
  const commandId = input.command_id ?? createIdempotencyKey();
  store.db
    .prepare<[IdempotencyKey, string, string | null, string, string]>(
      `
        INSERT INTO command_idempotency_records (
          command_id,
          command_name,
          target_ref,
          request_hash,
          status,
          created_at,
          updated_at
        )
        VALUES (?, ?, ?, 'sha256:recovery-test', 'in_progress', ?, ?)
      `,
    )
    .run(
      commandId,
      input.command_name,
      input.target_ref,
      "2026-05-30T00:00:00.000Z",
      "2026-05-30T00:00:00.000Z",
    );

  return commandId;
}

function readRecoveredCommand(store: HostProjectStore, commandId: IdempotencyKey) {
  return store.db
    .prepare<[IdempotencyKey], { status: string; disposition_json: string }>(
      `
        SELECT status, disposition_json
        FROM command_idempotency_records
        WHERE command_id = ?
      `,
    )
    .get(commandId);
}

function createRunnableTask(store: HostProjectStore): TaskId {
  const applied = applyTaskCompileProposal(store.db, {
    workflow_ref: createWorkflowInvocationRef(),
    proposal: {
      modules: [{ temp_key: "core", name: "Core" }],
      tasks: [
        {
          module_temp_key: "core",
          title: "Implement recovery",
          summary: "Exercise command recovery.",
          contract: {
            goal: "Recover command records",
            scope: ["apps/server"],
          },
        },
      ],
    },
    now: () => new Date("2026-05-30T00:01:00.000Z"),
  });
  const taskId = applied.changed_task_ids[0];
  if (taskId === undefined) {
    throw new Error("expected task id");
  }

  return taskId;
}

function recover(store: HostProjectStore) {
  return recoverInProgressCommandIdempotencyRecords(store.db, {
    resolve: resolveControlPlaneCommandRecovery,
    now: () => new Date("2026-05-30T00:02:00.000Z"),
  });
}

describe("control-plane command recovery resolvers", () => {
  it("recovers sealed clarification submit commands as already submitted", () => {
    withTempStore((store) => {
      const opened = openTaskCompileClarificationRound(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        activity_ref: createActivityRef(),
        request_payload: {
          summary: "Need product direction",
          request: "Confirm the target user.",
        },
        now: () => new Date("2026-05-30T00:01:00.000Z"),
      });
      const commandId = insertInProgressCommand(store, {
        command_name: "clarification.round.submit",
        target_ref: opened.round.id,
      });
      submitClarificationRound(store.db, {
        round_id: opened.round.id as ClarificationRoundRef,
        accepted_command_id: commandId,
        now: () => new Date("2026-05-30T00:01:30.000Z"),
      });

      expect(recover(store)).toMatchObject({
        completed_count: 1,
        interrupted_count: 0,
      });
      expect(readRecoveredCommand(store, commandId)).toMatchObject({
        status: "completed",
        disposition_json: JSON.stringify({
          kind: "already_submitted",
          successor_status: "not_materialized",
        }),
      });
    });
  });

  it("recovers materialized clarification successor commands without rematerializing", () => {
    withTempStore((store) => {
      const opened = openTaskCompileClarificationRound(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        activity_ref: createActivityRef(),
        request_payload: {
          summary: "Need product direction",
          request: "Confirm the target user.",
        },
      });
      submitClarificationRound(store.db, { round_id: opened.round.id as ClarificationRoundRef });
      materializeClarificationSuccessor(store.db, {
        round_id: opened.round.id as ClarificationRoundRef,
        successor_ref: { kind: "chain_closed" },
        close_thread: true,
      });
      const commandId = insertInProgressCommand(store, {
        command_name: "materialize_clarification_successor",
        target_ref: opened.round.id,
      });

      expect(recover(store)).toMatchObject({
        completed_count: 1,
        interrupted_count: 0,
      });
      expect(readRecoveredCommand(store, commandId)).toMatchObject({
        status: "completed",
        disposition_json: JSON.stringify({
          kind: "already_materialized",
          successor_ref: { kind: "chain_closed" },
        }),
      });
    });
  });

  it("recovers record_run_result commands from existing Run results", () => {
    withTempStore((store) => {
      const taskId = createRunnableTask(store);
      const activityRef = createActivityRef();
      markTaskRunStarted(store.db, {
        task_id: taskId,
        activity_ref: activityRef,
      });
      const recorded = recordRunResult(store.db, {
        activity_ref: activityRef,
        task_id: taskId,
        run_lineage: { attempt: 1, kind: "initial" },
        result: {
          result_kind: "failed",
          summary: "Checks failed.",
          error_code: "checks_failed",
          retryable: true,
          promotion: {
            status: "not_attempted",
            summary: "Promotion did not run.",
          },
        },
      });
      const commandId = insertInProgressCommand(store, {
        command_name: "record_run_result",
        target_ref: activityRef,
      });

      expect(recover(store)).toMatchObject({
        completed_count: 1,
        interrupted_count: 0,
      });
      expect(readRecoveredCommand(store, commandId)).toMatchObject({
        status: "completed",
        disposition_json: JSON.stringify({
          kind: "recorded",
          run_result_id: recorded.run_result.id,
          task_id: taskId,
          result_kind: "failed",
        }),
      });
    });
  });

  it("recovers task.retry after the Retry Run was durably materialized", () => {
    withTempStore((store) => {
      const taskId = createRunnableTask(store);
      const failedActivityRef = createActivityRef();
      markTaskRunStarted(store.db, {
        task_id: taskId,
        activity_ref: failedActivityRef,
      });
      const failed = recordRunResult(store.db, {
        activity_ref: failedActivityRef,
        task_id: taskId,
        run_lineage: { attempt: 1, kind: "initial" },
        result: {
          result_kind: "failed",
          summary: "Checks failed.",
          error_code: "checks_failed",
          retryable: false,
          promotion: { status: "not_attempted", summary: "No checkpoint was created." },
        },
      });
      const retryActivityRef = createActivityRef();
      expect(
        materializeTaskRetryRun(store.db, {
          task_id: taskId,
          expected_latest_run_result_id: failed.run_result.id as RunResultId,
          activity_ref: retryActivityRef,
        }).disposition,
      ).toMatchObject({ kind: "accepted" });
      const commandId = insertInProgressCommand(store, {
        command_name: "task.retry",
        target_ref: failed.run_result.id,
      });

      expect(recover(store)).toMatchObject({ completed_count: 1, interrupted_count: 0 });
      expect(readRecoveredCommand(store, commandId)).toMatchObject({
        status: "completed",
        disposition_json: JSON.stringify({
          kind: "accepted",
          task_id: taskId,
          activity_ref: retryActivityRef,
          retried_run_result_id: failed.run_result.id,
        }),
      });
    });
  });

  it("recovers scheduler.run_now only when a scheduled Run is provable", () => {
    withTempStore((store) => {
      const taskId = createRunnableTask(store);
      const activityRef = createActivityRef();
      markTaskRunStarted(store.db, {
        task_id: taskId,
        activity_ref: activityRef,
      });
      const commandId = insertInProgressCommand(store, {
        command_name: "scheduler.run_now",
        target_ref: "worklist",
      });

      expect(readRecoverableScheduledRun(store.db)).toMatchObject({
        activity_ref: activityRef,
        queued_task_ids: [taskId],
      });
      expect(recover(store)).toMatchObject({
        completed_count: 1,
        interrupted_count: 0,
      });
      expect(readRecoveredCommand(store, commandId)).toMatchObject({
        status: "completed",
        disposition_json: JSON.stringify({
          kind: "scheduled",
          task_id: taskId,
          activity_ref: activityRef,
          queued_task_ids: [taskId],
        }),
      });
    });
  });

  it("keeps unprovable scheduler.run_now commands interrupted", () => {
    withTempStore((store) => {
      const commandId = insertInProgressCommand(store, {
        command_name: "scheduler.run_now",
        target_ref: "worklist",
      });

      expect(recover(store)).toMatchObject({
        completed_count: 0,
        interrupted_count: 1,
      });
      expect(readRecoveredCommand(store, commandId)).toMatchObject({
        status: "failed",
        disposition_json: JSON.stringify({
          kind: "interrupted",
          retry_with_new_command_id: true,
        }),
      });
    });
  });
});
