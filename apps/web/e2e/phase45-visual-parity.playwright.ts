import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { curatedSkillCatalog as marketCatalog } from "@tutti/shared/domain";

import { expect, test, type Page, type Route, type Locator } from "@playwright/test";
import type { ChatRequestStatus } from "@tutti/shared/schemas/api";
import type { ExecutionStatusProjection } from "@tutti/api-client";

const relayProjectRef = "relay_project_01K6NW6J2J9VEJ2FDE9YFSJZ9A";
const now = "2026-05-19T06:20:00.000Z";
const artifactPreviewBootstrapUrl =
  "http://artifact-phase45.preview.localhost:4370/__tutti_preview_bootstrap#token=phase45-preview-capability";
const longAuthorId = "member_01KRZ2ABGSKWFTD1MNRG6GMR2F_phase45_review_account";
const webPort = Number(process.env.TUTTI_WEB_PLAYWRIGHT_PORT ?? 4382);
const corsHeaders = {
  "access-control-allow-credentials": "true",
  "access-control-allow-headers": "content-type",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-origin": `http://127.0.0.1:${webPort}`,
};
const artifactInspectorBridgeSource = readFileSync(
  new URL("../../../packages/artifact-inspector/dist/bridge.js", import.meta.url),
  "utf8",
);

