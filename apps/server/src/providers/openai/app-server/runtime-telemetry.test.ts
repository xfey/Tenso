import { afterEach, describe, expect, it, vi } from "vitest";
import { createActivityRef } from "@tutti/shared/ids";
import type { ExecutionRuntimeSnapshot } from "@tutti/shared/schemas/api";

import { createCodexAppServerRuntimeObserver } from "./runtime-telemetry.js";

describe("Codex app-server runtime telemetry", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("publishes semantic action changes quickly without emitting token-only updates", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-19T10:00:00.000Z"));

    const snapshots: ExecutionRuntimeSnapshot[] = [];
    const activityRef = createActivityRef();
    const observer = createCodexAppServerRuntimeObserver({
      activityRef,
      stageId: "provider_task_run",
      now: () => new Date(Date.now()),
      onSnapshot: (snapshot) => snapshots.push(snapshot),
    });

    observer.notification({
      method: "thread/tokenUsage/updated",
      params: {
        tokenUsage: {
          total: {
            inputTokens: 1_000,
            cachedInputTokens: 100,
            outputTokens: 200,
            reasoningOutputTokens: 50,
            totalTokens: 1_200,
          },
        },
      },
    });

    expect(snapshots).toEqual([]);

    observer.notification({
      method: "item/started",
      params: {
        item: {
          type: "reasoning",
          id: "item_reasoning",
          summary: [],
          content: [],
        },
        threadId: "thread_1",
        turnId: "turn_1",
        startedAtMs: Date.now(),
      },
    });
    expect(snapshots).toEqual([
      {
        activity_ref: activityRef,
        stage_id: "provider_task_run",
        updated_at: "2026-05-19T10:00:00.000Z",
        current_action: "analyzing_task",
        current_action_started_at: "2026-05-19T10:00:00.000Z",
        token_usage: {
          input_tokens: 1_000,
          cached_input_tokens: 100,
          output_tokens: 200,
          reasoning_output_tokens: 50,
          total_tokens: 1_200,
        },
      },
    ]);

    vi.advanceTimersByTime(100);
    observer.notification({
      method: "item/started",
      params: {
        item: {
          type: "fileChange",
          id: "item_file_change",
          changes: [],
          status: "inProgress",
        },
        threadId: "thread_1",
        turnId: "turn_1",
        startedAtMs: Date.now(),
      },
    });
    expect(snapshots).toHaveLength(1);

    vi.advanceTimersByTime(900);

    expect(snapshots).toHaveLength(2);
    expect(snapshots[1]).toMatchObject({
      activity_ref: activityRef,
      stage_id: "provider_task_run",
      updated_at: "2026-05-19T10:00:00.100Z",
      current_action: "editing_files",
      current_action_started_at: "2026-05-19T10:00:00.100Z",
      token_usage: {
        total_tokens: 1_200,
      },
    });
  });

  it("does not treat agent message text as finalizing progress", () => {
    const snapshots: ExecutionRuntimeSnapshot[] = [];
    const activityRef = createActivityRef();
    const observer = createCodexAppServerRuntimeObserver({
      activityRef,
      actionMinVisibleMs: 0,
      now: () => new Date("2026-05-19T10:00:00.000Z"),
      onSnapshot: (snapshot) => snapshots.push(snapshot),
    });

    observer.notification({
      method: "item/agentMessage/delta",
      params: { delta: "I will inspect the project before editing." },
    });
    observer.flush();

    expect(snapshots).toEqual([]);
  });

  it("keeps a brief real action visible instead of swallowing it on completion", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-19T10:00:00.000Z"));

    const snapshots: ExecutionRuntimeSnapshot[] = [];
    const observer = createCodexAppServerRuntimeObserver({
      activityRef: createActivityRef(),
      now: () => new Date(Date.now()),
      onSnapshot: (snapshot) => snapshots.push(snapshot),
    });

    observer.notification({ method: "turn/started", params: {} });
    vi.advanceTimersByTime(100);
    observer.notification({
      method: "item/started",
      params: {
        item: {
          type: "commandExecution",
          id: "item_search",
          command: "rg --files",
          commandActions: [{ type: "listFiles", command: "rg --files", path: null }],
        },
      },
    });
    vi.advanceTimersByTime(100);
    observer.notification({
      method: "item/completed",
      params: {
        item: {
          type: "commandExecution",
          id: "item_search",
          command: "rg --files",
          commandActions: [],
        },
      },
    });

    vi.advanceTimersByTime(800);
    expect(snapshots.map((snapshot) => snapshot.current_action)).toEqual([
      "analyzing_task",
      "searching_codebase",
    ]);

    vi.advanceTimersByTime(1_000);
    expect(snapshots.at(-1)?.current_action).toBe("analyzing_task");
    expect(snapshots.at(-1)?.current_action_detail).toBe("Interpreting search results");
  });

  it("maps plan and diff notifications to bounded progress actions", () => {
    const snapshots: ExecutionRuntimeSnapshot[] = [];
    const activityRef = createActivityRef();
    const observer = createCodexAppServerRuntimeObserver({
      activityRef,
      actionMinVisibleMs: 0,
      now: () => new Date("2026-05-19T10:00:00.000Z"),
      onSnapshot: (snapshot) => snapshots.push(snapshot),
    });

    observer.notification({ method: "turn/plan/updated", params: { plan: [] } });
    observer.notification({ method: "turn/diff/updated", params: { paths: ["src/app.ts"] } });

    expect(snapshots).toMatchObject([
      { current_action: "planning" },
      { current_action: "editing_files" },
    ]);
  });

  it("uses the real nested item lifecycle to distinguish search, read, and checks", () => {
    const snapshots: ExecutionRuntimeSnapshot[] = [];
    const activityRef = createActivityRef();
    const observer = createCodexAppServerRuntimeObserver({
      activityRef,
      actionMinVisibleMs: 0,
      now: () => new Date("2026-05-19T10:00:00.000Z"),
      onSnapshot: (snapshot) => snapshots.push(snapshot),
    });

    observer.notification({
      method: "item/started",
      params: {
        item: {
          type: "commandExecution",
          id: "item_search",
          command: "rg --files",
          commandActions: [{ type: "listFiles", command: "rg --files", path: null }],
        },
      },
    });
    observer.notification({
      method: "item/started",
      params: {
        item: {
          type: "commandExecution",
          id: "item_read",
          command: "sed -n 1,80p README.md",
          commandActions: [
            {
              type: "read",
              command: "sed -n 1,80p README.md",
              name: "README.md",
              path: "README.md",
            },
          ],
        },
      },
    });
    observer.notification({
      method: "item/started",
      params: {
        item: {
          type: "commandExecution",
          id: "item_checks",
          command: "npm run test:unit",
          commandActions: [{ type: "unknown", command: "npm run test:unit" }],
        },
      },
    });

    expect(snapshots.map((snapshot) => snapshot.current_action)).toEqual([
      "searching_codebase",
      "reading_files",
      "running_checks",
    ]);
    expect(snapshots.map((snapshot) => snapshot.current_action_detail)).toEqual([
      undefined,
      "Reading README.md",
      "Running project tests",
    ]);

    observer.notification({
      method: "item/completed",
      params: {
        item: {
          type: "commandExecution",
          id: "item_checks",
          command: "npm run test:unit",
          commandActions: [],
        },
      },
    });

    expect(snapshots.at(-1)?.current_action).toBe("reading_files");
    expect(snapshots.at(-1)?.current_action_detail).toBe("Reading README.md");
  });

  it("publishes safe project-relative detail when the same action changes subject", () => {
    const snapshots: ExecutionRuntimeSnapshot[] = [];
    const observer = createCodexAppServerRuntimeObserver({
      activityRef: createActivityRef(),
      workspaceRoot: "/workspace/project",
      actionMinVisibleMs: 0,
      onSnapshot: (snapshot) => snapshots.push(snapshot),
    });

    for (const [id, path] of [
      ["read_one", "/workspace/project/src/one.ts"],
      ["read_two", "src/two.ts"],
      ["read_secret", "/workspace/project/.env"],
    ] as const) {
      observer.notification({
        method: "item/started",
        params: {
          item: {
            type: "commandExecution",
            id,
            command: `sed -n 1,80p ${path}`,
            commandActions: [{ type: "read", command: "sed", path }],
          },
        },
      });
    }

    expect(snapshots).toMatchObject([
      { current_action: "reading_files", current_action_detail: "Reading src/one.ts" },
      { current_action: "reading_files", current_action_detail: "Reading src/two.ts" },
      { current_action: "reading_files" },
    ]);
    expect(snapshots[2]).not.toHaveProperty("current_action_detail");
    expect(JSON.stringify(snapshots)).not.toContain("/workspace/project");
    expect(JSON.stringify(snapshots)).not.toContain(".env");
  });

  it("keeps completed file-change reasoning contextual without exposing a changed path", () => {
    const snapshots: ExecutionRuntimeSnapshot[] = [];
    const observer = createCodexAppServerRuntimeObserver({
      activityRef: createActivityRef(),
      workspaceRoot: "/workspace/project",
      actionMinVisibleMs: 0,
      now: () => new Date("2026-05-19T10:00:00.000Z"),
      onSnapshot: (snapshot) => snapshots.push(snapshot),
    });

    observer.notification({
      method: "item/started",
      params: {
        item: {
          type: "fileChange",
          id: "change",
          changes: [{ path: "/workspace/project/src/private-detail.ts" }],
        },
      },
    });
    observer.notification({
      method: "item/completed",
      params: { item: { type: "fileChange", id: "change", changes: [] } },
    });

    expect(snapshots.at(-1)).toMatchObject({
      current_action: "analyzing_task",
      current_action_detail: "Reviewing changes",
    });
    expect(snapshots.at(-1)?.current_action_detail).not.toContain("private-detail.ts");
  });

  it("uses accurate contextual verbs for completed reads, checks, and tools", () => {
    const completedDetail = (item: Record<string, unknown>) => {
      const snapshots: ExecutionRuntimeSnapshot[] = [];
      const observer = createCodexAppServerRuntimeObserver({
        activityRef: createActivityRef(),
        workspaceRoot: "/workspace/project",
        actionMinVisibleMs: 0,
        onSnapshot: (snapshot) => snapshots.push(snapshot),
      });
      observer.notification({ method: "item/started", params: { item } });
      observer.notification({ method: "item/completed", params: { item } });
      return snapshots.at(-1)?.current_action_detail;
    };

    expect(
      completedDetail({
        type: "commandExecution",
        id: "read",
        command: "sed -n 1,80p README.md",
        commandActions: [{ type: "read", command: "sed", path: "README.md" }],
      }),
    ).toBe("Understanding README.md");
    expect(
      completedDetail({
        type: "commandExecution",
        id: "test",
        command: "npm test",
        commandActions: [{ type: "unknown", command: "npm test" }],
      }),
    ).toBe("Interpreting test results");
    expect(completedDetail({ type: "mcpToolCall", id: "tool", tool: "repo_lookup" })).toBe(
      "Evaluating tool output",
    );
  });

  it("tracks semantic action age without resetting it for token-only activity", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-19T10:00:00.000Z"));

    const snapshots: ExecutionRuntimeSnapshot[] = [];
    const observer = createCodexAppServerRuntimeObserver({
      activityRef: createActivityRef(),
      actionMinVisibleMs: 0,
      now: () => new Date(Date.now()),
      onSnapshot: (snapshot) => snapshots.push(snapshot),
    });

    observer.notification({ method: "turn/started", params: {} });
    vi.advanceTimersByTime(5_000);
    observer.notification({
      method: "thread/tokenUsage/updated",
      params: { tokenUsage: { total: { totalTokens: 240 } } },
    });
    observer.notification({ method: "item/reasoning/summaryTextDelta", params: {} });

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({
      current_action: "analyzing_task",
      current_action_started_at: "2026-05-19T10:00:00.000Z",
    });

    vi.advanceTimersByTime(1_000);
    observer.notification({
      method: "item/started",
      params: { item: { type: "plan", id: "plan" } },
    });

    expect(snapshots.at(-1)).toMatchObject({
      current_action: "planning",
      current_action_started_at: "2026-05-19T10:00:06.000Z",
      token_usage: { total_tokens: 240 },
    });
  });

  it("keeps professional tool categories without forwarding raw payloads", () => {
    const snapshots: ExecutionRuntimeSnapshot[] = [];
    const observer = createCodexAppServerRuntimeObserver({
      activityRef: createActivityRef(),
      actionMinVisibleMs: 0,
      onSnapshot: (snapshot) => snapshots.push(snapshot),
    });

    observer.notification({
      method: "item/started",
      params: { item: { type: "webSearch", id: "web", query: "private raw query" } },
    });
    observer.notification({
      method: "item/started",
      params: { item: { type: "subAgentActivity", id: "agent", prompt: "private prompt" } },
    });
    observer.notification({
      method: "item/started",
      params: { item: { type: "mcpToolCall", id: "mcp", tool: "repo_lookup", args: {} } },
    });
    observer.notification({
      method: "turn/diff/updated",
      params: { name: "private raw label", paths: [] },
    });

    expect(snapshots.map((snapshot) => snapshot.current_action_detail)).toEqual([
      "Searching the web",
      "Coordinating a sub-agent",
      "Using repo_lookup",
      undefined,
    ]);
    expect(JSON.stringify(snapshots)).not.toContain("private raw query");
    expect(JSON.stringify(snapshots)).not.toContain("private prompt");
    expect(JSON.stringify(snapshots)).not.toContain("private raw label");
  });

  it("maps server-initiated requests to approval wait state", () => {
    const snapshots: ExecutionRuntimeSnapshot[] = [];
    const activityRef = createActivityRef();
    const observer = createCodexAppServerRuntimeObserver({
      activityRef,
      actionMinVisibleMs: 0,
      now: () => new Date("2026-05-19T10:00:00.000Z"),
      onSnapshot: (snapshot) => snapshots.push(snapshot),
    });

    observer.serverRequest({
      id: 1,
      method: "execCommandApproval",
      params: { command: "npm test" },
    });

    expect(snapshots).toEqual([
      {
        activity_ref: activityRef,
        updated_at: "2026-05-19T10:00:00.000Z",
        current_action: "waiting_for_approval",
        current_action_started_at: "2026-05-19T10:00:00.000Z",
      },
    ]);

    observer.notification({
      method: "serverRequest/resolved",
      params: { requestId: 1 },
    });

    expect(snapshots.at(-1)).toMatchObject({ current_action: "analyzing_task" });
  });

  it("does not label non-blocking server tool calls as approval waits", () => {
    const snapshots: ExecutionRuntimeSnapshot[] = [];
    const observer = createCodexAppServerRuntimeObserver({
      activityRef: createActivityRef(),
      actionMinVisibleMs: 0,
      onSnapshot: (snapshot) => snapshots.push(snapshot),
    });

    observer.serverRequest({
      id: "tool_1",
      method: "item/tool/call",
      params: { tool: "lookup" },
    });
    observer.notification({
      method: "serverRequest/resolved",
      params: { requestId: "tool_1" },
    });

    expect(snapshots).toEqual([]);

    observer.flush();

    expect(snapshots).toEqual([]);
  });
});

it("does not let display callbacks interrupt notifications or final cleanup", () => {
  let calls = 0;
  const observer = createCodexAppServerRuntimeObserver({
    activityRef: createActivityRef(),
    actionMinVisibleMs: 0,
    onSnapshot: () => {
      calls++;
      throw new Error("display disconnected");
    },
  });
  expect(() =>
    observer.notification({
      method: "item/started",
      params: { item: { id: "cmd-1", type: "commandExecution", command: "pwd" } },
    }),
  ).not.toThrow();
  expect(() => observer.flush()).not.toThrow();
  expect(calls).toBeGreaterThan(0);
});
