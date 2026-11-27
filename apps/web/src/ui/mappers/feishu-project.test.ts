import { describe, expect, it } from "vitest";
import { mapFeishuProjectStatus } from "./feishu-project.js";

describe("Feishu project view mapper", () => {
  it.each([
    ["context_sync", "Updating docs"],
    ["task_compile", "Preparing tasks"],
    ["project_context_bootstrap", "Preparing project"],
    ["scratchpad_refresh", "Refreshing"],
    ["reference_summary_refresh", "Reading files"],
    ["follow_up_check", "Reviewing input"],
  ] as const)("distinguishes %s without interpreting provider progress", (workflow_kind, label) => {
    const status = {
      status: "running" as const,
      summary: "Existing summary",
      updated_at: "2026-09-17T00:00:00.000Z",
      active_activity: {
        activity_ref: "act_test",
        activity_kind: "procedure" as const,
        workflow_kind,
      },
    };
    expect(mapFeishuProjectStatus(status)).toMatchObject({ label, tone: "sync" });
    expect(mapFeishuProjectStatus({ ...status, status: "pending" })).toMatchObject({
      label: "Needs input",
    });
    expect(
      mapFeishuProjectStatus({
        ...status,
        active_activity: { activity_ref: "act_run", activity_kind: "run" },
      }),
    ).toMatchObject({ label: "Running task" });
  });
  it.each([
    ["idle", "Idle", "neutral"],
    ["running", "Running", "sync"],
    ["pending", "Needs input", "warning"],
    ["failed", "Needs attention", "error"],
  ] as const)("projects %s from Host without duplicating control cards", (status, label, tone) => {
    expect(
      mapFeishuProjectStatus({
        status,
        summary: "The current runtime summary.",
        updated_at: "2026-09-11T12:00:00.000Z",
      }),
    ).toEqual({ state: status, label, tone, summary: "The current runtime summary." });
  });
});