// WebKit's intercepted classic-script loader can misparse this minified bundle;
// the identical bytes load correctly over HTTP. Exercise the real script loader.
const artifactBridgeServer = createServer((request, response) => {
  if (request.method !== "GET" || request.url !== "/bridge.js") {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
  response.end(artifactInspectorBridgeSource);
});
let artifactBridgeSourceUrl: string | undefined;
test.beforeAll(async ({ browserName }) => {
  if (browserName !== "webkit") return;
  await new Promise<void>((resolve, reject) => {
    artifactBridgeServer.once("error", reject);
    artifactBridgeServer.listen(0, "127.0.0.1", () => {
      artifactBridgeServer.removeListener("error", reject);
      resolve();
    });
  });
  artifactBridgeSourceUrl = `http://127.0.0.1:${(artifactBridgeServer.address() as AddressInfo).port}/bridge.js`;
});
test.afterAll(async () => {
  if (!artifactBridgeServer.listening) return;
  await new Promise<void>((resolve, reject) =>
    artifactBridgeServer.close((error) => (error ? reject(error) : resolve())),
  );
});

type MockMode = "signed_out" | "signed_in";
type MockArtifactMode = "not_declared" | "invalid" | "static" | "server" | "updating";

type MockDesktopEntryContinuationState = {
  sealedPayload?: {
    iv: string;
    ciphertext: string;
  };
};

type MockMessage = {
  id: string;
  scope: { kind: "main_chat" };
  author: {
    kind: "human" | "agent";
    ref: string;
    display_name: string;
  };
  message_kind: "user_text" | "agent_text";
  body: string;
  refs?: Record<string, unknown>;
  created_at: string;
};

const ulidAlphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function mockMessageId(index: number): string {
  let value = Math.max(0, Math.floor(index));
  let suffix = "";
  for (let position = 0; position < 5; position += 1) {
    suffix = `${ulidAlphabet[value % ulidAlphabet.length]}${suffix}`;
    value = Math.floor(value / ulidAlphabet.length);
  }
  return `msg_01K6NW6J2J9VEJ2FDE9YF${suffix}`;
}

function chatHistoryMessages(count: number): MockMessage[] {
  return Array.from(
    { length: count },
    (_, index): MockMessage => ({
      id: mockMessageId(index + 1),
      scope: { kind: "main_chat" },
      author: {
        kind: "human",
        ref: account().account_ref,
        display_name: longAuthorId,
      },
      message_kind: "user_text",
      body:
        index === 0
          ? "Welcome to tutti-default. This is the first canonical message."
          : `Chat history message ${index + 1}. This line keeps the message stream tall enough to scroll.`,
      created_at: new Date(Date.parse(now) + index * 1_000).toISOString(),
    }),
  );
}

function artifactFeedbackMessage(options: {
  previewGeneration: string;
  dynamicTargetMissing?: boolean;
}): MockMessage {
  const target = options.dynamicTargetMissing
    ? {
        snapshot: {
          element_kind: "control",
          tag_name: "button",
          role: "button",
          accessible_name: "Send invitation",
          context: [{ tag_name: "div", role: "dialog", accessible_name: "Invite people" }],
        },
        anchor: {
          version: 1,
          stable_attributes: { id: "send-invitation" },
          semantic_path: [
            { role: "dialog", accessible_name: "Invite people" },
            { role: "button", accessible_name: "Send invitation" },
          ],
          selector_path: [{ root: "document", selector: "#send-invitation" }],
        },
        fallback_context: {
          snapshot: {
            element_kind: "control",
            tag_name: "button",
            role: "button",
            accessible_name: "Open invite",
            context: [],
          },
          anchor: {
            version: 1,
            stable_attributes: { id: "invite-trigger" },
            semantic_path: [{ role: "button", accessible_name: "Open invite" }],
            selector_path: [{ root: "document", selector: "#invite-trigger" }],
          },
        },
      }
    : {
        snapshot: {
          element_kind: "control",
          tag_name: "button",
          role: "button",
          accessible_name: "Invite",
          context: [{ tag_name: "div", role: "toolbar", accessible_name: "Member actions" }],
        },
        anchor: {
          version: 1,
          stable_attributes: { id: "invite-button" },
          semantic_path: [
            { role: "toolbar", accessible_name: "Member actions" },
            { role: "button", accessible_name: "Invite" },
          ],
          selector_path: [{ root: "document", selector: "#invite-button" }],
        },
      };
  return {
    id: mockMessageId(1),
    scope: { kind: "main_chat" },
    author: {
      kind: "human",
      ref: account().account_ref,
      display_name: longAuthorId,
    },
    message_kind: "user_text",
    body: "Make the invitation action easier to notice.",
    refs: {
      artifact_feedback: {
        kind: "artifact_feedback",
        version: 1,
        preview_generation: options.previewGeneration,
        artifact_title: "Landing Page",
        inspector_version: 1,
        summary: "Clarify the invitation flow.",
        annotations: [
          {
            document_url: "/__tutti_preview_bootstrap",
            comment: "Make the invitation action easier to notice.",
            target,
          },
        ],
      },
    },
    created_at: now,
  };
}

function json(body: unknown) {
  return {
    contentType: "application/json",
    headers: corsHeaders,
    body: JSON.stringify(body),
  };
}

function account() {
  return {
    account_ref: "acct_phase45_mock",
    email: "phase45@example.test",
    display_name: "Phase Shot",
    profile_complete: true,
    avatar: { kind: "initials", initials: "PS", color: "green" },
  };
}

function membership() {
  return {
    membership_ref: "membership_phase45_mock",
    relay_project_ref: relayProjectRef,
    label: "member",
    joined_at: now,
  };
}

function relayProject() {
  return {
    relay_project_ref: relayProjectRef,
    display_name: "tutti-default",
    host_status: "online",
  };
}

function providerConfig() {
  return {
    status: "configured",
    provider: "openai",
    auth_kind: "api_key",
    redacted_key: "sk-proj...mock",
    default_model: "gpt-5.5",
    validated_at: now,
  };
}

function providerUsage() {
  const totals = {
    input_tokens: 10000,
    cached_input_tokens: 1000,
    output_tokens: 2345,
    reasoning_output_tokens: 1000,
    total_tokens: 12345,
    event_count: 3,
  };
  return {
    total_tokens: 12345,
    totals,
    by_source: [],
    by_model: [],
    recent_windows: { today: totals, last_7_days: totals, last_30_days: totals },
  };
}

function projectTimeline() {
  const emptyUsage = {
    input_tokens: 0,
    cached_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 0,
    event_count: 0,
  };

  return {
    generated_at: now,
    usage_overview: {
      total_tokens: 0,
      totals: emptyUsage,
      by_source: [],
      by_model: [],
      recent_windows: {
        today: emptyUsage,
        last_7_days: emptyUsage,
        last_30_days: emptyUsage,
      },
    },
    items: Array.from({ length: 40 }, (_, index) => ({
      id: `task_update:phase45_timeline_${index}`,
      kind: "task_update",
      occurred_at: new Date(Date.parse(now) - index * 60_000).toISOString(),
      title: "Trace Timeline score behavior",
      task_id: "task_phase45_timeline",
      task_title: "Trace Timeline score behavior",
      status: "completed",
      update_state: "completed",
      ...(index === 0
        ? {
            trace_card: {
              tone: "success",
              origin: {
                title: "Submitted Scratchpad",
                summary: "The accepted task came from the latest project discussion.",
                source_count: 2,
                snippets: [
                  {
                    message_id: mockMessageId(9_001),
                    author: "Ada",
                    body: "Keep the Timeline audit compact.",
                    created_at: now,
                  },
                  {
                    message_id: mockMessageId(9_002),
                    author: "Lin",
                    body: "Keep task evidence expandable.",
                    created_at: now,
                  },
                ],
              },
              decisions: [
                { title: "Consensus", summary: "Keep task context visible." },
                { title: "Task change", summary: "Show the final result." },
                { title: "Constraint", summary: "Keep evidence readable." },
                { title: "Follow-up", summary: "Hide raw ledger fields." },
              ],
              contract: {
                goal: "Keep the Timeline audit surface readable.",
                scope: [
                  "Show task context.",
                  "Show the result.",
                  "Show verification.",
                  "Show promotion.",
                  "Expand longer scope lists.",
                  "Avoid nested cards.",
                ],
              },
              result: { summary: "Timeline score behavior is traceable." },
              changes: {
                items: Array.from({ length: 7 }, (_, changeIndex) => ({
                  status: changeIndex === 0 ? "added" : "modified",
                  path: `src/timeline-change-${changeIndex + 1}.ts`,
                })),
                total_count: 7,
                truncated: false,
              },
              verification: {
                checks: "skipped",
                skip_reason_code: "no_validation_command_found",
                skip_reason_summary: "No safe validation scripts were found.",
              },
              promotion: {
                status: "promoted",
                commit_oid: "abc1234",
                commit_short_oid: "abc1234",
                summary: "Promoted by fast-forward after checks.",
              },
              links: [],
            },
          }
        : {}),
    })),
  };
}

function messageCursor(index: number): string {
  return `mock-message-offset:${index}`;
}

function messageCursorOffset(cursor: string | null, fallback: number): number {
  if (cursor === null || !cursor.startsWith("mock-message-offset:")) {
    return fallback;
  }
  const offset = Number(cursor.slice("mock-message-offset:".length));
  return Number.isInteger(offset) ? offset : fallback;
}

function messageWindow(messages: MockMessage[], requestUrl?: URL) {
  const orderedMessages = [...messages].sort((left, right) =>
    `${left.created_at}:${left.id}`.localeCompare(`${right.created_at}:${right.id}`),
  );
  const requestedLimit = Number(requestUrl?.searchParams.get("limit") ?? 50);
  const limit = Number.isInteger(requestedLimit) ? Math.min(100, Math.max(1, requestedLimit)) : 50;
  const before = requestUrl?.searchParams.get("before") ?? null;
  const after = requestUrl?.searchParams.get("after") ?? null;
  const around = requestUrl?.searchParams.get("around") ?? null;
  const anchor = requestUrl?.searchParams.get("anchor") ?? null;
  let start = Math.max(0, orderedMessages.length - limit);

  if (before !== null) {
    const end = Math.min(orderedMessages.length, messageCursorOffset(before, 0));
    start = Math.max(0, end - limit);
  } else if (after !== null) {
    start = Math.min(orderedMessages.length, messageCursorOffset(after, orderedMessages.length));
  } else if (around !== null) {
    const targetIndex = orderedMessages.findIndex((message) => message.id === around);
    if (targetIndex >= 0) {
      start = Math.max(0, targetIndex - Math.floor(limit / 2));
      start = Math.min(start, Math.max(0, orderedMessages.length - limit));
    }
  } else if (anchor === "start") {
    start = 0;
  }

  const end =
    before !== null
      ? Math.min(orderedMessages.length, messageCursorOffset(before, 0))
      : Math.min(orderedMessages.length, start + limit);
  const hasOlder = start > 0;
  const hasNewer = end < orderedMessages.length;
  return {
    items: orderedMessages.slice(start, end),
    window: {
      has_older: hasOlder,
      has_newer: hasNewer,
      limit,
      ...(hasOlder ? { older_cursor: messageCursor(start) } : {}),
      ...(hasNewer ? { newer_cursor: messageCursor(end) } : {}),
    },
  };
}

function scratchpad() {
  return {
    id: "current",
    state: "ready",
    topic: "Phase 4.5 visual parity",
    background_summary: "Runtime pages follow the design samples.",
    current_consensus: ["Split components preserve sample classes."],
    open_questions: ["Manual visual acceptance remains pending."],
    task_changes: ["Static visual parity is now automated."],
    updated_at: now,
    receipts: [],
  };
}

function worklist() {
  return {
    modules: [
      {
        module: {
          id: "task_module_phase45_mock",
          name: "Implementation",
          summary: "Visual parity tasks",
          order: 1,
          archived: false,
          created_at: now,
          updated_at: now,
        },
        tasks: [
          {
            id: "task_phase45_static_check",
            module_id: "task_module_phase45_mock",
            title: "Static visual parity check",
            summary: "Compare runtime component classes against design samples.",
            status: "done",
            order: 1,
            created_from_workflow_ref: "workflow_phase45_mock",
            created_at: now,
            updated_at: now,
          },
          {
            id: "task_phase45_follow_up",
            module_id: "task_module_phase45_mock",
            title: "Review Worklist page route",
            summary: "Open the full Worklist route and inspect task detail.",
            status: "todo",
            order: 2,
            created_from_workflow_ref: "workflow_phase45_mock",
            created_at: now,
            updated_at: now,
          },
        ],
      },
    ],
    updated_at: now,
  };
}

function taskDetail() {
  const task = worklist().modules[0]?.tasks[0];

  return {
    task,
    detail: {
      task_id: task?.id,
      contract: {
        goal: "Keep runtime pages aligned with design samples.",
        scope: ["Class structure", "Core page layout"],
        constraints: ["Do not create page-local visual systems."],
        acceptance: ["Runtime markup includes the sample classes."],
      },
      result: {
        latest_run_result_id: "run_result_phase45_mock",
        result_kind: "finished",
        outcome: "completed",
        summary: "Visual parity check passed.",
        checks: "passed",
        docs: "checked_no_change",
        updated_at: now,
      },
      updated_at: now,
    },
  };
}

function taskRunResults() {
  const task = worklist().modules[0]?.tasks[0];

  return {
    items: [
      {
        id: "run_result_phase45_mock",
        activity_ref: "activity_phase45_mock",
        task_id: task?.id,
        run_lineage: { attempt: 1, kind: "initial" },
        result_kind: "finished",
        outcome: "completed",
        summary: "Visual parity check passed.",
        checks: "passed",
        docs: "checked_no_change",
        created_at: now,
      },
    ],
    page: {
      has_more: false,
      limit: 50,
    },
  };
}

function retryWorklist(retried: boolean) {
  const projection = worklist();
  const task = projection.modules[0]?.tasks[0];
  if (task !== undefined) {
    task.status = retried ? "running" : "failed";
    (task as typeof task & { latest_run_result_id: string }).latest_run_result_id =
      "run_result_phase45_failed";
  }
  return projection;
}

function retryTaskDetail(retried: boolean) {
  const task = retryWorklist(retried).modules[0]?.tasks[0];
  return {
    task,
    detail: {
      task_id: task?.id,
      contract: {
        goal: "Recover the failed visual parity task.",
        scope: ["Class structure", "Core page layout"],
      },
      result: {
        latest_run_result_id: "run_result_phase45_failed",
        result_kind: "failed",
        summary: "The visual parity check failed.",
        error_code: "checks_failed",
        failure: { code: "checks_failed", phase: "validating" },
        retryable: false,
        retry_action: retried ? "retried" : "retryable",
        updated_at: now,
      },
      updated_at: now,
    },
  };
}

function retryTaskRunResults(retried: boolean) {
  return {
    items: [
      {
        id: "run_result_phase45_failed",
        activity_ref: "activity_phase45_failed",
        task_id: "task_phase45_static_check",
        run_lineage: { attempt: 1, kind: "initial" },
        result_kind: "failed",
        summary: "The visual parity check failed.",
        error_code: "checks_failed",
        failure: { code: "checks_failed", phase: "validating" },
        retryable: false,
        retry_action: retried ? "retried" : "retryable",
        created_at: now,
      },
    ],
    page: { has_more: false, limit: 50 },
  };
}

function executionStatus() {
  return {
    status: "idle",
    summary: "Idle",
    updated_at: now,
  };
}

function activeApproval() {
  return {
    state: "pending",
    request: {
      approval_id: "approval_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      request_kind: "command_execution",
      title: "Approve command",
      summary: "Codex wants to install the dependencies required by this task.",
      reason: "The package lock needs to be updated before implementation can continue.",
      requested_at: now,
      command: {
        text: "npm install",
        cwd_label: "project root",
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
  };
}

function bootstrap(
  messages: MockMessage[],
  executionStatusProjection: unknown = executionStatus(),
  activeApprovalProjection: unknown = { state: "none" },
  membershipLabel: "owner" | "member" = "member",
  providerConfigProjection: ReturnType<typeof providerConfig> = providerConfig(),
  artifactFeedback = false,
  requestStatus = false,
  completedResults = false,
) {
  return {
    generated_at: now,
    event_cursor: "evt_phase45_initial",
    workspace: {
      project: {
        project_id: "project_phase45_mock",
        display_name: "tutti-default",
        identity_source: "git_config",
      },
      server: {
        version: "0.0.0",
        started_at: now,
        mode: "development",
      },
      repo: {
        mainline_branch: "tutti/mainline",
        mainline_timeline: { entries: [] },
        mainline_clean: true,
      },
      relay: {
        status: "connected",
        relay_url: "http://127.0.0.1:4370",
        join_url: `http://127.0.0.1:4370/join/phase45-visible`,
        join_url_visibility: "visible_once",
        join_token_reusable: true,
      },
      provider: {
        status: "configured",
        provider: "openai",
      },
      capabilities: {
        official_connectors_v1: true,
        ...(completedResults ? { completed_results_v1: true } : {}),
        ...(requestStatus ? { request_status_v1: true } : {}),
        sse: false,
        relay_join: true,
        repo_viewer: false,
        provider_config_query: true,
        provider_model_update: true,
        browser_secret_write: false,
        task_auto_scheduler: false,
        task_run_now_scheduler: true,
        clarification: false,
        ...(artifactFeedback ? { artifact_feedback: true } : {}),
      },
    },
    session: {
      account: {
        account_ref: account().account_ref,
        display_name: account().display_name,
        avatar: account().avatar,
      },
      membership: {
        label: membershipLabel,
        relay_project_ref: relayProjectRef,
        joined_at: now,
      },
      client_session: {
        client_session_id: "client_session_phase45_mock",
        transport: "relay_tunnel",
        connected_at: now,
      },
    },
    provider_config: providerConfigProjection,
    snapshots: {
      main_chat: messageWindow(messages),
      scratchpad: scratchpad(),
      worklist: worklist(),
      active_approval: activeApprovalProjection,
      execution_status: executionStatusProjection,
    },
  };
}

async function fulfillSse(route: Route): Promise<void> {
  const ready = {
    event_id: "evt_phase45_ready",
    event_type: "connection.ready",
    payload: {
      server_time: now,
      current_event_cursor: "evt_phase45_ready",
      replay: {
        status: "not_requested",
        replayed_event_count: 0,
      },
      retry_after_ms: 1000,
      replay_window: {
        retention_ms: 60_000,
        max_events: 100,
      },
    },
  };

  await route.fulfill({
    status: 200,
    headers: {
      ...corsHeaders,
      "cache-control": "no-cache",
      "content-type": "text/event-stream",
    },
    body: `event: connection.ready\ndata: ${JSON.stringify(ready)}\n\n`,
  });
}

async function installMockApi(
  page: Page,
  mode: MockMode,
  options: {
    artifactBridge?: boolean;
    artifactFeedback?: boolean;
    artifactGeneration?: string;
    artifactMode?: MockArtifactMode;
    activeApprovalProjection?: unknown;
    desktopEntryContinuation?: MockDesktopEntryContinuationState;
    executionStatusProjection?: unknown;
    messages?: MockMessage[];
    requestStatus?: boolean;
    completedResults?: boolean;
    joinDisposition?: "joined" | "already_member";
    membershipLabel?: "owner" | "member";
    manualRetryFixture?: boolean;
    retryResponseLost?: boolean;
    messagePageDelayMs?: number;
    recentProjects?: unknown[];
    scratchpadProjection?: unknown;
    workspaceBootstrapError?: "unauthorized" | "relay_session_invalid";
    worklistSubmitDisposition?: unknown;
  } = {},
): Promise<{
  artifactFeedbackRequests: unknown[];
  artifactLeaseRequests: string[];
  artifactPreviewSessionRequests: string[];
  desktopEntryContinuationCreateRequests: string[];
  desktopEntryContinuationReadRequests: string[];
  messageGetRequests: string[];
  providerModelDiscoveryRequests: string[];
  providerModelUpdateRequests: string[];
  schedulerRunNowRequests: string[];
  retryTaskRequests: string[];
  worklistSubmitRequests: string[];
}> {
  const artifactFeedbackRequests: unknown[] = [];
  const artifactLeaseRequests: string[] = [];
  const artifactPreviewSessionRequests: string[] = [];
  const desktopEntryContinuationCreateRequests: string[] = [];
  const desktopEntryContinuationReadRequests: string[] = [];
  const messageGetRequests: string[] = [];
  const providerModelDiscoveryRequests: string[] = [];
  const providerModelUpdateRequests: string[] = [];
  const schedulerRunNowRequests: string[] = [];
  const retryTaskRequests: string[] = [];
  const worklistSubmitRequests: string[] = [];
  let artifactPreviewReady = false;
  const artifactPreviewGeneration = options.artifactGeneration ?? "artifact_preview_1";
  let desktopEntryContinuationIssueIndex = 0;
  let currentProviderConfig = providerConfig();
  let retryStarted = false;
  const messages: MockMessage[] =
    options.messages === undefined
      ? [
          {
            id: mockMessageId(1),
            scope: { kind: "main_chat" },
            author: {
              kind: "human",
              ref: account().account_ref,
              display_name: longAuthorId,
            },
            message_kind: "user_text",
            body: "Initial visual parity smoke.",
            created_at: now,
          },
        ]
      : [...options.messages];
  if (options.manualRetryFixture === true) {
    messages.push({
      id: mockMessageId(messages.length + 1),
      scope: { kind: "main_chat" },
      author: { kind: "agent", ref: "tutti", display_name: "Tenso" },
      message_kind: "agent_text",
      body: "Task failed",
      refs: {
        scratchpad_source: "exclude",
        task_result: {
          kind: "task_result",
          status: "failed",
          title: "Task failed",
          task_id: "task_phase45_static_check",
          task_title: "Static visual parity check",
          result_key: "task-result:failed:task_phase45_static_check:run_result_phase45_failed",
          summary: "The visual parity check failed.",
          latest_run_result_id: "run_result_phase45_failed",
          retry_action: "retryable",
          error_code: "checks_failed",
          failure: { code: "checks_failed", phase: "validating" },
        },
      },
      created_at: now,
    });
  }

  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === "http://127.0.0.1:4399" && url.pathname === "/console") {
      await route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<!doctype html><title>Local Console</title><h1>Local Console handoff</h1>",
      });
      return;
    }
    if (url.hostname === "artifact-phase45.preview.localhost") {
      if (url.pathname === "/.tutti/artifact-inspector/v1/bridge.js") {
        if (artifactBridgeSourceUrl) {
          await route.continue({ url: artifactBridgeSourceUrl });
        } else {
          await route.fulfill({
            status: 200,
            contentType: "text/javascript",
            body: artifactInspectorBridgeSource,
          });
        }
        return;
      }
      const bridge =
        options.artifactBridge === false
          ? ""
          : `<script src="/.tutti/artifact-inspector/v1/bridge.js" data-tutti-inspector-bridge="1" data-tutti-controller-origins='["http://127.0.0.1:${webPort}"]'></script>`;
      await route.fulfill({
        status: 200,
        contentType: "text/html",
        headers: {
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
        },
        body: `<!doctype html>
          <html>
            <head>
              <title>Isolated Artifact Preview</title>
              ${bridge}
              <style>
                body { font-family: sans-serif; padding: 32px; }
                section { border: 1px solid #bbb; padding: 24px; }
                [role="toolbar"] { background: #f4f4f4; padding: 16px; }
                button { padding: 10px 16px; }
              </style>
            </head>
            <body>
              <h1>Artifact preview</h1>
              <section aria-label="Members" data-tutti-anchor="members">
                <div role="toolbar" aria-label="Member actions">
                  <button id="invite-button" aria-controls="invite-dialog"><span>Invite</span></button>
                </div>
                <iframe id="embedded-frame" title="Embedded chart" srcdoc="<p>Chart content</p>"></iframe>
              </section>
              <button id="invite-trigger" aria-controls="invite-dialog">Open invite</button>
            </body>
          </html>`,
      });
      return;
    }
    if (url.origin !== "http://127.0.0.1:4370") {
      await route.continue();
      return;
    }

    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: corsHeaders });
      return;
    }

    if (url.pathname === "/api/v1/me") {
      if (mode === "signed_out") {
        await route.fulfill({
          status: 401,
          ...json({
            error: {
              code: "unauthorized",
              message: "Unauthorized",
              retryable: false,
            },
          }),
        });
        return;
      }

      await route.fulfill(
        json({
          account: account(),
          account_session: {
            account_session_ref: "account_session_phase45_mock",
            account_ref: account().account_ref,
            created_at: now,
            transport: "http_only_cookie",
          },
        }),
      );
      return;
    }

    if (url.pathname === "/api/v1/desktop-entry-continuations" && request.method() === "POST") {
      desktopEntryContinuationCreateRequests.push(request.url());
      const suffix = String.fromCharCode(65 + (desktopEntryContinuationIssueIndex % 26));
      desktopEntryContinuationIssueIndex += 1;
      await route.fulfill(
        json({
          continuation_ref: `relay_desktop_entry_continuation_01K6NW6J2J9VEJ2FDE9YFSJZ9${suffix}`,
          completion_token: suffix.toLowerCase().repeat(43),
          expires_at: new Date(Date.now() + 2 * 60_000).toISOString(),
        }),
      );
      return;
    }

    if (
      url.pathname.startsWith("/api/v1/desktop-entry-continuations/") &&
      request.method() === "GET"
    ) {
      desktopEntryContinuationReadRequests.push(request.url());
      const continuationRef = url.pathname.slice("/api/v1/desktop-entry-continuations/".length);
      await route.fulfill(
        json({
          continuation_ref: continuationRef,
          status:
            options.desktopEntryContinuation?.sealedPayload === undefined ? "pending" : "ready",
          expires_at: new Date(Date.now() + 2 * 60_000).toISOString(),
          ...(options.desktopEntryContinuation?.sealedPayload === undefined
            ? {}
            : { sealed_payload: options.desktopEntryContinuation.sealedPayload }),
        }),
      );
      return;
    }

    if (url.pathname === "/api/v1/auth/email/start") {
      await route.fulfill(
        json({
          command_id: "idem_phase45_email_start",
          disposition: { kind: "otp_sent" },
          result: {
            challenge: {
              challenge_ref: "relay_auth_challenge_01K6NW6J2J9VEJ2FDE9YFSJZ9A",
              email_hint: "a***@example.test",
              expires_at: now,
              resend_after: now,
            },
          },
        }),
      );
      return;
    }

    if (url.pathname === "/api/v1/auth/email/verify") {
      await route.fulfill(
        json({
          command_id: "idem_phase45_email_verify",
          disposition: { kind: "logged_in" },
          result: {
            account: account(),
            account_session: {
              account_session_ref: "account_session_phase45_mock",
              account_ref: account().account_ref,
              created_at: now,
              transport: "http_only_cookie",
            },
          },
          invalidates: [{ kind: "session" }],
        }),
      );
      return;
    }

    if (url.pathname === "/join/mock-token") {
      const joiningForFirstTime = options.joinDisposition === "joined";
      await route.fulfill(
        json({
          token_state: "valid",
          relay_project: relayProject(),
          account: account(),
          ...(joiningForFirstTime ? {} : { membership: membership() }),
          next: joiningForFirstTime
            ? { kind: "accept_join" }
            : { kind: "open_workspace", relay_project_ref: relayProjectRef },
        }),
      );
      return;
    }

    if (url.pathname === "/api/v1/join/mock-token/accept") {
      await route.fulfill(
        json({
          command_id: "idem_phase45_join",
          disposition: { kind: options.joinDisposition ?? "already_member" },
          result: {
            relay_project: relayProject(),
            account: account(),
            membership: membership(),
            client_session: {
              client_session_id: "client_session_phase45_mock",
              relay_project_ref: relayProjectRef,
              account_ref: account().account_ref,
              created_at: now,
            },
          },
          invalidates: [{ kind: "session" }],
        }),
      );
      return;
    }

    if (url.pathname === `/api/v1/projects/${relayProjectRef}/access`) {
      const self = {
        account_ref: account().account_ref,
        display_name: account().display_name,
        role: options.membershipLabel ?? "member",
        state: "active",
        version: 0,
      };
      return route.fulfill(
        json({
          relay_project_ref: relayProjectRef,
          display_name: relayProject().display_name,
          surface: "standalone",
          self,
          members: [
            self,
            {
              ...self,
              account_ref: "relay_account_01K6NW6J2J9VEJ2FDE9YFSJZ9B",
              display_name: "Taylor Ellis",
              role: "member",
            },
          ],
          removed_members: [],
        }),
      );
    }
    if (url.pathname === "/api/v1/account/managed-usage")
      return route.fulfill(json({ state: "not_initialized", unit: "newapi_quota" }));
    if (url.pathname === "/api/v1/account/managed-access")
      return route.fulfill(json({ delegations: [], sessions: [], truncated: false }));
    if (url.pathname === "/api/v1/projects/recent" || url.pathname === "/api/v1/account/projects") {
      const response = {
        account: account(),
        projects: options.recentProjects ?? [
          {
            relay_project: relayProject(),
            membership: membership(),
            last_opened_at: now,
            presence: {
              online_count: 1,
              sample_members: [],
              members: [
                {
                  account_ref: account().account_ref,
                  display_name: account().display_name,
                  avatar: account().avatar,
                  membership_ref: membership().membership_ref,
                  label: membership().label,
                  joined_at: membership().joined_at,
                  online: true,
                },
              ],
              observed_at: now,
            },
          },
          {
            relay_project: {
              relay_project_ref: "relay_project_01K6NW6J2J9VEJ2FDE9YFSJZ9B",
              display_name: "offline-project",
              host_status: "offline",
            },
            membership: {
              membership_ref: "membership_01K6NW6J2J9VEJ2FDE9YFSJZ9B",
              relay_project_ref: "relay_project_01K6NW6J2J9VEJ2FDE9YFSJZ9B",
              label: "member",
              joined_at: now,
            },
            last_opened_at: "2026-05-18T06:20:00.000Z",
            presence: {
              online_count: 0,
              sample_members: [],
              members: [],
              observed_at: now,
            },
          },
        ],
      };
      await route.fulfill(
        json(
          url.pathname === "/api/v1/account/projects"
            ? {
                projects: response.projects.map((value) => {
                  const row = value as {
                    relay_project: {
                      relay_project_ref: string;
                      display_name: string;
                      host_status: string;
                    };
                    membership: { label: string };
                    last_opened_at?: string;
                  };
                  return {
                    ...row.relay_project,
                    surface: "standalone",
                    role: row.membership.label,
                    ...(row.last_opened_at ? { last_opened_at: row.last_opened_at } : {}),
                  };
                }),
                truncated: false,
              }
            : response,
        ),
      );
      return;
    }

    if (url.pathname === `/api/v1/projects/${relayProjectRef}/open`) {
      await route.fulfill(
        json({
          command_id: "idem_phase45_open",
          disposition: { kind: "opened" },
          result: {
            relay_project: relayProject(),
            membership: membership(),
            client_session: {
              client_session_id: "client_session_phase45_mock",
              relay_project_ref: relayProjectRef,
              account_ref: account().account_ref,
              created_at: now,
            },
            open_url: `/projects/${relayProjectRef}/workspace`,
            presence: {
              online_count: 1,
              sample_members: [],
              members: [
                {
                  account_ref: account().account_ref,
                  display_name: account().display_name,
                  avatar: account().avatar,
                  membership_ref: membership().membership_ref,
                  label: membership().label,
                  joined_at: membership().joined_at,
                  online: true,
                },
              ],
              observed_at: now,
            },
          },
          invalidates: [{ kind: "session" }],
        }),
      );
      return;
    }

    if (url.pathname === `/api/v1/projects/${relayProjectRef}/presence`) {
      await route.fulfill(
        json({
          relay_project_ref: relayProjectRef,
          presence: {
            online_count: 1,
            sample_members: [],
            members: [
              {
                account_ref: account().account_ref,
                display_name: account().display_name,
                avatar: account().avatar,
                membership_ref: membership().membership_ref,
                label: options.membershipLabel ?? "member",
                joined_at: membership().joined_at,
                online: true,
              },
              {
                account_ref: "acct_phase45_collaborator",
                display_name: "Taylor Ellis",
                avatar: { kind: "initials", initials: "TE", color: "blue" },
                membership_ref: "membership_phase45_collaborator",
                label: "member",
                joined_at: "2026-05-19T06:21:00.000Z",
                online: false,
              },
            ],
            observed_at: now,
          },
        }),
      );
      return;
    }

    if (
      url.pathname === `/api/v1/projects/${relayProjectRef}/artifacts/preview-session` &&
      request.method() === "POST"
    ) {
      artifactPreviewSessionRequests.push(request.url());
      await route.fulfill(
        json({
          command_id: "idem_phase45_artifact_preview_session",
          disposition: { kind: "issued" },
          result: {
            bootstrap_url: artifactPreviewBootstrapUrl,
            expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
          },
        }),
      );
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/events")) {
      await fulfillSse(route);
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/bootstrap")) {
      if (options.workspaceBootstrapError !== undefined) {
        await route.fulfill({
          status: 401,
          ...json({
            error: {
              code: options.workspaceBootstrapError,
              message:
                options.workspaceBootstrapError === "unauthorized"
                  ? "Unauthorized"
                  : "Relay client session is missing or invalid",
              retryable: false,
            },
          }),
        });
        return;
      }

      await route.fulfill(
        json(
          bootstrap(
            messages,
            options.executionStatusProjection ?? executionStatus(),
            options.activeApprovalProjection,
            options.membershipLabel,
            currentProviderConfig,
            options.artifactFeedback,
            options.requestStatus,
            options.completedResults,
          ),
        ),
      );
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/workspace")) {
      await route.fulfill(
        json(
          bootstrap(
            messages,
            options.executionStatusProjection ?? executionStatus(),
            options.activeApprovalProjection,
            options.membershipLabel,
            currentProviderConfig,
            options.artifactFeedback,
            options.requestStatus,
            options.completedResults,
          ).workspace,
        ),
      );
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/session")) {
      await route.fulfill(
        json(
          bootstrap(
            messages,
            options.executionStatusProjection ?? executionStatus(),
            options.activeApprovalProjection,
            options.membershipLabel,
            currentProviderConfig,
            options.artifactFeedback,
            options.requestStatus,
            options.completedResults,
          ).session,
        ),
      );
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/messages") && request.method() === "GET") {
      messageGetRequests.push(request.url());
      if (
        options.messagePageDelayMs !== undefined &&
        (url.searchParams.has("before") || url.searchParams.has("after"))
      ) {
        await new Promise((resolve) => setTimeout(resolve, options.messagePageDelayMs));
      }
      await route.fulfill(json(messageWindow(messages, url)));
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/messages") && request.method() === "POST") {
      const body = request.postDataJSON() as {
        payload?: {
          body?: string;
          artifact_feedback?: {
            expected_preview_generation: string;
            summary?: string;
            annotations: Array<{
              document_url: string;
              comment: string;
              target: Record<string, unknown>;
            }>;
          };
        };
      };
      const feedback = body.payload?.artifact_feedback;
      if (feedback !== undefined) {
        artifactFeedbackRequests.push(feedback);
      }
      const messageBody =
        feedback === undefined
          ? (body.payload?.body ?? "")
          : [
              ...(feedback.summary === undefined ? [] : [feedback.summary]),
              `Artifact feedback: ${options.artifactMode === "server" ? "Dashboard Preview" : "Landing Page"}`,
              ...feedback.annotations.map(
                (annotation, index) => `${index + 1}. ${annotation.comment}`,
              ),
            ].join("\n\n");
      const createdMessage: MockMessage = {
        id: mockMessageId(messages.length + 1),
        scope: { kind: "main_chat" },
        author: {
          kind: "human",
          ref: account().account_ref,
          display_name: longAuthorId,
        },
        message_kind: "user_text",
        body: messageBody,
        ...(feedback === undefined
          ? {}
          : {
              refs: {
                artifact_feedback: {
                  kind: "artifact_feedback",
                  version: 1,
                  preview_generation: feedback.expected_preview_generation,
                  artifact_title:
                    options.artifactMode === "server" ? "Dashboard Preview" : "Landing Page",
                  inspector_version: 1,
                  ...(feedback.summary === undefined ? {} : { summary: feedback.summary }),
                  annotations: feedback.annotations,
                },
              },
            }),
        created_at: now,
      };
      messages.push(createdMessage);
      await route.fulfill(
        json({
          command_id: "idem_phase45_message",
          disposition: { kind: "created" },
          result: {
            message: messages[messages.length - 1],
          },
          invalidates: [{ kind: "messages", scope: "main_chat" }],
        }),
      );
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/scratchpad")) {
      await route.fulfill(json(options.scratchpadProjection ?? scratchpad()));
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/worklist/submit") && request.method() === "POST") {
      worklistSubmitRequests.push(request.url());
      await route.fulfill(
        json({
          command_id: "idem_phase45_worklist_submit",
          disposition: options.worklistSubmitDisposition ?? { kind: "accepted" },
          ...(options.worklistSubmitDisposition === undefined
            ? {
                result: {
                  activity_ref: "activity_phase45_task_compile",
                  workflow_ref: "workflow_phase45_task_compile",
                },
              }
            : {}),
          invalidates: [
            { kind: "messages", scope: "main_chat" },
            { kind: "scratchpad" },
            { kind: "worklist" },
            { kind: "execution_status" },
          ],
        }),
      );
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/references/files") && request.method() === "GET") {
      await route.fulfill(
        json({
          snapshot: {
            source: "mainline",
            branch: "tutti/mainline",
            mainline_clean: true,
            generated_at: now,
          },
          directory: {
            path: "docs/reference",
            status: "available",
            index_path: "docs/reference/README.md",
            files_path: "docs/reference/files",
            images_path: "docs/reference/images",
            index_status: "available",
          },
          items: [
            {
              path: "docs/reference/files/weekend-notes.md",
              name: "weekend-notes.md",
              category: "file",
              size_bytes: 120,
              media_type: "text/markdown",
              extension: "md",
              text_read: { can_read: true },
            },
          ],
          page: { limit: 200, has_more: false },
        }),
      );
      return;
    }
    if (url.pathname.endsWith("/host/api/v1/viewer/files")) {
      await route.fulfill(
        json({
          snapshot: {
            source: "mainline",
            branch: "tutti/mainline",
            mainline_clean: true,
            generated_at: now,
          },
          file: {
            path: "docs/reference/files/weekend-notes.md",
            name: "weekend-notes.md",
            kind: "file",
            size_bytes: 120,
          },
          content: {
            kind: "text",
            text: "# Weekend notes\n\nA shared journal for reading, photos, and small discoveries.",
            encoding: "utf-8",
            truncated: false,
            bytes_returned: 85,
            total_bytes: 85,
          },
        }),
      );
      return;
    }
    if (url.pathname.endsWith("/host/api/v1/skills")) {
      await route.fulfill(
        json({
          items: [
            {
              name: "writing-guide",
              description: "Keep our writing clear and warm.",
              source: "user",
              enabled: true,
              updated_at: now,
            },
          ],
        }),
      );
      return;
    }
    if (url.pathname.endsWith("/host/api/v1/skills/writing-guide")) {
      await route.fulfill(
        json({
          skill: {
            name: "writing-guide",
            description: "Keep our writing clear and warm.",
            source: "user",
            enabled: true,
            updated_at: now,
            skill_md:
              "# Writing guide\n\nUse short sentences and familiar words. Leave room for the reader.",
          },
        }),
      );
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/worklist")) {
      await route.fulfill(
        json(options.manualRetryFixture === true ? retryWorklist(retryStarted) : worklist()),
      );
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/tasks/task_phase45_static_check/detail")) {
      await route.fulfill(
        json(options.manualRetryFixture === true ? retryTaskDetail(retryStarted) : taskDetail()),
      );
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/tasks/task_phase45_static_check/run-results")) {
      await route.fulfill(
        json(
          options.manualRetryFixture === true
            ? retryTaskRunResults(retryStarted)
            : taskRunResults(),
        ),
      );
      return;
    }

    if (
      url.pathname.endsWith("/host/api/v1/tasks/task_phase45_static_check/retry") &&
      request.method() === "POST"
    ) {
      retryTaskRequests.push(request.url());
      retryStarted = true;
      const taskResult = messages.at(-1)?.refs?.task_result;
      if (typeof taskResult === "object" && taskResult !== null) {
        (taskResult as Record<string, unknown>).retry_action = "retried";
      }
      if (options.retryResponseLost) {
        await route.abort("connectionreset");
        return;
      }
      await route.fulfill(
        json({
          command_id: "idem_phase45_retry",
          disposition: {
            kind: "accepted",
            task_id: "task_phase45_static_check",
            activity_ref: "activity_phase45_retry",
            retried_run_result_id: "run_result_phase45_failed",
          },
          invalidates: [
            { kind: "messages", scope: "main_chat" },
            { kind: "worklist" },
            { kind: "task_detail", task_id: "task_phase45_static_check" },
            { kind: "task_run_results", task_id: "task_phase45_static_check" },
            { kind: "execution_status" },
          ],
        }),
      );
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/scheduler/run-now") && request.method() === "POST") {
      schedulerRunNowRequests.push(request.url());
      await route.fulfill(
        json({
          command_id: "idem_phase45_run_now",
          disposition: {
            kind: "scheduled",
            task_id: "task_phase45_follow_up",
            activity_ref: "activity_phase45_mock",
            queued_task_ids: ["task_phase45_static_check"],
          },
          invalidates: [
            { kind: "worklist" },
            { kind: "task_detail", task_id: "task_phase45_static_check" },
            { kind: "task_run_results", task_id: "task_phase45_static_check" },
            { kind: "execution_status" },
          ],
        }),
      );
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/execution-status")) {
      await route.fulfill(json(options.executionStatusProjection ?? executionStatus()));
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/project-timeline")) {
      await route.fulfill(json(projectTimeline()));
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/artifacts")) {
      if (options.artifactMode === "updating") {
        await route.fulfill(
          json({
            artifact: {
              status: "declared",
              preview_generation: "artifact_preview_2",
              artifact: {
                title: "Landing Page",
                kind: "server",
                network: true,
              },
              preview: { status: "idle" },
            },
          }),
        );
        return;
      }
      if (options.artifactMode === "server") {
        await route.fulfill(
          json({
            artifact: {
              status: "declared",
              preview_generation: artifactPreviewGeneration,
              artifact: {
                title: "Dashboard Preview",
                kind: "server",
                network: true,
              },
              preview: artifactPreviewReady
                ? {
                    status: "ready",
                    url: `/artifacts/preview/?g=${artifactPreviewGeneration}`,
                  }
                : {
                    status: "idle",
                  },
            },
          }),
        );
        return;
      }
      if (options.artifactMode === "static") {
        await route.fulfill(
          json({
            artifact: {
              status: "declared",
              preview_generation: artifactPreviewGeneration,
              artifact: {
                title: "Landing Page",
                kind: "static",
                network: true,
              },
              preview: artifactPreviewReady
                ? {
                    status: "ready",
                    url: `/artifacts/preview/index.html?g=${artifactPreviewGeneration}`,
                  }
                : { status: "idle" },
            },
          }),
        );
        return;
      }
      if (options.artifactMode === "invalid") {
        await route.fulfill(
          json({
            artifact: {
              status: "invalid",
              error: {
                code: "invalid_json",
                message: "Artifact manifest is not valid JSON",
              },
            },
          }),
        );
        return;
      }

      await route.fulfill(json({ artifact: { status: "not_declared" } }));
      return;
    }

    if (
      url.pathname.endsWith("/host/api/v1/artifacts/preview/lease") &&
      request.method() === "POST"
    ) {
      artifactLeaseRequests.push(request.url());
      if (options.artifactMode === "server" || options.artifactMode === "static") {
        artifactPreviewReady = true;
      }
      await route.fulfill({ status: 204, body: "" });
      return;
    }

    if (url.pathname.endsWith("/host/artifacts/preview/index.html")) {
      await route.fulfill({
        status: 200,
        contentType: "text/html",
        headers: {
          ...corsHeaders,
          "content-security-policy": "default-src 'none'",
        },
        body: "<!doctype html><title>Landing Page</title><h1>Artifact preview</h1>",
      });
      return;
    }

    if (url.pathname.endsWith("/host/artifacts/preview/")) {
      await route.fulfill({
        status: 200,
        contentType: "text/html",
        headers: {
          ...corsHeaders,
          "content-security-policy": "default-src 'none'",
        },
        body: "<!doctype html><title>Dashboard Preview</title><h1>Server artifact preview</h1>",
      });
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/provider/config")) {
      await route.fulfill(json(currentProviderConfig));
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/provider/models")) {
      providerModelDiscoveryRequests.push(request.url());
      await route.fulfill(
        json({ status: "available", models: ["gpt-5.5", "gpt-5-mini", "gpt-5-nano"] }),
      );
      return;
    }

    if (
      url.pathname.endsWith("/host/api/v1/provider/default-model") &&
      request.method() === "POST"
    ) {
      providerModelUpdateRequests.push(request.url());
      const body = request.postDataJSON() as {
        command_id: string;
        payload: { default_model: string; expected_default_model: string };
      };
      currentProviderConfig = {
        ...currentProviderConfig,
        default_model: body.payload.default_model,
        validated_at: "2026-05-19T06:21:00.000Z",
      };
      await route.fulfill(
        json({
          command_id: body.command_id,
          disposition: { kind: "updated" },
          invalidates: [{ kind: "provider_config" }, { kind: "workspace" }, { kind: "bootstrap" }],
        }),
      );
      return;
    }

    if (url.pathname.endsWith("/host/api/v1/provider/usage")) {
      await route.fulfill(json(providerUsage()));
      return;
    }

    await route.fulfill({
      status: 404,
      ...json({
        error: {
          code: "not_found",
          message: `Unhandled mock route ${url.pathname}`,
          retryable: false,
        },
      }),
    });
  });

  return {
    artifactFeedbackRequests,
    artifactLeaseRequests,
    artifactPreviewSessionRequests,
    desktopEntryContinuationCreateRequests,
    desktopEntryContinuationReadRequests,
    messageGetRequests,
    providerModelDiscoveryRequests,
    providerModelUpdateRequests,
    schedulerRunNowRequests,
    retryTaskRequests,
    worklistSubmitRequests,
  };
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  await expect
    .poll(async () =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
      ),
    )
    .toBe(true);
}

