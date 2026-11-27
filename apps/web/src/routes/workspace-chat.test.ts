import { describe, expect, it, vi } from "vitest";

import type { ExecutionStatusProjection } from "@tutti/api-client";
import {
  createClarificationRoundRef,
  createRelayAccountRef,
  createRelayClientSessionId,
  createRelayMembershipRef,
  createRelayProjectRef,
  relayProjectRouteSegment,
} from "@tutti/shared/ids";

import {
  executionActivities,
  hasActiveWorkflow,
  hasBlockingForegroundActivity,
  invalidateHostQueries,
  invalidateRelayQueries,
  queryKeys,
  statusShortcutTargetPath,
  workspaceChatMessagePath,
} from "./shared.js";
import { mapWorkspaceAuthorProfiles, mapWorkspaceMembersFromPresence } from "./workspace-chat.js";

describe("Workspace status shortcut navigation", () => {
  const relayProjectRef = createRelayProjectRef();
  const routeSegment = relayProjectRouteSegment(relayProjectRef);

  it("maps status shortcut targets through shared workspace paths", () => {
    expect(
      statusShortcutTargetPath(relayProjectRef, {
        key: "reference",
        label: "Processing reference",
        tone: "running",
        target: { kind: "references" },
      }),
    ).toBe(`/projects/${routeSegment}/references`);

    expect(
      statusShortcutTargetPath(relayProjectRef, {
        key: "worklist",
        label: "Recovering workspace",
        tone: "running",
        target: { kind: "worklist" },
      }),
    ).toBe(`/projects/${routeSegment}/worklist`);

    expect(
      statusShortcutTargetPath(relayProjectRef, {
        key: "task",
        label: "Run failed",
        tone: "failed",
        target: { kind: "task", taskId: "task_01ARZ3NDEKTSV4RRFFQ69G5FAV" },
      }),
    ).toBe(`/projects/${routeSegment}/worklist?task=task_01ARZ3NDEKTSV4RRFFQ69G5FAV`);

    expect(
      statusShortcutTargetPath(relayProjectRef, {
        key: "scratchpad",
        label: "Refreshing Scratchpad",
        tone: "running",
        target: { kind: "scratchpad" },
      }),
    ).toBe(`/projects/${routeSegment}/workspace`);

    expect(
      statusShortcutTargetPath(relayProjectRef, {
        key: "pending",
        label: "Needs input",
        tone: "pending",
        target: { kind: "clarification" },
      }),
    ).toBe(`/projects/${routeSegment}/workspace`);

    expect(
      statusShortcutTargetPath(relayProjectRef, {
        key: "approval",
        label: "Needs input",
        tone: "pending",
        target: { kind: "approval" },
      }),
    ).toBe(`/projects/${routeSegment}/workspace`);
  });

  it("builds chat message anchor paths", () => {
    expect(workspaceChatMessagePath(relayProjectRef, "msg_01ARZ3NDEKTSV4RRFFQ69G5FAV")).toBe(
      `/projects/${routeSegment}/workspace?message=msg_01ARZ3NDEKTSV4RRFFQ69G5FAV`,
    );
  });
});

describe("workspace execution activity helpers", () => {
  it("reads active_activities while preserving active_activity fallback", () => {
    const backgroundOnly: ExecutionStatusProjection = {
      status: "running",
      summary: "Refreshing Scratchpad.",
      active_activity: {
        activity_ref: "act_scratchpad",
        activity_kind: "procedure",
        workflow_kind: "scratchpad_refresh",
        lane: "scratchpad_background",
      },
      active_activities: [
        {
          activity_ref: "act_scratchpad",
          activity_kind: "procedure",
          workflow_kind: "scratchpad_refresh",
          lane: "scratchpad_background",
        },
      ],
      updated_at: "2026-05-19T10:00:00.000Z",
    };
    const legacyForeground: ExecutionStatusProjection = {
      status: "running",
      summary: "Compiling Worklist.",
      active_activity: {
        activity_ref: "act_task_compile",
        activity_kind: "procedure",
        workflow_kind: "task_compile",
      },
      updated_at: "2026-05-19T10:00:00.000Z",
    };

    expect(executionActivities(backgroundOnly)).toHaveLength(1);
    expect(hasActiveWorkflow(backgroundOnly, "scratchpad_refresh")).toBe(true);
    expect(hasActiveWorkflow(backgroundOnly, "scratchpad_refresh", "foreground")).toBe(false);
    expect(hasBlockingForegroundActivity(backgroundOnly)).toBe(false);
    expect(hasBlockingForegroundActivity(legacyForeground)).toBe(true);
  });

  it("treats active Runs and pending clarification as scheduler blockers", () => {
    const runAndBackgroundRefresh: ExecutionStatusProjection = {
      status: "running",
      summary: "Running task.",
      active_activity: {
        activity_ref: "act_run",
        activity_kind: "run",
      },
      active_activities: [
        {
          activity_ref: "act_run",
          activity_kind: "run",
        },
        {
          activity_ref: "act_scratchpad",
          activity_kind: "procedure",
          workflow_kind: "scratchpad_refresh",
          lane: "scratchpad_background",
        },
      ],
      updated_at: "2026-05-19T10:00:00.000Z",
    };
    const pendingClarification: ExecutionStatusProjection = {
      status: "pending",
      summary: "Needs input.",
      blocked_by: {
        kind: "clarification",
        thread_id: "clar_thread_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        round_id: "clar_round_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      },
      updated_at: "2026-05-19T10:00:00.000Z",
    };

    expect(hasBlockingForegroundActivity(runAndBackgroundRefresh)).toBe(true);
    expect(hasBlockingForegroundActivity(pendingClarification)).toBe(true);
  });
});

