import { createTaskId, createTaskModuleId, createWorkflowInvocationRef } from "@tutti/shared/ids";
import type { TaskProjection } from "@tutti/shared/schemas/api";
import { describe, expect, it } from "vitest";

import { RunEngine } from "./index.js";

function taskFixture(): TaskProjection {
  return {
    id: createTaskId(),
    module_id: createTaskModuleId(),
    title: "Implement Run engine",
    summary: "Create single active run lifecycle.",
    status: "running",
    order: 1,
    created_from_workflow_ref: createWorkflowInvocationRef(),
    created_at: "2026-05-25T00:00:00.000Z",
    updated_at: "2026-05-25T00:00:00.000Z",
  };
}

describe("RunEngine", () => {
  it("tracks a single active Run and terminal conclusion", async () => {
    const task = taskFixture();
    const engine = new RunEngine({
      now: () => new Date("2026-05-25T01:00:00.000Z"),
    });
    const transitions: string[] = [];

    const started = engine.startRun({
      task,
      run_lineage: { attempt: 1, kind: "initial" },
      title: "Run task",
      summary: "Running task.",
      execute: () =>
        Promise.resolve({
          kind: "completed",
          summary: "Run completed.",
        }),
      onTransition: (state) => transitions.push(state.activity.status),
    });

    expect(started.kind).toBe("accepted");
    expect(engine.getExecutionStatus()).toMatchObject({
      status: "running",
      active_task: {
        id: task.id,
      },
      active_activity: {
        activity_kind: "run",
      },
    });
    if (started.kind !== "accepted") {
      throw new Error("expected accepted run");
    }
    expect(
      engine.startRun({
        task,
        run_lineage: { attempt: 1, kind: "initial" },
        title: "Run task again",
        summary: "Running task again.",
        execute: () => Promise.resolve({ kind: "completed", summary: "not expected" }),
      }),
    ).toEqual({
      kind: "already_running",
      activity_ref: started.activity.activity_ref,
    });

    await engine.waitForIdle();

    expect(transitions).toEqual(["running", "finished"]);
    expect(engine.getExecutionStatus()).toMatchObject({
      status: "idle",
      last_conclusion: {
        kind: "completed",
        summary: "Run completed.",
        task_id: task.id,
      },
    });
  });

  it("records needs-human as a terminal Run conclusion", async () => {
    const task = taskFixture();
    const engine = new RunEngine({
      now: () => new Date("2026-05-25T02:00:00.000Z"),
    });
    const transitions: string[] = [];

    engine.startRun({
      task,
      run_lineage: { attempt: 1, kind: "initial" },
      title: "Run task",
      summary: "Running task.",
      execute: () =>
        Promise.resolve({
          kind: "needs_human",
          summary: "Need a product decision.",
        }),
      onTransition: (state) => transitions.push(state.activity.status),
    });

    await engine.waitForIdle();

    expect(transitions).toEqual(["running", "needs_human"]);
    expect(engine.getExecutionStatus()).toMatchObject({
      status: "idle",
      last_conclusion: {
        kind: "needs_human",
        summary: "Need a product decision.",
        task_id: task.id,
      },
    });
  });

  it("publishes progress updates while a Run remains active", async () => {
    const task = taskFixture();
    const engine = new RunEngine({
      now: () => new Date("2026-05-25T03:00:00.000Z"),
    });
    const transitions: Array<{ kind: string; summary: string; phase?: string }> = [];

    engine.startRun({
      task,
      run_lineage: { attempt: 1, kind: "initial" },
      title: "Run task",
      summary: "Running task.",
      execute: (context) => {
        context.reportProgress({
          phase: "checks",
          summary: "Running task - running project checks.",
        });
        return Promise.resolve({
          kind: "completed",
          summary: "Run completed.",
        });
      },
      onTransition: (state) =>
        transitions.push({
          kind: state.transition_kind,
          summary: state.execution_status.summary,
          ...(state.progress?.phase === undefined ? {} : { phase: state.progress.phase }),
        }),
    });

    await engine.waitForIdle();

    expect(transitions).toEqual([
      { kind: "started", summary: "Running task." },
      {
        kind: "progress",
        summary: "Running task - running project checks.",
        phase: "checks",
      },
      { kind: "terminal", summary: "Idle" },
    ]);
    expect(engine.getExecutionStatus()).toMatchObject({
      status: "idle",
      last_conclusion: {
        kind: "completed",
        summary: "Run completed.",
      },
    });
  });

  it("keeps arbitrary thrown messages out of the terminal Run projection", async () => {
    const engine = new RunEngine();
    engine.startRun({
      task: taskFixture(),
      run_lineage: { attempt: 1, kind: "initial" },
      title: "Run task",
      summary: "Running task.",
      execute: () =>
        Promise.reject(
          Object.assign(new Error("/Users/ada/project raw stderr sk-test-secret"), {
            code: "process_lifecycle_failed",
          }),
        ),
    });

    await engine.waitForIdle();
    const summary = engine.getExecutionStatus().last_conclusion?.summary ?? "";
    expect(summary).toContain("process_lifecycle_failed");
    expect(summary).not.toContain("/Users/ada");
    expect(summary).not.toContain("sk-test-secret");
    expect(summary).not.toContain("stderr");
  });
});

// Lifecycle observers may fail at any phase, including after a durable commit.
it.each(["started", "progress", "terminal"] as const)(
  "isolates a throwing %s observer from execution",
  async (phase) => {
    const observerErrors: unknown[] = [];
    const engine = new RunEngine({
      onTransitionError: (error) => {
        observerErrors.push(error);
        throw new Error("logger unavailable");
      },
    });
    let executions = 0;
    const start = engine.startRun({
      task: taskFixture(),
      run_lineage: { attempt: 1, kind: "initial" as const },
      title: "Observer fault",
      summary: "Starting",
      onTransition: (state) => {
        if (state.transition_kind === phase) throw new Error("notification unavailable");
      },
      execute: (context) => {
        executions++;
        context.reportProgress({ summary: "Working" });
        return Promise.resolve({ kind: "completed", summary: "Committed" });
      },
    });
    expect(start.kind).toBe("accepted");
    await engine.waitForIdle();
    expect(executions).toBe(1);
    expect(observerErrors).toHaveLength(1);
    expect(engine.getExecutionStatus()).toMatchObject({
      status: "idle",
      last_conclusion: { kind: "completed", summary: "Committed" },
    });
  },
);

it("keeps the primary execution failure when terminal notification also fails", async () => {
  const engine = new RunEngine();
  engine.startRun({
    task: taskFixture(),
    run_lineage: { attempt: 1, kind: "initial" as const },
    title: "Failure",
    summary: "Starting",
    onTransition: (state) => {
      if (state.transition_kind === "terminal") throw new Error("secondary notification");
    },
    execute: () =>
      Promise.reject(
        Object.assign(new Error("private provider detail"), { code: "provider_request_rejected" }),
      ),
  });
  await engine.waitForIdle();
  expect(engine.getExecutionStatus()).toMatchObject({
    status: "idle",
    last_conclusion: { kind: "failed" },
  });
  expect(engine.getExecutionStatus().last_conclusion?.summary).toContain(
    "provider_request_rejected",
  );
});