async function expectBrandAssets(page: Page): Promise<void> {
  const icon = page.locator('link[rel="icon"]').first();
  await expect(icon).toHaveAttribute("href", /Tenso-square\.png/);
  await expect(icon).toHaveAttribute("sizes", "1024x1024");

  const logo = page.locator(".brand-logo").first();
  const logoImage = logo.locator("img").first();

  await expect(logo).toBeVisible();
  await expect
    .poll(async () => logo.evaluate((element) => getComputedStyle(element).aspectRatio))
    .toBe("91 / 33");
  await expect
    .poll(async () =>
      logoImage.evaluate((image) => ({
        height: (image as HTMLImageElement).naturalHeight,
        width: (image as HTMLImageElement).naturalWidth,
      })),
    )
    .toEqual({ height: 33, width: 91 });
}

async function expectAuthorIsNotEllipsized(page: Page, authorText: string): Promise<void> {
  const author = page.locator(".message-author", { hasText: authorText }).first();

  await expect(author).toBeVisible();
  await expect
    .poll(async () => author.evaluate((element) => getComputedStyle(element).textOverflow))
    .toBe("clip");
  await expect
    .poll(async () => author.evaluate((element) => element.scrollWidth <= element.clientWidth + 1))
    .toBe(true);
}

async function gotoApp(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: "domcontentloaded" });
}

test("renders the anonymous Homepage with responsive motion and auth surfaces", async ({
  page,
}) => {
  await installMockApi(page, "signed_out");

  await gotoApp(page, "/");

  await expect(page).toHaveTitle("Tenso");
  await expect(page.locator(".product-page")).toBeVisible();
  await expect(page.locator(".product-page.has-dot-background")).toBeVisible();
  await expect(page.locator(".product-page-decor")).toHaveCount(0);
  await expect(page.locator(".homepage-entry-desktop")).toBeVisible();
  await expectBrandAssets(page);
  await expect(page.locator(".homepage-motion-frame")).toBeVisible();
  await expect(page.locator(".homepage-entry-auth-rail")).toBeVisible();
  await expect(
    page
      .locator(".homepage-entry-auth-rail")
      .getByText("Use your email to continue.", { exact: true }),
  ).toHaveCount(0);
  await expect(page.locator(".homepage-entry-desktop .language-select option")).toHaveCount(2);
  await expect(page.locator(".homepage-entry-desktop .language-select")).toHaveValue("en");
  await expect(page.locator(".product-entry-auth-form")).toBeVisible();
  const desktopDocsLink = page.locator(".homepage-entry-auth-footnote").getByRole("link", {
    name: "Read the Tenso documentation (opens in a new tab)",
  });
  await expect(desktopDocsLink).toBeVisible();
  await expect(desktopDocsLink).toHaveAttribute("href", "https://how.tenso.work");
  await expect(desktopDocsLink).toHaveAttribute("target", "_blank");
  await expect(page.locator(".entry-card.auth-card")).not.toBeVisible();
  await expect(page.locator(".avatar-customizer")).toHaveCount(0);
  await expect(page.locator(".desktop-shell")).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  await expect
    .poll(async () =>
      page.locator(".homepage-entry-page").evaluate((element) => ({
        backgroundColor: getComputedStyle(element).backgroundColor,
        backgroundImage: getComputedStyle(element).backgroundImage,
        backgroundSize: getComputedStyle(element).backgroundSize,
      })),
    )
    .toEqual({
      backgroundColor: "rgb(255, 255, 255)",
      backgroundImage: "radial-gradient(circle, rgba(13, 24, 17, 0.1) 1px, rgba(0, 0, 0, 0) 1px)",
      backgroundSize: "28px 28px",
    });

  const readMotionGeometry = async () =>
    page.locator(".homepage-motion-frame").evaluate((frame) => {
      const master = frame.querySelector<HTMLElement>(".homepage-motion-master");
      if (master === null) return null;
      const frameRect = frame.getBoundingClientRect();
      const masterRect = master.getBoundingClientRect();
      const round = (value: number) => Math.round(value * 100) / 100;
      return {
        frameHeight: round(frameRect.height),
        frameWidth: round(frameRect.width),
        masterAligned:
          Math.abs(masterRect.height - frameRect.height) <= 0.05 &&
          Math.abs(masterRect.left - frameRect.left) <= 0.05 &&
          Math.abs(masterRect.top - frameRect.top) <= 0.05 &&
          Math.abs(masterRect.width - frameRect.width) <= 0.05,
      };
    });

  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect.poll(readMotionGeometry).toEqual({
    frameHeight: 853.33,
    frameWidth: 1280,
    masterAligned: true,
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect
    .poll(async () => {
      const geometry = await readMotionGeometry();
      if (geometry === null) return null;
      return {
        aspectRatio: Math.round((geometry.frameWidth / geometry.frameHeight) * 100) / 100,
        masterAligned: geometry.masterAligned,
        shrankFromLargeViewport: geometry.frameWidth < 1280,
      };
    })
    .toEqual({
      aspectRatio: 1.5,
      masterAligned: true,
      shrankFromLargeViewport: true,
    });

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator(".homepage-entry-auth-rail")).toBeVisible();
  await expect(page.locator(".homepage-motion-frame")).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(page.locator(".homepage-motion-frame")).toBeVisible();

  await page.setViewportSize({ width: 900, height: 800 });
  await expect(page.locator(".entry-card.auth-card")).toBeVisible();
  await expect(page.locator(".homepage-motion-frame")).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".entry-card.auth-card")).toBeVisible();
  await expect(page.locator(".homepage-entry-auth-rail")).not.toBeVisible();
  await expect(
    page.locator(".homepage-entry-mobile-footnote").getByRole("link", {
      name: "Read the Tenso documentation (opens in a new tab)",
    }),
  ).toBeVisible();
  await expect(page.locator(".homepage-motion-frame")).toHaveCount(0);
  await expect
    .poll(async () =>
      page
        .locator(".entry-card.auth-card")
        .evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(" ").length),
    )
    .toBe(1);
  await expectNoHorizontalOverflow(page);
});

test("reuses the Homepage login surface for direct and fallback signed-out entries", async ({
  page,
}) => {
  await installMockApi(page, "signed_out");
  await page.setViewportSize({ width: 1440, height: 900 });

  await gotoApp(page, "/projects");

  await expect(page).toHaveURL(/\/projects$/u);
  await expect(page).toHaveTitle("Tenso");
  await expect(page.locator(".product-page.has-dot-background")).toBeVisible();
  await expect(page.locator(".product-page-decor")).toHaveCount(0);
  await expect(page.locator(".homepage-entry-desktop")).toBeVisible();
  await expect(page.locator(".homepage-motion-frame")).toBeVisible();
  await expect(page.locator(".homepage-entry-auth-rail")).toBeVisible();
  await expect(page.locator(".product-entry-auth-form")).toBeVisible();
  await expect(page.locator(".entry-card.auth-card")).not.toBeVisible();
  await expectNoHorizontalOverflow(page);

  await gotoApp(page, "/project");
  await expect(page).toHaveURL(/\/project$/u);
  await expect(page.locator(".homepage-entry-auth-rail")).toBeVisible();
  await expect(page.locator(".homepage-motion-frame")).toBeVisible();

  await page.setViewportSize({ width: 900, height: 800 });
  await expect(page.locator(".entry-card.auth-card")).toBeVisible();
  await expect(page.locator(".homepage-motion-frame")).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".entry-card.auth-card")).toBeVisible();
  await expect(page.locator(".homepage-entry-auth-rail")).not.toBeVisible();
  await expect(page.locator(".homepage-motion-frame")).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});

test("redirects signed-out Workspace entry to login with a notice", async ({ page }) => {
  await installMockApi(page, "signed_out", { workspaceBootstrapError: "unauthorized" });

  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);

  await expect(page).toHaveURL(/\/$/u);
  await expect(page.locator(".product-entry-auth-form")).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("Sign in required");
  await expect(page.getByRole("alert")).toContainText(
    "Sign in to Tenso before opening this workspace.",
  );
  await expect(page.getByText("Workspace unavailable", { exact: true })).toHaveCount(0);
});

test("redirects an expired Workspace client session to Project Center", async ({ page }) => {
  await installMockApi(page, "signed_in", {
    workspaceBootstrapError: "relay_session_invalid",
  });

  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);

  await expect(page).toHaveURL(/\/projects$/u);
  await expect(page.locator(".desktop-shell.is-browser")).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("Workspace session expired");
  await expect(page.getByRole("alert")).toContainText(
    "Open the project again from Project Center.",
  );
  await expect(page.getByText("Workspace unavailable", { exact: true })).toHaveCount(0);
});

