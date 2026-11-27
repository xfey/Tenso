import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  createActivityRef,
  createRunResultId,
  createTaskId,
  createWorkflowInvocationRef,
} from "@tutti/shared/ids";

import {
  applyStoreMigrations,
  loadStoreMigrations,
  openHostProjectDatabase,
} from "../store/index.js";
import {
  readProviderUsageBreakdownForAnchors,
  readProviderUsageModelSummariesForAnchors,
  readProviderUsageProjection,
  readProviderUsageSourceSummariesForAnchors,
  recordProviderUsageEvent,
} from "./index.js";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));

function withTempDatabase<T>(fn: (dbPath: string) => T): T {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-provider-usage-"));
  try {
    return fn(join(tempDir, "tutti.sqlite"));
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("provider usage ledger", () => {
  it("records provider token usage events and exposes an overview projection", () => {
    withTempDatabase((dbPath) => {
      const db = openHostProjectDatabase({ databasePath: dbPath });
      try {
        applyStoreMigrations(db, loadStoreMigrations(migrationsDirectory));

        const emptyBreakdown = {
          input_tokens: 0,
          cached_input_tokens: 0,
          output_tokens: 0,
          reasoning_output_tokens: 0,
          total_tokens: 0,
          event_count: 0,
        };

        expect(readProviderUsageProjection(db)).toEqual({
          total_tokens: 0,
          totals: emptyBreakdown,
          by_source: [],
          by_model: [],
          recent_windows: {
            today: emptyBreakdown,
            last_7_days: emptyBreakdown,
            last_30_days: emptyBreakdown,
          },
        });
        const activityRef = createActivityRef();
        const workflowRef = createWorkflowInvocationRef();
        const taskId = createTaskId();
        const runResultId = createRunResultId();
        recordProviderUsageEvent(db, {
          provider: "openai",
          source: "scratchpad_refresh",
          model: "gpt-5.5",
          usage: {
            input_tokens: 10,
            cached_input_tokens: 2,
            output_tokens: 5,
            reasoning_output_tokens: 1,
            total_tokens: 15,
          },
          workflow_ref: workflowRef,
          activity_ref: activityRef,
          now: () => new Date("2026-06-01T00:00:00.000Z"),
        });
        recordProviderUsageEvent(db, {
          provider: "openai",
          source: "workspace_write_run",
          usage: {
            input_tokens: 20,
            cached_input_tokens: 0,
            output_tokens: 7,
            reasoning_output_tokens: 3,
            total_tokens: 27,
          },
          activity_ref: activityRef,
          task_id: taskId,
          run_result_id: runResultId,
          run_lineage_kind: "initial",
          now: () => new Date("2026-06-01T00:01:00.000Z"),
        });

        expect(
          readProviderUsageProjection(db, { now: () => new Date("2026-06-01T00:02:00.000Z") }),
        ).toEqual({
          total_tokens: 42,
          totals: {
            input_tokens: 30,
            cached_input_tokens: 2,
            output_tokens: 12,
            reasoning_output_tokens: 4,
            total_tokens: 42,
            event_count: 2,
          },
          by_source: [
            {
              source: "workspace_write_run",
              label: "Implementation",
              category: "implementation",
              input_tokens: 20,
              cached_input_tokens: 0,
              output_tokens: 7,
              reasoning_output_tokens: 3,
              total_tokens: 27,
              event_count: 1,
            },
            {
              source: "scratchpad_refresh",
              label: "Scratchpad sync",
              category: "planning",
              input_tokens: 10,
              cached_input_tokens: 2,
              output_tokens: 5,
              reasoning_output_tokens: 1,
              total_tokens: 15,
              event_count: 1,
            },
          ],
          by_model: [
            {
              model: "unknown",
              input_tokens: 20,
              cached_input_tokens: 0,
              output_tokens: 7,
              reasoning_output_tokens: 3,
              total_tokens: 27,
              event_count: 1,
            },
            {
              model: "gpt-5.5",
              input_tokens: 10,
              cached_input_tokens: 2,
              output_tokens: 5,
              reasoning_output_tokens: 1,
              total_tokens: 15,
              event_count: 1,
            },
          ],
          recent_windows: {
            today: {
              input_tokens: 30,
              cached_input_tokens: 2,
              output_tokens: 12,
              reasoning_output_tokens: 4,
              total_tokens: 42,
              event_count: 2,
            },
            last_7_days: {
              input_tokens: 30,
              cached_input_tokens: 2,
              output_tokens: 12,
              reasoning_output_tokens: 4,
              total_tokens: 42,
              event_count: 2,
            },
            last_30_days: {
              input_tokens: 30,
              cached_input_tokens: 2,
              output_tokens: 12,
              reasoning_output_tokens: 4,
              total_tokens: 42,
              event_count: 2,
            },
          },
        });
        expect(
          readProviderUsageBreakdownForAnchors(db, {
            activity_ref: activityRef,
          }),
        ).toEqual({
          input_tokens: 30,
          cached_input_tokens: 2,
          output_tokens: 12,
          reasoning_output_tokens: 4,
          total_tokens: 42,
          event_count: 2,
        });
        expect(
          readProviderUsageBreakdownForAnchors(db, {
            run_result_id: runResultId,
          }),
        ).toEqual({
          input_tokens: 20,
          cached_input_tokens: 0,
          output_tokens: 7,
          reasoning_output_tokens: 3,
          total_tokens: 27,
          event_count: 1,
        });
        expect(
          readProviderUsageSourceSummariesForAnchors(db, {
            run_result_id: runResultId,
          }),
        ).toEqual([
          {
            source: "workspace_write_run",
            label: "Implementation",
            category: "implementation",
            input_tokens: 20,
            cached_input_tokens: 0,
            output_tokens: 7,
            reasoning_output_tokens: 3,
            total_tokens: 27,
            event_count: 1,
          },
        ]);
        expect(
          readProviderUsageModelSummariesForAnchors(db, {
            activity_ref: activityRef,
          }),
        ).toEqual([
          {
            model: "unknown",
            input_tokens: 20,
            cached_input_tokens: 0,
            output_tokens: 7,
            reasoning_output_tokens: 3,
            total_tokens: 27,
            event_count: 1,
          },
          {
            model: "gpt-5.5",
            input_tokens: 10,
            cached_input_tokens: 2,
            output_tokens: 5,
            reasoning_output_tokens: 1,
            total_tokens: 15,
            event_count: 1,
          },
        ]);
        expect(
          readProviderUsageBreakdownForAnchors(db, {
            workflow_ref: workflowRef,
            task_id: taskId,
          }),
        ).toEqual({
          input_tokens: 30,
          cached_input_tokens: 2,
          output_tokens: 12,
          reasoning_output_tokens: 4,
          total_tokens: 42,
          event_count: 2,
        });
      } finally {
        db.close();
      }
    });
  });
});
