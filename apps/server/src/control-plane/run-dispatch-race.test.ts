import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createActivityRef, createProjectId, createWorkflowInvocationRef } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  applyTaskCompileProposal,
  readTaskProjection,
  readWorklistProjection,
} from "../collaboration-state/index.js";
import { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import { openHostProjectStore } from "../store/index.js";
import {
  claimControlPlaneIntent,
  markControlPlaneIntentRunning,
  readControlPlaneIntentByDedupeKey,
} from "./dispatch-intents.js";
import { Phase5ControlPlane } from "./index.js";
import { runControlPlaneSchedulerNow } from "./run-scheduler.js";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));

describe("Run durable dispatch handoff", () => {
  it("fails closed after restart when Task materialization committed before RunEngine accepted", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "tutti-run-dispatch-race-"));
    const store = openHostProjectStore({
      localStoreRoot: join(tempDir, "store"),
      projectId: createProjectId(),
      migrationsDirectory,
    });
    try {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "dispatch", name: "Dispatch" }],
          tasks: [
            {
              module_temp_key: "dispatch",
              title: "Verify Run handoff",
              summary: "Exercise the commit-to-engine crash window.",
              contract: {
                goal: "Verify Run handoff",
                scope: ["control-plane"],
              },
            },
          ],
        },
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task");
      }
      const scheduled = runControlPlaneSchedulerNow({
        store,
        payload: {},
        resolveRunPipeline: () => ({
          kind: "ready",
          runner: {
            runTask: () => Promise.reject(new Error("must not run")),
          },
        }),
        readMainlineStatus: () => ({ mainline_clean: true }),
        readSchedulerBlocker: () => null,
        startRunForTask: () => ({
          kind: "already_running",
          activity_ref: createActivityRef(),
        }),
        now: () => new Date("2026-08-21T00:00:00.000Z"),
      });
      expect(scheduled.disposition.kind).toBe("already_running");
      const runningTask = readTaskProjection(store.db, taskId);
      const activityRef = runningTask?.current_activity_ref;
      if (activityRef === undefined) {
        throw new Error("expected materialized Run activity");
      }
      const intent = readControlPlaneIntentByDedupeKey(store.db, `run_dispatch:${activityRef}`);
      if (intent === null) {
        throw new Error("expected durable Run dispatch intent");
      }
      expect(intent.state).toBe("pending");

      const claimed = claimControlPlaneIntent(store.db, {
        intentId: intent.intent_id,
        claimToken: "crashed-host",
        leaseExpiresAt: "2026-08-21T00:00:01.000Z",
        now: () => new Date("2026-08-21T00:00:00.500Z"),
      });
      expect(claimed).not.toBeNull();
      markControlPlaneIntentRunning(store.db, {
        intentId: intent.intent_id,
        claimToken: "crashed-host",
        leaseExpiresAt: "2026-08-21T00:00:01.000Z",
        now: () => new Date("2026-08-21T00:00:00.600Z"),
      });

      const controlPlane = new Phase5ControlPlane({
        store,
        events: new WorkspaceEventBus(),
        resolveWorkflowRunner: () => ({ kind: "not_configured" }),
        now: () => new Date("2026-08-21T00:01:00.000Z"),
      });
      expect(controlPlane.runStartupRecovery()).toMatchObject({
        kind: "recovered",
        recovered_run_count: 1,
      });
      controlPlane.beginShutdown();

      expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
        status: "failed",
      });
      expect(
        readControlPlaneIntentByDedupeKey(store.db, `run_dispatch:${activityRef}`),
      ).toMatchObject({
        state: "completed",
        last_error_code: "run_startup_reconciled",
      });
    } finally {
      store.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