test("renders join and project center as product pages", async ({ page }) => {
  await installMockApi(page, "signed_in");

  await gotoApp(page, "/join/mock-token");
  await expect(page).toHaveTitle("Join tutti-default | Tenso");
  await expect(page.locator(".desktop-join")).toBeVisible();
  await expect(page.locator(".desktop-shell")).toBeVisible();

  await gotoApp(page, "/");
  await expect(page).toHaveURL(/\/projects$/u);
  await expect(page).toHaveTitle("Projects | Tenso");
  await expect(page.locator(".desktop-shell.is-browser")).toBeVisible();
  await expect(page.getByRole("button", { name: "Create in App", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Create in App", exact: true }).click();
  const localHandoffDialog = page.getByRole("dialog", { name: "Create in App", exact: true });
  await expect(localHandoffDialog).toBeVisible();
  await expect(
    localHandoffDialog.getByRole("link", { name: "Open Tenso", exact: true }),
  ).toHaveAttribute("href", /action=create/);
  await expect(localHandoffDialog).not.toContainText("npm install");
  await localHandoffDialog.getByRole("button", { name: "Close" }).click();
  await page.locator(".desktop-sidebar-stopped summary").click();
  await expect(
    page
      .locator(".desktop-project-navigation")
      .getByRole("button", { name: "offline-project", exact: true }),
  ).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.getByRole("button", { name: "Join project" }).click();
  const joinDialog = page.getByRole("dialog", { name: "Join a project" });
  await expect(joinDialog).toBeVisible();
  const invitationInput = joinDialog.getByRole("textbox", {
    name: "Invitation",
  });
  const continueButton = joinDialog.getByRole("button", { name: "Continue" });
  await expect(continueButton).toBeDisabled();
  await invitationInput.fill(
    `A teammate invited you to join the Tenso project “Launch Room”.

Open the invitation link:
https://tenso.work/join/mock-token`,
  );
  await expect(continueButton).toBeEnabled();
  await continueButton.click();
  await expect(page).toHaveURL(/\/join\/mock-token$/u);

  await gotoApp(page, "/");
  await expect(page).toHaveURL(/\/projects$/u);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("tablist")).toHaveCount(0);
  await page.getByRole("button", { name: "Show sidebar", exact: true }).click();
  await page.getByRole("button", { name: "Create in App", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Create in App", exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("browser App handoff never connects loopback or polls a continuation", async ({ page }) => {
  const requests = await installMockApi(page, "signed_in");
  const machine: string[] = [];
  page.on("request", (request) => {
    if (
      /\/(local-console\/(v1|bridge)|api\/v1\/(local-console|desktop-entry-continuation))/.test(
        new URL(request.url()).pathname,
      )
    )
      machine.push(request.url());
  });
  await gotoApp(
    page,
    `/projects/${relayProjectRef}/artifacts?result=run_result_example&file=outputs%2Freport.md`,
  );
  await page.getByRole("button", { name: "Open in App", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Open in App", exact: true });
  const href = await dialog
    .getByRole("link", { name: "Open Tenso", exact: true })
    .getAttribute("href");
  const query = new URL(href!).searchParams;
  expect(query.get("open")).toBe(relayProjectRef.replace("relay_project_", ""));
  expect(query.get("next")).toContain(
    "artifacts?result=run_result_example&file=outputs%2Freport.md",
  );
  expect(query.has("completion_token")).toBe(false);
  await expect(dialog.getByRole("link", { name: "Linux / CLI" })).toBeVisible();
  await expect(dialog).not.toContainText("local network");
  const evidence = "../../.tutti-dev/app-entry-consolidation";
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/app-handoff.png`, animations: "disabled" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    localStorage.setItem("tenso.user-language", "zh-Hans");
    window.dispatchEvent(new Event("storage"));
  });
  await expect(page.getByRole("dialog", { name: "在 App 中打开", exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: `${evidence}/app-handoff-mobile-zh.png`, animations: "disabled" });
  await page.evaluate(() => {
    localStorage.setItem("tenso.user-language", "en");
    window.dispatchEvent(new Event("storage"));
  });
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.goto("/projects?local=prj_OLD");
  await expect(page.getByRole("button", { name: "Start project", exact: true })).toHaveCount(0);
  expect(requests.desktopEntryContinuationCreateRequests).toHaveLength(0);
  expect(machine).toEqual([]);
});

test("renders the unselected browser workspace with New and Join", async ({ page }) => {
  await installMockApi(page, "signed_in", { recentProjects: [] });
  await gotoApp(page, "/");
  await expect(page).toHaveURL(/\/projects$/u);
  await expect(page.getByText("A space for your next idea", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Join project" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create in App", exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Show sidebar", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Projects", exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("workspace account entry keeps projects in the sidebar", async ({ page }) => {
  await installMockApi(page, "signed_in");
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  await expect(page).toHaveTitle("tutti-default | Tenso");
  await page.locator(".desktop-sidebar-footer").getByRole("button").click();
  await expect(page).toHaveURL(/panel=account/u);
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  await expect(
    page
      .locator(".desktop-project-navigation")
      .getByRole("button", { name: "tutti-default", exact: true }),
  ).toBeVisible();
});

test("opens chat at the latest message when returning from another workspace page", async ({
  page,
}) => {
  const messages = chatHistoryMessages(36);
  await installMockApi(page, "signed_in", { messages });

  await gotoApp(page, `/projects/${relayProjectRef}/timeline`);
  await page
    .locator(".desktop-project-children")
    .getByRole("button", { name: "Chat", exact: true })
    .click();

  const expectLatestMessage = async () => {
    await expect(page).toHaveURL(/\/projects\/01K6NW6J2J9VEJ2FDE9YFSJZ9A\/workspace$/u);
    await expect(page.getByText("Chat history message 36.", { exact: false })).toBeVisible();
    await expect
      .poll(() =>
        page.locator(".chat-stream").evaluate((stream) => ({
          atBottom: Math.abs(stream.scrollHeight - stream.clientHeight - stream.scrollTop) <= 1,
          overflowing: stream.scrollHeight > stream.clientHeight,
        })),
      )
      .toEqual({ atBottom: true, overflowing: true });
  };

  await expectLatestMessage();
  await page.reload();
  await expectLatestMessage();
});

test("loads every older chat page without moving the visible prepend anchor", async ({ page }) => {
  const messages = chatHistoryMessages(250);
  const { messageGetRequests } = await installMockApi(page, "signed_in", {
    messages,
    messagePageDelayMs: 80,
  });

  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  await expect(page.getByText("Chat history message 250.", { exact: false })).toBeVisible();
  await expect(page.locator(`[id="chat-message-${mockMessageId(151)}"]`)).toHaveCount(1);
  await expect(page.locator(`[id="chat-message-${mockMessageId(150)}"]`)).toHaveCount(0);

  const stream = page.locator(".chat-stream");
  const anchorId = `chat-message-${mockMessageId(151)}`;
  const anchorTopBefore = await stream.evaluate((element, id) => {
    element.scrollTop = 0;
    const anchor = element.querySelector<HTMLElement>(`[id="${id}"]`);
    return (anchor?.getBoundingClientRect().top ?? 0) - element.getBoundingClientRect().top;
  }, anchorId);
  await stream.evaluate((el, top) => {
    el.dataset.prependAnchorTop = String(top);
  }, anchorTopBefore);
  await stream.dispatchEvent("scroll");

  await expect
    .poll(
      () =>
        messageGetRequests.filter((requestUrl) => new URL(requestUrl).searchParams.has("before"))
          .length,
    )
    .toBe(1);
  await expect(page.locator(`[id="chat-message-${mockMessageId(150)}"]`)).toHaveCount(1);
  await expect
    .poll(() =>
      stream.evaluate((element, id) => {
        const anchor = element.querySelector<HTMLElement>(`[id="${id}"]`);
        return Math.abs(
          (anchor?.getBoundingClientRect().top ?? 0) -
            element.getBoundingClientRect().top -
            Number(element.dataset.prependAnchorTop),
        );
      }, anchorId),
    )
    .toBeLessThanOrEqual(1);

  await stream.evaluate((element) => {
    element.scrollTop = 0;
  });
  await stream.dispatchEvent("scroll");
  await expect
    .poll(
      () =>
        messageGetRequests.filter((requestUrl) => new URL(requestUrl).searchParams.has("before"))
          .length,
    )
    .toBe(2);
  await expect(page.getByText("Welcome to tutti-default.", { exact: false })).toBeVisible();
  await expect(page.locator('.chat-stream [id^="chat-message-msg_"]')).toHaveCount(250);
});

test("starts a newly joined member at the first message and pages toward latest", async ({
  page,
}) => {
  const messages = chatHistoryMessages(250);
  const { messageGetRequests } = await installMockApi(page, "signed_in", {
    joinDisposition: "joined",
    messages,
  });

  await gotoApp(page, "/join/mock-token");
  await page.getByRole("button", { name: "Accept and open workspace" }).click();
  await expect(page).toHaveURL(/\/workspace$/u);
  await expect(page.getByText("Welcome to tutti-default.", { exact: false })).toBeVisible();
  await expect(page.locator(`[id="chat-message-${mockMessageId(101)}"]`)).toHaveCount(0);
  await expect
    .poll(() =>
      page.locator(".chat-stream").evaluate((element) => ({
        atStart: element.scrollTop === 0,
        overflowing: element.scrollHeight > element.clientHeight,
      })),
    )
    .toEqual({ atStart: true, overflowing: true });
  await expect
    .poll(() =>
      messageGetRequests.some(
        (requestUrl) => new URL(requestUrl).searchParams.get("anchor") === "start",
      ),
    )
    .toBe(true);

  const stream = page.locator(".chat-stream");
  for (const expectedAfterRequests of [1, 2]) {
    await stream.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await stream.dispatchEvent("scroll");
    await expect
      .poll(
        () =>
          messageGetRequests.filter((requestUrl) => new URL(requestUrl).searchParams.has("after"))
            .length,
      )
      .toBe(expectedAfterRequests);
  }

  await expect(page.getByText("Chat history message 250.", { exact: false })).toBeVisible();
  await expect(page.locator('.chat-stream [id^="chat-message-msg_"]')).toHaveCount(250);

  await page.getByRole("button", { name: "Dismiss product tour" }).click();
  await expect(page.locator(".product-tour-pill")).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Chat history message 250.", { exact: false })).toBeVisible();
  await expect(page.locator(".product-tour-pill")).toHaveCount(0);
});

test("jumps an onboarding history window to latest and opens the viewport-level tour", async ({
  page,
}) => {
  const { messageGetRequests } = await installMockApi(page, "signed_in", {
    joinDisposition: "joined",
    messages: chatHistoryMessages(120),
  });

  await gotoApp(page, "/join/mock-token");
  await page.getByRole("button", { name: "Accept and open workspace" }).click();
  const tourPill = page.locator("body > .product-tour-pill");
  await expect(tourPill).toBeVisible();
  await expect(page.getByRole("button", { name: /New to Tenso\? Take a tour/u })).toBeVisible();

  await page.getByRole("button", { name: "Jump to latest" }).click();
  await expect(page.getByText("Chat history message 120.", { exact: false })).toBeVisible();
  await expect
    .poll(() =>
      messageGetRequests.some((requestUrl) => {
        const search = new URL(requestUrl).searchParams;
        return (
          !search.has("anchor") &&
          !search.has("around") &&
          !search.has("before") &&
          !search.has("after")
        );
      }),
    )
    .toBe(true);

  await page.getByRole("button", { name: /New to Tenso\? Take a tour/u }).click();
  await expect(tourPill).toHaveCount(0);
  const dialog = page.getByRole("dialog", { name: "Welcome to Tenso" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".homepage-motion-frame")).toBeVisible();
  await expect(page.locator("body > .product-tour-dialog-overlay")).toBeVisible();
  await expect
    .poll(() =>
      dialog.evaluate((element) => {
        const frame = element.querySelector<HTMLElement>(".homepage-motion-frame");
        const master = frame?.querySelector<HTMLElement>(".homepage-motion-master");
        if (frame === null || frame === undefined || master === null || master === undefined) {
          return null;
        }
        const bounds = element.getBoundingClientRect();
        const frameBounds = frame.getBoundingClientRect();
        const masterBounds = master.getBoundingClientRect();
        const aligned = (left: number, right: number) => Math.abs(left - right) <= 0.05;
        return {
          frameAspectRatio: Math.round((frameBounds.width / frameBounds.height) * 100) / 100,
          frameInset:
            aligned(frameBounds.left - bounds.left, 15) &&
            aligned(frameBounds.top - bounds.top, 15) &&
            aligned(bounds.right - frameBounds.right, 15) &&
            aligned(bounds.bottom - frameBounds.bottom, 15),
          masterAligned:
            aligned(masterBounds.left, frameBounds.left) &&
            aligned(masterBounds.top, frameBounds.top) &&
            aligned(masterBounds.width, frameBounds.width) &&
            aligned(masterBounds.height, frameBounds.height),
          centered:
            Math.abs(bounds.left + bounds.width / 2 - document.documentElement.clientWidth / 2) <=
              6 &&
            Math.abs(bounds.top + bounds.height / 2 - document.documentElement.clientHeight / 2) <=
              1,
        };
      }),
    )
    .toEqual({
      frameAspectRatio: 1.5,
      frameInset: true,
      masterAligned: true,
      centered: true,
    });

  await page.mouse.click(4, 4);
  await expect(dialog).toBeVisible();
  await page.getByRole("button", { name: "Close product tour" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".product-tour-pill")).toHaveCount(0);
});

test("keeps the tour pending through narrow and reduced-motion gates and closes with Escape", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 720 });
  await installMockApi(page, "signed_in", { joinDisposition: "joined" });

  await gotoApp(page, "/join/mock-token");
  await page.getByRole("button", { name: "Accept and open workspace" }).click();
  await expect(page.locator(".product-tour-pill")).toHaveCount(0);

  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(page.locator("body > .product-tour-pill")).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator(".product-tour-pill")).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(page.locator("body > .product-tour-pill")).toBeVisible();

  await page.getByRole("button", { name: /New to Tenso\? Take a tour/u }).click();
  const dialog = page.getByRole("dialog", { name: "Welcome to Tenso" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".product-tour-pill")).toHaveCount(0);
});

test("opens a message deep-link with an around window before continuing in either direction", async ({
  page,
}) => {
  const targetMessageId = mockMessageId(60);
  const { messageGetRequests } = await installMockApi(page, "signed_in", {
    messages: chatHistoryMessages(120),
  });

  await gotoApp(
    page,
    `/projects/${relayProjectRef}/workspace?message=${encodeURIComponent(targetMessageId)}`,
  );
  await expect(page.locator(`[id="chat-message-${targetMessageId}"]`)).toBeVisible();
  await expect
    .poll(() =>
      messageGetRequests.some(
        (requestUrl) => new URL(requestUrl).searchParams.get("around") === targetMessageId,
      ),
    )
    .toBe(true);
  await expect(page.getByRole("button", { name: "Jump to latest" })).toBeVisible();

  const stream = page.locator(".chat-stream");
  await stream.evaluate((element) => {
    element.scrollTop = 0;
  });
  await stream.dispatchEvent("scroll");
  await expect
    .poll(() =>
      messageGetRequests.some((requestUrl) => new URL(requestUrl).searchParams.has("before")),
    )
    .toBe(true);
});

test("observes Chat status as metadata without new messages or overflow", async ({
  page,
}, testInfo) => {
  await installMockApi(page, "signed_in", { requestStatus: true });
  const id = mockMessageId(1);
  let status: ChatRequestStatus = {
    operation: { kind: "chat_answer", ref: id },
    revision: 1,
    created_at: now,
    updated_at: now,
    status: "queued",
    phase: "queue",
  };
  await page.route("**/host/api/v1/worklist/submission*", (route) =>
    route.fulfill({ json: { request: null } }),
  );
  await page.route(`**/host/api/v1/chat-requests/${id}`, (route) =>
    route.fulfill({ json: status }),
  );
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  const metadata = page.locator(".message-request-status");
  await expect(metadata).toHaveText("Answer queued");
  status = {
    ...status,
    revision: 2,
    status: "failed",
    phase: "settled",
    failure: {
      code: "internal_error",
      category: "internal",
      recovery: "contact_support",
      diagnostic_id: `evt_${"a".repeat(124)}`,
    },
  };
  await expect(metadata).toContainText("The cause has not been confirmed");
  await expect(page.locator(".chat-stream .message-card")).toHaveCount(1);
  await expect(page.locator(".chat-stream .message-card")).not.toContainText("Diagnostic ID");
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 820 });
    await expectNoHorizontalOverflow(page);
    await expect(metadata).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath(`chat-request-${width}.png`),
      fullPage: true,
    });
  }
});

test("browser Chat submits Scratchpad and messages only through the Relay", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const hostRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().startsWith("http://127.0.0.1:4371")) hostRequests.push(request.url());
  });
  const { schedulerRunNowRequests, worklistSubmitRequests } = await installMockApi(
    page,
    "signed_in",
  );
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  await expect(page.locator(".chat-stream")).toBeVisible();
  await expectAuthorIsNotEllipsized(page, longAuthorId);
  await page.locator(".scratchpad-submit-button").click();
  await expect.poll(() => worklistSubmitRequests.length).toBe(1);
  expect(schedulerRunNowRequests).toHaveLength(0);
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("Automated Playwright message");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.locator(".chat-stream")).toContainText("Automated Playwright message");
  expect(hostRequests).toEqual([]);
  await expectNoHorizontalOverflow(page);
});

for (const decision of [
  { id: "allow_once", label: "Allow once", outcome: "accepted" },
  { id: "deny", label: "Deny", outcome: "declined" },
] as const)
  test(`approval card submits ${decision.id} once and shows its resolved state`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const options: { activeApprovalProjection: unknown } = {
      activeApprovalProjection: activeApproval(),
    };
    await installMockApi(page, "signed_in", options);
    let requests = 0;
    let releaseResponse = () => {};
    const responseGate = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    await page.route("**/host/api/v1/approvals/**", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill(json(options.activeApprovalProjection));
        return;
      }
      requests++;
      const body = route.request().postDataJSON() as {
        command_id: string;
        payload: { decision_id: string };
      };
      expect(body.payload).toEqual({ decision_id: decision.id });
      await responseGate;
      options.activeApprovalProjection = {
        ...activeApproval(),
        state: "resolved",
        resolution: {
          decision_id: decision.id,
          label: decision.label,
          outcome: decision.outcome,
          decided_at: now,
        },
      };
      await route.fulfill(
        json({
          command_id: body.command_id,
          disposition: { kind: "accepted" },
          invalidates: [{ kind: "approval" }, { kind: "execution_status" }, { kind: "bootstrap" }],
          result: { approval: options.activeApprovalProjection },
        }),
      );
    });

    await gotoApp(page, `/projects/${relayProjectRef}/workspace`);

    const approvalCard = page.locator(".chat-approval-card.is-fixed-open");
    await expect(approvalCard).toBeVisible();
    await expect(approvalCard).toContainText("Approve command");
    await expect(approvalCard.getByRole("button", { name: "Allow once" })).toBeVisible();
    await expect(approvalCard.getByRole("button", { name: "Deny" })).toBeVisible();
    await expect
      .poll(async () => {
        const bounds = await approvalCard.boundingBox();
        return bounds !== null && bounds.x >= 0 && bounds.x + bounds.width <= 390;
      })
      .toBe(true);
    await expectNoHorizontalOverflow(page);
    await approvalCard.getByRole("button", { name: decision.label, exact: true }).click();
    await expect.poll(() => requests).toBe(1);
    await expect(approvalCard.getByRole("button", { name: "Allow once" })).toBeDisabled();
    await expect(approvalCard.getByRole("button", { name: "Deny", exact: true })).toBeDisabled();
    releaseResponse();
    await expect(page.locator(".chat-approval-card.is-fixed-open")).toHaveCount(0);
    await expect(page.locator(".chat-approval-card")).toContainText(decision.label);
    expect(requests).toBe(1);
  });

test("browser running progress uses the compact summary and project indicator", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installMockApi(page, "signed_in", {
    executionStatusProjection: {
      status: "running",
      summary: "Running task: Refine visual feedback.",
      active_task: { id: "task_phase45_score", title: "Refine visual feedback", status: "running" },
      active_activity: {
        activity_ref: "activity_phase45_score",
        activity_kind: "run",
        started_at: now,
      },
      updated_at: now,
    },
  });
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  await expect(page.locator(".execution-summary")).toBeVisible();
  await expect(page.locator(".desktop-project-signal.is-running")).toBeVisible();
  await expect(page.locator(".running-score")).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});

test("keeps the chat composer stable for IME composition and empty deletes", async ({ page }) => {
  await installMockApi(page, "signed_in");

  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);

  const editor = page.getByRole("textbox", { name: "Message" });
  const sendButton = page.locator(".composer-send-button");
  const editorState = () =>
    editor.evaluate((node) => {
      const editorNode = node as HTMLDivElement;
      const selection = editorNode.ownerDocument.getSelection();
      let caret = -1;
      if (
        selection !== null &&
        selection.rangeCount > 0 &&
        editorNode.contains(selection.getRangeAt(0).endContainer)
      ) {
        const range = selection.getRangeAt(0).cloneRange();
        const beforeRange = range.cloneRange();
        beforeRange.selectNodeContents(editorNode);
        beforeRange.setEnd(range.endContainer, range.endOffset);
        caret = beforeRange.toString().length;
      }

      return { text: editorNode.textContent ?? "", caret };
    });

  await editor.click();
  await editor.evaluate((node) => {
    const editorNode = node as HTMLDivElement;
    const selection = editorNode.ownerDocument.getSelection();
    const placeCaretAtEnd = () => {
      const range = editorNode.ownerDocument.createRange();
      range.selectNodeContents(editorNode);
      range.collapse(false);
      selection?.removeAllRanges();
      selection?.addRange(range);
    };

    editorNode.focus();
    editorNode.textContent = "w";
    placeCaretAtEnd();
    editorNode.dispatchEvent(
      new InputEvent("input", {
        data: "w",
        inputType: "insertText",
        bubbles: true,
        isComposing: false,
      }),
    );
    editorNode.dispatchEvent(new CompositionEvent("compositionstart", { data: "", bubbles: true }));
    editorNode.textContent = "w我";
    placeCaretAtEnd();
    editorNode.dispatchEvent(new CompositionEvent("compositionend", { data: "我", bubbles: true }));
  });

  await expect(editor).toHaveText("我");
  await expect(sendButton).toBeEnabled();
  await sendButton.click();
  await expect(page.locator(".message-card p", { hasText: "我" })).toBeVisible();

  await editor.click();
  await editor.evaluate((node) => {
    const editorNode = node as HTMLDivElement;
    const selection = editorNode.ownerDocument.getSelection();
    const placeCaretAtEnd = () => {
      const range = editorNode.ownerDocument.createRange();
      range.selectNodeContents(editorNode);
      range.collapse(false);
      selection?.removeAllRanges();
      selection?.addRange(range);
    };

    editorNode.focus();
    editorNode.dispatchEvent(
      new CompositionEvent("compositionstart", { data: "w", bubbles: true }),
    );
    editorNode.textContent = "w";
    placeCaretAtEnd();
    editorNode.dispatchEvent(
      new InputEvent("input", {
        data: "w",
        inputType: "insertCompositionText",
        bubbles: true,
        isComposing: true,
      }),
    );
  });

  await expect(sendButton).toBeDisabled();

  await editor.evaluate((node) => {
    const editorNode = node as HTMLDivElement;
    const selection = editorNode.ownerDocument.getSelection();
    const placeCaretAtEnd = () => {
      const range = editorNode.ownerDocument.createRange();
      range.selectNodeContents(editorNode);
      range.collapse(false);
      selection?.removeAllRanges();
      selection?.addRange(range);
    };

    editorNode.textContent = "我";
    placeCaretAtEnd();
    editorNode.dispatchEvent(new CompositionEvent("compositionend", { data: "我", bubbles: true }));
  });

  await expect(sendButton).toBeEnabled();
  await sendButton.click();
  await expect(page.locator(".message-card p", { hasText: "我" })).toHaveCount(2);

  await editor.fill("first");
  await editor.press("Shift+Enter");
  await expect.poll(editorState).toEqual({ text: "first\n", caret: 6 });
  await editor.pressSequentially("second");
  await expect.poll(editorState).toEqual({ text: "first\nsecond", caret: 12 });

  await editor.fill("first");
  await editor.press("Shift+Enter");
  await editor.press("Shift+Enter");
  await expect.poll(editorState).toEqual({ text: "first\n\n", caret: 7 });
  await editor.press("Backspace");
  await expect.poll(editorState).toEqual({ text: "first\n", caret: 6 });
  await editor.press("Backspace");
  await expect.poll(editorState).toEqual({ text: "first", caret: 5 });
  await editor.press("Backspace");
  await expect.poll(editorState).toEqual({ text: "firs", caret: 4 });

  await editor.fill("first");
  await editor.press("Shift+Enter");
  await editor.press("Backspace");
  await expect.poll(editorState).toEqual({ text: "first", caret: 5 });

  await editor.fill("删除测试");
  await editor.press("ControlOrMeta+A");
  await editor.press("Backspace");
  await expect(editor).toHaveText("");
  await expect(sendButton).toBeDisabled();
  await expect(page.locator(".desktop-shell")).toBeVisible();

  await editor.evaluate((node) => {
    const editorNode = node as HTMLDivElement;
    const selection = editorNode.ownerDocument.getSelection();
    const placeCaretAtEnd = () => {
      const range = editorNode.ownerDocument.createRange();
      range.selectNodeContents(editorNode);
      range.collapse(false);
      selection?.removeAllRanges();
      selection?.addRange(range);
    };

    editorNode.focus();
    editorNode.textContent = "w";
    placeCaretAtEnd();
    editorNode.dispatchEvent(
      new InputEvent("input", {
        data: "w",
        inputType: "insertText",
        bubbles: true,
        isComposing: false,
      }),
    );
    editorNode.dispatchEvent(new CompositionEvent("compositionstart", { data: "", bubbles: true }));
    editorNode.textContent = "w我";
    placeCaretAtEnd();
    editorNode.dispatchEvent(new CompositionEvent("compositionend", { data: "我", bubbles: true }));
  });

  await expect(editor).toHaveText("我");
  await expect(sendButton).toBeEnabled();
  await editor.press("ControlOrMeta+A");
  await editor.press("Backspace");
  await expect(editor).toHaveText("");
  await expect(sendButton).toBeDisabled();

  await editor.fill("@Ada ");
  await expect(page.locator(".composer .mention-input-token")).toHaveText("@Ada");
  await editor.press("ControlOrMeta+A");
  await editor.press("Backspace");
  await expect(editor).toHaveText("");
  await expect(sendButton).toBeDisabled();

  await editor.pressSequentially("@ten");
  await expect(page.getByRole("option", { name: "@tenso", exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: "@tutti", exact: true })).toHaveCount(0);
  await page.getByRole("option", { name: "@tenso", exact: true }).click();
  await expect(page.locator(".composer .mention-input-token")).toHaveText("@tenso");
  await expect(page.locator(".desktop-shell")).toBeVisible();
  await expect(page.locator(".desktop-shell")).toBeVisible();
});

async function composerSelection(editor: Locator) {
  return editor.evaluate((node) => {
    const selection = node.ownerDocument.getSelection();
    if (!selection || !selection.rangeCount) return { text: node.textContent, caret: -1 };
    const range = selection.getRangeAt(0).cloneRange();
    if (!node.contains(range.endContainer)) return { text: node.textContent, caret: -1 };
    const before = range.cloneRange();
    before.selectNodeContents(node);
    before.setEnd(range.endContainer, range.endOffset);
    return { text: node.textContent, caret: before.toString().length };
  });
}

for (const prefix of ["保留的草稿", "@tenso "]) {
  const inputName = "Message";
  test(`IME confirmation never sends ${prefix}, then intentional Enter sends and clears`, async ({
    page,
  }) => {
    await installMockApi(page, "signed_in");
    await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
    const editor = page.getByRole("textbox", { name: inputName, exact: true });
    await editor.fill(prefix);
    const sent: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/messages"))
        sent.push(request.postData() ?? "");
    });
    // Safari can dispatch compositionend before the confirming keydown; keyCode 229
    // remains the IME marker even though isComposing has already become false.
    await editor.evaluate((node, prefix) => {
      node.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
      node.textContent = `${prefix}中文`;
      const range = node.ownerDocument.createRange();
      range.selectNodeContents(node);
      range.collapse(false);
      const selection = node.ownerDocument.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      node.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          data: "中文",
          inputType: "insertCompositionText",
          isComposing: true,
        }),
      );
      node.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "中文" }));
      node.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Enter",
          code: "Enter",
          keyCode: 229,
          isComposing: false,
        }),
      );
      node.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          data: "中文",
          inputType: "insertFromComposition",
        }),
      );
      node.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Enter", keyCode: 13 }));
    }, prefix);
    // Drain browser events/network scheduling before asserting the absence of a send.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    expect(sent).toEqual([]);
    await expect(editor).toHaveText(`${prefix}中文`);
    await editor.press("Enter");
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toContain(`${prefix}中文`);
    await expect(editor).toHaveText("");
  });
}

test("mention editing preserves the caret when a token becomes editable", async ({ page }) => {
  await installMockApi(page, "signed_in");
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  const editor = page.getByRole("textbox", { name: "Message", exact: true });
  await editor.fill("@tenso hello");
  await expect(editor.locator(".mention-input-token")).toHaveText("@tenso");
  await editor.evaluate((node) => {
    const token = node.querySelector(".mention-input-token")!;
    const range = node.ownerDocument.createRange();
    range.setStartAfter(token);
    range.collapse(true);
    const selection = node.ownerDocument.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    node.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "ArrowLeft" }));
  });
  await expect.poll(() => composerSelection(editor)).toEqual({ text: "@tenso hello", caret: 6 });
  await editor.pressSequentially("x");
  await expect.poll(() => composerSelection(editor)).toEqual({ text: "@tensox hello", caret: 7 });
});

test("mention editing preserves backward selection through token repaint", async ({ page }) => {
  await installMockApi(page, "signed_in");
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  const editor = page.getByRole("textbox", { name: "Message", exact: true });
  await editor.fill("@tenso hello");
  await expect(editor.locator(".mention-input-token")).toHaveText("@tenso");
  await editor.evaluate((node) => {
    const token = node.querySelector(".mention-input-token")!;
    const index = [...node.childNodes].indexOf(token);
    node.ownerDocument.getSelection()?.setBaseAndExtent(node, index + 1, node, index);
    node.dispatchEvent(
      new KeyboardEvent("keyup", { bubbles: true, key: "ArrowLeft", shiftKey: true }),
    );
  });
  await expect(editor.locator(".mention-input-token")).toHaveCount(0);
  expect(
    await editor.evaluate((node) => {
      const selection = node.ownerDocument.getSelection()!;
      return {
        text: selection.toString(),
        anchor: selection.anchorOffset,
        focus: selection.focusOffset,
      };
    }),
  ).toEqual({ text: "@tenso", anchor: 6, focus: 0 });
  await editor.pressSequentially("new");
  await expect(editor).toHaveText("new hello");
});

test("mention completion cannot reset the caret after subsequent typing", async ({ page }) => {
  await installMockApi(page, "signed_in");
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  const editor = page.getByRole("textbox", { name: "Message", exact: true });
  await editor.pressSequentially("@ten");
  await expect(page.getByRole("option", { name: "@tenso", exact: true })).toBeVisible();
  await page.evaluate(() => {
    const original = window.requestAnimationFrame.bind(window);
    const queued: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (callback) => {
      queued.push(callback);
      return queued.length;
    };
    Object.assign(window, {
      flushMentionFrames: () => {
        window.requestAnimationFrame = original;
        queued.forEach((callback) => callback(performance.now()));
      },
    });
  });
  await editor.press("Enter");
  await expect(editor).toHaveText("@tenso ");
  await editor.pressSequentially("hello");
  await page.evaluate(() =>
    (window as unknown as { flushMentionFrames: () => void }).flushMentionFrames(),
  );
  await expect.poll(() => composerSelection(editor)).toEqual({ text: "@tenso hello", caret: 12 });
  await editor.pressSequentially("!");
  await expect(editor).toHaveText("@tenso hello!");
});

test("mention repaint does not steal focus after leaving the editor", async ({ page }) => {
  await installMockApi(page, "signed_in");
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  const editor = page.getByRole("textbox", { name: "Message", exact: true });
  await editor.fill("@tenso");
  await expect(editor.locator(".mention-input-token")).toHaveCount(0);
  const run = page.locator(".scratchpad-submit-button");
  await run.focus();
  await expect(run).toBeFocused();
  await expect(editor.locator(".mention-input-token")).toHaveText("@tenso");
});

test("mention toolbar inserts at the current caret and keeps subsequent typing in place", async ({
  page,
}) => {
  await installMockApi(page, "signed_in");
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  const editor = page.getByRole("textbox", { name: "Message", exact: true });
  await editor.fill("before after");
  await editor.evaluate((node) => {
    node.ownerDocument.getSelection()?.setPosition(node.firstChild, 7);
    node.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "ArrowLeft" }));
  });
  await expect.poll(() => composerSelection(editor)).toEqual({ text: "before after", caret: 7 });
  await page.getByRole("button", { name: "Mention people", exact: true }).click();
  await page.getByRole("option", { name: "@tenso", exact: true }).click();
  await expect(editor).toBeFocused();
  await expect
    .poll(() => composerSelection(editor))
    .toEqual({ text: "before @tenso after", caret: 14 });
  await editor.pressSequentially("hello ");
  await expect(editor).toHaveText("before @tenso hello after");
});

test("shows Scratchpad run command disposition feedback", async ({ page }) => {
  const { worklistSubmitRequests } = await installMockApi(page, "signed_in", {
    worklistSubmitDisposition: { kind: "scratchpad_empty" },
  });

  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);

  await page.locator(".scratchpad-submit-button").click();
  await expect
    .poll(() => worklistSubmitRequests.length, {
      message: "Scratchpad Run requested Worklist submit",
    })
    .toBe(1);
  await expect(page.getByRole("alert")).toContainText("Scratchpad run blocked");
  await expect(page.getByRole("alert")).toContainText(
    "Scratchpad is empty. Let it refresh before running.",
  );
  await expect(page.locator(".desktop-shell")).toBeVisible();
});

test("renders Worklist full page with task detail", async ({ page }) => {
  await installMockApi(page, "signed_in");

  await gotoApp(page, `/projects/${relayProjectRef}/worklist?task=task_phase45_static_check`);

  await expect(page).toHaveTitle("tutti-default | Tenso");
  await expect(page.locator(".worklist-workspace-grid")).toBeVisible();
  await expect(page.locator(".worklist-page-panel")).toBeVisible();
  await expect(page.locator(".task-row.is-selected")).toBeVisible();
  await expect(page.locator(".task-detail-card")).toContainText("Task contract");
  await expect(page.locator(".task-detail-card")).toContainText("Evidence");
  await expect(page.locator(".run-result-list")).toBeVisible();
  await expect(page.getByRole("button", { name: "Run now" })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("dialog", { name: "Details", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toContainText("Task contract");
  await page.keyboard.press("Escape");
  await expect(page.locator(".worklist-page-panel > .panel-header")).toBeHidden();
  await expectNoHorizontalOverflow(page);
});

test("lost Retry response reads the accepted task without replaying the command", async ({
  page,
}) => {
  const { retryTaskRequests } = await installMockApi(page, "signed_in", {
    manualRetryFixture: true,
    retryResponseLost: true,
  });
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  const card = page.locator(".chat-task-result-card.is-failed");
  await card.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText("Request acceptance not confirmed", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Retried", exact: true })).toBeDisabled();
  expect(retryTaskRequests).toHaveLength(1);
});

test("runtime failure language persists and diagnostics never resubmit work", async ({ page }) => {
  const { retryTaskRequests } = await installMockApi(page, "signed_in", {
    manualRetryFixture: true,
  });
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  await page.evaluate(() => {
    localStorage.setItem("tenso.user-language", "zh-Hans");
    window.dispatchEvent(new Event("storage"));
  });
  const card = page.locator(".chat-task-result-card.is-failed");
  await expect(card).toContainText("项目未通过检查");
  await expect(card).toContainText("发生阶段：检查结果");
  await expect(card.locator("details")).not.toHaveAttribute("open");
  await card.locator("summary").click();
  await expect(card.locator("pre")).toContainText("The visual parity check failed.");
  await page.reload();
  await expect(card).toContainText("项目未通过检查");
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expectNoHorizontalOverflow(page);
    await expect(card.getByRole("button", { name: "重试", exact: true })).toBeVisible();
  }
  expect(retryTaskRequests).toHaveLength(0);
  await card.getByRole("button", { name: "重试", exact: true }).click();
  await expect.poll(() => retryTaskRequests.length).toBe(1);
  await expect(card.getByRole("button", { name: "已重试", exact: true })).toBeDisabled();
});

test("retries a failed Task directly from the Chat result card without confirmation", async ({
  page,
}) => {
  const { retryTaskRequests } = await installMockApi(page, "signed_in", {
    manualRetryFixture: true,
  });

  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  const card = page.locator(".chat-task-result-card.is-failed");
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.poll(() => retryTaskRequests.length).toBe(1);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Retried", exact: true })).toBeDisabled();
});

test("retries a failed Task from Worklist detail with the shared action", async ({ page }) => {
  const { retryTaskRequests } = await installMockApi(page, "signed_in", {
    manualRetryFixture: true,
  });

  await gotoApp(page, `/projects/${relayProjectRef}/worklist?task=task_phase45_static_check`);
  const detail = page.locator(".task-detail-card");
  await expect(detail).toContainText("The visual parity check failed.");
  await detail.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.poll(() => retryTaskRequests.length).toBe(1);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "Retried", exact: true })).toBeDisabled();
});

test("Activity uses a scrollable feed with expandable evidence", async ({ page }) => {
  await installMockApi(page, "signed_in");
  await gotoApp(page, `/projects/${relayProjectRef}/timeline`);
  await expect(page.getByRole("button", { name: "Activity", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator(".timeline-overview, .timeline-audit-header")).toHaveCount(0);
  const events = page.locator(".timeline-events");
  await expect(events).toBeVisible();
  await expect(events).toHaveCSS("overflow-y", "auto");
  await page.locator(".timeline-event-toggle").first().click();
  await expect(page.locator(".timeline-trace-card").first()).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoHorizontalOverflow(page);
});

test("renders Settings read-only projection and copy action", async ({ page }) => {
  await installMockApi(page, "signed_in");

  await gotoApp(page, `/projects/${relayProjectRef}/settings`);

  await expect(page.locator(".settings-workspace-grid")).toBeVisible();
  await expect(page.locator(".settings-sheet")).toBeVisible();
  await expect(page.locator(".desktop-toolbar-context")).toContainText("Settings");
  await expect(page.locator(".desktop-setting-row", { hasText: "Project name" })).toBeVisible();
  const membersRow = page.getByRole("region", { name: "Members & collaboration", exact: true });
  await expect(membersRow).toContainText("Phase Shot");
  await expect(membersRow).toContainText("Taylor Ellis");
  await expect(page.locator(".desktop-setting-row", { hasText: "Host version" })).toContainText(
    "0.0.0",
  );
  await expect(page.getByText("Model access", { exact: true })).toBeVisible();
  await expect(page.locator(".desktop-setting-row", { hasText: "Role" })).toContainText("Member");
  await expect(page.getByRole("button", { name: /Change model from/ })).toHaveCount(0);
  await expect(page.getByText("membership.label")).toHaveCount(0);
  await expect(page.getByText("joined_at")).toHaveCount(0);
  await expect(page.getByText("redacted_key")).toHaveCount(0);
  await expect(page.getByText("sk-proj...mock")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy" })).toBeVisible();
  await expect(page.locator(".desktop-setting-row", { hasText: "client_session_id" })).toHaveCount(
    0,
  );
  await expect(page.locator("input[aria-label='API key']")).toHaveCount(0);
  const settingsGrid = page.locator(".settings-workspace-grid");
  const settingsSheet = page.locator(".settings-sheet");
  await expect
    .poll(async () => {
      const gridBox = await settingsGrid.boundingBox();
      const sheetBox = await settingsSheet.boundingBox();
      return gridBox === null || sheetBox === null ? 0 : gridBox.height - sheetBox.height;
    })
    .toBeLessThanOrEqual(22);
  await expectNoHorizontalOverflow(page);
});

for (const desktop of [false, true]) {
  test(`${desktop ? "Desktop allows" : "Browser hides"} owner model editing`, async ({ page }) => {
    if (desktop) {
      await page.setViewportSize({ width: 1240, height: 820 });
      await page.addInitScript(() =>
        Object.defineProperty(window, "tensoDesktop", {
          value: { version: 1, request: () => Promise.reject(new Error("Console offline")) },
        }),
      );
    }
    const rowSelector = ".desktop-setting-row";
    const { providerModelDiscoveryRequests, providerModelUpdateRequests } = await installMockApi(
      page,
      "signed_in",
      { membershipLabel: "owner" },
    );

    await gotoApp(page, `/projects/${relayProjectRef}/settings`);

    await expect(page.locator(rowSelector, { hasText: "Role" })).toContainText("Owner");
    const modelTrigger = page.getByRole("button", { name: "Change model from gpt-5.5" });
    if (!desktop) {
      await expect(modelTrigger).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Open in App", exact: true })).toBeVisible();
      expect(providerModelDiscoveryRequests).toEqual([]);
      expect(providerModelUpdateRequests).toEqual([]);
      return;
    }
    await expect(modelTrigger).toHaveText("gpt-5.5");
    await expect(modelTrigger).toHaveCSS("text-decoration-line", "none");
    await modelTrigger.click();
    await expect.poll(() => providerModelDiscoveryRequests.length).toBe(1);
    const modelInput = page.getByRole("combobox", { name: "Model" });
    await expect(modelInput).toBeVisible();
    await expect
      .poll(async () => (await modelInput.boundingBox())?.height ?? 0)
      .toBeGreaterThanOrEqual(42);
    await expect(page.getByRole("option", { name: "gpt-5-mini" })).toBeVisible();
    if (desktop) {
      await page.screenshot({
        animations: "disabled",
        path: test.info().outputPath("desktop-settings-model.png"),
      });
      await page.setViewportSize({ width: 800, height: 600 });
      await expectNoHorizontalOverflow(page);
    }
    await page.getByRole("option", { name: "gpt-5-mini" }).click();
    await page.getByRole("button", { name: "Save" }).click();

    await expect.poll(() => providerModelUpdateRequests.length).toBe(1);
    await expect(page.getByText("Model saved", { exact: true })).toBeVisible();
    await expect(page.locator(rowSelector, { hasText: "Model" })).toContainText("gpt-5-mini");
    await expect(page.getByRole("combobox", { name: "Model" })).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
  });
}

test("starts Artifact preview from the project runtime before opening Artifacts", async ({
  page,
}) => {
  const { artifactLeaseRequests, artifactPreviewSessionRequests } = await installMockApi(
    page,
    "signed_in",
    { artifactMode: "server" },
  );

  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  await expect
    .poll(() => artifactLeaseRequests.length, {
      message: "Workspace project runtime acquired an Artifact preview lease",
    })
    .toBeGreaterThanOrEqual(1);
  await expect(
    page.locator('.desktop-nav-badge[aria-label="Live preview available"]'),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Artifacts.*Live preview available/iu }),
  ).toBeVisible();
  expect(artifactPreviewSessionRequests).toHaveLength(0);

  await page.getByRole("button", { name: /Artifacts.*Live preview available/iu }).click();
  await expect.poll(() => artifactPreviewSessionRequests.length).toBe(1);
  await expect(page.locator(".artifact-iframe")).toHaveAttribute(
    "src",
    artifactPreviewBootstrapUrl,
  );
});

test("selects real Artifact elements, sends a feedback batch, and keeps its Chat card static", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2300, height: 1080 });
  const { artifactFeedbackRequests } = await installMockApi(page, "signed_in", {
    artifactMode: "static",
    artifactFeedback: true,
  });

  await gotoApp(page, `/projects/${relayProjectRef}/artifacts`);
  const feedbackButton = page.getByRole("button", { name: "Comments" });
  await expect(feedbackButton).toBeEnabled();
  const workspaceShellBefore = await page.locator(".desktop-shell").boundingBox();
  await feedbackButton.click();
  await expect(page.getByRole("button", { name: "Submit change feedback" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Close comments" })).toHaveCount(0);
  const workspaceShellAfter = await page.locator(".desktop-shell").boundingBox();
  const artifactPanelBox = await page.locator(".artifacts-panel").boundingBox();
  const commentsRailBox = await page.locator(".artifact-comments-rail").boundingBox();
  expect(workspaceShellBefore).not.toBeNull();
  expect(workspaceShellAfter).not.toBeNull();
  expect(artifactPanelBox).not.toBeNull();
  expect(commentsRailBox).not.toBeNull();
  if (workspaceShellBefore !== null && workspaceShellAfter !== null) {
    expect(workspaceShellAfter.x).toBeCloseTo(workspaceShellBefore.x, 1);
    expect(workspaceShellAfter.width).toBeCloseTo(workspaceShellBefore.width, 1);
  }
  if (artifactPanelBox !== null && commentsRailBox !== null) {
    expect(commentsRailBox.x).toBeGreaterThanOrEqual(artifactPanelBox.x + artifactPanelBox.width);
  }

  const preview = page.frameLocator(".artifact-iframe");
  await preview.locator("#invite-button span").click();
  await expect(page.getByRole("button", { name: "Cancel selected element" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel selected element" }).click();
  await expect(page.getByRole("textbox", { name: "Comment for selected element" })).toHaveCount(0);
  await preview.locator("#invite-button span").click();
  const firstComment = page.getByRole("textbox", { name: "Comment for selected element" });
  const fullComment = "需求细节".repeat(1200) + "保留最后一项";
  await expect(firstComment).toHaveAttribute("maxlength", "5000");
  await firstComment.fill(fullComment);
  await firstComment.press("Enter");
  await expect(page.locator(".artifact-comment-card.is-sent")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Remove comment 1" })).toBeVisible();
  const embeddedFrameBounds = await preview.locator("#embedded-frame").boundingBox();
  expect(embeddedFrameBounds).not.toBeNull();
  if (embeddedFrameBounds !== null) {
    await page.mouse.click(
      embeddedFrameBounds.x + embeddedFrameBounds.width / 2,
      embeddedFrameBounds.y + embeddedFrameBounds.height / 2,
    );
  }
  const secondComment = page.getByRole("textbox", { name: "Comment for selected element" });
  await secondComment.fill("Increase the chart contrast.");
  await secondComment.press("Shift+Enter");
  await expect(secondComment).toHaveValue("Increase the chart contrast.\n");
  await page.getByRole("button", { name: "Add comment" }).click();
  await page.getByRole("button", { name: "Submit change feedback" }).click();

  await expect.poll(() => artifactFeedbackRequests.length).toBe(1);
  expect(artifactFeedbackRequests[0]).toMatchObject({
    expected_preview_generation: "artifact_preview_1",
    annotations: [
      {
        document_url: "/__tutti_preview_bootstrap#token=phase45-preview-capability",
        comment: fullComment,
        target: {
          snapshot: {
            element_kind: "control",
            role: "button",
            accessible_name: "Invite",
          },
        },
      },
      {
        comment: "Increase the chart contrast.",
        target: {
          snapshot: {
            tag_name: "iframe",
            accessible_name: "Embedded chart",
          },
        },
      },
    ],
  });

  const card = page.locator(".artifact-feedback-card");
  await expect(card).toBeVisible();
  await card.locator(":scope > summary").click();
  await expect(card).toContainText(fullComment);
  await expect(card).toContainText("Embedded chart");
  await expect(card.getByRole("button", { name: "View in Artifact" })).toHaveCount(0);
});

test("keeps Artifact feedback cards static across preview generations", async ({
  page,
  context,
}) => {
  await installMockApi(page, "signed_in", {
    artifactMode: "static",
    artifactFeedback: true,
    messages: [artifactFeedbackMessage({ previewGeneration: "artifact_preview_old" })],
  });
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  const staleCard = page.locator(".artifact-feedback-card");
  await staleCard.locator(":scope > summary").click();
  await expect(staleCard).toContainText("Make the invitation action easier to notice.");
  await expect(staleCard.getByRole("button", { name: "View in Artifact" })).toHaveCount(0);

  const dynamicPage = await context.newPage();
  await installMockApi(dynamicPage, "signed_in", {
    artifactMode: "static",
    artifactFeedback: true,
    messages: [
      artifactFeedbackMessage({
        previewGeneration: "artifact_preview_1",
        dynamicTargetMissing: true,
      }),
    ],
  });
  await gotoApp(dynamicPage, `/projects/${relayProjectRef}/workspace`);
  const dynamicCard = dynamicPage.locator(".artifact-feedback-card");
  await dynamicCard.locator(":scope > summary").click();
  await expect(dynamicCard).toContainText("Make the invitation action easier to notice.");
  await expect(dynamicCard.getByRole("button", { name: "View in Artifact" })).toHaveCount(0);
});

test("keeps the ordinary Artifact preview usable when the Relay bridge is unavailable", async ({
  page,
}) => {
  await installMockApi(page, "signed_in", {
    artifactMode: "static",
    artifactFeedback: true,
    artifactBridge: false,
  });
  await gotoApp(page, `/projects/${relayProjectRef}/artifacts`);

  await expect(
    page.frameLocator(".artifact-iframe").getByRole("heading", { name: "Artifact preview" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Comments" })).toBeDisabled();
});

test("renders Artifacts empty, invalid, and static ready states", async ({ page, context }) => {
  await installMockApi(page, "signed_in", { artifactMode: "not_declared" });
  await gotoApp(page, `/projects/${relayProjectRef}/artifacts`);
  await expect(page.locator(".artifacts-workspace-grid")).toBeVisible();
  await expect(page.locator(".artifact-empty-preview")).toContainText("No artifact");
  await expect(page.locator(".artifact-side-panel")).toHaveCount(0);
  await expect(page.locator(".artifact-browser-bar")).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  const invalidPage = await context.newPage();
  await installMockApi(invalidPage, "signed_in", { artifactMode: "invalid" });
  await gotoApp(invalidPage, `/projects/${relayProjectRef}/artifacts`);
  await expect(invalidPage.locator(".artifact-empty-preview")).toContainText("Invalid artifact");
  await expect(invalidPage.locator(".artifact-empty-preview")).toContainText(
    "The preview configuration could not be read. Check the latest task result.",
  );
  await expect(invalidPage.locator(".artifact-side-panel")).toHaveCount(0);
  await expect(invalidPage.locator(".artifact-browser-bar")).toHaveCount(0);
  await expectNoHorizontalOverflow(invalidPage);

  const staticPage = await context.newPage();
  const { artifactPreviewSessionRequests: staticPreviewSessionRequests } = await installMockApi(
    staticPage,
    "signed_in",
    { artifactMode: "static" },
  );
  await gotoApp(staticPage, `/projects/${relayProjectRef}/artifacts`);
  const iframe = staticPage.locator(".artifact-iframe");
  await expect(iframe).toBeVisible();
  await expect.poll(() => staticPreviewSessionRequests.length).toBe(1);
  await expect(iframe).toHaveAttribute("sandbox", "allow-scripts allow-forms allow-same-origin");
  await expect(iframe).toHaveAttribute("src", artifactPreviewBootstrapUrl);
  await expect(staticPage.locator(".artifacts-panel .task-tag")).toHaveCount(0);
  await expect(staticPage.locator(".artifact-side-panel")).toHaveCount(0);
  await expect(staticPage.locator(".artifact-browser-bar")).toHaveCount(0);
  await expectNoHorizontalOverflow(staticPage);
  await staticPage.setViewportSize({ width: 390, height: 844 });
  await staticPage.getByRole("button", { name: "Show sidebar", exact: true }).click();
  await expect(staticPage.getByRole("button", { name: /Artifacts.*available/iu })).toBeVisible();
  await staticPage.keyboard.press("Escape");
  await expect(iframe).toBeVisible();
  await expect(staticPage.getByRole("group", { name: "Preview size" })).toBeVisible();
  await expectNoHorizontalOverflow(staticPage);

  const serverPage = await context.newPage();
  const { artifactLeaseRequests, artifactPreviewSessionRequests: serverPreviewSessionRequests } =
    await installMockApi(serverPage, "signed_in", { artifactMode: "server" });
  await gotoApp(serverPage, `/projects/${relayProjectRef}/artifacts`);
  await expect
    .poll(() => artifactLeaseRequests.length, {
      message: "Artifacts page acquired a preview lease",
    })
    .toBeGreaterThanOrEqual(1);
  await expect.poll(() => serverPreviewSessionRequests.length).toBe(1);
  await expect(serverPage.locator(".artifact-iframe")).toHaveAttribute(
    "src",
    artifactPreviewBootstrapUrl,
  );
  await expect(serverPage.locator(".artifacts-panel .task-tag")).toHaveCount(0);
  await expect(serverPage.getByRole("button", { name: /Restart|Stop artifact/iu })).toHaveCount(0);
  await expect(serverPage.locator(".artifact-side-panel")).toHaveCount(0);
  await expect(serverPage.locator(".artifact-browser-bar")).toHaveCount(0);
  await expectNoHorizontalOverflow(serverPage);

  const updatingPage = await context.newPage();
  await installMockApi(updatingPage, "signed_in", {
    artifactMode: "updating",
    executionStatusProjection: {
      status: "running",
      summary: "Running task: Update the Artifact.",
      active_task: {
        id: "task_phase45_artifact_update",
        title: "Update the Artifact",
        status: "running",
      },
      active_activity: {
        activity_ref: "activity_phase45_artifact_update",
        activity_kind: "run",
        started_at: now,
      },
      updated_at: now,
    },
  });
  await gotoApp(updatingPage, `/projects/${relayProjectRef}/artifacts`);
  await expect(updatingPage.locator(".artifact-empty-preview")).toContainText(
    "Artifact is updating",
  );
  await expect(updatingPage.locator(".sidebar-button-badge.is-pill")).toHaveCount(0);
  await expect(
    updatingPage.getByRole("button", { name: /Artifacts.*Live preview available/iu }),
  ).toHaveCount(0);
  await updatingPage.setViewportSize({ width: 390, height: 844 });
  await expect(updatingPage.locator(".sidebar-button-badge.is-pill")).toHaveCount(0);
  await expectNoHorizontalOverflow(updatingPage);
});

test("Desktop conversation integrates project navigation, composer and Scratchpad in one shell", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1240, height: 820 });
  await page.addInitScript(() =>
    Object.defineProperty(window, "tensoDesktop", {
      value: {
        version: 1,
        // This case covers remote membership with an unavailable local Console.
        request: () => Promise.reject(new Error("Local Console offline in fixture")),
      },
    }),
  );
  const messages: MockMessage[] = [
    {
      id: mockMessageId(1),
      scope: { kind: "main_chat" },
      author: { kind: "human", ref: account().account_ref, display_name: "Alex Chen" },
      message_kind: "user_text",
      body: "I'd like to make a quiet place for our weekend notes. Something simple, with a reading list and a few photos.",
      created_at: now,
    },
    {
      id: mockMessageId(2),
      scope: { kind: "main_chat" },
      author: { kind: "agent", ref: "tenso", display_name: "Tenso" },
      message_kind: "agent_text",
      body: "A small journal sounds like a good start. We can give each weekend its own page, with space for notes, links, and photos.\n\nWould you like everyone to add their own entries?",
      created_at: now,
    },
    {
      id: mockMessageId(3),
      scope: { kind: "main_chat" },
      author: { kind: "human", ref: account().account_ref, display_name: "Alex Chen" },
      message_kind: "user_text",
      body: "Yes, let's keep it shared. A warm white background and a little green would be nice.",
      created_at: now,
    },
  ];
  const { worklistSubmitRequests } = await installMockApi(page, "signed_in", {
    messages,
    executionStatusProjection: { status: "idle", updated_at: now },
    scratchpadProjection: {
      ...scratchpad(),
      topic: "Weekend notes",
      background_summary: "A shared journal for the things worth keeping.",
      current_consensus: [
        "One page for each weekend",
        "Notes, reading links, and photos",
        "Warm white with a touch of green",
      ],
      open_questions: [],
      task_changes: [],
    },
  });
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  await expect(
    page.locator(".desktop-project-children").getByRole("button", { name: "Chat", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".chat-panel > .panel-header")).toHaveCount(0);
  await expect(page.locator(".desktop-workspace-actions")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Reconnect this Mac" })).toBeVisible();
  await expect(page.locator(".desktop-toolbar")).toContainText("tutti-default");
  await expect(page.locator(".scratchpad-content")).toContainText("One page for each weekend");
  await page.screenshot({
    animations: "disabled",
    path: test.info().outputPath("desktop-chat-populated.png"),
  });
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("Let's start with a reading list.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.locator(".chat-stream")).toContainText("Let's start with a reading list.");
  await page.getByRole("button", { name: "Hide sidebar" }).click();
  await expect(page.getByRole("button", { name: "Show sidebar" })).toBeVisible();
  await page.getByRole("button", { name: "Show sidebar" }).click();
  for (const [label, path] of [
    ["Tasks", "worklist"],
    ["Artifacts", "artifacts"],
    ["Activity", "timeline"],
    ["Library", "references"],
    ["Skills", "skills"],
    ["Settings", "settings"],
    ["Chat", "workspace"],
  ] as const) {
    if (path === "timeline") {
      await page
        .locator(".desktop-project-children")
        .getByRole("button", { name: "Tasks", exact: true })
        .click();
      await page
        .getByRole("group", { name: "Task view" })
        .getByRole("button", { name: "Activity", exact: true })
        .click();
    } else if (path === "skills") {
      await page
        .getByRole("group", { name: "Library view" })
        .getByRole("button", { name: "Skills", exact: true })
        .click();
    } else {
      await page
        .locator(".desktop-project-children")
        .getByRole("button", { name: label, exact: true })
        .click();
    }
    await expect(page).toHaveURL(new RegExp(`/${path}$`));
    await expect(
      page.locator(".desktop-project-children").getByRole("button", {
        name: path === "timeline" ? "Tasks" : path === "skills" ? "Library" : label,
        exact: true,
      }),
    ).toHaveAttribute("aria-current", "page");
    if (["worklist", "artifacts", "timeline", "references", "skills"].includes(path)) {
      await expect(page.locator(".desktop-workspace .panel > .panel-header")).toHaveCount(0);
    }
    if (path === "timeline") {
      const views = page.getByRole("group", { name: "Task view" });
      await expect(
        page
          .locator(".desktop-project-children")
          .getByRole("button", { name: "Timeline", exact: true }),
      ).toHaveCount(0);
      await expect(views.getByRole("button", { name: "Activity", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.reload();
      await expect(views.getByRole("button", { name: "Activity", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await views.getByRole("button", { name: "Tasks", exact: true }).focus();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(new RegExp("/worklist$"));
      await expect(views.getByRole("button", { name: "Tasks", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.goBack();
      await expect(page).toHaveURL(new RegExp("/timeline$"));
      await expect(
        page.locator(".timeline-overview, .timeline-audit-header, .timeline-task-group-head"),
      ).toHaveCount(0);
      const event = page.locator(".timeline-event-toggle[aria-expanded]").first();
      await expect(event).toBeVisible();
      const rows = await page.locator(".timeline-event-item").evaluateAll((elements) =>
        elements.map((element) => {
          const row = element.getBoundingClientRect();
          const button = element.querySelector("button")!.getBoundingClientRect();
          return { top: row.top, bottom: row.bottom, contentBottom: button.bottom };
        }),
      );
      for (let index = 0; index < rows.length; index++) {
        expect(rows[index]!.contentBottom).toBeLessThanOrEqual(rows[index]!.bottom + 1);
        if (index > 0) expect(rows[index]!.top).toBeGreaterThanOrEqual(rows[index - 1]!.bottom - 1);
      }
      await event.click();
      await expect(event).toHaveAttribute("aria-expanded", "true");
      await expect(page.locator(".timeline-trace-card").first()).toBeVisible();
      await event.click();
    }
    if (path === "references")
      await expect(
        page.locator(".desktop-toolbar").getByRole("button", { name: "Upload reference" }),
      ).toBeVisible();
    if (path === "skills")
      await expect(
        page.locator(".desktop-toolbar").getByRole("button", { name: "Import ZIP" }),
      ).toBeVisible();
    if (path === "references")
      await expect(page.locator(".reference-detail-card")).toContainText("A shared journal");
    if (path === "skills") {
      await page.locator(".skill-instructions summary").click();
      await expect(page.locator(".skill-detail")).toContainText("Leave room for the reader");
    }
    if (["timeline", "references", "skills", "settings"].includes(path)) {
      await page.screenshot({
        animations: "disabled",
        path: test.info().outputPath("desktop-" + path + ".png"),
      });
      await page.setViewportSize({ width: 800, height: 600 });
      await expectNoHorizontalOverflow(page);
      await page.setViewportSize({ width: 1240, height: 820 });
    }
  }
  await page.setViewportSize({ width: 800, height: 600 });
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeInViewport();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeInViewport();
  await expectNoHorizontalOverflow(page);
  await page.screenshot({
    animations: "disabled",
    path: test.info().outputPath("desktop-chat-small.png"),
  });
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => worklistSubmitRequests.length).toBe(1);
  expect(errors).toEqual([]);
});

test("Desktop shows translated runtime details and activity-scoped token usage", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1240, height: 820 });
  await page.addInitScript(() => {
    localStorage.setItem("tenso.user-language", "zh-Hans");
    Object.defineProperty(window, "tensoDesktop", {
      value: {
        version: 1,
        request: () => Promise.reject(new Error("isolated-console-unavailable")),
      },
    });
  });
  const options: { executionStatusProjection: ExecutionStatusProjection } = {
    executionStatusProjection: {
      status: "running",
      summary: "Running task: Build waitlist - running Codex task implementation.",
      active_task: {
        id: "task_phase45_follow_up",
        title: "Build waitlist",
        status: "running",
      } as NonNullable<ExecutionStatusProjection["active_task"]>,
      active_activity: {
        activity_ref: "activity_phase45_run",
        activity_kind: "run",
        started_at: new Date(Date.now() - 41000).toISOString(),
      },
      runtime: {
        activity_ref: "activity_phase45_run",
        current_action: "analyzing_task",
        current_action_detail: "Evaluating command output",
        token_usage: { total_tokens: 12400 },
      },
      updated_at: now,
    },
  };
  await installMockApi(page, "signed_in", options);
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  const status = page.locator(".execution-summary");
  await expect(status).toContainText("正在分析命令执行结果");
  await expect(status.locator(".execution-summary-usage")).toHaveText("12.4k tokens");
  await expect(status).not.toContainText("Evaluating command output");
  mkdirSync("../../.tutti-dev/execution-feedback-review", { recursive: true });
  await page.screenshot({ path: "../../.tutti-dev/execution-feedback-review/running-zh.png" });
  for (const workflowKind of [
    "project_context_bootstrap",
    "task_compile",
    "context_sync",
  ] as const) {
    options.executionStatusProjection = {
      status: "running",
      summary: "Working",
      updated_at: now,
      active_activity: {
        activity_ref: `activity_${workflowKind}`,
        activity_kind: "procedure",
        workflow_kind: workflowKind,
        started_at: new Date().toISOString(),
      },
      runtime: { activity_ref: `activity_${workflowKind}`, token_usage: { total_tokens: 8400 } },
    };
    await page.reload();
    await expect(status.locator(".execution-summary-usage")).toHaveText("8.4k tokens");
    await expect(status).not.toContainText("12.4k tokens");
  }
  options.executionStatusProjection.runtime = {
    activity_ref: "activity_old_run",
    token_usage: { total_tokens: 12400 },
  };
  await page.reload();
  await expect(status).toBeVisible();
  await expect(status.locator(".execution-summary-usage")).toHaveCount(0);
  options.executionStatusProjection.runtime = {
    activity_ref: "activity_context_sync",
    token_usage: { total_tokens: 8400 },
  };
  await page.setViewportSize({ width: 800, height: 600 });
  await page.reload();
  await expect(status.locator(".execution-summary-usage")).toHaveText("8.4k tokens");
  await expectNoHorizontalOverflow(page);
  expect(await status.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
});

test("Desktop keeps approval controls and Run state visible in a small window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.addInitScript(() =>
    Object.defineProperty(window, "tensoDesktop", {
      value: {
        version: 1,
        request: () => Promise.reject(new Error("Console fixture offline")),
      },
    }),
  );
  await installMockApi(page, "signed_in", {
    activeApprovalProjection: activeApproval(),
    executionStatusProjection: {
      status: "pending",
      summary: "Approve the command to continue implementation.",
      blocked_by: { kind: "approval", approval_id: "approval_phase45_score" },
      updated_at: now,
    },
  });
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  const approval = page.locator(".chat-approval-card.is-fixed-open");
  await expect(approval.getByRole("button", { name: "Allow once" })).toBeVisible();
  await expect(approval.getByRole("button", { name: "Deny", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeInViewport();
  await expect(page.locator(".desktop-toolbar .desktop-status-action")).toHaveCount(0);
  await expect(page.locator(".desktop-sidebar .desktop-project-signal.is-attention")).toBeVisible();
  await expect(page.locator(".execution-summary")).toBeVisible();
  const scratchpadBounds = (await page.locator(".scratchpad-panel").boundingBox())!;
  for (const selector of [
    ".scratchpad-panel > .panel-header",
    ".scratchpad-panel-body",
    ".scratchpad-footer",
  ]) {
    const bounds = (await page.locator(selector).boundingBox())!;
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(
      scratchpadBounds.x + scratchpadBounds.width,
    );
  }
  await expect(page.locator(".execution-summary .running-score")).toHaveCount(0);
  await page.screenshot({
    animations: "disabled",
    path: test.info().outputPath("desktop-pending.png"),
  });
  await expectNoHorizontalOverflow(page);
});

test("Desktop task detail, preview sizing and feedback retain their real controllers", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1240, height: 820 });
  await page.addInitScript(() =>
    Object.defineProperty(window, "tensoDesktop", {
      value: { version: 1, request: () => Promise.reject(new Error("Console offline")) },
    }),
  );
  const { retryTaskRequests, artifactFeedbackRequests, artifactPreviewSessionRequests } =
    await installMockApi(page, "signed_in", {
      manualRetryFixture: true,
      artifactMode: "static",
      artifactFeedback: true,
    });
  await gotoApp(page, "/projects/" + relayProjectRef + "/worklist?task=task_phase45_static_check");
  await expect(page.locator(".task-detail-card")).toContainText("The visual parity check failed.");
  await expect(page.locator(".worklist-page-panel > .panel-header")).toHaveCount(0);
  const reconnect = page.getByRole("button", { name: "Reconnect this Mac" });
  await expect(reconnect).toHaveClass(/desktop-nav-item.*is-danger/u);
  await expect(reconnect.locator("svg")).toHaveCount(1);
  await expect(page.locator(".desktop-sidebar-footer > button").first()).toHaveText(
    "Reconnect this Mac",
  );
  const taskBounds = await page.locator(".task-list .task-row").evaluateAll((rows) =>
    rows.map((row) => ({
      x: row.getBoundingClientRect().x,
      width: row.getBoundingClientRect().width,
    })),
  );
  expect(taskBounds.length).toBeGreaterThan(1);
  expect(new Set(taskBounds.map((row) => row.x)).size).toBe(1);
  expect(new Set(taskBounds.map((row) => row.width)).size).toBe(1);
  await page.screenshot({
    animations: "disabled",
    path: test.info().outputPath("desktop-tasks.png"),
  });
  await page
    .getByRole("group", { name: "Task view" })
    .getByRole("button", { name: "Activity", exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp("/timeline$"));
  await expect(page.locator(".timeline-event-item").first()).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp("/worklist\\?task=task_phase45_static_check$"));
  await expect(page.locator(".task-detail-card")).toContainText("The visual parity check failed.");
  await page.setViewportSize({ width: 800, height: 600 });
  await expectNoHorizontalOverflow(page);
  await page
    .locator(".task-detail-card")
    .getByRole("button", { name: "Retry", exact: true })
    .click();
  await expect.poll(() => retryTaskRequests.length).toBe(1);
  await expect(page.getByRole("button", { name: "Retried", exact: true })).toBeDisabled();
  await page.setViewportSize({ width: 1240, height: 820 });
  await page
    .locator(".desktop-project-children")
    .getByRole("button", { name: /Artifacts/ })
    .click();
  await expect(page.locator(".artifacts-panel > .panel-header")).toHaveCount(0);
  await expect(page.locator(".artifact-iframe")).toBeVisible();
  await expect(page.getByRole("button", { name: "Comments", exact: true })).toBeEnabled();
  const iframeIdentity = await page.locator(".artifact-iframe").evaluate((frame) => {
    (frame as HTMLElement).dataset.retained = "same-preview";
    return "same-preview";
  });
  await page.getByRole("button", { name: "Mobile" }).click();
  await expect(page.getByRole("button", { name: "Mobile" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("button", { name: "Desktop" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(page.locator(".artifact-iframe")).toHaveAttribute("data-retained", iframeIdentity);
  await expect
    .poll(async () => (await page.locator(".artifact-iframe").boundingBox())!.width)
    .toBe(390);
  await page.screenshot({
    animations: "disabled",
    path: test.info().outputPath("desktop-artifact-phone.png"),
  });
  await page.getByRole("button", { name: "Desktop" }).click();
  expect(artifactPreviewSessionRequests.length).toBe(1);
  await page.getByRole("button", { name: "Comments", exact: true }).click();
  const rail = await page.locator(".artifact-comments-rail").boundingBox();
  const previewBounds = await page.locator(".artifacts-panel").boundingBox();
  expect(rail!.x).toBeGreaterThanOrEqual(previewBounds!.x + previewBounds!.width);
  await page.frameLocator(".artifact-iframe").locator("#invite-button span").click();
  await page
    .getByRole("textbox", { name: "Comment for selected element" })
    .fill("Give the invitation a little more space.");
  await page.getByRole("button", { name: "Add comment", exact: true }).click();
  await page.screenshot({
    animations: "disabled",
    path: test.info().outputPath("desktop-artifact-comments.png"),
  });
  await page.getByRole("button", { name: "Exit comments", exact: true }).click();
  await expect(page.locator(".artifact-comments-rail")).toHaveCount(0);
  await expect(page.locator(".artifact-iframe")).toHaveAttribute("data-retained", iframeIdentity);
  await page.getByRole("button", { name: "Comments", exact: true }).click();
  await expect(page.locator(".artifact-comments-rail")).toContainText(
    "Give the invitation a little more space.",
  );

  await page.setViewportSize({ width: 800, height: 600 });
  await expectNoHorizontalOverflow(page);
  await expect(page.getByRole("button", { name: "Submit change feedback" })).toBeInViewport();
  await page.getByRole("button", { name: "Submit change feedback" }).click();
  await expect.poll(() => artifactFeedbackRequests.length).toBe(1);
  await expect(page.locator(".artifact-feedback-card")).toContainText(
    "Give the invitation a little more space.",
  );
  expect(errors).toEqual([]);
});

test("Desktop project signals follow work and unread state, with compact progress and centered empty pages", async ({
  page,
}) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width: 1240, height: 820 });
  await page.addInitScript(() =>
    Object.defineProperty(window, "tensoDesktop", {
      value: { version: 1, request: () => Promise.reject(new Error("Console fixture offline")) },
    }),
  );
  const recent = new Date(Date.now() - 65000).toISOString();
  const initial = {
    ...scratchpad(),
    topic: "Weekend notes",
    background_summary: "A shared journal for the things worth keeping.",
    current_consensus: ["One page for each weekend", "Notes, reading links, and photos"],
    open_questions: [],
    task_changes: [],
  };
  const snapshot = {
    topic: initial.topic,
    background_summary: initial.background_summary,
    current_consensus: initial.current_consensus,
    open_questions: initial.open_questions,
    task_changes: initial.task_changes,
  };
  await installMockApi(page, "signed_in", {
    messages: [
      {
        id: mockMessageId(1),
        scope: { kind: "main_chat" },
        author: { kind: "human", ref: account().account_ref, display_name: "Alex Chen" },
        message_kind: "user_text",
        body: "Let’s start with a reading list and a few photos.",
        created_at: recent,
      },
    ],
    scratchpadProjection: {
      ...initial,
      state: "submitted",
      receipts: [
        {
          ...snapshot,
          workflow_ref: "workflow_fixture",
          activity_ref: "activity_fixture",
          submitted_at: recent,
          compiled_tasks: [
            {
              task_id: "task_fixture",
              title: "Build the journal",
              summary: "",
              status: "done",
              module_id: "module_fixture",
              module_name: "Journal",
            },
          ],
        },
      ],
    },
  });
  let running = true;
  let unread = false;
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /read-state|worklist|messages|join/.test(request.url()))
      mutations.push(request.url());
  });
  await page.route("**/host/api/v1/execution-status", (route) =>
    route.fulfill(
      json(
        running
          ? {
              status: "running",
              summary: "Running task: Build the journal",
              active_task: { id: "task_fixture", title: "Build the journal", status: "running" },
              active_activity: {
                activity_ref: "activity_fixture",
                activity_kind: "run",
                started_at: recent,
              },
              last_conclusion: {
                kind: "failed",
                task_id: "task_previous",
                summary: "Previous task failed",
              },
              updated_at: now,
            }
          : { status: "idle", updated_at: now },
      ),
    ),
  );
  await page.route("**/host/api/v1/read-state", (route) =>
    route.fulfill(
      json({
        generated_at: now,
        scopes: Object.fromEntries(
          ["chat", "worklist", "references", "skills"].map((scope) => [
            scope,
            {
              scope,
              latest_event_cursor: unread ? 2 : 0,
              read_event_cursor: 0,
              has_unread: unread && scope === "worklist",
            },
          ]),
        ),
      }),
    ),
  );
  await page.route("**/host/api/v1/worklist", (route) => route.fulfill(json({ modules: [] })));
  await page.route("**/host/api/v1/project-timeline", (route) =>
    route.fulfill(json({ ...projectTimeline(), items: [] })),
  );
  // A page without mark-read effects verifies that sidebar observation itself never consumes updates.
  await gotoApp(page, `/projects/${relayProjectRef}/timeline`);
  await expect(page.locator(".desktop-project-signal.is-running")).toBeVisible();
  await expect(page.locator(".desktop-status-dot")).toHaveCount(0);
  await expect(page.locator(".timeline-overview")).toHaveCount(0);
  await expect(
    page
      .getByRole("group", { name: "Task view" })
      .getByRole("button", { name: "Activity", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  const empty = page.locator(".timeline-events.is-empty .empty-state");
  await expect(empty).toBeVisible();
  const emptyBounds = (await empty.boundingBox())!;
  const panelBounds = (await page.locator(".timeline-events").boundingBox())!;
  expect(
    Math.abs(emptyBounds.y + emptyBounds.height / 2 - panelBounds.y - panelBounds.height / 2),
  ).toBeLessThan(2);
  await page.screenshot({
    animations: "disabled",
    path: test.info().outputPath("desktop-timeline-empty.png"),
  });
  running = false;
  unread = true;
  await page.reload();
  await expect(page.locator(".desktop-status-dot[aria-label='New updates']")).toBeVisible();
  await expect(
    page.locator(".desktop-project-children").getByRole("button", { name: /^Tasks/ }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    page.locator(".desktop-project-children [aria-label='Unread task updates']"),
  ).toBeVisible();
  await expect(page.locator(".desktop-project-signal.is-running")).toHaveCount(0);
  unread = false;
  await page.reload();
  await expect(page.locator(".desktop-project-children")).toBeVisible();
  await expect(page.locator(".desktop-status-dot")).toHaveCount(0);
  expect(mutations).toEqual([]);
  await page
    .locator(".desktop-project-children")
    .getByRole("button", { name: "Tasks", exact: true })
    .click();
  await expect(page.getByText("No Tasks", { exact: true })).toBeVisible();
  await page.screenshot({
    animations: "disabled",
    path: test.info().outputPath("desktop-tasks-empty.png"),
  });
  running = true;
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  await expect(page.locator(".execution-summary.is-running")).toBeVisible();
  await expect(page.locator(".running-score, .desktop-toolbar .avatar-stack")).toHaveCount(0);
  const receipt = (await page.locator(".scratchpad-submitted-receipt").boundingBox())!;
  const confirmed = (await page.locator(".scratchpad-section").first().boundingBox())!;
  expect(receipt.y + receipt.height).toBeLessThanOrEqual(confirmed.y);
  await expect(
    page.locator(".scratchpad-panel > .panel-header .scratchpad-updated-at"),
  ).toBeVisible();
  await page.mouse.move(500, 20);
  await page.screenshot({
    animations: "disabled",
    path: test.info().outputPath("desktop-running.png"),
  });
  await page.setViewportSize({ width: 800, height: 600 });
  const rail = (await page.locator(".chat-side-column").boundingBox())!;
  expect(rail.x + rail.width).toBeLessThanOrEqual(800);
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeInViewport();
});

// Static packages are real Vite assets; only account/Host/R2 authority is mocked.
test("Skill marketplace installs once, refreshes Host truth, removes and recovers from failure", async ({
  page,
}) => {
  const entry = marketCatalog[0]!;
  const zip = readFileSync(new URL(`../skill-catalog/packages/${entry.name}.zip`, import.meta.url));
  const markdown = readFileSync(
    new URL(`../skill-catalog/previews/${entry.name}.md`, import.meta.url),
    "utf8",
  );
  const installed: { name: string; description: string; source: "user"; enabled: true }[] = [
    {
      name: "writing-guide",
      description: "Keep our writing clear and warm.",
      source: "user",
      enabled: true,
    },
  ];
  const received: Buffer[] = [];
  const uploadServer = createServer((request, response) => {
    response.setHeader("access-control-allow-origin", "*");
    response.setHeader("access-control-allow-methods", "PUT, OPTIONS");
    response.setHeader("access-control-allow-headers", "content-type");
    if (request.method === "OPTIONS") {
      response.writeHead(204).end();
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push(Buffer.concat(chunks));
      response.writeHead(200).end();
    });
  });
  await new Promise<void>((resolve) => uploadServer.listen(0, "127.0.0.1", resolve));
  const uploadOrigin = `http://127.0.0.1:${(uploadServer.address() as AddressInfo).port}`;
  try {
    let imports = 0;
    let uploads = 0;
    let failImport = false;
    let failDownload = false;
    let releaseImport: (() => void) | undefined;
    const importGate = new Promise<void>((resolve) => {
      releaseImport = resolve;
    });
    await page.setViewportSize({ width: 1500, height: 900 });
    await page.addInitScript(() =>
      Object.defineProperty(window, "tensoDesktop", {
        value: { version: 1, request: () => Promise.reject(new Error("Fixture Console offline")) },
      }),
    );
    await installMockApi(page, "signed_in", {
      executionStatusProjection: { status: "idle", updated_at: now },
    });
    await page.route(/\/skill-catalog\/packages\/[^/?]+\.zip\?no-inline$/, async (route) => {
      if (failDownload) await route.fulfill({ status: 200, body: "corrupted package" });
      else await route.continue();
    });
    await page.route("**/uploads/start", async (route) => {
      uploads++;
      const body = route.request().postDataJSON() as {
        command_id: string;
        payload: Record<string, unknown>;
      };
      expect(body.payload).toMatchObject({
        purpose: "skill_zip",
        file_name: entry.name + ".zip",
        size_bytes: entry.size,
        sha256: "sha256:" + entry.sha256,
      });
      await route.fulfill(
        json({
          command_id: body.command_id,
          disposition: { kind: "started" },
          result: {
            upload: {
              ...body.payload,
              upload_id: "upload_01ARZ3NDEKTSV4RRFFQ69G5FAV",
              expires_at: "2099-01-01T00:00:00.000Z",
            },
            put: { method: "PUT", url: `${uploadOrigin}/fixture-skill-upload` },
          },
        }),
      );
    });
    await page.route("**/fixture-skill-upload", (route) => route.continue());
    await page.route("**/host/api/v1/skills**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/skills")) return route.fulfill(json({ items: installed }));
      if (path.endsWith("/skills/import")) {
        imports++;
        await importGate;
        if (failImport)
          return route.fulfill({
            status: 503,
            ...json({ error: { code: "temporarily_unavailable", message: "Host unavailable" } }),
          });
        installed.push({
          name: entry.name,
          description: entry.summary,
          source: "user",
          enabled: true,
        });
        return route.fulfill(
          json({
            command_id: (route.request().postDataJSON() as { command_id: string }).command_id,
            disposition: { kind: "created", skill_name: entry.name },
            invalidates: [{ kind: "skills" }],
            result: { skill: { ...installed.at(-1), skill_md: markdown } },
          }),
        );
      }
      if (path.endsWith("/skills/delete")) {
        installed.splice(
          installed.findIndex((skill) => skill.name === entry.name),
          1,
        );
        return route.fulfill(
          json({
            command_id: (route.request().postDataJSON() as { command_id: string }).command_id,
            disposition: { kind: "deleted", skill_name: entry.name },
            invalidates: [{ kind: "skills" }],
          }),
        );
      }
      const item = installed.find((skill) => path.endsWith("/" + skill.name));
      if (item)
        return route.fulfill(
          json({
            skill: {
              ...item,
              skill_md: item.name === entry.name ? markdown : "# Writing guide\n\nKeep it clear.",
            },
          }),
        );
      return route.fallback();
    });
    await gotoApp(page, `/projects/${relayProjectRef}/skills?catalog=${entry.name}`);
    const market = page.getByRole("region", { name: "Skill marketplace", exact: true });
    const installedSection = page.getByRole("region", { name: "Installed skills", exact: true });
    const detail = page.getByRole("complementary", { name: "Selected skill content" });
    await expect(market.locator(".skill-card")).toHaveCount(10);
    await expect(installedSection.locator(".skill-card")).toHaveCount(1);
    await expect(detail).toContainText("Apache-2.0");
    await page.screenshot({
      path: test.info().outputPath("skills-market-wide.png"),
      animations: "disabled",
    });
    const install = detail.getByRole("button", { name: "Install", exact: true });
    await install.dblclick();
    await expect.poll(() => imports).toBe(1);
    await expect(installedSection.locator(".skill-card")).toHaveCount(1);
    await expect(detail.getByRole("button", { name: "Installing", exact: true })).toBeDisabled();
    releaseImport!();
    await expect(installedSection.locator(".skill-card")).toHaveCount(2);
    await expect(market.locator(".skill-card")).toHaveCount(9);
    expect(uploads).toBe(1);
    expect(received).toEqual([zip]);
    expect(imports).toBe(1);
    await expect(page).toHaveURL(new RegExp(`skill=${entry.name}$`));
    await page.reload();
    await expect(detail.getByRole("button", { name: "Remove", exact: true })).toBeEnabled();
    await detail.locator("summary").click();
    await expect(detail.locator(".message-markdown")).toContainText(
      "Process: plan, review against the brief, build, critique",
    );
    await expect(detail.locator(".message-markdown")).not.toContainText("## Process:");
    await page.screenshot({
      path: test.info().outputPath("skills-installed.png"),
      animations: "disabled",
    });
    await detail.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(market.locator(".skill-card")).toHaveCount(10);
    await market
      .getByRole("button", { name: `Select market skill ${entry.title}`, exact: true })
      .click();
    failDownload = true;
    await install.click();
    await expect(
      page.getByText(
        "This skill package could not be verified. Try a fresh copy or install it from the Tenso library.",
        { exact: true },
      ),
    ).toBeVisible();
    expect(uploads).toBe(1);
    failDownload = false;
    failImport = true;
    await install.click();
    await expect.poll(() => imports).toBe(2);
    await expect(install).toBeEnabled();
    await expect(installedSection.locator(".skill-card")).toHaveCount(1);
    while (await page.getByRole("button", { name: "Dismiss notification" }).count()) {
      await page.getByRole("button", { name: "Dismiss notification" }).first().click();
    }
    await page.setViewportSize({ width: 900, height: 760 });
    await expectNoHorizontalOverflow(page);
    await page.screenshot({
      path: test.info().outputPath("skills-market-compact.png"),
      animations: "disabled",
    });
  } finally {
    uploadServer.closeAllConnections();
    await new Promise<void>((resolve) => uploadServer.close(() => resolve()));
  }
});

test("Library keeps Files and Skills unread independent and disables offline installs", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1240, height: 820 });
  await page.addInitScript(() =>
    Object.defineProperty(window, "tensoDesktop", {
      value: { version: 1, request: () => Promise.reject(new Error("Fixture offline")) },
    }),
  );
  await installMockApi(page, "signed_in", {
    executionStatusProjection: { status: "idle", updated_at: now },
  });
  const unread = new Set(["references", "skills"]);
  const marks: string[] = [];
  const state = () => ({
    generated_at: now,
    scopes: Object.fromEntries(
      ["chat", "worklist", "references", "skills"].map((scope) => [
        scope,
        {
          scope,
          latest_event_cursor: 2,
          read_event_cursor: unread.has(scope) ? 0 : 2,
          has_unread: unread.has(scope),
        },
      ]),
    ),
  });
  await page.route("**/host/api/v1/read-state", (route) => route.fulfill(json(state())));
  await page.route("**/host/api/v1/read-state/mark-read", (route) => {
    const body = route.request().postDataJSON() as {
      command_id: string;
      payload: { scope: string };
    };
    marks.push(body.payload.scope);
    unread.delete(body.payload.scope);
    return route.fulfill(
      json({
        command_id: body.command_id,
        disposition: { kind: "marked" },
        invalidates: [{ kind: "read_state" }],
      }),
    );
  });
  await gotoApp(page, `/projects/${relayProjectRef}/skills`);
  await expect.poll(() => marks).toEqual(["skills"]);
  await expect(
    page.locator('.desktop-project-children [aria-label="New library updates"]'),
  ).toBeVisible();
  await page
    .getByRole("group", { name: "Library view" })
    .getByRole("button", { name: "Files", exact: true })
    .click();
  await expect.poll(() => marks).toEqual(["skills", "references"]);
  await expect(
    page.locator('.desktop-project-children [aria-label="New library updates"]'),
  ).toHaveCount(0);
  await page.route("**/host/api/v1/skills", (route) =>
    route.fulfill({
      status: 503,
      ...json({ error: { code: "temporarily_unavailable", message: "Host offline" } }),
    }),
  );
  await gotoApp(page, `/projects/${relayProjectRef}/skills?catalog=frontend-design`);
  await expect(
    page.locator(".skill-detail").getByRole("button", { name: "Install", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("region", { name: "Skill marketplace", exact: true }).locator(".skill-card"),
  ).toHaveCount(10);
  await page.setViewportSize({ width: 800, height: 600 });
  await expectNoHorizontalOverflow(page);
});

test("Desktop official connectors persist toggles and respect Owner access", async ({ page }) => {
  await page.setViewportSize({ width: 1240, height: 820 });
  await page.addInitScript(() =>
    Object.defineProperty(window, "tensoDesktop", {
      value: { version: 1, request: () => Promise.reject(new Error("Console fixture offline")) },
    }),
  );
  await installMockApi(page, "signed_in");
  let enabled = false,
    owner = true,
    revision = 0,
    writes = 0;
  await page.route("**/host/api/v1/connectors**", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as {
        command_id: string;
        payload: { id: string; expected_revision: string; enabled: boolean };
      };
      expect(body.payload.expected_revision).toBe(String(revision).padStart(64, "0"));
      expect(body.payload.id).toBe("openai_docs");
      enabled = body.payload.enabled;
      revision++;
      writes++;
      await route.fulfill(json({ command_id: body.command_id, disposition: { kind: "updated" } }));
      return;
    }
    await route.fulfill(
      json({
        revision: String(revision).padStart(64, "0"),
        can_manage: owner,
        items: [
          {
            id: "openai_docs",
            name: "OpenAI",
            publisher: "OpenAI",
            description: "Search official API and Codex documentation.",
            website: "https://developers.openai.com",
            enabled,
          },
          {
            id: "cloudflare_docs",
            name: "Cloudflare",
            publisher: "Cloudflare",
            description: "Search official Workers, Pages and platform documentation.",
            website: "https://developers.cloudflare.com",
            enabled: false,
          },
        ],
      }),
    );
  });
  await gotoApp(page, `/projects/${relayProjectRef}/skills`);
  await page
    .getByRole("group", { name: "Library view" })
    .getByRole("button", { name: "Connectors", exact: true })
    .click();
  const openai = page
    .locator(".connector-card")
    .filter({ has: page.getByRole("heading", { name: "OpenAI", exact: true }) });
  await openai.getByRole("button", { name: "Enable", exact: true }).click();
  await expect(openai.getByRole("button", { name: "Enabled", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.reload();
  await expect(openai.getByRole("button", { name: "Enabled", exact: true })).toBeVisible();
  await page.screenshot({
    animations: "disabled",
    path: test.info().outputPath("desktop-connectors.png"),
  });
  await openai.getByRole("button", { name: "Enabled", exact: true }).click();
  await expect(openai.getByRole("button", { name: "Enable", exact: true })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  owner = false;
  await page.reload();
  await expect(openai.getByRole("button", { name: "Enable", exact: true })).toBeDisabled();
  expect(writes).toBe(2);
  await page.setViewportSize({ width: 800, height: 600 });
  await expectNoHorizontalOverflow(page);
  await page
    .getByRole("group", { name: "Library view" })
    .getByRole("button", { name: "Files", exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp("/references$"));
});

test("Bilingual login preserves the code and translates an existing failure without submitting again", async ({
  page,
}) => {
  await installMockApi(page, "signed_out");
  let verifies = 0;
  await page.route("**/api/v1/auth/email/verify", (route) => {
    verifies++;
    return route.fulfill({
      status: 422,
      ...json({
        error: {
          code: "validation_failed",
          message: "private upstream content",
          details: { reason_code: "login_code_invalid" },
        },
      }),
    });
  });
  await gotoApp(page, "/login");
  await page.getByRole("textbox", { name: "Email", exact: true }).fill("alex@example.test");
  await page.getByRole("button", { name: "Send code", exact: true }).click();
  await page.getByRole("textbox", { name: "Email verification code" }).fill("123456");
  await page.getByRole("button", { name: "Verify email code", exact: true }).click();
  await expect.poll(() => verifies).toBe(1);
  await page.getByRole("combobox", { name: "Language", exact: true }).selectOption("zh-Hans");
  await expect(page.getByRole("textbox", { name: "邮箱验证码" })).toHaveValue("123456");
  await expect(page.locator(".notice-stack")).toContainText("验证码");
  await expect(page.locator("body")).not.toContainText("private upstream content");
  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: test.info().outputPath("login-zh.png"), animations: "disabled" });
  expect(verifies).toBe(1);
});

test("Bilingual workspace translates all sections while preserving drafts and command counts", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1240, height: 820 });
  await page.addInitScript(() =>
    Object.defineProperty(window, "tensoDesktop", {
      value: { version: 1, request: () => Promise.reject(new Error("Fixture offline")) },
    }),
  );
  const calls = await installMockApi(page, "signed_in", { manualRetryFixture: true });
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  const draft = "Keep this English draft 原样保留";
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(draft);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      /messages|worklist|provider|skills|connectors/.test(request.url())
    )
      writes.push(request.url());
  });
  await page.evaluate(() => {
    localStorage.setItem("tenso.user-language", "zh-Hans");
    window.dispatchEvent(new Event("storage"));
  });
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toHaveText(draft);
  await expect(page.getByRole("button", { name: "运行", exact: true })).toBeVisible();
  await expect(page.locator(".desktop-toolbar")).toContainText("tutti-default");
  await page.screenshot({ path: test.info().outputPath("chat-zh.png"), animations: "disabled" });
  const children = page.locator(".desktop-project-children");
  for (const [label, path] of [
    ["任务", "worklist"],
    ["成果", "artifacts"],
    ["资料库", "references"],
    ["设置", "settings"],
  ] as const) {
    await children.getByRole("button", { name: label, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${path}(\\?.*)?$`));
    await expectNoHorizontalOverflow(page);
    await page.screenshot({
      path: test.info().outputPath(`${path}-zh.png`),
      animations: "disabled",
    });
  }
  await children.getByRole("button", { name: "资料库", exact: true }).click();
  await page
    .getByRole("group", { name: "资料库视图" })
    .getByRole("button", { name: "技能", exact: true })
    .click();
  await expect(page.getByRole("region", { name: "技能市场", exact: true })).toBeVisible();
  await page
    .getByRole("group", { name: "资料库视图" })
    .getByRole("button", { name: "连接器", exact: true })
    .click();
  await page.setViewportSize({ width: 800, height: 600 });
  await expectNoHorizontalOverflow(page);
  await page.screenshot({
    path: test.info().outputPath("connectors-zh.png"),
    animations: "disabled",
  });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-Hans");
  expect(calls.retryTaskRequests).toHaveLength(0);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test("Completed results open from cards, preview Markdown and download the selected snapshot", async ({
  page,
}) => {
  const resultId = "run_result_01K6NW6J2J9VEJ2FDE9YFSJZ9A";
  await installMockApi(page, "signed_in", {
    completedResults: true,
    artifactMode: "static",
    messages: [
      {
        id: mockMessageId(1),
        scope: { kind: "main_chat" },
        author: { kind: "agent", ref: "tutti", display_name: "Tenso" },
        message_kind: "agent_text",
        body: "Report ready",
        created_at: now,
        refs: {
          task_result: {
            kind: "task_result",
            status: "completed",
            title: "Task completed",
            task_id: "task_fixture",
            task_title: "Research report",
            result_key: "completed-report",
            summary: "The report is ready.",
            latest_run_result_id: resultId,
          },
        },
      },
    ],
  });
  const report = "# Research report\n\nReady for review.\n";
  await page.route("**/host/api/v1/artifacts/results**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/file")) {
      expect(url.searchParams.get("result_id")).toBe(resultId);
      expect(url.searchParams.get("path")).toBe("outputs/report.md");
      await route.fulfill({
        status: 200,
        headers: {
          ...corsHeaders,
          "content-type": "text/markdown",
          "content-disposition": "attachment; filename=report.md",
        },
        body: report,
      });
      return;
    }
    await route.fulfill(
      json({
        result: {
          id: resultId,
          task_id: "task_fixture",
          title: "Research report",
          summary: "The report is ready.",
          created_at: now,
          snapshot_available: true,
          files_truncated: false,
          files: [
            {
              path: "outputs/report.md",
              name: "report.md",
              size_bytes: report.length,
              media_type: "text/markdown",
              preview: "markdown",
              downloadable: true,
            },
          ],
        },
      }),
    );
  });
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  await page.getByRole("button", { name: "View result: Research report" }).click();
  await expect(page).toHaveURL(new RegExp(`result=${resultId}`));
  await expect(page.locator(".completed-result-preview h1")).toHaveText("Research report");
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download report.md" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("report.md");
  expect(readFileSync(await download.path(), "utf8")).toBe(report);
  const output = "../../.tutti-dev/result-delivery-review";
  mkdirSync(output, { recursive: true });
  await page.screenshot({ path: `${output}/completed-files.png`, fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: `${output}/completed-files-mobile.png`, fullPage: true });
  const resultLocation = new URL(page.url()).pathname + new URL(page.url()).search;
  await page.getByRole("button", { name: "Webpage", exact: true }).click();
  await expect(page.locator(".artifact-preview-frame")).toBeVisible();
  await expect(page.locator(".completed-result")).toHaveCount(0);
  await page.setViewportSize({ width: 1120, height: 780 });
  await page.addInitScript(() => {
    Object.defineProperty(window, "tensoDesktop", {
      value: {
        version: 1,
        request: (request: { action: string; url?: string }) => {
          if (request.action === "open_external") {
            (window as unknown as { openedResult: string }).openedResult = request.url!;
            return Promise.resolve({ opened: true });
          }
          return Promise.reject(new Error("isolated-console-unavailable"));
        },
      },
    });
  });
  await gotoApp(page, resultLocation);
  await expect(page.locator(".desktop-shell")).toBeVisible();
  await expect(page.locator(".completed-result-preview h1")).toHaveText("Research report");
  await page.getByRole("button", { name: "Open in browser", exact: true }).click();
  const handoff = await page.evaluate(
    () => (window as unknown as { openedResult: string }).openedResult,
  );
  const handedOff = new URL(new URL(handoff).searchParams.get("next")!, "https://tenso.work");
  const original = new URL(resultLocation, "https://tenso.work");
  expect(handedOff.pathname).toBe(original.pathname);
  expect(Object.fromEntries(handedOff.searchParams)).toEqual(
    Object.fromEntries(original.searchParams),
  );
  await page.screenshot({ path: `${output}/completed-files-app.png`, fullPage: true });
  await page.evaluate(() => localStorage.setItem("tenso.user-language", "zh-Hans"));
  await page.reload();
  await expect(page.getByRole("button", { name: "网页", exact: true })).toBeVisible();
  await expect(page.locator(".completed-result-preview h1")).toHaveText("Research report");
  await page.screenshot({ path: `${output}/completed-files-app-zh.png`, fullPage: true });
});

test("Skill updates preserve local edits and send the viewed revision", async ({ page }) => {
  const entry = marketCatalog[0]!;
  await installMockApi(page, "signed_in", {
    executionStatusProjection: { status: "idle", updated_at: now },
  });
  await page.route("**/host/api/v1/bootstrap", (route) => {
    const value = bootstrap([]);
    Object.assign(value.workspace.capabilities, { skill_management_v1: true });
    return route.fulfill(json(value));
  });
  let modified = true;
  let updated = false;
  let imports = 0;
  const revision = "a".repeat(64);
  const skill = () => ({
    name: entry.name,
    description: entry.description,
    enabled: true,
    source: "user",
    revision,
    locally_modified: modified,
    installation: {
      source: "catalog",
      package_sha256: updated ? entry.sha256 : "b".repeat(64),
      version: updated ? entry.version : "0.9.0",
      repository: entry.repository,
      upstream_revision: entry.revision,
    },
    skill_md: "# Installed instructions\n\nKeep our local work.",
  });
  await page.route("**/host/api/v1/skills**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/skills")) return route.fulfill(json({ items: [skill()] }));
    if (path.endsWith("/skills/import")) {
      imports++;
      const body = route.request().postDataJSON() as {
        command_id: string;
        payload: Record<string, unknown>;
      };
      expect(body.payload).toMatchObject({
        expected_name: entry.name,
        expected_revision: revision,
        catalog_id: entry.name,
      });
      updated = true;
      return route.fulfill(
        json({
          command_id: body.command_id,
          disposition: { kind: "replaced", skill_name: entry.name },
          result: { skill: skill() },
          invalidates: [{ kind: "skills" }],
        }),
      );
    }
    if (path.endsWith("/" + entry.name)) return route.fulfill(json({ skill: skill() }));
    return route.fallback();
  });
  await page.route("**/uploads/start", async (route) => {
    const body = route.request().postDataJSON() as {
      command_id: string;
      payload: Record<string, unknown>;
    };
    return route.fulfill(
      json({
        command_id: body.command_id,
        disposition: { kind: "started" },
        result: {
          upload: {
            ...body.payload,
            upload_id: "upload_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            expires_at: "2099-01-01T00:00:00.000Z",
          },
          put: { method: "PUT", url: `http://127.0.0.1:${webPort}/fixture-update-upload` },
        },
      }),
    );
  });
  await page.route("**/fixture-update-upload", (route) => route.fulfill({ status: 200, body: "" }));
  await gotoApp(page, `/projects/${relayProjectRef}/skills?skill=${entry.name}`);
  const detail = page.getByRole("complementary", { name: "Selected skill content" });
  await expect(detail.getByRole("button", { name: "Update", exact: true })).toBeDisabled();
  await expect(detail).toContainText("Modified locally");
  expect(imports).toBe(0);
  modified = false;
  await page.getByRole("button", { name: "Check for updates", exact: true }).click();
  await expect(detail.getByRole("button", { name: "Update", exact: true })).toBeEnabled();
  await detail.getByText("Updated instructions", { exact: true }).click();
  await expect(detail.locator(".message-markdown").first()).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath("skill-update-review.png"),
    animations: "disabled",
  });
  await detail.getByRole("button", { name: "Update", exact: true }).click();
  await expect.poll(() => imports).toBe(1);
  await expect(detail.getByRole("button", { name: "Update", exact: true })).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "Remove", exact: true })).toBeEnabled();
});

