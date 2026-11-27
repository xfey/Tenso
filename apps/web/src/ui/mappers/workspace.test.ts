import { describe, expect, it } from "vitest";
import { WORKFLOW_KINDS } from "@tutti/shared/domain";
import { createActivityRef, createWorkflowInvocationRef } from "@tutti/shared/ids";

import {
  completeExecutionProgressPanel,
  executionProgressPanelMatchesCompletion,
  hasScratchpadUpdateSourceMessages,
  mapActiveApproval,
  mapExecutionStatusShortcuts,
  mapExecutionProgressPanel,
  mapScratchpadSubmitProgressPanel,
  formatSettingsDateTime,
  mapMessage,
  mapSettingsView,
  mapScratchpad,
  mapTimelineView,
  mapWorklistPage,
  mapWorklistTaskDetail,
  shouldUseMainChatMessageAsScratchpadSource,
} from "./workspace.js";
import { formatScratchpadUpdatedAt, formatTimelineDateTime } from "./format.js";
import type {
  ActiveApprovalProjection,
  ExecutionStatusProjection,
  GetTaskRunResultsResponse,
  HostSessionResponse,
  HostWorkspaceResponse,
  MessageProjection,
  ProjectPresenceResponse,
  ProjectTimelineResponse,
  ProviderConfigProjection,
  ScratchpadProjection,
  TaskDetailProjection,
  WorklistProjection,
} from "@tutti/api-client";