describe("workspace chat members", () => {
  it("maps Relay presence members into Chat header avatars", () => {
    const currentAccountRef = createRelayAccountRef();
    const secondAccountRef = createRelayAccountRef();
    const currentAvatar = { kind: "initials" as const, initials: "SF", color: "green" as const };
    const secondAvatar = { kind: "initials" as const, initials: "AL", color: "blue" as const };

    expect(
      mapWorkspaceMembersFromPresence({
        account: {
          account_ref: currentAccountRef,
          display_name: "Shawn Fey",
          avatar: currentAvatar,
        },
        presence: {
          online_count: 2,
          observed_at: "2026-07-02T10:00:00.000Z",
          members: [],
          sample_members: [
            {
              account_ref: currentAccountRef,
              display_name: "Shawn Fey",
              avatar: currentAvatar,
              client_session_id: createRelayClientSessionId(),
              last_seen_at: "2026-07-02T10:00:00.000Z",
            },
            {
              account_ref: secondAccountRef,
              display_name: "Alex Lee",
              avatar: secondAvatar,
              client_session_id: createRelayClientSessionId(),
              last_seen_at: "2026-07-02T10:00:00.000Z",
            },
          ],
        },
      }),
    ).toEqual([
      { key: currentAccountRef, displayName: "Shawn Fey", avatar: currentAvatar },
      { key: secondAccountRef, displayName: "Alex Lee", avatar: secondAvatar },
    ]);
  });

  it("falls back to the current session account before presence loads", () => {
    const accountRef = createRelayAccountRef();
    const avatar = { kind: "initials" as const, initials: "SF", color: "green" as const };

    expect(
      mapWorkspaceMembersFromPresence({
        account: {
          account_ref: accountRef,
          display_name: "Shawn Fey",
          avatar,
        },
      }),
    ).toEqual([{ key: accountRef, displayName: "Shawn Fey", avatar }]);
  });

  it("keeps known offline message authors in the Chat header member avatars", () => {
    const currentAccountRef = createRelayAccountRef();
    const offlineAccountRef = createRelayAccountRef();
    const currentAvatar = { kind: "initials" as const, initials: "SF", color: "green" as const };
    const offlineAvatar = { kind: "initials" as const, initials: "ML", color: "yellow" as const };

    expect(
      mapWorkspaceMembersFromPresence({
        account: {
          account_ref: currentAccountRef,
          display_name: "Shawn Fey",
          avatar: currentAvatar,
        },
        presence: {
          online_count: 1,
          observed_at: "2026-07-02T10:00:00.000Z",
          members: [],
          sample_members: [
            {
              account_ref: currentAccountRef,
              display_name: "Shawn Fey",
              avatar: currentAvatar,
              client_session_id: createRelayClientSessionId(),
              last_seen_at: "2026-07-02T10:00:00.000Z",
            },
          ],
        },
        messages: [
          {
            id: "msg_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            scope: { kind: "main_chat" },
            author: {
              kind: "human",
              ref: offlineAccountRef,
              display_name: "Mina Lee",
              avatar: offlineAvatar,
            },
            message_kind: "user_text",
            body: "I am offline now.",
            created_at: "2026-07-02T09:50:00.000Z",
          },
        ],
      }),
    ).toEqual([
      { key: currentAccountRef, displayName: "Shawn Fey", avatar: currentAvatar },
      { key: offlineAccountRef, displayName: "Mina Lee", avatar: offlineAvatar },
    ]);
  });

  it("uses Relay project members for Chat header avatars even when they are offline", () => {
    const currentAccountRef = createRelayAccountRef();
    const offlineAccountRef = createRelayAccountRef();
    const currentAvatar = { kind: "initials" as const, initials: "SF", color: "green" as const };
    const offlineAvatar = { kind: "initials" as const, initials: "ML", color: "yellow" as const };

    expect(
      mapWorkspaceMembersFromPresence({
        account: {
          account_ref: currentAccountRef,
          display_name: "Shawn Fey",
          avatar: currentAvatar,
        },
        presence: {
          online_count: 1,
          observed_at: "2026-07-02T10:00:00.000Z",
          sample_members: [],
          members: [
            {
              account_ref: currentAccountRef,
              display_name: "Shawn Fey",
              avatar: currentAvatar,
              membership_ref: createRelayMembershipRef(),
              label: "owner",
              joined_at: "2026-07-02T09:00:00.000Z",
              online: true,
            },
            {
              account_ref: offlineAccountRef,
              display_name: "Mina Lee",
              avatar: offlineAvatar,
              membership_ref: createRelayMembershipRef(),
              label: "member",
              joined_at: "2026-07-02T09:05:00.000Z",
              online: false,
            },
          ],
        },
      }),
    ).toEqual([
      { key: currentAccountRef, displayName: "Shawn Fey", avatar: currentAvatar },
      { key: offlineAccountRef, displayName: "Mina Lee", avatar: offlineAvatar },
    ]);
  });

  it("maps project member online state into message author profiles", () => {
    const currentAccountRef = createRelayAccountRef();
    const offlineAccountRef = createRelayAccountRef();
    const secondAccountRef = createRelayAccountRef();
    const currentAvatar = { kind: "initials" as const, initials: "SF", color: "green" as const };
    const offlineAvatar = { kind: "initials" as const, initials: "ML", color: "yellow" as const };
    const secondAvatar = { kind: "initials" as const, initials: "AL", color: "blue" as const };

    expect(
      mapWorkspaceAuthorProfiles({
        account: {
          account_ref: currentAccountRef,
          display_name: "Shawn Fey",
          avatar: currentAvatar,
        },
        presence: {
          online_count: 1,
          observed_at: "2026-07-02T10:00:00.000Z",
          members: [
            {
              account_ref: offlineAccountRef,
              display_name: "Mina Lee",
              avatar: offlineAvatar,
              membership_ref: createRelayMembershipRef(),
              label: "member",
              joined_at: "2026-07-02T09:05:00.000Z",
              online: false,
            },
          ],
          sample_members: [
            {
              account_ref: secondAccountRef,
              display_name: "Alex Lee",
              avatar: secondAvatar,
              client_session_id: createRelayClientSessionId(),
              last_seen_at: "2026-07-02T10:00:00.000Z",
            },
          ],
        },
      }),
    ).toEqual({
      [currentAccountRef]: { avatar: currentAvatar, online: true, displayName: "Shawn Fey" },
      [offlineAccountRef]: { avatar: offlineAvatar, online: false, displayName: "Mina Lee" },
      [secondAccountRef]: { avatar: secondAvatar, online: true, displayName: "Alex Lee" },
    });
  });

  it("invalidates the project presence query from Relay metadata events", () => {
    const relayProjectRef = createRelayProjectRef();
    const invalidateQueries = vi.fn();
    const client = { invalidateQueries } as unknown as Parameters<typeof invalidateRelayQueries>[0];

    invalidateRelayQueries(client, [
      { kind: "project_presence", relay_project_ref: relayProjectRef },
    ]);

    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: queryKeys.projectPresence(relayProjectRef),
    });
  });

  it("invalidates timeline projection when clarification records change", () => {
    const relayProjectRef = createRelayProjectRef();
    const roundId = createClarificationRoundRef();
    const invalidateQueries = vi.fn();
    const client = { invalidateQueries } as unknown as Parameters<typeof invalidateHostQueries>[0];

    invalidateHostQueries(client, relayProjectRef, [{ kind: "clarification", round_id: roundId }]);

    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: queryKeys.activeClarification(relayProjectRef),
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: queryKeys.projectTimeline(relayProjectRef),
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: queryKeys.clarificationRoundMessages(relayProjectRef, roundId),
    });
  });
});