const unifiedResultId = "run_result_01K6NW6J2J9VEJ2FDE9YFSJZ9A";
function unifiedArtifactResult(files = ["outputs/report.md"]) {
  return {
    id: unifiedResultId,
    task_id: "task_fixture",
    title: "Research report",
    summary: "Task summary stays in task details.",
    created_at: now,
    snapshot_available: true,
    files_truncated: false,
    files: files.map((path) => ({
      path,
      name: path.split("/").at(-1)!,
      size_bytes: 100,
      media_type: path.endsWith(".md") ? "text/markdown" : "application/pdf",
      preview: path.endsWith(".md") ? "markdown" : "none",
      downloadable: true,
    })),
  };
}

for (const desktop of [false, true]) {
  test(`Unified Artifacts ${desktop ? "desktop" : "browser"} reconnects comments after opening files`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    if (desktop)
      await page.addInitScript(() =>
        Object.defineProperty(window, "tensoDesktop", {
          value: {
            version: 1,
            request: () => Promise.reject(new Error("isolated-console-unavailable")),
          },
        }),
      );
    const calls = await installMockApi(page, "signed_in", {
      completedResults: true,
      artifactMode: "static",
      artifactFeedback: true,
    });
    await page.route("**/host/api/v1/artifacts/results**", (route) => {
      const url = new URL(route.request().url());
      return url.pathname.endsWith("/file")
        ? route.fulfill({
            headers: { ...corsHeaders, "content-type": "text/markdown" },
            body: "# Saved report",
          })
        : route.fulfill(json({ result: unifiedArtifactResult() }));
    });
    // Starting on a file used to prevent creation of the inspector entirely.
    await gotoApp(page, `/projects/${relayProjectRef}/artifacts?result=${unifiedResultId}`);
    await expect(page.locator(".completed-result-preview h1")).toHaveText("Saved report");
    await expect(page.getByRole("button", { name: "Comments", exact: true })).toHaveCount(0);
    await expect(page.getByText("Task summary stays in task details.")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Live preview", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Completed result", exact: true })).toHaveCount(
      0,
    );
    await page.getByRole("button", { name: "Webpage", exact: true }).click();
    await expect(page.getByRole("button", { name: "Comments", exact: true })).toBeEnabled();
    // Keep the already-authenticated iframe while files are visible.
    await page
      .locator(".artifact-iframe")
      .evaluate((frame) => frame.setAttribute("data-visit", "first"));
    await page.getByRole("button", { name: "Files", exact: true }).click();
    await expect(page.locator(".artifact-iframe")).not.toBeVisible();
    await page.getByRole("button", { name: "Webpage", exact: true }).click();
    await expect(page.locator(".artifact-iframe")).toHaveAttribute("data-visit", "first");
    await page.getByRole("button", { name: "Comments", exact: true }).click();
    await page.frameLocator(".artifact-iframe").locator("#invite-button span").click();
    const comment = page.getByRole("textbox", { name: "Comment for selected element" });
    await comment.fill("Make this action clearer.");
    const addComment = page.getByRole("button", { name: "Add comment", exact: true });
    await expect(addComment.locator(".lucide-send-horizontal")).toHaveCount(1);
    await expect(addComment).toHaveText("");
    for (const width of desktop ? [800, 1440] : [2300, 1920, 1440, 1120, 800, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(addComment).toBeInViewport();
      await expectNoHorizontalOverflow(page);
      // A visible control in a collapsed/clipped outer rail was not actually clickable.
      await addComment.click({ trial: true });
    }
    if (desktop) {
      mkdirSync("../../.tutti-dev/execution-feedback-review", { recursive: true });
      await page.screenshot({
        path: "../../.tutti-dev/execution-feedback-review/comment-send.png",
      });
    }
    await addComment.click();
    await expect(page.locator(".artifact-comment-card.is-sent")).toHaveCount(1);
    await page.getByRole("button", { name: "Files", exact: true }).click();
    await expect(page.locator(".artifact-comments-rail")).toHaveCount(0);
    await page.getByRole("button", { name: "Webpage", exact: true }).click();
    await page.getByRole("button", { name: "Comments", exact: true }).click();
    await expect(page.locator(".artifact-comment-card.is-sent")).toHaveCount(1);
    expect(calls.artifactFeedbackRequests).toHaveLength(0);
    await page.getByRole("button", { name: "Submit change feedback" }).click();
    await expect.poll(() => calls.artifactFeedbackRequests.length).toBe(1);
    expect(calls.artifactFeedbackRequests[0]).toMatchObject({
      expected_preview_generation: "artifact_preview_1",
      annotations: [
        {
          comment: "Make this action clearer.",
          target: { snapshot: { accessible_name: "Invite" } },
        },
      ],
    });
    expect(calls.schedulerRunNowRequests).toHaveLength(0);
    await expect(page).toHaveURL(/workspace/);
    const sessionsBeforeReturn = calls.artifactPreviewSessionRequests.length;
    await page
      .getByRole("button", { name: /^Artifacts/ })
      .first()
      .click();
    await expect(page.getByRole("button", { name: "Comments", exact: true })).toBeEnabled();
    await expect
      .poll(() => calls.artifactPreviewSessionRequests.length)
      .toBe(sessionsBeforeReturn + 1);
    await expect(page.locator(".artifact-iframe")).not.toHaveAttribute("data-visit", "first");
  });
}

