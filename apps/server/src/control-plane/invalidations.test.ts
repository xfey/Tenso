import { createTaskId } from "@tutti/shared/ids";
import type { TaskDetailResultProjection } from "@tutti/shared/schemas/api";
import { describe, expect, it } from "vitest";

import { taskRunResultInvalidates } from "./invalidations.js";

function completedResult(
  overrides: Partial<TaskDetailResultProjection> = {},
): TaskDetailResultProjection {
  return {
    result_kind: "finished",
    outcome: "completed",
    summary: "Run completed.",
    checks: "passed",
    docs: "updated",
    updated_at: "2026-05-18T04:00:00.000Z",
    ...overrides,
  };
}

describe("control-plane invalidations", () => {
  it("keeps base task invalidations for non-promoted run results", () => {
    const taskId = createTaskId();

    expect(
      taskRunResultInvalidates(
        taskId,
        completedResult({
          changed_paths: ["docs/reference/report/summary.md", "tutti.artifact.json"],
          promotion: {
            status: "not_attempted",
            summary: "Run did not reach promotion.",
          },
        }),
      ),
    ).toEqual([
      { kind: "worklist" },
      { kind: "task", task_id: taskId },
      { kind: "task_detail", task_id: taskId },
      { kind: "task_run_results", task_id: taskId },
      { kind: "project_timeline" },
      { kind: "execution_status" },
      { kind: "read_state" },
      { kind: "bootstrap" },
    ]);
  });

  it("refreshes artifacts after a promoted repo change", () => {
    const taskId = createTaskId();

    expect(
      taskRunResultInvalidates(
        taskId,
        completedResult({
          changed_paths: ["src/app.ts"],
          promotion: {
            status: "promoted",
            summary: "Promoted.",
            commit_oid: "abcdef1234567890",
          },
        }),
      ),
    ).toEqual(expect.arrayContaining([{ kind: "artifacts" }]));
  });

  it("refreshes References when a promoted run changes docs/reference", () => {
    const taskId = createTaskId();

    expect(
      taskRunResultInvalidates(
        taskId,
        completedResult({
          changed_paths: ["docs/reference/reports/summary.md"],
          promotion: {
            status: "promoted",
            summary: "Promoted.",
            commit_oid: "abcdef1234567890",
          },
        }),
      ),
    ).toEqual(
      expect.arrayContaining([{ kind: "viewer", path: "docs/reference" }, { kind: "artifacts" }]),
    );
  });
});
