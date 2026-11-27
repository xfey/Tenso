import { createWorkflowInvocationRef } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import type { ProcedureTerminalConclusion } from "./index.js";
import { ProcedureEngine } from "./index.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((innerResolve) => {
    resolve = innerResolve;
  });

  return { promise, resolve };
}

function completed(summary = "Procedure completed."): ProcedureTerminalConclusion {
  return { kind: "completed", summary };
}

describe("ProcedureEngine", () => {
  it("rejects a second Procedure in the same lane", async () => {
    const engine = new ProcedureEngine({
      now: () => new Date("2026-05-18T04:00:00.000Z"),
    });
    const first = deferred<ProcedureTerminalConclusion>();
    const accepted = engine.startProcedure({
      workflow_ref: createWorkflowInvocationRef(),
      workflow_kind: "task_compile",
      title: "Compile Worklist",
      summary: "Compiling Worklist.",
      execute: () => first.promise,
    });

    expect(accepted.kind).toBe("accepted");
    if (accepted.kind !== "accepted") {
      throw new Error("expected accepted procedure");
    }
    const second = engine.startProcedure({
      workflow_ref: createWorkflowInvocationRef(),
      workflow_kind: "context_sync",
      title: "Sync Context",
      summary: "Synchronizing context.",
      execute: () => Promise.resolve(completed()),
    });

    expect(second).toEqual({
      kind: "already_running",
      activity_ref: accepted.activity.activity_ref,
    });
    first.resolve(completed());
    await engine.waitForIdle();
  });

  it("runs foreground and scratchpad_background Procedures at the same time", async () => {
    const engine = new ProcedureEngine({
      now: () => new Date("2026-05-18T04:00:00.000Z"),
    });
    const foreground = deferred<ProcedureTerminalConclusion>();
    const background = deferred<ProcedureTerminalConclusion>();

    const foregroundStart = engine.startProcedure({
      workflow_ref: createWorkflowInvocationRef(),
      workflow_kind: "task_compile",
      lane: "foreground",
      title: "Compile Worklist",
      summary: "Compiling Worklist.",
      execute: () => foreground.promise,
    });
    const backgroundStart = engine.startProcedure({
      workflow_ref: createWorkflowInvocationRef(),
      workflow_kind: "scratchpad_refresh",
      lane: "scratchpad_background",
      title: "Refresh Scratchpad",
      summary: "Refreshing Scratchpad.",
      execute: () => background.promise,
    });

    expect(foregroundStart.kind).toBe("accepted");
    expect(backgroundStart.kind).toBe("accepted");
    expect(engine.getActiveProcedures()).toMatchObject([
      { workflow_kind: "task_compile", lane: "foreground" },
      { workflow_kind: "scratchpad_refresh", lane: "scratchpad_background" },
    ]);
    expect(engine.getExecutionStatus()).toMatchObject({
      status: "running",
      active_activity: {
        activity_kind: "procedure",
        workflow_kind: "task_compile",
        lane: "foreground",
      },
      active_activities: [
        { workflow_kind: "task_compile", lane: "foreground" },
        { workflow_kind: "scratchpad_refresh", lane: "scratchpad_background" },
      ],
    });

    foreground.resolve(completed());
    background.resolve(completed());
    await engine.waitForIdle();
  });

  it("clears only the lane that reaches a terminal state", async () => {
    const engine = new ProcedureEngine({
      now: () => new Date("2026-05-18T04:00:00.000Z"),
    });
    const foreground = deferred<ProcedureTerminalConclusion>();
    const background = deferred<ProcedureTerminalConclusion>();
    let resolveBackgroundTerminal!: () => void;
    const backgroundTerminal = new Promise<void>((resolve) => {
      resolveBackgroundTerminal = resolve;
    });

    engine.startProcedure({
      workflow_ref: createWorkflowInvocationRef(),
      workflow_kind: "task_compile",
      lane: "foreground",
      title: "Compile Worklist",
      summary: "Compiling Worklist.",
      execute: () => foreground.promise,
    });
    engine.startProcedure({
      workflow_ref: createWorkflowInvocationRef(),
      workflow_kind: "scratchpad_refresh",
      lane: "scratchpad_background",
      title: "Refresh Scratchpad",
      summary: "Refreshing Scratchpad.",
      onTransition: (state) => {
        if (state.activity.status === "finished") {
          resolveBackgroundTerminal();
        }
      },
      execute: () => background.promise,
    });

    background.resolve(completed("Scratchpad refreshed."));
    await backgroundTerminal;

    expect(engine.getActiveProcedures()).toMatchObject([
      { workflow_kind: "task_compile", lane: "foreground" },
    ]);
    expect(engine.getExecutionStatus()).toMatchObject({
      status: "running",
      active_activity: {
        workflow_kind: "task_compile",
        lane: "foreground",
      },
    });

    foreground.resolve(completed());
    await engine.waitForIdle();
  });

  it("waits for every active lane before becoming idle", async () => {
    const engine = new ProcedureEngine({
      now: () => new Date("2026-05-18T04:00:00.000Z"),
    });
    const foreground = deferred<ProcedureTerminalConclusion>();
    const background = deferred<ProcedureTerminalConclusion>();
    let resolveForegroundTerminal!: () => void;
    const foregroundTerminal = new Promise<void>((resolve) => {
      resolveForegroundTerminal = resolve;
    });

    engine.startProcedure({
      workflow_ref: createWorkflowInvocationRef(),
      workflow_kind: "task_compile",
      lane: "foreground",
      title: "Compile Worklist",
      summary: "Compiling Worklist.",
      onTransition: (state) => {
        if (state.activity.status === "finished") {
          resolveForegroundTerminal();
        }
      },
      execute: () => foreground.promise,
    });
    engine.startProcedure({
      workflow_ref: createWorkflowInvocationRef(),
      workflow_kind: "scratchpad_refresh",
      lane: "scratchpad_background",
      title: "Refresh Scratchpad",
      summary: "Refreshing Scratchpad.",
      execute: () => background.promise,
    });

    let idleResolved = false;
    const idle = engine.waitForIdle().then(() => {
      idleResolved = true;
    });

    foreground.resolve(completed("Foreground done."));
    await foregroundTerminal;
    expect(idleResolved).toBe(false);

    background.resolve(completed("Background done."));
    await idle;
    expect(idleResolved).toBe(true);
    expect(engine.getExecutionStatus()).toMatchObject({
      status: "idle",
      last_conclusion: {
        kind: "completed",
        summary: "Background done.",
      },
    });
  });

  it("keeps arbitrary thrown messages out of the terminal Procedure projection", async () => {
    const engine = new ProcedureEngine();
    engine.startProcedure({
      workflow_ref: createWorkflowInvocationRef(),
      workflow_kind: "task_compile",
      title: "Compile Worklist",
      summary: "Compiling Worklist.",
      execute: () =>
        Promise.reject(
          Object.assign(
            new Error(
              "ENOTEMPTY /private/var/folders/example/T/tutti-codex sk-test-secret stderr=raw",
            ),
            { code: "process_lifecycle_failed" },
          ),
        ),
    });

    await engine.waitForIdle();
    const summary = engine.getExecutionStatus().last_conclusion?.summary ?? "";
    expect(summary).toContain("process_lifecycle_failed");
    expect(summary).not.toContain("/private/var");
    expect(summary).not.toContain("sk-test-secret");
    expect(summary).not.toContain("stderr");
  });
});

// Lifecycle observers may fail at any phase, including after a durable commit.
it.each(["started", "progress", "terminal"] as const)(
  "isolates a throwing %s observer from execution",
  async (phase) => {
    const observerErrors: unknown[] = [];
    const engine = new ProcedureEngine({
      onTransitionError: (error) => {
        observerErrors.push(error);
        throw new Error("logger unavailable");
      },
    });
    let executions = 0;
    const start = engine.startProcedure({
      workflow_ref: createWorkflowInvocationRef(),
      workflow_kind: "task_compile" as const,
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
  const engine = new ProcedureEngine();
  engine.startProcedure({
    workflow_ref: createWorkflowInvocationRef(),
    workflow_kind: "task_compile" as const,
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