test("Unified Artifacts opens webpage-only completion links directly and keeps missing results explicit", async ({
  page,
}) => {
  await installMockApi(page, "signed_in", {
    completedResults: true,
    artifactMode: "static",
    artifactFeedback: true,
  });
  await page.route("**/host/api/v1/artifacts/results**", (route) =>
    route.fulfill(json({ result: unifiedArtifactResult([]) })),
  );
  await gotoApp(page, `/projects/${relayProjectRef}/artifacts?result=${unifiedResultId}`);
  await expect(page.locator(".artifact-iframe")).toBeVisible();
  await expect(page.getByRole("button", { name: "Comments", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Files", exact: true })).toHaveCount(0);
  const requestedIds: (string | null)[] = [];
  await page.route("**/host/api/v1/artifacts/results**", (route) => {
    requestedIds.push(new URL(route.request().url()).searchParams.get("result_id"));
    return route.fulfill({
      ...json({ error: { code: "not_found", message: "Missing result" } }),
      status: 404,
    });
  });
  await page.reload();
  await expect(page.locator(".completed-result [role=alert]")).toBeVisible();
  await expect(page.locator(".artifact-iframe")).not.toBeVisible();
  await gotoApp(page, `/projects/${relayProjectRef}/artifacts?result=`);
  await expect(page.locator(".completed-result [role=alert]")).toBeVisible();
  expect(requestedIds).toContain("invalid");
  expect(requestedIds).not.toContain(null);
  await page.getByRole("button", { name: "Webpage", exact: true }).click();
  await expect(page.getByRole("button", { name: "Comments", exact: true })).toBeEnabled();
});

for (const desktop of [false, true]) {
  test(`Unified Artifacts file projects ${desktop ? "desktop" : "browser"} show a responsive list and never enable webpage comments`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1120, height: 780 });
    if (desktop)
      await page.addInitScript(() =>
        Object.defineProperty(window, "tensoDesktop", {
          value: {
            version: 1,
            request: () => Promise.reject(new Error("isolated-console-unavailable")),
          },
        }),
      );
    const calls = await installMockApi(page, "signed_in", {
      completedResults: true,
      artifactMode: "not_declared",
      artifactFeedback: true,
    });
    const fileReads: string[] = [];
    await page.route("**/host/api/v1/artifacts/results**", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/file")) {
        expect(url.searchParams.get("result_id")).toBe(unifiedResultId);
        fileReads.push(url.searchParams.get("path")!);
        return route.fulfill({
          headers: { ...corsHeaders, "content-type": "text/markdown" },
          body: "# Saved report\n\nA concise deliverable.",
        });
      }
      return route.fulfill(
        json({ result: unifiedArtifactResult(["outputs/report.md", "outputs/presentation.pdf"]) }),
      );
    });
    await gotoApp(page, `/projects/${relayProjectRef}/artifacts`);
    await expect(page.locator(".completed-result-preview h1")).toHaveText("Saved report");
    await expect(page.getByRole("button", { name: "Comments", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Webpage", exact: true })).toHaveCount(0);
    await expect(page.getByRole("group", { name: "Preview size" })).toHaveCount(0);
    await expect(page.locator(".artifact-iframe")).toHaveCount(0);
    const output = "../../.tutti-dev/unified-artifacts-review";
    mkdirSync(output, { recursive: true });
    await page.screenshot({
      path: `${output}/files-${desktop ? "desktop" : "browser"}.png`,
      fullPage: true,
    });
    await page.getByRole("button", { name: "presentation.pdf", exact: true }).click();
    await expect(page.getByText("Download this file to open it.", { exact: true })).toBeVisible();
    expect(fileReads.every((path) => path === "outputs/report.md")).toBe(true);
    await page.setViewportSize({ width: desktop ? 800 : 390, height: 844 });
    await expectNoHorizontalOverflow(page);
    await page.screenshot({
      path: `${output}/files-${desktop ? "desktop-small" : "mobile"}.png`,
      fullPage: true,
    });
    await page.getByRole("button", { name: "report.md", exact: true }).click();
    await expect(page.locator(".completed-result-preview h1")).toHaveText("Saved report");
    await expect(page).toHaveURL(new RegExp(`result=${unifiedResultId}`));
    await gotoApp(
      page,
      `/projects/${relayProjectRef}/artifacts?result=${unifiedResultId}&file=outputs/missing.md`,
    );
    await expect(page.getByText("This file is not available in the saved result.")).toBeVisible();
    await expect(page.locator(".completed-result-preview")).toHaveCount(0);
    expect(calls.artifactPreviewSessionRequests).toHaveLength(0);
  });
}

test("Completed result direct download prepares once, polls, and offers retry after failure", async ({
  page,
}) => {
  await installMockApi(page, "signed_in", { completedResults: true, artifactMode: "static" });
  let preparations = 0,
    reads = 0,
    downloads = 0;
  await page.addInitScript(() => {
    // Preserve the receiver when invoking the native DOM method below.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const original = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.href.includes("/artifacts/results/download/file")) {
        window.dispatchEvent(new CustomEvent("result-download-click", { detail: this.href }));
        return;
      }
      return original.call(this);
    };
  });
  await page.exposeFunction("observeResultDownload", () => {
    downloads++;
  });
  await page.route("**/host/api/v1/artifacts/results**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/download")) {
      if (route.request().method() === "POST") {
        preparations++;
        return route.fulfill(json({ status: "preparing" }));
      }
      reads++;
      return route.fulfill(
        json({ status: preparations === 1 ? "failed" : reads < 3 ? "preparing" : "ready" }),
      );
    }
    if (url.pathname.endsWith("/file"))
      return route.fulfill({
        headers: { ...corsHeaders, "content-type": "text/markdown" },
        body: "# Saved report",
      });
    return route.fulfill(json({ result: { ...unifiedArtifactResult(), download_delivery: "r2" } }));
  });
  await gotoApp(page, `/projects/${relayProjectRef}/artifacts?result=${unifiedResultId}`);
  await page.evaluate(() =>
    window.addEventListener("result-download-click", () => {
      void (
        window as unknown as { observeResultDownload: () => Promise<void> }
      ).observeResultDownload();
    }),
  );
  const button = page.getByRole("button", { name: "Download report.md", exact: true });
  await button.click();
  await expect(
    page.getByRole("button", { name: "Preparing download…", exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole("alert")).toContainText(
    "The download could not be prepared. Try again.",
  );
  expect(preparations).toBe(1);
  expect(downloads).toBe(0);
  await button.click();
  await expect.poll(() => downloads).toBe(1);
  expect(preparations).toBe(2);
  expect(reads).toBe(3);
  await expect(button).toBeEnabled();
});

