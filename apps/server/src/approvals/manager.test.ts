import { describe, expect, it, vi } from "vitest";

import { createActivityRef, createTaskId, type ApprovalRequestId } from "@tutti/shared/ids";

import { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";

import { ApprovalRequestManager } from "./manager.js";
import { buildApprovalProjection } from "./projections.js";

function commandApprovalRequest() {
  return {
    id: "approval-request-1",
    method: "item/commandExecution/requestApproval",
    params: {
      command: ["npm", "run", "deploy", "--token", "sk-test-secret", "/tmp/workspace/app"],
      cwd: "/tmp/workspace",
      reason: "Needs to execute inside /tmp/workspace with /tmp/tutti-home config.",
      commandActions: [
        {
          type: "script",
          command: "npm run deploy",
          path: "/tmp/workspace/package.json",
        },
      ],
      networkApprovalContext: {
        host: "registry.npmjs.org",
        protocol: "https",
      },
    },
  };
}

function permissionApprovalRequest() {
  return {
    id: "approval-request-2",
    method: "item/permissions/requestApproval",
    params: {
      cwd: "/tmp/workspace",
      permissions: {
        network: { enabled: true },
        fileSystem: {
          read: ["/tmp/workspace/src", "/tmp/codex-home/session"],
          write: ["/tmp/workspace/out"],
        },
      },
    },
  };
}

function projectionContext() {
  return {
    requestedAt: "2026-05-13T00:00:00.000Z",
    expiresAt: "2026-05-13T00:01:00.000Z",
    taskId: createTaskId(),
    activityRef: createActivityRef(),
    workspaceRoot: "/tmp/workspace",
    codexHome: "/tmp/codex-home",
    tuttiHome: "/tmp/tutti-home",
    builtInSkillsRoot: "/tmp/built-in-skills",
    sensitiveValues: ["sk-test-secret", "/tmp/private-skill"],
  };
}

function parseWorkspaceFrame(frame: string): {
  event_type: string;
  payload: unknown;
  invalidates?: unknown[];
} {
  const dataLine = frame.split("\n").find((line) => line.startsWith("data: "));
  if (dataLine === undefined) {
    throw new Error("Expected SSE data line");
  }

  return JSON.parse(dataLine.slice("data: ".length)) as {
    event_type: string;
    payload: unknown;
    invalidates?: unknown[];
  };
}

describe("approval projections", () => {
  it("sanitizes command approvals and builds private decision responses", () => {
    const build = buildApprovalProjection(commandApprovalRequest(), projectionContext());

    expect(build).not.toBeNull();
    expect(build?.request).toMatchObject({
      request_kind: "command_execution",
      title: "Approve command",
      command: {
        cwd_label: "workspace",
        network: {
          host: "registry.npmjs.org",
          protocol: "https",
        },
      },
    });
    expect(build?.request.command?.text).toContain("workspace/app");
    expect(build?.request.command?.text).not.toContain("sk-test-secret");
    expect(build?.request.command?.text).not.toContain("/tmp/workspace");
    expect(build?.request.reason).toContain("workspace");
    expect(build?.request.reason).toContain("tutti home");
    expect(build?.request.reason).not.toContain("/tmp/workspace");
    expect(build?.request.reason).not.toContain("/tmp/tutti-home");
    expect(build?.request.command?.actions?.[0]).toEqual({
      label: "script",
      detail: "workspace/package.json",
    });
    expect(build?.decisions.get("allow_once")).toMatchObject({
      response: {
        kind: "result",
        result: { decision: "accept" },
      },
    });
  });

  it("maps permission deny and cancel decisions to JSON-RPC errors", () => {
    const build = buildApprovalProjection(permissionApprovalRequest(), projectionContext());

    expect(build).not.toBeNull();
    expect(build?.request.permissions).toEqual({
      network: { enabled: true },
      filesystem: {
        read: ["workspace/src", "codex home/session"],
        write: ["workspace/out"],
      },
    });
    expect(build?.decisions.get("allow_session")).toMatchObject({
      response: {
        kind: "result",
        result: {
          permissions: permissionApprovalRequest().params.permissions,
          scope: "session",
        },
      },
    });
    expect(build?.decisions.get("deny")).toMatchObject({
      response: {
        kind: "error",
        error: { code: "approval_declined" },
      },
    });
  });
});

describe("ApprovalRequestManager", () => {
  it("publishes pending and resolved projections when a decision is accepted", async () => {
    vi.useFakeTimers();
    try {
      const frames: string[] = [];
      const pendingRequests: Array<{ title: string; summary: string }> = [];
      const events = new WorkspaceEventBus({
        now: () => new Date("2026-05-13T00:00:00.000Z"),
      });
      events.subscribe((frame) => frames.push(frame));
      const manager = new ApprovalRequestManager({
        events,
        now: () => new Date("2026-05-13T00:00:00.000Z"),
        resolvedTtlMs: 50,
        onPending: (request) =>
          pendingRequests.push({ title: request.title, summary: request.summary }),
      });

      const awaited = manager.awaitApproval({
        request: commandApprovalRequest(),
        context: projectionContext(),
        timeoutMs: 1_000,
      });
      const pending = manager.getActiveApproval();
      expect(pending.state).toBe("pending");
      expect(pendingRequests).toHaveLength(1);
      expect(pendingRequests[0]?.title).toBe("Approve command");
      expect(pendingRequests[0]?.summary).toContain("Codex wants to run");
      expect(JSON.stringify(pendingRequests)).not.toContain("sk-test-secret");
      expect(JSON.stringify(pendingRequests)).not.toContain("/tmp/workspace");
      if (pending.state !== "pending") {
        throw new Error("Expected pending approval");
      }
      expect(frames).toHaveLength(1);
      expect(parseWorkspaceFrame(frames[0] ?? "")).toMatchObject({
        event_type: "approval.changed",
        invalidates: [{ kind: "approval" }, { kind: "execution_status" }, { kind: "bootstrap" }],
      });

      const decision = manager.decide({
        approvalId: pending.request.approval_id as ApprovalRequestId,
        payload: { decision_id: "allow_once" },
        actor: {
          account_ref: "relay_account_test",
          display_name: "Ada",
        },
      });

      expect(decision.disposition).toEqual({ kind: "accepted" });
      await expect(awaited).resolves.toEqual({
        kind: "result",
        result: { decision: "accept" },
      });
      expect(manager.getActiveApproval()).toMatchObject({
        state: "resolved",
        resolution: {
          decision_id: "allow_once",
          outcome: "accepted",
          decided_by: {
            account_ref: "relay_account_test",
            display_name: "Ada",
          },
        },
      });
      expect(frames).toHaveLength(2);

      await vi.advanceTimersByTimeAsync(50);
      expect(manager.getActiveApproval()).toEqual({ state: "none" });
      expect(frames).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns decision_unavailable without resolving the pending request", async () => {
    vi.useFakeTimers();
    try {
      const manager = new ApprovalRequestManager({
        now: () => new Date("2026-05-13T00:00:00.000Z"),
      });
      const awaited = manager.awaitApproval({
        request: commandApprovalRequest(),
        context: projectionContext(),
        timeoutMs: 1_000,
      });
      const pending = manager.getActiveApproval();
      if (pending.state !== "pending") {
        throw new Error("Expected pending approval");
      }

      expect(
        manager.decide({
          approvalId: pending.request.approval_id as ApprovalRequestId,
          payload: { decision_id: "unknown" },
        }),
      ).toMatchObject({
        disposition: { kind: "decision_unavailable" },
        result: { approval: { state: "pending" } },
      });
      expect(manager.getActiveApproval()).toMatchObject({ state: "pending" });

      manager.clearPending();
      await expect(awaited).resolves.toMatchObject({
        kind: "error",
        error: { code: "approval_cancelled" },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("expires pending approvals and keeps a short-lived resolved projection", async () => {
    vi.useFakeTimers();
    try {
      const manager = new ApprovalRequestManager({
        now: () => new Date("2026-05-13T00:00:00.000Z"),
        resolvedTtlMs: 25,
      });
      const awaited = manager.awaitApproval({
        request: commandApprovalRequest(),
        context: projectionContext(),
        timeoutMs: 10,
      });

      await vi.advanceTimersByTimeAsync(10);

      await expect(awaited).resolves.toMatchObject({
        kind: "error",
        error: { code: "approval_timeout" },
      });
      expect(manager.getActiveApproval()).toMatchObject({
        state: "resolved",
        resolution: {
          decision_id: "timeout",
          outcome: "expired",
        },
      });

      await vi.advanceTimersByTimeAsync(25);
      expect(manager.getActiveApproval()).toEqual({ state: "none" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects unsupported methods without publishing an active approval", async () => {
    const manager = new ApprovalRequestManager({
      now: () => new Date("2026-05-13T00:00:00.000Z"),
    });

    await expect(
      manager.awaitApproval({
        request: {
          id: "unsupported-request",
          method: "item/tool/requestUserInput",
          params: {},
        },
        context: projectionContext(),
        timeoutMs: 100,
      }),
    ).resolves.toMatchObject({
      kind: "error",
      error: { code: "unsupported_approval_request" },
    });
    expect(manager.getActiveApproval()).toEqual({ state: "none" });
  });
});
