import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createActivityRef,
  createProjectId,
  createRunResultId,
  createWorkflowInvocationRef,
  type RunResultId,
  type TaskId,
} from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import { openHostProjectStore, type HostProjectStore } from "../store/index.js";
import {
  applyTaskCompileProposal,
  markTaskRunStarted,
  materializeTaskRetryRun,
  readTaskDetailProjection,
  readTaskRunResultsPage,
  recordRunResult,
} from "./index.js";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));

function withTempStore<T>(run: (store: HostProjectStore) => T): T {
  const root = mkdtempSync(join(tmpdir(), "tutti-task-retry-"));
  const store = openHostProjectStore({
    localStoreRoot: join(root, "store"),
    projectId: createProjectId(),
    migrationsDirectory,
  });
  try {
    return run(store);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

function createFailedTask(
  store: HostProjectStore,
  errorCode = "checks_failed",
): { taskId: TaskId; activityRef: ReturnType<typeof createActivityRef>; runResultId: RunResultId } {
  const applied = applyTaskCompileProposal(store.db, {
    workflow_ref: createWorkflowInvocationRef(),
    proposal: {
      modules: [{ temp_key: "core", name: "Core" }],
      tasks: [
        {
          module_temp_key: "core",
          title: "Recover the candidate",
          summary: "Continue from a failed Run.",
          contract: { goal: "Recover the candidate", scope: ["src"] },
        },
      ],
    },
  });
  const taskId = applied.changed_task_ids[0];
  if (taskId === undefined) {
    throw new Error("expected task id");
  }
  const activityRef = createActivityRef();
  markTaskRunStarted(store.db, { task_id: taskId, activity_ref: activityRef });
  const recorded = recordRunResult(store.db, {
    activity_ref: activityRef,
    task_id: taskId,
    run_lineage: { kind: "initial", attempt: 1 },
    result: {
      result_kind: "failed",
      summary: "The candidate did not pass validation.",
      error_code: errorCode,
      failure: { code: "provider_output_invalid", phase: "finalizing" },
      retryable: false,
      promotion: { status: "not_attempted", summary: "No checkpoint was created." },
    },
  });
  return { taskId, activityRef, runResultId: recorded.run_result.id as RunResultId };
}

describe("task Retry materialization", () => {
  it("preserves failure facts and model summary without granting Retry to blocked results", () => {
    withTempStore((store) => {
      const failed = createFailedTask(store, "codex_app_server_turn_state_unknown");
      const detail = readTaskDetailProjection(store.db, failed.taskId);
      expect(detail?.detail.result.failure).toEqual({
        code: "provider_output_invalid",
        phase: "finalizing",
      });
      expect(detail?.detail.result.summary).toBe("The candidate did not pass validation.");
      expect(detail?.detail.result.retry_action).toBeUndefined();
      const page = readTaskRunResultsPage(store.db, failed.taskId, {});
      expect(page?.items[0]).toMatchObject({
        failure: { code: "provider_output_invalid", phase: "finalizing" },
        error_code: "codex_app_server_turn_state_unknown",
      });
      const retry = materializeTaskRetryRun(store.db, {
        task_id: failed.taskId,
        expected_latest_run_result_id: failed.runResultId,
        activity_ref: createActivityRef(),
      });
      expect(retry.disposition.kind).toBe("retry_requires_resolution");
    });
  });
  it("atomically marks the latest failed result retried and starts the same Task", () => {
    withTempStore((store) => {
      const failed = createFailedTask(store);
      const retryActivityRef = createActivityRef();
      const accepted = materializeTaskRetryRun(store.db, {
        task_id: failed.taskId,
        expected_latest_run_result_id: failed.runResultId,
        activity_ref: retryActivityRef,
        now: () => new Date("2026-08-20T01:00:00.000Z"),
      });

      expect(accepted.disposition).toEqual({
        kind: "accepted",
        task_id: failed.taskId,
        activity_ref: retryActivityRef,
        retried_run_result_id: failed.runResultId,
      });
      expect(readTaskDetailProjection(store.db, failed.taskId)).toMatchObject({
        task: { status: "running", current_activity_ref: retryActivityRef },
        detail: { result: { retry_action: "retried" } },
      });
      expect(readTaskRunResultsPage(store.db, failed.taskId)?.items[0]).toMatchObject({
        id: failed.runResultId,
        retry_action: "retried",
      });

      const duplicate = materializeTaskRetryRun(store.db, {
        task_id: failed.taskId,
        expected_latest_run_result_id: failed.runResultId,
        activity_ref: createActivityRef(),
      });
      expect(duplicate.disposition).toEqual({
        kind: "already_running",
        activity_ref: retryActivityRef,
      });
    });
  });

  it("rejects stale result compare-and-set without changing the Task", () => {
    withTempStore((store) => {
      const failed = createFailedTask(store);
      const stale = materializeTaskRetryRun(store.db, {
        task_id: failed.taskId,
        expected_latest_run_result_id: createRunResultId(),
        activity_ref: createActivityRef(),
      });

      expect(stale.disposition).toEqual({
        kind: "latest_run_result_changed",
        latest_run_result_id: failed.runResultId,
      });
      expect(readTaskDetailProjection(store.db, failed.taskId)?.task.status).toBe("failed");
    });
  });

  it("requires resolution for Host-owned output schema failures", () => {
    withTempStore((store) => {
      const failed = createFailedTask(store, "codex_app_server_output_schema_invalid");
      expect(
        materializeTaskRetryRun(store.db, {
          task_id: failed.taskId,
          expected_latest_run_result_id: failed.runResultId,
          activity_ref: createActivityRef(),
        }).disposition,
      ).toEqual({ kind: "retry_requires_resolution" });
      expect(readTaskDetailProjection(store.db, failed.taskId)?.task.status).toBe("failed");
    });
  });

  it("does not expose manual Retry when the previous turn state is unknown", () => {
    withTempStore((store) => {
      const failed = createFailedTask(store, "codex_app_server_turn_state_unknown");

      expect(readTaskDetailProjection(store.db, failed.taskId)).toMatchObject({
        task: { status: "failed" },
        detail: { result: { error_code: "codex_app_server_turn_state_unknown" } },
      });
      expect(readTaskDetailProjection(store.db, failed.taskId)?.detail.result.retry_action).toBe(
        undefined,
      );
      expect(
        materializeTaskRetryRun(store.db, {
          task_id: failed.taskId,
          expected_latest_run_result_id: failed.runResultId,
          activity_ref: createActivityRef(),
        }).disposition,
      ).toEqual({ kind: "retry_requires_resolution" });
    });
  });
});