test("Completed result pagination keeps the selected snapshot and recovers a failed next page", async ({
  page,
}) => {
  await installMockApi(page, "signed_in", { completedResults: true, artifactMode: "static" });
  let secondPageAttempts = 0;
  const requests: string[] = [];
  await page.route("**/host/api/v1/artifacts/results**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/file")) {
      return route.fulfill({
        headers: { ...corsHeaders, "content-type": "text/markdown" },
        body: `# ${url.searchParams.get("path")}`,
      });
    }
    const cursor = url.searchParams.get("cursor");
    requests.push(cursor ?? "first");
    if (cursor) expect(url.searchParams.get("result_id")).toBe(unifiedResultId);
    if (cursor === "page-100" && secondPageAttempts++ === 0)
      return route.fulfill({
        status: 503,
        headers: corsHeaders,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "host_unavailable", message: "Temporary disconnection" },
        }),
      });
    const start = cursor === "page-100" ? 100 : cursor === "page-200" ? 200 : 0;
    return route.fulfill(
      json({
        result: {
          ...unifiedArtifactResult(),
          files: Array.from({ length: Math.min(100, 225 - start) }, (_, index) => {
            const name = `report-${String(start + index + 1).padStart(3, "0")}.md`;
            return {
              path: `outputs/${name}`,
              name,
              size_bytes: 20,
              media_type: "text/markdown",
              preview: "markdown",
              downloadable: true,
            };
          }),
          files_truncated: start < 200,
          ...(start < 200 ? { next_cursor: `page-${start + 100}` } : {}),
        },
      }),
    );
  });
  await gotoApp(page, `/projects/${relayProjectRef}/artifacts?result=${unifiedResultId}`);
  await expect(page.locator(".completed-result-file-name")).toHaveCount(100);
  await page.getByRole("button", { name: "Load more", exact: true }).click();
  await expect(page.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
  await expect(page.locator(".completed-result-file-name")).toHaveCount(100);
  await expect(page.locator(".completed-result-preview h1")).toHaveText("outputs/report-001.md");
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.locator(".completed-result-file-name")).toHaveCount(200);
  await page.getByRole("button", { name: "Load more", exact: true }).click();
  await expect(page.locator(".completed-result-file-name")).toHaveCount(225);
  await expect(page.getByRole("button", { name: "Load more", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "report-225.md", exact: true }).click();
  await expect(page.locator(".completed-result-preview h1")).toHaveText("outputs/report-225.md");
  await expect(page.getByRole("link", { name: "Download report-225.md" })).toHaveAttribute(
    "href",
    /report-225/,
  );
  expect(requests.filter((cursor) => cursor === "page-100")).toHaveLength(2);
  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoHorizontalOverflow(page);
});

