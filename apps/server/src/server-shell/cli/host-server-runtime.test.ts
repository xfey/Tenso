import { describe, expect, it } from "vitest";

import { createProjectId } from "@tutti/shared/ids";
import {
  createAgentContextRuntime,
  packageUpdateReadinessFromExecutionStatus,
} from "./host-server-runtime.js";
import { AgentContextTokenRegistry } from "../http/routes/agent-context-auth.js";
import { resolveCodexAppServerContextRuntimeHint } from "../../providers/openai/app-server/skills.js";

it("keeps Task context available past 30 minutes without extending unrelated context tokens", () => {
  let clock = Date.parse("2026-10-15T00:00:00Z");
  const registry = new AgentContextTokenRegistry({ now: () => new Date(clock) });
  const projectId = createProjectId();
  const runtime = createAgentContextRuntime({
    baseUrl: "http://127.0.0.1:4371",
    projectId,
    registry,
  });
  const task = resolveCodexAppServerContextRuntimeHint({
    selectionName: "workspace_write_run",
    ttlMs: 3_720_000,
    agentContext: runtime,
  })!;
  const procedure = runtime.issueToken({
    selectionName: "context_sync",
    scopes: ["project-docs:read"],
  });
  const readTask = {
    token: task.sensitiveValues[0]!,
    projectId,
    requiredScope: "task:read" as const,
  };
  clock += 61 * 60 * 1000;
  expect(registry.validate(readTask).project_id).toBe(projectId);
  expect(() => registry.validate({ ...readTask, projectId: createProjectId() })).toThrow(
    "Agent context token is not valid here",
  );
  expect(() =>
    registry.validate({ token: procedure.token, projectId, requiredScope: "project-docs:read" }),
  ).toThrow("Agent context token is expired");
  clock += 60 * 1000;
  expect(() => registry.validate(readTask)).toThrow("Agent context token is expired");
});

describe("Host package update readiness", () => {
  it("allows terminal idle / failed state and blocks Run, clarification, approval, and background work", () => {
    expect(packageUpdateReadinessFromExecutionStatus({ status: "idle" })).toBe("ready");
    expect(packageUpdateReadinessFromExecutionStatus({ status: "failed" })).toBe("ready");
    expect(packageUpdateReadinessFromExecutionStatus({ status: "running" })).toBe("busy");
    expect(
      packageUpdateReadinessFromExecutionStatus({
        status: "pending",
        blocked_by: {
          kind: "clarification",
          thread_id: "thread_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          round_id: "round_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        },
      }),
    ).toBe("busy");
    expect(
      packageUpdateReadinessFromExecutionStatus({
        status: "pending",
        blocked_by: {
          kind: "approval",
          approval_id: "approval_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        },
      }),
    ).toBe("busy");
    expect(
      packageUpdateReadinessFromExecutionStatus({
        status: "running",
        active_activities: [
          {
            activity_ref: "activity_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            activity_kind: "procedure",
            workflow_kind: "scratchpad_refresh",
            lane: "scratchpad_background",
            started_at: "2026-08-11T00:00:00.000Z",
          },
        ],
      }),
    ).toBe("busy");
  });
});
