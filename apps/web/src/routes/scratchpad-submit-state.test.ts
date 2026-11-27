import { describe, expect, it } from "vitest";
import { createActivityRef, createWorkflowInvocationRef } from "@tutti/shared/ids";
import type { ExecutionActivitySummary } from "@tutti/api-client";

import { emptyScratchpad } from "./shared.js";
import { scratchpadSubmitState } from "./scratchpad-submit-state.js";

const activityRef = createActivityRef();
const workflowRef = createWorkflowInvocationRef();
const now = "2026-09-14T03:31:06.000Z";
const base: Parameters<typeof scratchpadSubmitState>[0] = {
  tracker: { kind: "activity", activityRef, workflowRef },
  scratchpad: { ...emptyScratchpad(), state: "ready", topic: "Next cycle" },
  execution: { status: "idle", summary: "Idle", updated_at: now },
  clarification: { state: "none" },
  approval: { state: "none" },
};

describe("Scratchpad Submit presentation", () => {
  it.each(["empty", "submitted", "ready"] as const)(
    "does not unlock an accepted submission based on an unrelated %s projection",
    (state) => {
      expect(
        scratchpadSubmitState({ ...base, scratchpad: { ...base.scratchpad, state } }),
      ).toMatchObject({ submitPending: true, settled: false });
    },
  );

  it("keeps the request pending before its identity is known", () => {
    expect(scratchpadSubmitState({ ...base, tracker: { kind: "request" } }).submitPending).toBe(
      true,
    );
  });

  it.each(["completed", "needs_human"] as const)(
    "does not treat a %s activity conclusion as workflow completion",
    (kind) => {
      expect(
        scratchpadSubmitState({
          ...base,
          execution: {
            ...base.execution,
            last_conclusion: {
              kind,
              activity_ref: activityRef,
              workflow_ref: workflowRef,
              summary: "Stage ended",
              occurred_at: now,
            },
          },
        }),
      ).toMatchObject({ submitPending: true, settled: false });
    },
  );

  it("ignores an unrelated failure", () => {
    expect(
      scratchpadSubmitState({
        ...base,
        execution: {
          ...base.execution,
          last_conclusion: {
            kind: "failed",
            activity_ref: createActivityRef(),
            summary: "Unrelated",
            occurred_at: now,
          },
        },
      }),
    ).toMatchObject({ submitPending: true, settled: false, failure: undefined });
  });

  it("settles a failed successor in the same workflow", () => {
    const failure = {
      kind: "failed" as const,
      activity_ref: createActivityRef(),
      workflow_ref: workflowRef,
      summary: "Compile failed",
      occurred_at: now,
    };
    expect(
      scratchpadSubmitState({
        ...base,
        execution: { ...base.execution, last_conclusion: failure },
      }),
    ).toMatchObject({ settled: true, failure, submitPending: false });
  });

  it("settles from the matching receipt even after the next Scratchpad is ready", () => {
    expect(
      scratchpadSubmitState({
        ...base,
        scratchpad: {
          ...base.scratchpad,
          receipts: [
            {
              workflow_ref: workflowRef,
              activity_ref: createActivityRef(),
              topic: "Submitted cycle",
              background_summary: "",
              current_consensus: [],
              open_questions: [],
              task_changes: [],
              submitted_at: now,
            },
          ],
        },
      }),
    ).toMatchObject({ settled: true, submitPending: false });
  });

  it("ignores a historical receipt for a different workflow", () => {
    expect(
      scratchpadSubmitState({
        ...base,
        scratchpad: {
          ...base.scratchpad,
          receipts: [
            {
              workflow_ref: createWorkflowInvocationRef(),
              activity_ref: createActivityRef(),
              topic: "Old cycle",
              background_summary: "",
              current_consensus: [],
              open_questions: [],
              task_changes: [],
              submitted_at: now,
            },
          ],
        },
      }),
    ).toMatchObject({ settled: false, submitPending: true });
  });

  it.each(["scratchpad_refresh", "project_context_bootstrap", "task_compile"] as const)(
    "recovers %s pending from Host state without a local tracker",
    (workflowKind) => {
      expect(
        scratchpadSubmitState({
          ...base,
          tracker: null,
          execution: {
            ...base.execution,
            status: "running",
            active_activity: {
              activity_ref: activityRef,
              activity_kind: "procedure",
              workflow_kind: workflowKind,
            },
          },
        }),
      ).toMatchObject({ submitPending: true, actionsDisabled: true });
    },
  );

  it("distinguishes automatic background refresh from a submission", () => {
    expect(
      scratchpadSubmitState({
        ...base,
        tracker: null,
        execution: {
          ...base.execution,
          status: "running",
          active_activity: {
            activity_ref: activityRef,
            activity_kind: "procedure",
            workflow_kind: "scratchpad_refresh",
            lane: "scratchpad_background",
          },
        },
      }),
    ).toMatchObject({ syncPending: true, submitPending: false, actionsDisabled: false });
  });

  it("follows a matching foreground reference-summary gate", () => {
    expect(
      scratchpadSubmitState({
        ...base,
        execution: {
          ...base.execution,
          status: "running",
          active_activity: {
            activity_ref: activityRef,
            activity_kind: "procedure",
            workflow_kind: "reference_summary_refresh",
          },
        },
      }),
    ).toMatchObject({ activeSubmit: true, submitPending: true });
  });

  it.each([
    { activity_ref: activityRef, activity_kind: "run" },
    { activity_ref: activityRef, activity_kind: "procedure", workflow_kind: "context_sync" },
  ] satisfies ExecutionActivitySummary[])(
    "disables unrelated foreground work without claiming a submission",
    (activity) => {
      expect(
        scratchpadSubmitState({
          ...base,
          tracker: null,
          execution: { ...base.execution, status: "running", active_activities: [activity] },
        }),
      ).toMatchObject({ actionsDisabled: true, submitPending: false });
    },
  );
});