test("Browser shared workspace navigates grouped pages and preserves preview sessions", async ({
  page,
}) => {
  const errors: string[] = [];
  const loopback: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (/127\.0\.0\.1:437[15]/.test(request.url())) loopback.push(request.url());
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const calls = await installMockApi(page, "signed_in", {
    artifactMode: "static",
    artifactBridge: true,
    artifactFeedback: true,
    messages: [
      {
        id: mockMessageId(1),
        scope: { kind: "main_chat" },
        author: { kind: "human", ref: account().account_ref, display_name: "Alex Chen" },
        message_kind: "user_text",
        body: "A shared journal for our weekend notes, reading links, and photos.",
        created_at: now,
      },
    ],
    scratchpadProjection: {
      ...scratchpad(),
      topic: "Weekend notes",
      background_summary: "A quiet place for the things worth keeping.",
      current_consensus: ["One page for each weekend", "Notes, reading links, and photos"],
      open_questions: [],
      task_changes: [],
    },
  });
  await page.route("**/host/api/v1/connectors**", (route) =>
    route.fulfill(
      json({
        revision: "0".repeat(64),
        can_manage: true,
        items: [
          {
            id: "openai_docs",
            name: "OpenAI",
            publisher: "OpenAI",
            description: "Search official API and Codex documentation.",
            website: "https://developers.openai.com",
            enabled: false,
          },
          {
            id: "cloudflare_docs",
            name: "Cloudflare",
            publisher: "Cloudflare",
            description: "Search official Workers, Pages and platform documentation.",
            website: "https://developers.cloudflare.com",
            enabled: true,
          },
        ],
      }),
    ),
  );
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  const nav = page.locator(".desktop-project-navigation");
  await expect(nav.getByRole("button", { name: "offline-project", exact: true })).toBeHidden();
  await nav.locator(".desktop-sidebar-stopped summary").click();
  await expect(nav.getByRole("button", { name: "offline-project", exact: true })).toBeVisible();
  await nav.locator(".desktop-sidebar-stopped summary").click();
  await expect(nav.getByRole("button", { name: "Chat", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.locator(".chat-side-column")).toBeVisible();
  await expect(page.locator(".desktop-toolbar")).toContainText("tutti-default");
  await expect(page.locator(".desktop-toolbar-fallback")).toBeHidden();
  await expect(page.getByRole("link", { name: "Open Tenso", exact: true })).toHaveCount(0);
  const output = "../../.tutti-dev/web-workspace-runtime";
  mkdirSync(output, { recursive: true });
  await page.screenshot({ path: `${output}/chat.png` });
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("Let’s start with a reading list.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.locator(".chat-stream")).toContainText("Let’s start with a reading list.");
  for (const [label, path] of [
    ["Tasks", "worklist"],
    ["Library", "references"],
    ["Settings", "settings"],
  ]) {
    await nav.getByRole("button", { name: label!, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${path}$`));
    await expect(page.locator(".desktop-toolbar-fallback")).toBeHidden();
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: `${output}/${path}.png` });
    if (path === "worklist") {
      await page.getByRole("button", { name: "Activity", exact: true }).click();
      await expect(page).toHaveURL(/\/timeline$/);
      await page.reload();
      await expect(page.getByRole("button", { name: "Activity", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.screenshot({ path: `${output}/activity.png` });
      await page.goBack();
      await expect(page).toHaveURL(/\/worklist$/);
    }
    if (path === "references") {
      await page.getByRole("button", { name: "Skills", exact: true }).click();
      await expect(page).toHaveURL(/\/skills$/);
      await page.screenshot({ path: `${output}/skills.png` });
      await page.getByRole("button", { name: "Connectors", exact: true }).click();
      await expect(page.getByRole("button", { name: "Connectors", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(page.getByRole("heading", { name: "Cloudflare", exact: true })).toBeVisible();
      await page.screenshot({ path: `${output}/connectors.png` });
    }
  }
  await nav.getByRole("button", { name: /^Artifacts/ }).click();
  await expect(page.locator(".artifact-iframe")).toBeVisible();
  const sessionCount = calls.artifactPreviewSessionRequests.length;
  const source = await page.locator(".artifact-iframe").getAttribute("src");
  await page.getByRole("button", { name: "Mobile", exact: true }).click();
  await expect(page.locator(".is-phone-preview")).toBeVisible();
  await page.getByRole("button", { name: "Desktop", exact: true }).click();
  expect(calls.artifactPreviewSessionRequests).toHaveLength(sessionCount);
  expect(await page.locator(".artifact-iframe").getAttribute("src")).toBe(source);
  await page.getByRole("button", { name: "Comments", exact: true }).click();
  await expect(page.locator(".artifact-comments-rail")).toBeVisible();
  await page.getByRole("button", { name: "Exit comments", exact: true }).click();
  await expect(page.locator(".artifact-comments-rail")).toHaveCount(0);
  await page.screenshot({ path: `${output}/artifacts.png` });
  for (const width of [320, 390, 768, 1024]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.getByRole("group", { name: "Preview size" })).toBeInViewport();
    await expect(page.getByRole("button", { name: "Comments", exact: true })).toBeInViewport();
    await expectNoHorizontalOverflow(page);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Comments", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Submit change feedback", exact: true }),
  ).toBeInViewport();
  await page.getByRole("button", { name: "Exit comments", exact: true }).click();
  expect(calls.artifactPreviewSessionRequests).toHaveLength(sessionCount);
  await page.screenshot({ path: `${output}/mobile-artifacts.png` });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page
    .locator(".desktop-sidebar-footer")
    .getByRole("button", { name: account().display_name, exact: true })
    .click();
  await expect(page).toHaveURL(/panel=account/);
  await expect(page.getByRole("button", { name: "Quit Tenso", exact: true })).toHaveCount(0);
  await expect(page.getByText("Open at Login", { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Connect this computer", exact: true }),
  ).toHaveCount(0);
  await page.screenshot({ path: `${output}/account.png` });
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Connect this computer", exact: true }),
  ).toHaveCount(0);
  expect(loopback).toEqual([]);
  expect(errors).toEqual([]);
});

test("App and browser share workspace geometry and controls at desktop widths", async ({
  page,
  context,
}) => {
  const app = await context.newPage();
  await app.addInitScript(() =>
    Object.defineProperty(window, "tensoDesktop", {
      value: { version: 1, request: () => Promise.reject(new Error("Console fixture offline")) },
    }),
  );
  const measure = (target: Page, selectors: string[]) =>
    target.evaluate(
      (items) =>
        items.map((selector) => {
          const element = document.querySelector(selector)!;
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return {
            selector,
            bounds: [rect.x, rect.y, rect.width, rect.height].map((value) => Math.round(value)),
            font: [style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight],
            spacing: [style.padding, style.gap],
            colors: [style.color, style.backgroundColor, style.borderColor],
            borders: [style.borderStyle, style.borderWidth, style.borderRadius],
          };
        }),
      selectors,
    );
  try {
    for (const target of [page, app]) {
      await target.setViewportSize({ width: 1440, height: 900 });
      await installMockApi(target, "signed_in", { artifactMode: "static" });
      await target.route("**/host/api/v1/connectors**", (route) =>
        route.fulfill(
          json({
            revision: "0".repeat(64),
            can_manage: true,
            items: [],
          }),
        ),
      );
    }
    for (const [route, content] of [
      ["workspace", ".composer-input-shell"],
      ["worklist", ".task-board-body"],
      ["timeline", ".timeline-events"],
      ["artifacts", ".artifact-board-body"],
      ["references", ".reference-board-body"],
      ["skills", ".skills-board"],
      ["skills?view=connectors", ".connectors-panel"],
      ["settings", ".desktop-settings-section:first-child"],
      ["account", ".desktop-settings-section:first-child"],
    ]) {
      const path =
        route === "account" ? "/projects?panel=account" : `/projects/${relayProjectRef}/${route}`;
      for (const target of [page, app]) {
        await gotoApp(target, path);
        await expect(target.locator(content!)).toBeVisible();
        await expect(target.locator(".desktop-sidebar-status")).toHaveCount(0);
        await expect(target.getByRole("link", { name: "Open Tenso", exact: true })).toHaveCount(0);
      }
      const selectors = [
        ".desktop-sidebar",
        ".desktop-project-entry-actions",
        ".desktop-toolbar",
        ".desktop-content",
        content!,
      ];
      if (route === "workspace") selectors.push(".scratchpad-panel", ".scratchpad-submit-button");
      expect(await measure(page, selectors), route).toEqual(await measure(app, selectors));
      expect(await page.locator(".desktop-toolbar-heading").innerText(), route).toEqual(
        await app.locator(".desktop-toolbar-heading").innerText(),
      );
      await expectNoHorizontalOverflow(page);
    }
    for (const target of [page, app]) {
      await target.setViewportSize({ width: 900, height: 800 });
      await gotoApp(target, `/projects/${relayProjectRef}/settings`);
      await expect(target.locator(".desktop-settings-section").first()).toBeVisible();
      await expect(target.getByText("12,345", { exact: true })).toBeVisible();
      await expect(target.getByText("gpt-5.5", { exact: true })).toBeVisible();
    }
    await expect(async () => {
      expect(
        await measure(page, [".desktop-sidebar", ".desktop-toolbar", ".desktop-settings-content"]),
      ).toEqual(
        await measure(app, [".desktop-sidebar", ".desktop-toolbar", ".desktop-settings-content"]),
      );
    }).toPass({ timeout: 5_000 });
    await expect(page.locator(".desktop-sidebar")).toHaveCSS("width", "208px");
  } finally {
    await app.close();
  }
});

test("Browser mobile drawer and Scratchpad preserve focus and fit the visual viewport", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await installMockApi(page, "signed_in", {
    messages: [
      {
        id: mockMessageId(1),
        scope: { kind: "main_chat" },
        author: { kind: "human", ref: account().account_ref, display_name: "Alex Chen" },
        message_kind: "user_text",
        body: "A shared journal for our weekend notes, reading links, and photos.",
        created_at: now,
      },
    ],
    scratchpadProjection: {
      ...scratchpad(),
      current_consensus: Array.from({ length: 10 }, (_, index) => `Confirmed detail ${index + 1}`),
    },
  });
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  await expect(page.locator(".chat-stream")).toBeVisible();
  const trigger = page.getByRole("button", { name: "Show sidebar", exact: true });
  await trigger.click();
  const drawer = page.getByRole("dialog", { name: "Projects", exact: true });
  await expect(drawer.getByRole("button", { name: "Chat", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await drawer.getByRole("button", { name: "Chat", exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await trigger.click();
  await drawer.getByRole("button", { name: "Tasks", exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await expect(page).toHaveURL(/\/worklist$/);
  await expectNoHorizontalOverflow(page);
  await page.goBack();
  const scratchpadTrigger = page.getByRole("button", { name: "Open Scratchpad", exact: true });
  await scratchpadTrigger.focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "Scratchpad", exact: true });
  await expect(sheet).toContainText("Confirmed detail 10");
  await expect(sheet.getByRole("button", { name: "Run", exact: true })).toBeVisible();
  await expect
    .poll(() =>
      sheet.locator(".bottom-sheet-body").evaluate((el) => el.scrollHeight > el.clientHeight),
    )
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(scratchpadTrigger).toBeFocused();
  await page.evaluate(() =>
    document.documentElement.style.setProperty("--tutti-viewport-height", "500px"),
  );
  await expect(page.locator(".desktop-shell.is-browser")).toHaveCSS("height", "500px");
  expect(
    await page.locator(".composer").evaluate((el) => el.getBoundingClientRect().bottom),
  ).toBeLessThanOrEqual(500);
  await expectNoHorizontalOverflow(page);
  await page.evaluate(() =>
    document.documentElement.style.removeProperty("--tutti-viewport-height"),
  );
  const output = "../../.tutti-dev/web-workspace-runtime";
  mkdirSync(output, { recursive: true });
  await page.screenshot({ path: `${output}/mobile-chat.png` });
  await trigger.click();
  await page.screenshot({ path: `${output}/mobile-navigation.png` });
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(drawer).toHaveCount(0);
  await expect(
    page
      .locator(".desktop-sidebar .desktop-project-children")
      .getByRole("button", { name: "Chat", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".chat-side-column")).toBeVisible();
  expect(errors).toEqual([]);
});

test("Browser mobile keyboard keeps the header anchored and resizes only the conversation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installMockApi(page, "signed_in", { messages: chatHistoryMessages(40) });
  await gotoApp(page, `/projects/${relayProjectRef}/workspace`);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(input).toBeVisible();
  const geometry = () =>
    page.evaluate(() => {
      const offset = window.visualViewport?.offsetTop ?? 0;
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      return {
        header: box(".desktop-toolbar").top - offset,
        conversation: box(".chat-stream").top - offset,
        composerBottom: box(".composer").bottom - offset,
        conversationHeight: box(".chat-stream").height,
        scroll: window.scrollY,
      };
    });
  const initial = await geometry();
  await input.fill("A message while the keyboard is open.");
  const viewport = async (height: number, offsetTop: number) => {
    // Desktop browser engines do not expose a software keyboard. Reproduce both
    // Safari's independent visual pan and Android's resized layout viewport.
    await page.evaluate(
      ({ height, offsetTop }) => {
        const viewport = window.visualViewport!;
        Object.defineProperties(viewport, {
          height: { configurable: true, value: height },
          offsetTop: { configurable: true, value: offsetTop },
        });
        viewport.dispatchEvent(new Event("resize"));
        viewport.dispatchEvent(new Event("scroll"));
      },
      { height, offsetTop },
    );
    await expect(async () => {
      const current = await geometry();
      expect(current.header).toBe(initial.header);
      expect(current.conversation).toBe(initial.conversation);
      expect(current.composerBottom).toBeCloseTo(height, 0);
      expect(current.scroll).toBe(0);
    }).toPass();
  };
  await viewport(480, 180);
  expect((await geometry()).conversationHeight).toBeLessThan(initial.conversationHeight);
  await expect(input).toHaveCSS("font-size", "16px");
  await expect(input).toBeFocused();
  await expect(input).toHaveText("A message while the keyboard is open.");
  await page.evaluate(() => window.scrollTo({ top: 150, behavior: "instant" }));
  expect((await geometry()).scroll).toBe(0);
  const stream = page.locator(".chat-stream");
  await stream.evaluate((el) => {
    el.scrollTop = 70;
  });
  expect(await stream.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await viewport(480, 0);
  await viewport(420, 240);
  await viewport(844, 0);
  expect((await geometry()).conversationHeight).toBeCloseTo(initial.conversationHeight, 0);
  await page.setViewportSize({ width: 390, height: 480 });
  await viewport(480, 0);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(input).toHaveText("");
  await expect(stream).toContainText("A message while the keyboard is open.");
  await page.setViewportSize({ width: 390, height: 844 });
  await viewport(844, 0);
  await expectNoHorizontalOverflow(page);
});

test("project handoff survives account login and keeps the selected page", async ({ page }) => {
  await installMockApi(page, "signed_in", { artifactMode: "static" });
  let signedIn = false;
  await page.route("**/api/v1/me", (route) =>
    signedIn
      ? route.fulfill(json({ account: account() }))
      : route.fulfill({ ...json({ error: { code: "unauthorized" } }), status: 401 }),
  );
  await page.route("**/api/v1/auth/email/verify", async (route) => {
    signedIn = true;
    await route.fallback();
  });
  const next = `/projects/${relayProjectRef.replace("relay_project_", "")}/artifacts`;
  await gotoApp(page, `/projects?open=${relayProjectRef}&next=${encodeURIComponent(next)}`);
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "Email", exact: true }).fill("phase45@example.test");
  await page.getByRole("button", { name: "Send code", exact: true }).click();
  await page.getByRole("textbox", { name: "Email verification code" }).fill("123456");
  await page.getByRole("button", { name: "Verify email code", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(next + "$"));
  await expect(page.locator(".artifact-iframe")).toBeVisible();
});

test("project handoff explains missing membership without joining or starting work", async ({
  page,
}) => {
  await installMockApi(page, "signed_in");
  let opens = 0;
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") mutations.push(new URL(request.url()).pathname);
  });
  await page.route(`**/api/v1/projects/${relayProjectRef}/open`, (route) => {
    opens++;
    return route.fulfill({
      ...json({
        error: {
          code: "project_membership_required",
          message: "Fixture membership denied",
          retryable: false,
        },
      }),
      status: 403,
    });
  });
  await gotoApp(page, `/projects?open=${relayProjectRef}`);
  await expect(page.getByRole("alert")).toContainText("Join this project first");
  await expect(page.getByRole("alert")).toContainText("Use the project invitation");
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  expect(opens).toBe(1);
  expect(mutations.every((path) => path.endsWith("/open"))).toBe(true);
  await page.getByRole("button", { name: "Open in App", exact: true }).click();
  const handoff = page.getByRole("dialog", { name: "Open in App", exact: true });
  const href = await handoff
    .getByRole("link", { name: "Open Tenso", exact: true })
    .getAttribute("href");
  expect(new URL(href!).searchParams.get("open")).toBe(
    relayProjectRef.replace("relay_project_", ""),
  );
});