describe("workspace view mappers", () => {
  function mainChatMessage(overrides: Partial<MessageProjection> = {}): MessageProjection {
    return {
      id: "msg_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      scope: { kind: "main_chat" },
      author: { kind: "human", display_name: "Ada" },
      message_kind: "user_text",
      body: "Build a landing page",
      created_at: "2026-06-01T10:00:00.000Z",
      ...overrides,
    };
  }

  it("preserves historical assistant names and bodies while using the current fallback name", () => {
    const historical = mainChatMessage({
      author: { kind: "agent", ref: "tutti", display_name: "Tutti" },
      message_kind: "agent_text",
      body: "Ask @tutti for help.",
    });
    expect(mapMessage(historical)).toMatchObject({
      author: "Tutti",
      body: "Ask @tutti for help.",
      avatarKind: "tutti",
    });
    expect(mapMessage({ ...historical, author: { kind: "agent", ref: "tutti" } }).author).toBe(
      "Tenso",
    );
  });

  it("formats Scratchpad updated time as compact same-day labels", () => {
    const now = new Date("2026-06-01T10:00:00");

    expect(formatScratchpadUpdatedAt("2026-06-01T09:59:30", now)).toBe("now");
    expect(formatScratchpadUpdatedAt("2026-06-01T09:42:00", now)).toBe("18m");
    expect(formatScratchpadUpdatedAt("2026-06-01T07:00:00", now)).toBe("3h");
    expect(formatScratchpadUpdatedAt("not-a-date", now)).toBe("not-a-date");
  });

  it("maps ready scratchpad projection to sample scratchpad sections", () => {
    const scratchpad: ScratchpadProjection = {
      id: "current",
      state: "ready",
      topic: "Landing page MVP scope",
      background_summary: "Keep the first release scoped.",
      current_consensus: ["Homepage and waitlist define the MVP."],
      open_questions: ["Confirm deploy target."],
      task_changes: ["Build homepage layout."],
      updated_at: "2026-05-19T10:00:00.000Z",
      receipts: [],
    };

    expect(mapScratchpad(scratchpad)).toMatchObject({
      title: "Landing page MVP scope",
      footerNote: { text: "Build homepage layout.", tone: "neutral" },
      submitAvailable: true,
      sections: [
        { label: "CONFIRMED", rows: [{ kind: "confirmed" }] },
        { label: "FOR CONSIDERATION", rows: [{ kind: "question" }] },
      ],
    });
  });

  it("maps Scratchpad receipts from oldest to newest and keeps the current page last", () => {
    const newerWorkflowRef = createWorkflowInvocationRef();
    const newerActivityRef = createActivityRef();
    const olderWorkflowRef = createWorkflowInvocationRef();
    const olderActivityRef = createActivityRef();
    const scratchpad: ScratchpadProjection = {
      id: "current",
      state: "ready",
      topic: "Current discussion",
      background_summary: "The latest Scratchpad page.",
      current_consensus: [],
      open_questions: [],
      task_changes: [],
      updated_at: "2026-05-19T12:00:00.000Z",
      receipts: [
        {
          workflow_ref: newerWorkflowRef,
          activity_ref: newerActivityRef,
          topic: "Newer receipt",
          background_summary: "The second submitted page.",
          current_consensus: [],
          open_questions: [],
          task_changes: [],
          submitted_at: "2026-05-19T11:00:00.000Z",
        },
        {
          workflow_ref: olderWorkflowRef,
          activity_ref: olderActivityRef,
          topic: "Older receipt",
          background_summary: "The first submitted page.",
          current_consensus: [],
          open_questions: [],
          task_changes: [],
          submitted_at: "2026-05-19T10:00:00.000Z",
        },
      ],
    };

    const view = mapScratchpad(scratchpad);

    expect(view.pages?.map((page) => page.title)).toEqual([
      "Older receipt",
      "Newer receipt",
      "Current discussion",
    ]);
    expect(view.title).toBe("Current discussion");
    expect(view.summary).toBe("The latest Scratchpad page.");
  });

  it("maps submitted scratchpad receipts to read-only pages", () => {
    const workflowRef = createWorkflowInvocationRef();
    const activityRef = createActivityRef();
    const scratchpad: ScratchpadProjection = {
      id: "current",
      state: "submitted",
      topic: "Landing page MVP scope",
      background_summary: "Keep the first release scoped.",
      current_consensus: ["Homepage and waitlist define the MVP."],
      open_questions: [],
      task_changes: ["Build homepage layout."],
      updated_at: "2026-05-19T10:05:00.000Z",
      submitted_at: "2026-05-19T10:05:00.000Z",
      submitted_by_activity_ref: activityRef,
      submitted_by_workflow_ref: workflowRef,
      receipts: [
        {
          workflow_ref: workflowRef,
          activity_ref: activityRef,
          topic: "Landing page MVP scope",
          background_summary: "Keep the first release scoped.",
          current_consensus: ["Homepage and waitlist define the MVP."],
          open_questions: [],
          task_changes: ["Build homepage layout."],
          submitted_at: "2026-05-19T10:05:00.000Z",
          compiled_tasks: [
            {
              task_id: "task_01ARZ3NDEKTSV4RRFFQ69G5FAV",
              title: "Build homepage",
              summary: "Create the public page.",
              status: "todo",
              module_id: "task_module_01ARZ3NDEKTSV4RRFFQ69G5FAV",
              module_name: "Frontend",
            },
          ],
        },
      ],
    };

    expect(mapScratchpad(scratchpad)).toMatchObject({
      submitAvailable: false,
      pages: [
        {
          title: "Landing page MVP scope",
          submitAvailable: false,
          submitted: true,
          updatedLabelPrefix: "Submitted",
          compiledTasks: [
            {
              taskId: "task_01ARZ3NDEKTSV4RRFFQ69G5FAV",
              title: "Build homepage",
              moduleName: "Frontend",
              status: "todo",
            },
          ],
        },
      ],
    });
  });

  it("keeps Run available when a submitted Scratchpad has pending source messages", () => {
    const workflowRef = createWorkflowInvocationRef();
    const activityRef = createActivityRef();
    const scratchpad: ScratchpadProjection = {
      id: "current",
      state: "submitted",
      topic: "Landing page MVP scope",
      background_summary: "Keep the first release scoped.",
      current_consensus: ["Homepage and waitlist define the MVP."],
      open_questions: [],
      task_changes: [],
      updated_at: "2026-05-19T10:05:00.000Z",
      submitted_at: "2026-05-19T10:05:00.000Z",
      submitted_by_activity_ref: activityRef,
      submitted_by_workflow_ref: workflowRef,
      receipts: [
        {
          workflow_ref: workflowRef,
          activity_ref: activityRef,
          topic: "Landing page MVP scope",
          background_summary: "Keep the first release scoped.",
          current_consensus: ["Homepage and waitlist define the MVP."],
          open_questions: [],
          task_changes: [],
          submitted_at: "2026-05-19T10:05:00.000Z",
        },
      ],
    };

    expect(
      mapScratchpad(scratchpad, [mainChatMessage({ created_at: "2026-05-19T10:04:00.000Z" })]),
    ).toMatchObject({
      submitAvailable: false,
      pages: [{ submitAvailable: false, submitted: true }],
    });
    expect(
      mapScratchpad(scratchpad, [mainChatMessage({ created_at: "2026-05-19T10:06:00.000Z" })]),
    ).toMatchObject({
      submitAvailable: true,
      pages: [{ submitAvailable: true, submitted: true }],
    });
  });

  it("keeps submitted receipt pages when no Worklist task was created", () => {
    const workflowRef = createWorkflowInvocationRef();
    const activityRef = createActivityRef();
    const scratchpad: ScratchpadProjection = {
      id: "current",
      state: "submitted",
      topic: "Existing task follow-up",
      background_summary: "The discussion did not add a new task.",
      current_consensus: ["Keep the current Worklist."],
      open_questions: [],
      task_changes: [],
      submitted_at: "2026-05-19T10:05:00.000Z",
      submitted_by_activity_ref: activityRef,
      submitted_by_workflow_ref: workflowRef,
      receipts: [
        {
          workflow_ref: workflowRef,
          activity_ref: activityRef,
          topic: "Existing task follow-up",
          background_summary: "The discussion did not add a new task.",
          current_consensus: ["Keep the current Worklist."],
          open_questions: [],
          task_changes: [],
          submitted_at: "2026-05-19T10:05:00.000Z",
        },
      ],
    };

    const mapped = mapScratchpad(scratchpad);
    expect(mapped).toMatchObject({
      submitAvailable: false,
      pages: [
        {
          title: "Existing task follow-up",
          submitted: true,
          submitAvailable: false,
        },
      ],
    });
    expect(mapped.pages?.[0]?.compiledTasks).toBeUndefined();
  });

  it("detects whether Scratchpad has new update source messages", () => {
    const scratchpad: ScratchpadProjection = {
      id: "current",
      state: "ready",
      topic: "Landing page MVP scope",
      background_summary: "Keep the first release scoped.",
      current_consensus: ["Homepage and waitlist define the MVP."],
      open_questions: [],
      task_changes: [],
      updated_at: "2026-06-01T10:00:00.000Z",
      receipts: [],
    };

    expect(
      hasScratchpadUpdateSourceMessages(scratchpad, [
        mainChatMessage({ created_at: "2026-06-01T09:59:00.000Z" }),
      ]),
    ).toBe(false);
    expect(
      hasScratchpadUpdateSourceMessages(scratchpad, [
        mainChatMessage({
          author: { kind: "system", display_name: "Tenso" },
          message_kind: "system_notice",
          body: "Scratchpad refreshed.",
          created_at: "2026-06-01T10:01:00.000Z",
        }),
      ]),
    ).toBe(false);
    expect(
      hasScratchpadUpdateSourceMessages(scratchpad, [
        mainChatMessage({ created_at: "2026-06-01T10:01:00.000Z" }),
      ]),
    ).toBe(true);
    expect(
      hasScratchpadUpdateSourceMessages(
        {
          id: "current",
          state: "empty",
          topic: "",
          background_summary: "",
          current_consensus: [],
          open_questions: [],
          task_changes: [],
          receipts: [],
        },
        [mainChatMessage({ created_at: "2026-06-01T09:00:00.000Z" })],
      ),
    ).toBe(true);
  });

  it("honors explicit Scratchpad source message refs", () => {
    expect(
      shouldUseMainChatMessageAsScratchpadSource(
        mainChatMessage({
          author: { kind: "system", display_name: "Tenso" },
          message_kind: "system_notice",
          refs: { scratchpad_source: "include" },
        }),
      ),
    ).toBe(true);
    expect(
      shouldUseMainChatMessageAsScratchpadSource(
        mainChatMessage({
          refs: { scratchpad_source: "exclude" },
        }),
      ),
    ).toBe(false);
  });

  it("maps the full Worklist page without hiding completed task rows", () => {
    const worklist = {
      modules: [
        {
          module: { id: "task_module_frontend", name: "Frontend" },
          tasks: [
            {
              id: "task_todo",
              title: "Build homepage",
              summary: "Create the public page.",
              status: "todo",
            },
            { id: "task_done", title: "Confirm scope", summary: "", status: "done" },
          ],
        },
      ],
    } as WorklistProjection;

    expect(mapWorklistPage(worklist, "task_done")).toEqual({
      taskCount: 2,
      modules: [
        {
          label: "Frontend",
          rows: [
            {
              id: "task_todo",
              title: "Build homepage",
              status: "todo",
              selected: false,
            },
            { id: "task_done", title: "Confirm scope", status: "done", selected: true },
          ],
        },
      ],
    });
  });

  it("maps task detail and historical run results for the Worklist detail pane", () => {
    const detail = {
      task: {
        id: "task_done",
        title: "Confirm MVP scope",
        summary: "Capture the first release scope.",
        status: "done",
      },
      detail: {
        contract: {
          goal: "Freeze scope.",
          scope: ["Homepage", "Waitlist"],
        },
        result: {
          result_kind: "finished",
          outcome: "completed",
          summary: "Completed and promoted.",
          checks: "passed",
          docs: "checked_no_change",
          changed_paths: ["docs/product.md"],
          promotion: { status: "promoted", commit_oid: "abc1234" },
          updated_at: "2026-05-20T10:05:00.000Z",
        },
      },
    } as TaskDetailProjection;
    const runResults = {
      items: [
        {
          id: "run_result_1",
          activity_ref: "act_1",
          task_id: "task_done",
          run_lineage: { attempt: 1, kind: "initial" },
          result_kind: "finished",
          outcome: "completed",
          summary: "Completed and promoted.",
          checks: "passed",
          docs: "checked_no_change",
          created_at: "2026-05-20T10:00:00.000Z",
        },
      ],
      page: { has_more: false, limit: 50 },
    } as GetTaskRunResultsResponse;

    const view = mapWorklistTaskDetail(detail, runResults);

    expect(view).toMatchObject({
      taskId: "task_done",
      title: "Confirm MVP scope",
      status: "done",
      runResults: [
        {
          id: "run_result_1",
          title: "Finished",
          status: "done",
          meta: formatTimelineDateTime("2026-05-20T10:00:00.000Z"),
        },
      ],
    });
    expect(view?.contractRows).toEqual(
      expect.arrayContaining([
        { label: "GOAL", value: "Freeze scope." },
        { label: "SCOPE", value: "Homepage\nWaitlist" },
      ]),
    );
    expect(view).not.toHaveProperty("contractDetailRows");
    expect(view?.resultRows).toEqual(
      expect.arrayContaining([
        { label: "STATUS", value: "completed", status: "done" },
        { label: "UPDATED", value: formatTimelineDateTime("2026-05-20T10:05:00.000Z") },
        { label: "CHECKS", value: "passed" },
        { label: "DOCS", value: "checked_no_change" },
        { label: "RESULT", value: "Completed and promoted." },
        { label: "PROMOTE", value: "promoted" },
      ]),
    );
    expect(view).not.toHaveProperty("resultDetailRows");
    expect(JSON.stringify(view)).not.toContain("docs/product.md");
  });

  it("keeps Worklist task and Run summaries readable without truncating them", () => {
    const taskSummary =
      "Capture the first release scope with the full user-facing launch path, admin review loop, reference upload expectations, and follow-up ownership notes.";
    const resultSummary =
      "The launch path is now represented in the task result summary with all user-visible conclusions kept readable for project members.";
    const detail = {
      task: {
        id: "task_done",
        title: "Confirm MVP scope",
        summary: taskSummary,
        status: "done",
      },
      detail: {
        contract: {
          goal: "Freeze scope.",
          scope: ["Homepage"],
        },
        result: {
          result_kind: "finished",
          outcome: "completed",
          summary: resultSummary,
          checks: "passed",
          docs: "checked_no_change",
          promotion: { status: "promoted", commit_oid: "abc1234" },
          updated_at: "2026-05-20T10:05:00.000Z",
        },
      },
    } as TaskDetailProjection;

    const view = mapWorklistTaskDetail(detail, undefined);
    const resultRow = view?.resultRows.find((row) => row.label === "RESULT");

    expect(view?.summary).toBe(taskSummary);
    expect(resultRow?.value).toBe(resultSummary);
    expect(JSON.stringify(view)).not.toContain("...");
  });

  it("maps the canonical Worklist Retry action without inventing local behavior", () => {
    const detail = {
      task: {
        id: "task_failed",
        title: "Recover failed task",
        summary: "Continue the retained candidate.",
        status: "failed",
      },
      detail: {
        contract: { goal: "Recover the candidate.", scope: ["src"] },
        result: {
          latest_run_result_id: "run_result_failed",
          result_kind: "failed",
          summary: "Checks failed.",
          error_code: "checks_failed",
          retryable: false,
          retry_action: "retryable",
        },
      },
    } as TaskDetailProjection;

    expect(mapWorklistTaskDetail(detail, undefined)).toMatchObject({
      taskId: "task_failed",
      retryAction: { state: "retryable" },
    });
    expect(
      mapWorklistTaskDetail(detail, undefined, { includeRetryAction: false }),
    ).not.toHaveProperty("retryAction");
  });

  it("maps read-only Settings without account email or session refs", () => {
    const workspace = {
      project: {
        project_id: "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        display_name: "Launch Room",
        description: "A focused launch workspace.",
        identity_source: "git_config",
      },
      server: {
        version: "0.0.0",
        started_at: "2026-05-20T09:00:00.000Z",
        mode: "development",
      },
      repo: {
        mainline_branch: "tutti/mainline",
        mainline_head: { oid: "abc1234", short_oid: "abc1234" },
        mainline_timeline: {
          entries: [
            { oid: "abc1234", committed_at: "2026-05-20T08:00:00.000Z" },
            { oid: "def5678", committed_at: "2026-05-19T08:00:00.000Z" },
          ],
        },
        mainline_clean: false,
      },
      relay: {
        status: "connected",
        relay_url: "https://relay.tutti.test",
        join_url: "https://relay.tutti.test/join/visible",
        join_url_visibility: "visible_once",
        join_token_expires_at: "2026-05-21T10:00:00.000Z",
        join_token_reusable: true,
      },
      provider: {
        status: "configured",
        provider: "openai",
      },
      workspace_root: "/Users/example/project",
      capabilities: {
        sse: true,
        relay_join: true,
        repo_viewer: true,
        provider_config_query: true,
        provider_model_update: true,
        browser_secret_write: false,
        task_auto_scheduler: false,
        task_run_now_scheduler: true,
        clarification: true,
      },
    } as HostWorkspaceResponse;
    const session = {
      account: {
        account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        display_name: "Ada",
        avatar: { kind: "initials", initials: "AD", color: "green" },
      },
      membership: {
        label: "owner",
        joined_at: "2026-05-20T10:00:00.000Z",
      },
      client_session: {
        client_session_id: "relay_client_session_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        transport: "relay_tunnel",
        connected_at: "2026-05-20T10:00:00.000Z",
        cookie: "tutti_session=example-session",
      },
    } as HostSessionResponse;
    const providerConfig = {
      status: "configured",
      provider: "openai",
      auth_kind: "api_key",
      redacted_key: "sk-proj...abcd",
      default_model: "gpt-5.5",
      validated_at: "2026-05-20T10:01:00.000Z",
      credential_ref: "/Users/example/.tutti/auth.json",
      openai_api_key: "sk-proj-example-secret",
    } as ProviderConfigProjection;

    const presence = {
      online_count: 1,
      sample_members: [],
      members: [
        {
          account_ref: session.account.account_ref,
          display_name: session.account.display_name,
          avatar: session.account.avatar,
          membership_ref: "relay_member_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          label: "owner",
          joined_at: session.membership.joined_at,
          online: true,
        },
        {
          account_ref: "relay_account_01BRZ3NDEKTSV4RRFFQ69G5FAV",
          display_name: "Lin",
          avatar: { kind: "initials", initials: "LI", color: "blue" },
          membership_ref: "relay_member_01BRZ3NDEKTSV4RRFFQ69G5FAV",
          label: "member",
          joined_at: "2026-05-20T10:02:00.000Z",
          online: false,
        },
      ],
      observed_at: "2026-05-20T10:03:00.000Z",
    } as ProjectPresenceResponse["presence"];
    const view = mapSettingsView(workspace, session, providerConfig, presence);

    expect(view.connectionStatus).toEqual({ label: "Connected", tone: "live" });
    expect(view.access).toMatchObject({
      inviteLink: "https://relay.tutti.test/join/visible",
      inviteExpires: formatSettingsDateTime("2026-05-21T10:00:00.000Z"),
      role: "Owner",
      joined: formatSettingsDateTime("2026-05-20T10:00:00.000Z"),
    });
    expect(JSON.stringify(view.access)).not.toContain("visible_once");
    expect(view.project).toEqual({
      displayName: "Launch Room",
      description: "A focused launch workspace.",
      members: [
        {
          key: session.account.account_ref,
          displayName: "Ada",
          avatar: session.account.avatar,
          isSelf: true,
          isOwner: true,
        },
        {
          key: "relay_account_01BRZ3NDEKTSV4RRFFQ69G5FAV",
          displayName: "Lin",
          avatar: { kind: "initials", initials: "LI", color: "blue" },
          isSelf: false,
          isOwner: false,
        },
      ],
    });
    expect(view.provider).toEqual({
      access: "Custom endpoint",
      status: "Configured",
      model: "gpt-5.5",
      lastValidated: formatSettingsDateTime("2026-05-20T10:01:00.000Z"),
    });
    expect(JSON.stringify(view)).not.toContain("sk-proj...abcd");
    expect(view.tutti).toEqual({ version: "0.0.0" });
    expect(formatSettingsDateTime("2026-05-20T10:01:47.000Z")).not.toMatch(/:47/);
    expect(JSON.stringify(view)).not.toContain("email");
    expect(JSON.stringify(view)).not.toContain("ada@example.test");
    expect(JSON.stringify(view)).not.toContain("client_session_id");
    expect(JSON.stringify(view)).not.toContain("relay_client_session_");
    expect(JSON.stringify(view)).not.toContain("credential_ref");
    expect(JSON.stringify(view)).not.toContain("sk-proj-example-secret");
    expect(JSON.stringify(view)).not.toContain("/Users/example");
    expect(JSON.stringify(view)).not.toContain("example-session");
    expect(JSON.stringify(view)).not.toContain("workspace_root");
  });

  it("does not expose a copy action when the join URL is not recoverable", () => {
    const workspace = {
      project: {
        project_id: "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        display_name: "Launch Room",
        identity_source: "git_config",
      },
      server: {
        version: "0.0.0",
        started_at: "2026-05-20T09:00:00.000Z",
        mode: "development",
      },
      repo: {
        mainline_branch: "tutti/mainline",
        mainline_timeline: { entries: [] },
        mainline_clean: true,
      },
      relay: {
        status: "connected",
        relay_url: "https://relay.tutti.test",
        join_url_visibility: "not_recoverable",
        join_token_reusable: true,
      },
      provider: { status: "not_configured" },
      capabilities: {
        sse: true,
        relay_join: true,
        repo_viewer: true,
        provider_config_query: true,
        provider_model_update: true,
        browser_secret_write: false,
        task_auto_scheduler: false,
        task_run_now_scheduler: true,
        clarification: true,
      },
    } as HostWorkspaceResponse;
    const session = {
      account: {
        account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        display_name: "Ada",
        avatar: { kind: "initials", initials: "AD", color: "green" },
      },
      membership: { label: "member", joined_at: "2026-05-20T10:00:00.000Z" },
      client_session: {
        client_session_id: "relay_client_session_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        transport: "relay_tunnel",
        connected_at: "2026-05-20T10:00:00.000Z",
      },
    } as HostSessionResponse;

    const view = mapSettingsView(workspace, session, { status: "not_configured" });

    expect(view.access.inviteLink).toBeUndefined();
    expect(view.access.inviteExpires).toBeUndefined();
    expect(view.provider).toEqual({ access: "Custom endpoint", status: "Not configured" });
  });

  it("maps invalid provider reasons to human-readable settings copy", () => {
    const workspace = {
      project: {
        project_id: "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        display_name: "Launch Room",
        identity_source: "git_config",
      },
      server: {
        version: "0.0.0",
        started_at: "2026-05-20T09:00:00.000Z",
        mode: "development",
      },
      repo: {
        mainline_branch: "tutti/mainline",
        mainline_timeline: { entries: [] },
        mainline_clean: true,
      },
      relay: {
        status: "reconnecting",
        relay_url: "https://relay.tutti.test",
        join_token_reusable: true,
      },
      provider: { status: "invalid", provider: "openai" },
      capabilities: {
        sse: true,
        relay_join: true,
        repo_viewer: true,
        provider_config_query: true,
        provider_model_update: true,
        browser_secret_write: false,
        task_auto_scheduler: false,
        task_run_now_scheduler: true,
        clarification: true,
      },
    } as HostWorkspaceResponse;
    const session = {
      account: {
        account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        display_name: "Ada",
        avatar: { kind: "initials", initials: "AD", color: "green" },
      },
      membership: { label: "member", joined_at: "2026-05-20T10:00:00.000Z" },
      client_session: {
        client_session_id: "relay_client_session_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        transport: "relay_tunnel",
        connected_at: "2026-05-20T10:00:00.000Z",
      },
    } as HostSessionResponse;

    const view = mapSettingsView(workspace, session, {
      status: "invalid",
      default_model: "gpt-5.5",
      invalid_reason_code: "provider_model_unavailable",
    });

    expect(view.connectionStatus).toEqual({ label: "Reconnecting", tone: "warning" });
    expect(view.access.role).toBe("Member");
    expect(view.provider).toEqual({
      access: "Custom endpoint",
      status: "Needs attention",
      model: "gpt-5.5",
      issue: "Selected model is unavailable",
    });
    expect(JSON.stringify(view)).not.toContain("provider_model_unavailable");
  });

  it("maps Timeline projection into token overview and event rows", () => {
    const response: ProjectTimelineResponse = {
      generated_at: "2026-05-13T00:04:00.000Z",
      usage_overview: {
        total_tokens: 150,
        totals: {
          input_tokens: 90,
          cached_input_tokens: 10,
          output_tokens: 45,
          reasoning_output_tokens: 15,
          total_tokens: 150,
          event_count: 3,
        },
        by_source: [
          {
            source: "workspace_write_run",
            label: "Implementation",
            category: "implementation",
            input_tokens: 60,
            cached_input_tokens: 8,
            output_tokens: 30,
            reasoning_output_tokens: 10,
            total_tokens: 100,
            event_count: 1,
          },
          {
            source: "task_compile",
            label: "Worklist planning",
            category: "planning",
            input_tokens: 20,
            cached_input_tokens: 2,
            output_tokens: 10,
            reasoning_output_tokens: 5,
            total_tokens: 40,
            event_count: 1,
          },
          {
            source: "chat_assistant",
            label: "Project Q&A",
            category: "qna",
            input_tokens: 10,
            cached_input_tokens: 0,
            output_tokens: 5,
            reasoning_output_tokens: 0,
            total_tokens: 10,
            event_count: 1,
          },
        ],
        by_model: [],
        recent_windows: {
          today: {
            input_tokens: 90,
            cached_input_tokens: 10,
            output_tokens: 45,
            reasoning_output_tokens: 15,
            total_tokens: 150,
            event_count: 3,
          },
          last_7_days: {
            input_tokens: 90,
            cached_input_tokens: 10,
            output_tokens: 45,
            reasoning_output_tokens: 15,
            total_tokens: 150,
            event_count: 3,
          },
          last_30_days: {
            input_tokens: 90,
            cached_input_tokens: 10,
            output_tokens: 45,
            reasoning_output_tokens: 15,
            total_tokens: 150,
            event_count: 3,
          },
        },
      },
      items: [
        {
          id: "task_update:run_result_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          kind: "task_update",
          occurred_at: "2026-05-13T00:03:00.000Z",
          title: "Task completed: Build page",
          summary: "Implemented the page.",
          status: "completed",
          update_state: "completed",
          task_id: "task_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          task_title: "Build page",
          activity_ref: "activity_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          run_result_id: "run_result_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          token_usage: {
            input_tokens: 60,
            cached_input_tokens: 8,
            output_tokens: 30,
            reasoning_output_tokens: 10,
            total_tokens: 100,
            event_count: 1,
          },
          usage_sources: [
            {
              source: "workspace_write_run",
              label: "Implementation",
              category: "implementation",
              input_tokens: 60,
              cached_input_tokens: 8,
              output_tokens: 30,
              reasoning_output_tokens: 10,
              total_tokens: 100,
              event_count: 1,
            },
          ],
          usage_models: [
            {
              model: "gpt-5.5",
              input_tokens: 60,
              cached_input_tokens: 8,
              output_tokens: 30,
              reasoning_output_tokens: 10,
              total_tokens: 100,
              event_count: 1,
            },
          ],
          trace_card: {
            tone: "success",
            result: { summary: "Implemented the page." },
            clarification: {
              title: "Timeline scope",
              summary: "Confirm first release scope.",
              request: "Should filters ship now?",
              status: "resolved",
              answer_count: 1,
              answers: [
                {
                  message_id: "msg_01BRZ3NDEKTSV4RRFFQ69G5FAV",
                  author: "Lin",
                  body: "Keep filters hidden.",
                  created_at: "2026-05-13T00:02:30.000Z",
                },
              ],
            },
            changes: {
              items: [
                { status: "added", path: "src/page.tsx" },
                {
                  status: "renamed",
                  previous_path: "src/old.tsx",
                  path: "src/new.tsx",
                },
              ],
              total_count: 2,
              truncated: false,
            },
            verification: { checks: "passed" },
            promotion: {
              status: "promoted",
              commit_oid: "abc1234",
              commit_short_oid: "abc1234",
            },
            links: [
              {
                kind: "worklist_task",
                label: "Open Worklist Task",
                task_id: "task_01ARZ3NDEKTSV4RRFFQ69G5FAV",
              },
              {
                kind: "repo_path",
                label: "Open changed file",
                path: "src/page.tsx",
              },
              {
                kind: "reference_file",
                label: "Open reference file",
                path: "docs/reference/files/brief.md",
              },
            ],
          },
        },
        {
          id: "checkpoint:msg_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          kind: "checkpoint",
          occurred_at: "2026-05-13T08:02:00+08:00",
          title: "Completed 1 task",
          status: "completed",
          message_id: "msg_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          trace_card: {
            tone: "success",
            checkpoint: {
              counters: { completed: 1, failed: 0, remaining: 0 },
              items: [
                {
                  task_id: "task_01ARZ3NDEKTSV4RRFFQ69G5FAV",
                  title: "Build page",
                  status: "done",
                  summary: "Done.",
                },
              ],
            },
            links: [
              {
                kind: "chat_message",
                label: "Open in Chat",
                message_id: "msg_01ARZ3NDEKTSV4RRFFQ69G5FAV",
              },
            ],
          },
        },
      ],
    };

    const opened: string[] = [];
    const view = mapTimelineView(response, {
      onOpenWorklistTask: (taskId) => opened.push(`task:${taskId}`),
      onOpenChatMessage: (messageId) => opened.push(`message:${messageId}`),
      onOpenReferenceFile: (path) => opened.push(`reference:${path}`),
    });
    expect(view.tokenOverview).toEqual({ totalLabel: "150" });
    expect(view.items).toHaveLength(2);
    const [runItem, checkpointItem] = view.items;
    expect(runItem).toMatchObject({
      id: "task_update:run_result_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      title: "Build page",
      taskTitle: "Build page",
      kind: "task_update",
      stageLabel: "Task completed",
      tone: "success",
      tokenLabel: "100 tokens",
    });
    expect(runItem?.trace?.result).toEqual({ summary: "Implemented the page." });
    expect(runItem?.trace?.clarification).toMatchObject({
      title: "Timeline scope",
      status: "resolved",
      answerCount: 1,
    });
    expect(runItem?.trace?.clarification?.answers?.[0]).toMatchObject({
      id: "msg_01BRZ3NDEKTSV4RRFFQ69G5FAV",
      author: "Lin",
      body: "Keep filters hidden.",
    });
    expect(runItem?.trace?.changes).toMatchObject({
      totalCount: 2,
      items: [
        { status: "added", path: "src/page.tsx" },
        { status: "renamed", previousPath: "src/old.tsx", path: "src/new.tsx" },
      ],
    });
    expect(runItem?.trace?.changes?.totalCount).toBe(2);
    expect(runItem?.trace?.links).toMatchObject([
      { id: "worklist_task:task_01ARZ3NDEKTSV4RRFFQ69G5FAV", label: "Open Worklist Task" },
      { id: "reference_file:docs/reference/files/brief.md", label: "Open reference file" },
    ]);
    expect(runItem?.trace?.links).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "repo_path:src/page.tsx" })]),
    );
    expect(runItem?.trace?.links[0]).not.toHaveProperty("detail");
    runItem?.trace?.links[0]?.onClick?.();
    runItem?.trace?.links[1]?.onClick?.();
    runItem?.trace?.clarification?.answers?.[0]?.onClick?.();
    expect(checkpointItem?.title).toBe("Completed 1 task");
    expect(checkpointItem?.trace?.checkpoint?.counters).toEqual({
      completed: 1,
      failed: 0,
      remaining: 0,
    });
    checkpointItem?.trace?.links[0]?.onClick?.();
    expect(opened).toEqual([
      "task:task_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      "reference:docs/reference/files/brief.md",
      "message:msg_01BRZ3NDEKTSV4RRFFQ69G5FAV",
      "message:msg_01ARZ3NDEKTSV4RRFFQ69G5FAV",
    ]);
  });

  it("preserves clarification card metadata for inline round rendering", () => {
    const message: MessageProjection = {
      id: "msg_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      scope: { kind: "main_chat" },
      author: { kind: "system" },
      message_kind: "clarification_card",
      body: "Need input",
      clarification_card: {
        thread_id: "clar_thread_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        round_id: "clar_round_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        title: "Clarify scope",
        summary: "Need input",
        status: "sealed",
        is_current_round: false,
      },
      created_at: "2026-05-19T10:00:00.000Z",
    };

    expect(mapMessage(message)).toMatchObject({
      messageKind: "clarification_card",
      author: "Tenso",
      avatarKind: "tutti",
      clarificationCard: {
        threadId: "clar_thread_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        roundId: "clar_round_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        title: "Clarify scope",
        status: "sealed",
        isCurrentRound: false,
      },
    });
  });

  it("maps pending and resolved approval projections for chat cards", () => {
    const pendingApproval = {
      state: "pending",
      request: {
        approval_id: "approval_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        request_kind: "command_execution",
        title: "Approve command",
        summary: "Codex wants to run a command.",
        reason: "The command installs dependencies needed for the task.",
        requested_at: "2026-05-19T10:00:00.000Z",
        command: {
          text: "npm install",
          cwd_label: "project root",
          actions: [{ label: "write", detail: "package-lock.json" }],
          network: { protocol: "https", host: "registry.npmjs.org" },
        },
        permissions: {
          filesystem: { read: ["package.json"], write: ["package-lock.json"] },
          network: { enabled: true },
        },
        decisions: [
          {
            decision_id: "allow_once",
            kind: "allow_once",
            label: "Allow once",
            tone: "primary",
          },
          {
            decision_id: "deny",
            kind: "deny",
            label: "Deny",
            tone: "danger",
          },
        ],
      },
    } as ActiveApprovalProjection;

    expect(mapActiveApproval(pendingApproval)).toMatchObject({
      approvalId: "approval_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      title: "Approve command",
      summary: "The command installs dependencies needed for the task.",
      requestedAt: "2026-05-19T10:00:00.000Z",
      detailLabel: "Codex wants to run",
      detail: "npm install",
      detailCode: true,
      status: "pending",
      statusLabel: "needs approval",
      decisions: [
        { decisionId: "allow_once", label: "Allow once", tone: "primary" },
        { decisionId: "deny", label: "Deny", tone: "danger" },
      ],
    });

    expect(
      mapActiveApproval({
        ...pendingApproval,
        state: "resolved",
        resolution: {
          decision_id: "allow_once",
          label: "Allowed once",
          outcome: "accepted",
          decided_at: "2026-05-19T10:01:00.000Z",
          decided_by: {
            account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            display_name: "Ada",
          },
        },
      } as ActiveApprovalProjection),
    ).toMatchObject({
      approvalId: "approval_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      status: "resolved",
      statusLabel: "resolved",
      decisions: [],
      resolutionLabel: "Allowed once by Ada",
    });

    expect(
      mapActiveApproval({
        ...pendingApproval,
        state: "resolved",
        resolution: {
          decision_id: "cancel",
          label: "Cancelled",
          outcome: "cancelled",
          decided_at: "2026-05-19T10:01:00.000Z",
        },
      } as ActiveApprovalProjection),
    ).toMatchObject({
      status: "expired",
      statusLabel: "cancelled",
      resolutionLabel: "Cancelled",
    });
  });

  it("maps agent messages to the shared Tenso avatar lane", () => {
    const message: MessageProjection = {
      id: "msg_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      scope: { kind: "main_chat" },
      author: { kind: "agent", ref: "tutti", display_name: "Tenso" },
      message_kind: "agent_text",
      body: "Use `source/index.ts` as the entry.",
      created_at: "2026-05-25T10:00:00.000Z",
    };

    expect(mapMessage(message)).toMatchObject({
      author: "Tenso",
      messageKind: "agent_text",
      avatarKind: "tutti",
      online: false,
    });
  });

  it("keeps legacy worklist terminal feedback as ordinary message copy", () => {
    const message = mainChatMessage({
      author: { kind: "agent", ref: "tutti", display_name: "Tenso" },
      message_kind: "agent_text",
      body: "Completed 1 task",
      refs: {
        scratchpad_source: "exclude",
        worklist_feedback: {
          kind: "worklist_terminal",
          status: "completed",
          reason: "all_tasks_done",
          title: "Completed 1 task",
          feedback_key: "worklist-completed:1:test",
          counters: {
            completed: 1,
            failed: 0,
            remaining: 0,
          },
          final_note: "The updated landing page notes are ready.",
          generated_files: [
            {
              path: "docs/reference/reports/landing-summary.md",
              name: "landing-summary.md",
              group: "reports",
              size_bytes: 1536,
              media_type: "text/markdown",
            },
          ],
          items: [
            {
              task_id: "task_01ARZ3NDEKTSV4RRFFQ69G5FAV",
              title: "Build landing page",
              status: "done",
              module_name: "Frontend",
              summary: "Implemented the page.",
              latest_run_result_id: "run_result_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            },
          ],
        },
      },
    });

    const view = mapMessage(message);

    expect(view).toMatchObject({
      messageKind: "agent_text",
      body: "Completed 1 task",
      avatarKind: "tutti",
    });
    expect(view).not.toHaveProperty("worklistFeedback");
  });

  it("maps task result refs for chat cards and leaves legacy refs as regular messages", () => {
    expect(
      mapMessage(
        mainChatMessage({
          author: { kind: "agent", ref: "tutti", display_name: "Tenso" },
          message_kind: "agent_text",
          body: "Task completed",
          refs: {
            scratchpad_source: "exclude",
            task_result: {
              kind: "task_result",
              status: "completed",
              title: "Task completed",
              task_id: "task_01ARZ3NDEKTSV4RRFFQ69G5FAV",
              task_title: "Build homepage",
              result_key:
                "task-result:done:task_01ARZ3NDEKTSV4RRFFQ69G5FAV:run_result_01ARZ3NDEKTSV4RRFFQ69G5FAV",
              summary: "Created the public page.",
              module_name: "Frontend",
              latest_run_result_id: "run_result_01ARZ3NDEKTSV4RRFFQ69G5FAV",
              final_note: "The preview is ready.",
              generated_files: [
                {
                  path: "docs/reference/reports/homepage.md",
                  name: "homepage.md",
                  group: "reports",
                  size_bytes: 2048,
                  media_type: "text/markdown",
                },
              ],
            },
          },
        }),
      ),
    ).toMatchObject({
      taskResult: {
        title: "Task completed",
        status: "completed",
        taskId: "task_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        taskTitle: "Build homepage",
        summary: "Created the public page.",
        moduleName: "Frontend",
        latestRunResultId: "run_result_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        finalNote: "The preview is ready.",
        generatedFiles: [
          {
            path: "docs/reference/reports/homepage.md",
            name: "homepage.md",
            group: "reports",
            meta: "text/markdown · 2.0 KB",
          },
        ],
      },
    });

    const workflowRef = createWorkflowInvocationRef();
    const compileMessage = mainChatMessage({
      author: { kind: "agent", ref: "tutti", display_name: "Tenso" },
      message_kind: "agent_text",
      body: "Compiled 1 task into Worklist",
      refs: {
        scratchpad_source: "exclude",
        worklist_compile: {
          kind: "worklist_compile",
          workflow_ref: workflowRef,
          title: "Compiled 1 task into Worklist",
          task_count: 1,
          tasks: [
            {
              task_id: "task_01ARZ3NDEKTSV4RRFFQ69G5FAV",
              title: "Build homepage",
              summary: "Create the public page.",
              status: "todo",
              module_id: "task_module_01ARZ3NDEKTSV4RRFFQ69G5FAV",
              module_name: "Frontend",
            },
          ],
        },
      },
    });

    expect(mapMessage(compileMessage).taskResult).toBeUndefined();

    const legacyPreviewMessage = mapMessage(
      mainChatMessage({
        author: { kind: "agent", ref: "tutti", display_name: "Tenso" },
        message_kind: "agent_text",
        body: "Preview updated",
        refs: {
          scratchpad_source: "exclude",
          artifact_preview: {
            kind: "artifact_preview",
            title: "Preview updated",
            status: "updated",
            task_id: "task_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            run_result_id: "run_result_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          },
        },
      }),
    );
    expect(legacyPreviewMessage.taskResult).toBeUndefined();
    expect(legacyPreviewMessage.body).toBe("Preview updated");
  });

  it("maps Retry, Retrying, and Retried from the failed task result projection", () => {
    const message = mainChatMessage({
      author: { kind: "agent", ref: "tutti", display_name: "Tenso" },
      message_kind: "agent_text",
      body: "Task failed",
      refs: {
        scratchpad_source: "exclude",
        task_result: {
          kind: "task_result",
          status: "failed",
          title: "Task failed",
          task_id: "task_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          task_title: "Build homepage",
          result_key:
            "task-result:failed:task_01ARZ3NDEKTSV4RRFFQ69G5FAV:run_result_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          summary: "Checks failed.",
          latest_run_result_id: "run_result_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          retry_action: "retryable",
        },
      },
    });

    expect(mapMessage(message)).toMatchObject({
      taskResult: {
        status: "failed",
        retryState: "retryable",
        latestRunResultId: "run_result_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      },
    });
    expect(
      mapMessage(message, {
        taskRetryState: (_taskId, _runResultId, canonical) =>
          canonical === "retryable" ? "retrying" : canonical,
      }),
    ).toMatchObject({ taskResult: { retryState: "retrying" } });
    expect(
      mapMessage({
        ...message,
        refs: {
          ...message.refs,
          task_result: { ...message.refs!.task_result!, retry_action: "retried" },
        },
      }),
    ).toMatchObject({ taskResult: { retryState: "retried" } });
  });

  it("maps Artifact feedback semantics while gating live activation by generation", () => {
    const message = mainChatMessage({
      body: "Artifact feedback: Team settings",
      refs: {
        artifact_feedback: {
          kind: "artifact_feedback",
          version: 1,
          preview_generation: "generation_1",
          artifact_title: "Team settings",
          inspector_version: 1,
          summary: "Make invitations easier to understand.",
          annotations: [
            {
              document_url: "/members?tab=active#invite",
              comment: "Increase the visual priority of this action.",
              target: {
                snapshot: {
                  element_kind: "control",
                  tag_name: "button",
                  role: "button",
                  accessible_name: "Invite",
                  context: [{ tag_name: "section", accessible_name: "Members" }],
                },
                anchor: {
                  version: 1,
                  semantic_path: [{ role: "button", accessible_name: "Invite" }],
                  selector_path: [{ root: "document", selector: "#invite" }],
                },
              },
            },
          ],
        },
      },
    });

    expect(
      mapMessage(message, { artifactFeedbackPreviewGeneration: "generation_1" }),
    ).toMatchObject({
      artifactFeedback: {
        artifactTitle: "Team settings",
        summary: "Make invitations easier to understand.",
        annotations: [
          {
            documentUrl: "/members?tab=active#invite",
            comment: "Increase the visual priority of this action.",
            target: {
              elementKind: "control",
              role: "button",
              accessibleName: "Invite",
              context: ["Members"],
            },
            canView: true,
          },
        ],
      },
    });
    expect(
      mapMessage(message, { artifactFeedbackPreviewGeneration: "generation_2" }).artifactFeedback
        ?.annotations[0]?.canView,
    ).toBe(false);
  });

  it("maps known human message authors to their session avatar", () => {
    const message = mainChatMessage({
      author: {
        kind: "human",
        ref: "relay_account_current",
        display_name: "Ada",
      },
    });

    expect(
      mapMessage(message, {
        authorProfiles: {
          relay_account_current: {
            avatar: { kind: "initials", initials: "AD", color: "yellow" },
            online: true,
          },
        },
      }),
    ).toMatchObject({
      avatarKind: "member",
      avatar: { kind: "initials", initials: "AD", color: "yellow" },
      online: true,
    });
  });

  it("uses message author avatar snapshots before viewer-local profiles", () => {
    const avatar = {
      kind: "image" as const,
      image_url: "/api/v1/accounts/relay_account_author/avatar",
      initials: "AD",
      color: "green" as const,
    };
    const message = mainChatMessage({
      author: {
        kind: "human",
        ref: "relay_account_author",
        display_name: "Ada",
        avatar,
      },
    });

    expect(mapMessage(message)).toMatchObject({
      avatarKind: "member",
      avatar,
      online: false,
    });
  });

  it("uses the current profile avatar in preference to a historical message snapshot", () => {
    const avatar = {
      kind: "image" as const,
      image_url: "/api/v1/accounts/relay_account_author/avatar",
      initials: "AD",
      color: "green" as const,
    };
    const message = mainChatMessage({
      author: {
        kind: "human",
        ref: "relay_account_author",
        display_name: "Ada",
        avatar,
      },
    });

    expect(
      mapMessage(message, {
        authorProfiles: {
          relay_account_author: {
            avatar: { kind: "initials", initials: "AO", color: "yellow" },
            online: true,
          },
        },
      }),
    ).toMatchObject({
      avatarKind: "member",
      avatar: {kind:"initials",initials:"AO",color:"yellow"},
      online: true,
    });
  });

  it("tries the Relay cached avatar endpoint for legacy messages without avatar snapshots", () => {
    const message = mainChatMessage({
      author: {
        kind: "human",
        ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        display_name: "Ada",
      },
    });

    expect(mapMessage(message)).toMatchObject({
      avatarKind: "member",
      avatar: {
        kind: "image",
        image_url: "/api/v1/accounts/relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV/avatar",
        initials: "AD",
        color: "blue",
      },
      online: false,
    });
  });

  it("maps reference file message refs for chat rendering", () => {
    const message: MessageProjection = {
      id: "msg_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      scope: { kind: "main_chat" },
      author: { kind: "human", display_name: "Ada" },
      message_kind: "user_text",
      body: "Uploaded image: mockup.png",
      refs: {
        reference_file: {
          path: "docs/reference/images/mockup.png",
          name: "mockup.png",
          source: "human_upload",
          category: "image",
          blob_oid: "abcdef",
          media_type: "image/png",
          size_bytes: 128,
          text_read: { can_read: false, blocked_reason: "binary" },
        },
      },
      created_at: "2026-05-19T10:00:00.000Z",
    };

    expect(
      mapMessage(message, {
        referenceAssetUrl: (path, variant, version) =>
          `/viewer/assets?path=${encodeURIComponent(path)}&variant=${encodeURIComponent(
            variant,
          )}&v=${encodeURIComponent(version)}`,
      }),
    ).toMatchObject({
      referenceFile: {
        path: "docs/reference/images/mockup.png",
        category: "image",
        imageUrl:
          "/viewer/assets?path=docs%2Freference%2Fimages%2Fmockup.png&variant=thumbnail&v=abcdef",
      },
    });
  });

  it("renders sidebar status shortcuts only for non-idle execution", () => {
    const idle: ExecutionStatusProjection = {
      status: "idle",
      summary: "Idle",
      updated_at: "2026-05-19T10:00:00.000Z",
    };
    const pending: ExecutionStatusProjection = {
      status: "pending",
      summary: "Needs input",
      updated_at: "2026-05-19T10:00:00.000Z",
    };

    expect(mapExecutionStatusShortcuts(idle)).toEqual([]);
    expect(mapExecutionStatusShortcuts(pending)).toEqual([
      {
        key: "pending",
        label: "Needs input",
        title: "Needs input",
        tone: "pending",
        target: { kind: "clarification" },
      },
    ]);
  });

  it("targets pending approval shortcuts and progress at the approval card", () => {
    const pending: ExecutionStatusProjection = {
      status: "pending",
      summary: "Needs approval",
      blocked_by: {
        kind: "approval",
        approval_id: "approval_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      },
      updated_at: "2026-05-19T10:00:00.000Z",
    };

    expect(mapExecutionStatusShortcuts(pending)).toEqual([
      {
        key: "pending",
        label: "Needs input",
        title: "Needs input",
        tone: "pending",
        target: { kind: "approval" },
      },
    ]);
    expect(mapExecutionProgressPanel(pending)).toMatchObject({
      key: "pending:approval_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      tone: "pending",
      completionTarget: { kind: "approval" },
      steps: [{ label: "Needs input", status: "pending" }],
    });
  });

  it("maps task-bound execution status shortcuts to task targets", () => {
    const running: ExecutionStatusProjection = {
      status: "running",
      summary: "Running task",
      active_task: {
        id: "task_running",
        status: "running",
        title: "Build waitlist",
      } as NonNullable<ExecutionStatusProjection["active_task"]>,
      updated_at: "2026-05-19T10:00:00.000Z",
    };
    const failed: ExecutionStatusProjection = {
      status: "failed",
      summary: "Run failed",
      last_conclusion: {
        kind: "failed",
        summary: "Checks failed",
        task_id: "task_failed",
        occurred_at: "2026-05-19T10:02:00.000Z",
      },
      updated_at: "2026-05-19T10:02:00.000Z",
    };

    expect(mapExecutionStatusShortcuts(running)).toEqual([
      {
        key: "running",
        label: "Preparing workspace",
        title: "Preparing workspace",
        tone: "running",
        target: { kind: "task", taskId: "task_running" },
      },
    ]);
    expect(mapExecutionStatusShortcuts(failed)).toEqual([
      {
        key: "failed",
        label: "Run failed",
        tone: "failed",
        target: { kind: "task", taskId: "task_failed" },
      },
    ]);
  });

  it("keeps Run progress primary when background Scratchpad refresh is also active", () => {
    const running: ExecutionStatusProjection = {
      status: "running",
      summary: "Running task: Build waitlist - running project checks.",
      active_task: {
        id: "task_running",
        status: "running",
        title: "Build waitlist",
      } as NonNullable<ExecutionStatusProjection["active_task"]>,
      active_activity: {
        activity_ref: "act_run",
        activity_kind: "run",
        started_at: "2026-05-19T10:00:00.000Z",
      },
      active_activities: [
        {
          activity_ref: "act_run",
          activity_kind: "run",
          started_at: "2026-05-19T10:00:00.000Z",
        },
        {
          activity_ref: "act_scratchpad",
          activity_kind: "procedure",
          workflow_kind: "scratchpad_refresh",
          lane: "scratchpad_background",
          started_at: "2026-05-19T10:00:01.000Z",
        },
      ],
      updated_at: "2026-05-19T10:00:02.000Z",
    };

    expect(mapExecutionStatusShortcuts(running)).toEqual([
      {
        key: "running",
        label: "Validating result",
        title: "Validating result",
        tone: "running",
        target: { kind: "task", taskId: "task_running" },
      },
    ]);
    expect(mapExecutionProgressPanel(running)).toMatchObject({
      key: "run:task_running",
      metaLabel: "Validating result",
      completionTarget: { kind: "task", taskId: "task_running" },
    });
  });

  it("maps task-bound execution stage summaries to short running labels", () => {
    const running: ExecutionStatusProjection = {
      status: "running",
      summary: "Running task: Build waitlist - running project checks.",
      active_task: {
        id: "task_running",
        status: "running",
        title: "Build waitlist",
      } as NonNullable<ExecutionStatusProjection["active_task"]>,
      updated_at: "2026-05-19T10:00:00.000Z",
    };

    expect(mapExecutionStatusShortcuts(running)).toEqual([
      {
        key: "running",
        label: "Validating result",
        title: "Validating result",
        tone: "running",
        target: { kind: "task", taskId: "task_running" },
      },
    ]);
  });

  it("maps transient provider retry summaries to the implementation display stage", () => {
    const running: ExecutionStatusProjection = {
      status: "running",
      summary:
        "Running task: Build waitlist - retrying Codex task after a transient provider failure.",
      active_task: {
        id: "task_running",
        status: "running",
        title: "Build waitlist",
      } as NonNullable<ExecutionStatusProjection["active_task"]>,
      updated_at: "2026-05-19T10:00:00.000Z",
    };

    expect(mapExecutionStatusShortcuts(running)).toEqual([
      {
        key: "running",
        label: "Implementing with Codex",
        title: "Implementing with Codex",
        tone: "running",
        target: { kind: "task", taskId: "task_running" },
      },
    ]);
    expect(mapExecutionProgressPanel(running)).toMatchObject({
      metaLabel: "Implementing with Codex",
      steps: [
        { label: "Preparing workspace", status: "done" },
        { label: "Implementing with Codex", status: "running" },
        { label: "Validating result", status: "waiting" },
        { label: "Saving result", status: "waiting" },
      ],
    });
  });

  it("maps persistent workspace inspection and accepted checkpoint stages", () => {
    const base: ExecutionStatusProjection = {
      status: "running",
      summary: "Running task: Build waitlist - inspecting the persistent project workspace.",
      active_task: {
        id: "task_running",
        status: "running",
        title: "Build waitlist",
      } as NonNullable<ExecutionStatusProjection["active_task"]>,
      updated_at: "2026-05-19T10:00:00.000Z",
    };

    expect(mapExecutionProgressPanel(base)).toMatchObject({
      metaLabel: "Preparing workspace",
    });
    expect(
      mapExecutionProgressPanel({
        ...base,
        summary:
          "Running task: Build waitlist - saving the validated project state as an accepted checkpoint.",
      }),
    ).toMatchObject({
      metaLabel: "Saving result",
    });
  });

  it("maps live Codex runtime telemetry onto the implementation step", () => {
    const running: ExecutionStatusProjection = {
      status: "running",
      summary: "Running task: Build waitlist - running Codex task implementation.",
      active_task: {
        id: "task_running",
        status: "running",
        title: "Build waitlist",
      } as NonNullable<ExecutionStatusProjection["active_task"]>,
      active_activity: {
        activity_ref: "act_run",
        activity_kind: "run",
        started_at: "2026-05-19T10:00:00.000Z",
      },
      runtime: {
        activity_ref: "act_run",
        stage_id: "provider_task_run",
        updated_at: "2026-05-19T10:12:18.000Z",
        current_action: "editing_files",
        token_usage: {
          input_tokens: 120_000,
          output_tokens: 30_000,
          reasoning_output_tokens: 16_000,
          total_tokens: 166_000,
        },
      },
      updated_at: "2026-05-19T10:12:18.000Z",
    };

    expect(mapExecutionProgressPanel(running, { now: "2026-05-19T10:12:18.000Z" })).toMatchObject({
      metaLabel: "Implementing with Codex",
      steps: [
        { label: "Preparing workspace", status: "done" },
        {
          label: "Implementing with Codex",
          status: "running",
          elapsedLabel: "12m18s",
          detailPrefix: "166k tokens",
          detail: "Editing project files",
        },
        { label: "Validating result", status: "waiting" },
        { label: "Saving result", status: "waiting" },
      ],
    });
  });

  it("pairs token-only telemetry with the bounded analyzing fallback", () => {
    const running: ExecutionStatusProjection = {
      status: "running",
      summary: "Running task: Build waitlist - running Codex task implementation.",
      active_task: {
        id: "task_running",
        status: "running",
        title: "Build waitlist",
      } as NonNullable<ExecutionStatusProjection["active_task"]>,
      active_activity: {
        activity_ref: "act_run",
        activity_kind: "run",
      },
      runtime: {
        activity_ref: "act_run",
        stage_id: "provider_task_run",
        token_usage: {
          input_tokens: 8_000,
          output_tokens: 1_800,
          total_tokens: 9_800,
        },
      },
      updated_at: "2026-05-19T10:12:18.000Z",
    };

    expect(mapExecutionProgressPanel(running)).toMatchObject({
      steps: [
        { label: "Preparing workspace", status: "done" },
        {
          label: "Implementing with Codex",
          status: "running",
          detailPrefix: "9.8k tokens",
          detail: "Analyzing the task",
        },
        { label: "Validating result", status: "waiting" },
        { label: "Saving result", status: "waiting" },
      ],
    });
  });

  it("maps concrete Codex runtime actions to concise implementation detail", () => {
    const running: ExecutionStatusProjection = {
      status: "running",
      summary: "Running task: Build waitlist - running Codex task implementation.",
      active_task: {
        id: "task_running",
        status: "running",
        title: "Build waitlist",
      } as NonNullable<ExecutionStatusProjection["active_task"]>,
      active_activity: {
        activity_ref: "act_run",
        activity_kind: "run",
      },
      runtime: {
        activity_ref: "act_run",
        current_action: "searching_codebase",
      },
      updated_at: "2026-05-19T10:12:18.000Z",
    };

    expect(mapExecutionProgressPanel(running)).toMatchObject({
      steps: [
        { label: "Preparing workspace", status: "done" },
        {
          label: "Implementing with Codex",
          status: "running",
          detail: "Searching the codebase",
        },
        { label: "Validating result", status: "waiting" },
        { label: "Saving result", status: "waiting" },
      ],
    });
  });

  it("prefers Host-sanitized runtime detail over the generic action label", () => {
    const running: ExecutionStatusProjection = {
      status: "running",
      summary: "Running task: Build waitlist - running Codex task implementation.",
      active_task: {
        id: "task_running",
        status: "running",
        title: "Build waitlist",
      } as NonNullable<ExecutionStatusProjection["active_task"]>,
      runtime: {
        activity_ref: "act_run",
        current_action: "reading_files",
        current_action_detail: "Reading apps/web/src/ui/mappers/workspace-execution.ts",
        token_usage: { total_tokens: 12_400 },
      },
      updated_at: "2026-05-19T10:12:18.000Z",
    };

    expect(mapExecutionProgressPanel(running)?.steps[1]).toMatchObject({
      detailPrefix: "12.4k tokens",
      detail: "Reading apps/web/src/ui/mappers/workspace-execution.ts",
    });
  });

  it("shows a locally refreshed age only while Codex reasoning remains active", () => {
    const running: ExecutionStatusProjection = {
      status: "running",
      summary: "Running task: Build waitlist - running Codex task implementation.",
      active_task: {
        id: "task_running",
        status: "running",
        title: "Build waitlist",
      } as NonNullable<ExecutionStatusProjection["active_task"]>,
      runtime: {
        activity_ref: "act_run",
        current_action: "analyzing_task",
        current_action_detail: "Interpreting test results",
        current_action_started_at: "2026-05-19T10:12:06.000Z",
      },
      updated_at: "2026-05-19T10:12:18.000Z",
    };

    expect(
      mapExecutionProgressPanel(running, { now: "2026-05-19T10:12:18.000Z" })?.steps[1],
    ).toMatchObject({
      detail: "Interpreting test results",
      activityLabel: "Thinking for 12s",
    });
    expect(
      mapExecutionProgressPanel(running, { now: "2026-05-19T10:12:08.999Z" })?.steps[1],
    ).not.toHaveProperty("activityLabel");
    expect(
      mapExecutionProgressPanel(
        {
          ...running,
          runtime: {
            activity_ref: "act_run",
            current_action: "editing_files",
            current_action_detail: "Editing project files",
            current_action_started_at: "2026-05-19T10:12:06.000Z",
          },
        },
        { now: "2026-05-19T10:12:18.000Z" },
      )?.steps[1],
    ).not.toHaveProperty("activityLabel");
  });

  it("maps task-bound execution status into a progress panel", () => {
    const running: ExecutionStatusProjection = {
      status: "running",
      summary: "Running task: Build waitlist - running project checks.",
      active_task: {
        id: "task_running",
        status: "running",
        title: "Build waitlist",
      } as NonNullable<ExecutionStatusProjection["active_task"]>,
      updated_at: "2026-05-19T10:00:00.000Z",
    };

    const panel = mapExecutionProgressPanel(running);

    expect(panel).toMatchObject({
      key: "run:task_running",
      title: "Tenso is working on",
      summary: "Build waitlist",
      tone: "running",
      metaLabel: "Validating result",
    });
    expect(panel?.steps).toHaveLength(4);
    expect(panel?.steps).toMatchObject([
      { label: "Preparing workspace", status: "done" },
      { label: "Implementing with Codex", status: "done" },
      { label: "Validating result", status: "running" },
      { label: "Saving result", status: "waiting" },
    ]);
  });

  it("maps Scratchpad submit flow into a progress panel", () => {
    const panel = mapScratchpadSubmitProgressPanel({
      activeScratchpadRefreshFromSubmit: false,
      activeProjectContextBootstrap: false,
      activeTaskCompile: true,
      activeTaskCompileClarification: false,
      startedAt: "2026-05-19T10:00:00.000Z",
      now: "2026-05-19T10:00:41.000Z",
      runtime: {
        activity_ref: "act_task_compile",
        stage_id: "task_compile",
        token_usage: {
          input_tokens: 8_000,
          output_tokens: 1_800,
          total_tokens: 9_800,
        },
      },
    });

    expect(panel).toMatchObject({
      title: "Tenso is working on",
      metaLabel: "Compiling Worklist tasks",
    });
    expect(panel.steps).toEqual([
      {
        id: "scratchpad_submit:task_compile",
        label: "Compiling Worklist tasks",
        status: "running",
        elapsedLabel: "41s",
        metrics: ["9.8k tokens"],
      },
    ]);
  });

  it("includes reported usage during first-time project context preparation", () => {
    const panel = mapScratchpadSubmitProgressPanel({
      activeScratchpadRefreshFromSubmit: false,
      activeProjectContextBootstrap: true,
      activeTaskCompile: false,
      activeTaskCompileClarification: false,
      startedAt: "2026-05-19T10:00:00.000Z",
      now: "2026-05-19T10:00:24.000Z",
      runtime: {
        activity_ref: "act_project_context",
        stage_id: "project_context_bootstrap",
        token_usage: {
          input_tokens: 20_000,
          output_tokens: 5_000,
          total_tokens: 25_000,
        },
      },
    });

    expect(panel.steps).toEqual([
      {
        id: "scratchpad_submit:project_context",
        label: "Preparing project context",
        status: "running",
        elapsedLabel: "24s",
        detail: "Creating project context for the first time",
        metrics: ["25k tokens"],
      },
    ]);
  });

  it("keeps Scratchpad submit progress running while continuation compile is active", () => {
    const panel = mapScratchpadSubmitProgressPanel({
      activeScratchpadRefreshFromSubmit: false,
      activeProjectContextBootstrap: false,
      activeTaskCompile: true,
      activeTaskCompileClarification: true,
    });

    expect(panel).toMatchObject({
      title: "Tenso is working on",
      tone: "running",
      metaLabel: "Compiling Worklist tasks",
    });
    expect(panel.steps).toEqual([
      {
        id: "scratchpad_submit:task_compile",
        label: "Compiling Worklist tasks",
        status: "running",
      },
    ]);
  });

  it("maps Scratchpad submit clarification waits as pending progress", () => {
    const panel = mapScratchpadSubmitProgressPanel({
      activeScratchpadRefreshFromSubmit: false,
      activeProjectContextBootstrap: false,
      activeTaskCompile: false,
      activeTaskCompileClarification: true,
    });

    expect(panel).toMatchObject({
      title: "Tenso is working on",
      tone: "pending",
      metaLabel: "Needs input",
    });
    expect(panel.steps).toEqual([
      {
        id: "scratchpad_submit:task_compile",
        label: "Compiling Worklist tasks",
        status: "done",
      },
      { id: "scratchpad_submit:needs_input", label: "Needs input", status: "pending" },
    ]);
  });

  it("keeps procedure usage scoped to the active activity, including context sync", () => {
    const status: ExecutionStatusProjection = {
      status: "running",
      summary: "Synchronizing context",
      active_activity: {
        activity_ref: "act_sync",
        activity_kind: "procedure",
        workflow_kind: "context_sync",
      },
      runtime: { activity_ref: "act_sync", token_usage: { total_tokens: 8400 } },
      last_conclusion: {
        kind: "completed",
        task_id: "task_done",
        summary: "Done",
        occurred_at: "2026-05-19T10:02:00.000Z",
      },
      updated_at: "2026-05-19T10:03:00.000Z",
    };
    expect(mapExecutionProgressPanel(status)?.steps.at(-1)?.metrics).toEqual(["8.4k tokens"]);
    expect(
      mapExecutionProgressPanel({
        ...status,
        runtime: { activity_ref: "act_old_run", token_usage: { total_tokens: 123000 } },
      })?.steps.at(-1)?.metrics,
    ).toBeUndefined();
    expect(
      mapExecutionProgressPanel({ ...status, runtime: { activity_ref: "act_sync" } })?.steps.at(-1)
        ?.metrics,
    ).toBeUndefined();
  });

  it("keeps post-run context sync visible as a progress panel", () => {
    const contextSync: ExecutionStatusProjection = {
      status: "running",
      summary: "Task complete; synchronizing repository context.",
      active_activity: {
        activity_ref: "act_context_sync",
        activity_kind: "procedure",
        workflow_kind: "context_sync",
      },
      last_conclusion: {
        kind: "completed",
        summary: "Run succeeded.",
        task_id: "task_done",
        occurred_at: "2026-05-19T10:02:00.000Z",
      },
      updated_at: "2026-05-19T10:03:00.000Z",
    };

    expect(mapExecutionProgressPanel(contextSync)).toMatchObject({
      key: "context-sync:task_done",
      title: "Tenso is working on",
      tone: "running",
      metaLabel: "Synchronizing context",
      completionTarget: { kind: "task", taskId: "task_done" },
      steps: [
        { label: "Task completed", status: "done" },
        { label: "Synchronizing project context", status: "running" },
      ],
    });
  });

  it("converts active progress into a completion panel", () => {
    const panel = mapScratchpadSubmitProgressPanel({
      activeScratchpadRefreshFromSubmit: false,
      activeProjectContextBootstrap: false,
      activeTaskCompile: true,
      activeTaskCompileClarification: false,
    });

    const completedPanel = completeExecutionProgressPanel(panel, "Worklist updated.");

    expect(completedPanel).toMatchObject({
      title: "Tenso is working on",
      summary: "Worklist updated.",
      tone: "complete",
      metaLabel: "Complete",
    });
    expect(completedPanel.steps).toEqual([
      { id: "scratchpad_submit:task_compile", label: "Compiling Worklist tasks", status: "done" },
    ]);
  });

  it("maps active procedure activity to running sidebar shortcuts", () => {
    const procedureStatus: ExecutionStatusProjection = {
      status: "running",
      summary: "Refreshing Scratchpad",
      active_activity: {
        activity_ref: "act_scratchpad",
        activity_kind: "procedure",
        workflow_kind: "scratchpad_refresh",
      },
      updated_at: "2026-05-19T10:00:00.000Z",
    };

    expect(mapExecutionStatusShortcuts(procedureStatus)).toEqual([]);
    expect(mapExecutionProgressPanel(procedureStatus)).toBeNull();
  });

  it("targets reference summary procedure shortcuts at References", () => {
    const procedureStatus: ExecutionStatusProjection = {
      status: "running",
      summary: "Summarizing reference files.",
      active_activity: {
        activity_ref: "act_reference",
        activity_kind: "procedure",
        workflow_kind: "reference_summary_refresh",
      },
      updated_at: "2026-05-19T10:00:00.000Z",
    };

    expect(mapExecutionStatusShortcuts(procedureStatus)).toEqual([
      {
        key: "procedure:reference_summary_refresh",
        label: "Processing reference",
        title: "Processing reference",
        tone: "running",
        target: { kind: "references" },
      },
    ]);
  });

  it("maps every active Procedure kind into a running progress panel", () => {
    for (const workflowKind of WORKFLOW_KINDS) {
      const procedureStatus: ExecutionStatusProjection = {
        status: "running",
        summary: `Running ${workflowKind}.`,
        active_activity: {
          activity_ref: `act_${workflowKind}`,
          activity_kind: "procedure",
          workflow_kind: workflowKind,
        },
        updated_at: "2026-05-19T10:00:00.000Z",
      };

      if (workflowKind === "scratchpad_refresh") {
        expect(mapExecutionProgressPanel(procedureStatus)).toBeNull();
        continue;
      }

      expect(mapExecutionProgressPanel(procedureStatus)).toMatchObject({
        key: `procedure:${workflowKind}`,
        tone: "running",
        summary: `Running ${workflowKind}.`,
        steps: [{ status: "running" }],
      });
    }
  });

  it("maps reference summary Procedure progress to the References surface", () => {
    const procedureStatus: ExecutionStatusProjection = {
      status: "running",
      summary: "Summarizing reference files.",
      active_activity: {
        activity_ref: "act_reference",
        activity_kind: "procedure",
        workflow_kind: "reference_summary_refresh",
      },
      updated_at: "2026-05-19T10:00:00.000Z",
    };

    const panel = mapExecutionProgressPanel(procedureStatus);
    if (panel === null) {
      throw new Error("Expected reference summary progress panel");
    }

    expect(panel).toMatchObject({
      key: "procedure:reference_summary_refresh",
      title: "Tenso is working on",
      metaLabel: "Processing reference",
      completionTarget: { kind: "references" },
      completionSource: { activityRef: "act_reference" },
      steps: [{ label: "Processing reference", status: "running" }],
    });
    expect(completeExecutionProgressPanel(panel, "Reference summary updated.")).toMatchObject({
      title: "Tenso is working on",
      tone: "complete",
      steps: [{ label: "Processing reference", status: "done" }],
    });
  });

  it("only completes a visible procedure progress panel from its own terminal activity", () => {
    const procedureStatus: ExecutionStatusProjection = {
      status: "running",
      summary: "Summarizing reference files.",
      active_activity: {
        activity_ref: "act_reference",
        activity_kind: "procedure",
        workflow_kind: "reference_summary_refresh",
      },
      updated_at: "2026-05-19T10:00:00.000Z",
    };

    const panel = mapExecutionProgressPanel(procedureStatus);
    if (panel === null) {
      throw new Error("Expected reference summary progress panel");
    }

    expect(
      executionProgressPanelMatchesCompletion(panel, {
        kind: "completed",
        summary: "Reference summary updated.",
        activity_ref: "act_reference",
        occurred_at: "2026-05-19T10:00:08.000Z",
      }),
    ).toBe(true);
    expect(
      executionProgressPanelMatchesCompletion(panel, {
        kind: "completed",
        summary: "Scratchpad updated.",
        activity_ref: "act_scratchpad",
        occurred_at: "2026-05-19T10:00:16.000Z",
      }),
    ).toBe(false);
  });

  it("keeps status shortcut order pending, failed, then running", () => {
    const status: ExecutionStatusProjection = {
      status: "pending",
      summary: "Needs input",
      last_conclusion: {
        kind: "failed",
        summary: "Previous run failed",
        task_id: "task_failed",
        occurred_at: "2026-05-19T10:02:00.000Z",
      },
      updated_at: "2026-05-19T10:03:00.000Z",
    };

    expect(mapExecutionStatusShortcuts(status)).toEqual([
      {
        key: "pending",
        label: "Needs input",
        title: "Needs input",
        tone: "pending",
        target: { kind: "clarification" },
      },
      {
        key: "failed",
        label: "Run failed",
        tone: "failed",
        target: { kind: "task", taskId: "task_failed" },
      },
    ]);
  });
});
