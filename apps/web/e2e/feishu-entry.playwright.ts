import { readFileSync } from "node:fs";

import { expect, test, type Page, type Request } from "@playwright/test";
import { createActivityRef, createWorkflowInvocationRef } from "@tutti/shared/ids";
import type { WorklistSubmissionStatus } from "@tutti/shared/schemas/api";
import type {
  ActiveClarificationProjection,
  ExecutionStatusProjection,
  ScratchpadProjection,
} from "@tutti/api-client";

// These HTTP fixtures exercise Host state, not external font delivery. An unavailable
// Google Fonts stylesheet otherwise stalls navigation before any platform API request.
test.beforeEach(async ({ page }) => {
  await page.route("https://fonts.googleapis.com/**", (route) =>
    route.fulfill({ contentType: "text/css", body: "" }),
  );
  // Popup-only tests assert the final URL without contacting a real Relay.
  await page
    .context()
    .route(`${browserOrigin}/feishu?**`, (route) =>
      route.fulfill({ contentType: "text/html", body: "<main>Browser handoff target</main>" }),
    );
});

const relayProjectRef = "relay_project_01K6NW6J2J9VEJ2FDE9YFSJZ9A";
const taskId = "task_01K6NW6J2J9VEJ2FDE9YFSJZ9E";
const secondTaskId = "task_01K6NW6J2J9VEJ2FDE9YFSJZ9F";
const clarificationThreadId = "clar_thread_01K6NW6J2J9VEJ2FDE9YFSJZ9L";
const clarificationRoundId = "clar_round_01K6NW6J2J9VEJ2FDE9YFSJZ9M";
const approvalId = "approval_01K6NW6J2J9VEJ2FDE9YFSJZ9N";
async function openProjectOptions(page: Page) {
  const menu = page.locator(".overflow-menu");
  if ((await menu.getAttribute("open")) === null) await menu.locator(":scope > summary").click();
}
async function refreshProject(page: Page) {
  await openProjectOptions(page);
  await page.getByRole("button", { name: "Refresh project", exact: true }).click();
  await expect(page.locator(".embedded-project-refresh")).toBeEnabled();
}
async function showDiagnostics(page: Page) {
  const details = page.locator(".embedded-project-diagnostic > details").first();
  if ((await details.getAttribute("open")) === null) await details.locator("summary").click();
}

const browserHandoffToken = "h".repeat(43);
const browserOrigin = new URL(process.env.VITE_TUTTI_RELAY_URL ?? "http://127.0.0.1:4370").origin;
const now = "2026-08-26T12:00:00.000Z";
const referenceMarkdownPath = "docs/reference/files/singleturn_v0_benchmark_summary.md";
const referenceImagePath = "docs/reference/images/feishu-image-20260901060039-eb35021d56.jpg";
const referenceBinaryPath = "docs/reference/files/reference-archive.bin";
const referenceImageBytes = readFileSync(
  new URL("../src/assets/tutti_avatar.png", import.meta.url),
);
type DeclaredArtifactProjectionFixture = {
  artifact: {
    status: "declared";
    preview_generation: string;
    artifact: {
      title: string;
      kind: "static";
      network: boolean;
    };
    preview: {
      status: "ready";
      url: string;
    };
  };
};
type ArtifactProjectionFixture =
  | DeclaredArtifactProjectionFixture
  | {
      artifact: Omit<DeclaredArtifactProjectionFixture["artifact"], "preview"> & {
        preview: { status: "idle" | "starting" | "failed" };
      };
    }
  | { artifact: { status: "not_declared" } };

const artifactProjection: DeclaredArtifactProjectionFixture = {
  artifact: {
    status: "declared",
    preview_generation: "generation-feishu-fixture",
    artifact: { title: "Feishu launch review", kind: "static", network: false },
    preview: {
      status: "ready",
      url: "/artifacts/preview/index.html?g=generation-feishu-fixture",
    },
  },
};
const referenceSnapshot = {
  source: "mainline",
  branch: "tutti/mainline",
  head: { oid: "1234567890abcdef", short_oid: "1234567890ab" },
  mainline_clean: true,
  generated_at: now,
};
const referenceFiles = {
  snapshot: referenceSnapshot,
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
      path: referenceMarkdownPath,
      name: "singleturn_v0_benchmark_summary.md",
      category: "file",
      size_bytes: 20_538,
      media_type: "text/markdown",
      extension: "md",
      language_hint: "markdown",
      blob_oid: "blob_markdown_fixture",
      text_read: { can_read: true },
      summary: {
        status: "available",
        text: "Summarizes the single-turn benchmark dataset, evaluation flow, and decisions.",
        generated_at: now,
        source_blob_oid: "blob_markdown_fixture",
      },
    },
    {
      path: referenceImagePath,
      name: "feishu-image-20260901060039-eb35021d56.jpg",
      category: "image",
      size_bytes: 626_739,
      media_type: "image/jpeg",
      extension: "jpg",
      blob_oid: "blob_image_fixture",
      text_read: { can_read: false, blocked_reason: "binary" },
      summary: {
        status: "available",
        text: "A Feishu-uploaded image used to verify Reference previews.",
        generated_at: now,
        source_blob_oid: "blob_image_fixture",
      },
    },
    {
      path: referenceBinaryPath,
      name: "reference-archive.bin",
      category: "file",
      size_bytes: 1_024,
      media_type: "application/octet-stream",
      extension: "bin",
      blob_oid: "blob_binary_fixture",
      text_read: { can_read: false, blocked_reason: "binary" },
      summary: { status: "missing" },
    },
  ],
  page: { has_more: false, limit: 200 },
} as const;

function referenceTextProjection(text: string) {
  return {
    snapshot: referenceSnapshot,
    file: {
      path: referenceMarkdownPath,
      name: "singleturn_v0_benchmark_summary.md",
      kind: "file",
      size_bytes: 20_538,
      blob_oid: "blob_markdown_fixture",
      extension: "md",
      language_hint: "markdown",
    },
    content: {
      kind: "text",
      encoding: "utf-8",
      text,
      truncated: false,
      bytes_returned: new TextEncoder().encode(text).byteLength,
      total_bytes: new TextEncoder().encode(text).byteLength,
      line_count: text.split("\n").length,
    },
  } as const;
}

const tasks = [
  {
    id: taskId,
    module_id: "task_module_01K6NW6J2J9VEJ2FDE9YFSJZ9G",
    title: "Prepare the release",
    summary: "Prepare the first Feishu-facing release.",
    status: "running",
    order: 1,
    current_activity_ref: "activity_01K6NW6J2J9VEJ2FDE9YFSJZ9H",
    created_from_workflow_ref: "workflow_01K6NW6J2J9VEJ2FDE9YFSJZ9J",
    created_at: "2026-08-26T10:00:00.000Z",
    updated_at: now,
  },
  {
    id: secondTaskId,
    module_id: "task_module_01K6NW6J2J9VEJ2FDE9YFSJZ9G",
    title: "Verify the deployment",
    summary: "Verify the deployed H5 surface.",
    status: "todo",
    order: 2,
    created_from_workflow_ref: "workflow_01K6NW6J2J9VEJ2FDE9YFSJZ9J",
    created_at: "2026-08-26T10:05:00.000Z",
    updated_at: now,
  },
] as const;

const worklist = {
  modules: [
    {
      module: {
        id: "task_module_01K6NW6J2J9VEJ2FDE9YFSJZ9G",
        name: "Launch",
        order: 1,
        archived: false,
        created_at: "2026-08-26T09:00:00.000Z",
        updated_at: now,
      },
      tasks,
    },
  ],
  updated_at: now,
};

const scratchpad: ScratchpadProjection = {
  id: "current",
  state: "ready",
  topic: "Release scope",
  background_summary: "The team is preparing the first Feishu project surface.",
  current_consensus: ["Feishu may submit the shared Scratchpad into the Worklist."],
  open_questions: ["Confirm the release window before deployment."],
  task_changes: [],
  updated_at: now,
  receipts: [],
};

const executionStatus: ExecutionStatusProjection = {
  status: "running",
  summary: "Preparing the release in the project workspace.",
  active_task: tasks[0],
  active_activity: {
    activity_ref: "activity_01K6NW6J2J9VEJ2FDE9YFSJZ9H",
    activity_kind: "run",
    started_at: "2026-08-26T11:55:00.000Z",
  },
  updated_at: now,
};

const idleExecutionStatus: ExecutionStatusProjection = {
  status: "idle",
  summary: "Idle",
  updated_at: now,
};

function taskDetail(id: string) {
  const task = tasks.find((item) => item.id === id) ?? tasks[0];
  return {
    task,
    detail: {
      task_id: task.id,
      contract: {
        goal: task.title,
        scope: ["Close the Feishu collaboration loop", "Preserve Host canonical state"],
      },
      result: {
        latest_run_result_id: "run_result_01K6NW6J2J9VEJ2FDE9YFSJZ9K",
        result_kind: "finished",
        outcome: "completed",
        summary: "The latest implementation passed its bounded checks.",
        checks: "passed",
        docs: "updated",
        promotion: { status: "promoted", summary: "Saved to the accepted checkpoint." },
        updated_at: now,
      },
      updated_at: now,
    },
  };
}

const runResults = {
  items: [
    {
      id: "run_result_01K6NW6J2J9VEJ2FDE9YFSJZ9K",
      activity_ref: "activity_01K6NW6J2J9VEJ2FDE9YFSJZ9H",
      task_id: taskId,
      run_lineage: { attempt: 1, kind: "initial" },
      result_kind: "finished",
      outcome: "completed",
      summary: "The latest implementation passed its bounded checks.",
      checks: "passed",
      docs: "updated",
      created_at: now,
    },
  ],
  next_cursor: null,
};

const activeClarification = {
  state: "active",
  thread: {
    id: clarificationThreadId,
    owner: {
      kind: "task_compile",
      workflow_ref: "workflow_01K6NW6J2J9VEJ2FDE9YFSJZ9J",
    },
    status: "active",
    current_round_id: clarificationRoundId,
    created_at: "2026-08-26T11:56:00.000Z",
    updated_at: now,
  },
  round: {
    id: clarificationRoundId,
    thread_id: clarificationThreadId,
    round_index: 1,
    status: "writable",
    request_payload: {
      title: "Confirm the release window",
      summary: "The team needs to confirm when this release may go live.",
      request: "Which release window should Tenso use?",
    },
    card_message_id: "msg_01K6NW6J2J9VEJ2FDE9YFSJZ9P",
    opening_message_id: "msg_01K6NW6J2J9VEJ2FDE9YFSJZ9Q",
    successor_status: "not_materialized",
    capabilities: { send_message: true, submit: true },
    created_at: "2026-08-26T11:56:00.000Z",
    updated_at: now,
  },
} as const;

const activeApproval = {
  state: "pending",
  request: {
    approval_id: approvalId,
    request_kind: "command_execution",
    title: "Approve release check",
    summary: "Tenso needs to run the bounded release verification command.",
    reason: "The release cannot continue until the check completes.",
    requested_at: "2026-08-26T11:58:00.000Z",
    task_id: taskId,
    command: { text: "npm run check", cwd_label: "project root" },
    decisions: [
      { decision_id: "allow_once", kind: "allow_once", label: "Allow once", tone: "primary" },
      { decision_id: "deny", kind: "deny", label: "Deny", tone: "danger" },
    ],
  },
} as const;

const resolvedApproval = {
  ...activeApproval,
  state: "resolved",
  resolution: {
    decision_id: "allow_once",
    label: "Allowed once",
    outcome: "accepted",
    decided_at: now,
    decided_by: {
      account_ref: "relay_account_01K6NW6J2J9VEJ2FDE9YFSJZ9B",
      display_name: "Ada",
    },
  },
} as const;

type ApprovalFixtureState = "none" | "pending" | "resolved";

function approvalProjection(state: ApprovalFixtureState) {
  if (state === "none") {
    return { state: "none" } as const;
  }
  return state === "resolved" ? resolvedApproval : activeApproval;
}

function bootstrap(options: {
  clarificationActive: boolean;
  approvalState: ApprovalFixtureState;
  sse: boolean;
  requestStatus?: boolean;
  completedResults?: boolean;
}) {
  return {
    generated_at: now,
    event_cursor: "event_cursor_fixture",
    workspace: {
      project: {
        project_id: "prj_01K6NW6J2J9VEJ2FDE9YFSJZ9D",
        display_name: "Launch Room",
        identity_source: "git_config",
      },
      server: {
        version: "0.1.103",
        started_at: "2026-08-26T11:00:00.000Z",
        mode: "development",
      },
      repo: {
        mainline_branch: "tutti/mainline",
        mainline_timeline: { entries: [] },
        mainline_clean: true,
      },
      relay: {
        status: "connected",
        relay_url: "https://tenso.work",
        join_token_reusable: false,
      },
      provider: { status: "configured", provider: "openai" },
      capabilities: {
        ...(options.requestStatus === true ? { request_status_v1: true } : {}),
        sse: options.sse,
        ...(options.completedResults ? { completed_results_v1: true } : {}),
        relay_join: false,
        repo_viewer: false,
        provider_config_query: true,
        provider_model_update: false,
        browser_secret_write: false,
        task_auto_scheduler: true,
        task_run_now_scheduler: false,
        clarification: true,
        artifact_feedback: false,
      },
    },
    session: {
      account: {
        account_ref: "relay_account_01K6NW6J2J9VEJ2FDE9YFSJZ9B",
        display_name: "Ada",
        avatar: { kind: "initials", initials: "AD", color: "green" },
      },
      membership: {
        label: "member",
        relay_project_ref: relayProjectRef,
        joined_at: "2026-08-26T11:30:00.000Z",
      },
      client_session: {
        client_session_id: "relay_platform_session_01K6NW6J2J9VEJ2FDE9YFSJZ9C",
        transport: "feishu_platform_session",
        connected_at: "2026-08-26T11:30:00.000Z",
      },
    },
    provider_config: { status: "configured", provider: "openai" },
    snapshots: {
      scratchpad,
      worklist,
      execution_status: executionStatus,
      active_approval: approvalProjection(options.approvalState),
      active_clarification: options.clarificationActive ? activeClarification : { state: "none" },
    },
  };
}

type FeishuHostCommand = {
  path: string;
  body: unknown;
};

type MockCommandEnvelope = {
  command_id: string;
  payload: Record<string, unknown>;
};

function readCommandEnvelope(request: Request): MockCommandEnvelope {
  const value: unknown = request.postDataJSON();
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected a JSON command envelope");
  }
  const record = value as Record<string, unknown>;
  const commandId = record["command_id"];
  const payload = record["payload"];
  if (
    typeof commandId !== "string" ||
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload)
  ) {
    throw new Error("Expected a command_id and object payload");
  }
  return { command_id: commandId, payload: payload as Record<string, unknown> };
}

async function installFeishuFixture(
  page: Page,
  options: {
    online: () => boolean;
    completedResults?: boolean;
    submissionProjection?: () => WorklistSubmissionStatus | null;
    onHostRead?: (path: string) => void;
    onHostCommand?: (command: FeishuHostCommand) => void;
    eventStreamFrames?: () => Promise<string>;
    scratchpadProjection?: () => typeof scratchpad;
    executionStatusProjection?: () => ExecutionStatusProjection;
    clarificationProjection?: () => ActiveClarificationProjection;
    clarificationActive?: boolean;
    clarificationAfterSubmit?: boolean;
    referenceFilesProjection?: () => typeof referenceFiles;
    referenceTextProjection?: () => ReturnType<typeof referenceTextProjection>;
    artifactProjection?: () => ArtifactProjectionFixture;
    onArtifactLease?: () => void;
    onArtifactPreviewSession?: () => void;
    onBrowserHandoffCreate?: () => void;
    onBrowserHandoffConsume?: () => void;
  },
) {
  let clarificationActive = options.clarificationActive ?? true;
  let approvalState: ApprovalFixtureState = "none";
  const clarificationMessages: unknown[] = [];

  await page.route("**/api/v1/platform-sessions/feishu/**", async (route) => {
    const request = route.request();
    const url = new URL(route.request().url());
    const sessionPath = `/api/v1/platform-sessions/feishu/projects/${relayProjectRef}`;
    const sessionProjection = {
      platform: "feishu",
      project: { relay_project_ref: relayProjectRef, display_name: "Launch Room" },
      account: {
        account_ref: "relay_account_01K6NW6J2J9VEJ2FDE9YFSJZ9B",
        display_name: "Ada",
      },
      membership: { label: "member" },
      session: {
        platform_session_ref: "relay_platform_session_01K6NW6J2J9VEJ2FDE9YFSJZ9C",
        expires_at: "2026-08-27T00:00:00.000Z",
        transport: "http_only_cookie",
      },
    };

    if (url.pathname === sessionPath) {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(sessionProjection),
      });
      return;
    }
    if (url.pathname === `${sessionPath}/documents`) {
      await route.fulfill({ json: { can_manage: false, items: [] } });
      return;
    }
    if (url.pathname === `${sessionPath}/external-references`) {
      await route.fulfill({ json: { can_register: false, items: [] } });
      return;
    }
    if (url.pathname === `${sessionPath}/browser-handoffs`) {
      options.onBrowserHandoffCreate?.();
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          platform: "feishu",
          relay_project_ref: relayProjectRef,
          handoff_token: browserHandoffToken,
          expires_at: "2026-08-26T12:02:00.000Z",
        }),
      });
      return;
    }
    if (url.pathname === `${sessionPath}/artifacts/preview-session`) {
      const body = readCommandEnvelope(request);
      options.onArtifactPreviewSession?.();
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          command_id: body.command_id,
          disposition: { kind: "issued" },
          result: {
            bootstrap_url: `${url.origin}/artifact-preview-fixture`,
            expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
          },
        }),
      });
      return;
    }
    if (url.pathname === "/api/v1/platform-sessions/feishu/browser-handoffs/consume") {
      options.onBrowserHandoffConsume?.();
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(sessionProjection),
      });
      return;
    }

    const hostPrefix = `${sessionPath}/host/api/v1`;
    if (!url.pathname.startsWith(hostPrefix)) {
      await route.abort();
      return;
    }
    if (request.method() === "GET") {
      options.onHostRead?.(`${url.pathname}${url.search}`);
    }
    if (!options.online()) {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "host_unavailable", message: "Host unavailable", retryable: true },
        }),
      });
      return;
    }

    if (url.pathname === `${hostPrefix}/events`) {
      if (options.eventStreamFrames === undefined) {
        await route.abort();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "text/event-stream; charset=utf-8",
        headers: { "cache-control": "no-store" },
        body: await options.eventStreamFrames(),
      });
      return;
    }

    if (url.pathname === `${hostPrefix}/bootstrap`) {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          bootstrap({
            clarificationActive,
            approvalState,
            completedResults: options.completedResults === true,
            sse: options.eventStreamFrames !== undefined,
            requestStatus: options.submissionProjection !== undefined,
          }),
        ),
      });
      return;
    }
    if (url.pathname === `${hostPrefix}/worklist/submission` && options.submissionProjection) {
      await route.fulfill({ json: { request: options.submissionProjection() } });
      return;
    }
    if (url.pathname === `${hostPrefix}/scratchpad`) {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(options.scratchpadProjection?.() ?? scratchpad),
      });
      return;
    }
    if (url.pathname === `${hostPrefix}/worklist`) {
      await route.fulfill({ contentType: "application/json", body: JSON.stringify(worklist) });
      return;
    }
    if (url.pathname === `${hostPrefix}/execution-status`) {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(options.executionStatusProjection?.() ?? executionStatus),
      });
      return;
    }
    if (url.pathname === `${hostPrefix}/artifacts`) {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(options.artifactProjection?.() ?? artifactProjection),
      });
      return;
    }
    if (url.pathname === `${hostPrefix}/artifacts/preview/lease` && request.method() === "POST") {
      options.onArtifactLease?.();
      await route.fulfill({ status: 204, body: "" });
      return;
    }
    if (url.pathname === `${hostPrefix}/references/files`) {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(options.referenceFilesProjection?.() ?? referenceFiles),
      });
      return;
    }
    if (
      url.pathname === `${hostPrefix}/viewer/files` &&
      url.searchParams.get("path") === referenceMarkdownPath
    ) {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          options.referenceTextProjection?.() ??
            referenceTextProjection(
              "# Single-turn v0 Benchmark Summary\n\nInitial preview content.",
            ),
        ),
      });
      return;
    }
    if (
      url.pathname === `${hostPrefix}/viewer/assets` &&
      url.searchParams.get("path") === referenceImagePath &&
      (url.searchParams.get("variant") === "thumbnail" ||
        url.searchParams.get("variant") === "preview")
    ) {
      await route.fulfill({
        status: 200,
        contentType: "image/png",
        headers: { etag: '"blob_image_fixture"', "x-content-type-options": "nosniff" },
        body: referenceImageBytes,
      });
      return;
    }
    if (url.pathname === `${hostPrefix}/clarifications/active`) {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          options.clarificationProjection?.() ??
            (clarificationActive
              ? {
                  ...activeClarification,
                  round: {
                    ...activeClarification.round,
                    answer_revision: clarificationMessages.length,
                  },
                }
              : { state: "none" }),
        ),
      });
      return;
    }
    if (
      url.pathname === `${hostPrefix}/clarifications/rounds/${clarificationRoundId}/messages` &&
      request.method() === "GET" &&
      url.search === ""
    ) {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          items: clarificationMessages,
          window: { has_older: false, has_newer: false, limit: 50 },
        }),
      });
      return;
    }
    if (url.pathname === `${hostPrefix}/approvals/active`) {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(approvalProjection(approvalState)),
      });
      return;
    }
    if (url.pathname === `${hostPrefix}/worklist/submit` && request.method() === "POST") {
      const body = readCommandEnvelope(request);
      options.onHostCommand?.({ path: url.pathname, body });
      if (options.clarificationAfterSubmit === true) {
        clarificationActive = true;
      }
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          command_id: body.command_id,
          disposition: { kind: "accepted" },
          result: {
            activity_ref: "activity_01K6NW6J2J9VEJ2FDE9YFSJZ9R",
            workflow_ref: "workflow_01K6NW6J2J9VEJ2FDE9YFSJZ9S",
          },
          invalidates: [{ kind: "scratchpad" }, { kind: "worklist" }, { kind: "execution_status" }],
        }),
      });
      return;
    }
    if (
      url.pathname === `${hostPrefix}/clarifications/rounds/${clarificationRoundId}/messages` &&
      request.method() === "POST"
    ) {
      const body = readCommandEnvelope(request);
      const messageBody = body.payload["body"];
      if (typeof messageBody !== "string") {
        throw new Error("Expected a clarification message body");
      }
      const message = {
        id: "msg_01K6NW6J2J9VEJ2FDE9YFSJZ9T",
        scope: { kind: "clarification_round", clarification_round_ref: clarificationRoundId },
        author: {
          kind: "human",
          ref: "relay_account_01K6NW6J2J9VEJ2FDE9YFSJZ9B",
          display_name: "Ada",
          avatar: { kind: "initials", initials: "AD", color: "green" },
        },
        message_kind: "user_text",
        body: messageBody,
        refs: {
          clarification_thread_ref: clarificationThreadId,
          clarification_round_ref: clarificationRoundId,
        },
        created_at: now,
      };
      clarificationMessages.splice(0, clarificationMessages.length, message);
      options.onHostCommand?.({ path: url.pathname, body });
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          command_id: body.command_id,
          disposition: { kind: "created" },
          result: { message },
          invalidates: [
            { kind: "clarification", round_id: clarificationRoundId },
            {
              kind: "messages",
              scope: "clarification_round",
              round_id: clarificationRoundId,
            },
          ],
        }),
      });
      return;
    }
    if (
      url.pathname === `${hostPrefix}/clarifications/rounds/${clarificationRoundId}/submit` &&
      request.method() === "POST"
    ) {
      const body = readCommandEnvelope(request);
      clarificationActive = false;
      approvalState = "pending";
      options.onHostCommand?.({ path: url.pathname, body });
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          command_id: body.command_id,
          disposition: { kind: "accepted" },
          result: {},
          invalidates: [
            {
              kind: "clarification",
              thread_id: clarificationThreadId,
              round_id: clarificationRoundId,
            },
            { kind: "approval" },
            { kind: "execution_status" },
          ],
        }),
      });
      return;
    }
    if (
      url.pathname === `${hostPrefix}/approvals/${approvalId}/decide` &&
      request.method() === "POST"
    ) {
      const body = readCommandEnvelope(request);
      approvalState = "resolved";
      options.onHostCommand?.({ path: url.pathname, body });
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          command_id: body.command_id,
          disposition: { kind: "accepted" },
          result: { approval: resolvedApproval },
          invalidates: [{ kind: "approval" }, { kind: "execution_status" }],
        }),
      });
      return;
    }
    const detailMatch = url.pathname.match(/\/tasks\/(task_[^/]+)\/detail$/u);
    if (detailMatch?.[1] !== undefined) {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(taskDetail(detailMatch[1])),
      });
      return;
    }
    if (url.pathname.endsWith("/run-results") && url.searchParams.get("limit") === "5") {
      await route.fulfill({ contentType: "application/json", body: JSON.stringify(runResults) });
      return;
    }

    await route.abort();
  });
}

const supportingPattern = /\/host\/api\/v1\/project-timeline$/u;
const supportingTimeline = {
  generated_at: now,
  usage_overview: { total_tokens: 1200 },
  items: [
    {
      id: "audit-fixture",
      kind: "task_accepted",
      occurred_at: now,
      title: "Accepted launch task",
      task_id: taskId,
      trace_card: {
        tone: "neutral",
        clarification: {
          status: "resolved",
          answer_count: 1,
          answers: [
            {
              message_id: "message-fixture",
              author: "Dev Observer (operator)",
              body: "Use the accepted release scope.",
              created_at: now,
            },
          ],
        },
        links: [
          { kind: "worklist_task", label: "Worklist", task_id: taskId },
          { kind: "chat_message", label: "Chat", message_id: "message-fixture" },
          { kind: "reference_file", label: "Reference", path: referenceMarkdownPath },
          { kind: "repo_path", label: "Source", path: "src/main.ts" },
        ],
      },
    },
  ],
};

async function installSupportingFixture(
  page: Page,
  options: {
    onRead?: (request: Request) => void;
    failure?: () => { status: number; code: string; reason?: string } | undefined;
    timeline?: () => typeof supportingTimeline;
    empty?: boolean;
  } = {},
) {
  await page.route(supportingPattern, async (route) => {
    const request = route.request();
    options.onRead?.(request);
    expect(request.method()).toBe("GET");
    expect(new URL(request.url()).search).toBe("");
    const failure = options.failure?.();
    if (failure !== undefined) {
      await route.fulfill(
        failure.code === "html"
          ? { status: failure.status, contentType: "text/html", body: "<h1>Not found</h1>" }
          : {
              status: failure.status,
              json: {
                error: {
                  code: failure.code,
                  message: "Private upstream body",
                  retryable: false,
                  details: { reason_code: failure.reason ?? failure.code },
                },
              },
            },
      );
      return;
    }
    await route.fulfill({
      json: options.empty
        ? { ...supportingTimeline, items: [] }
        : (options.timeline?.() ?? supportingTimeline),
    });
  });
}

test("loads Timeline on demand with shared Details sheets and no Skills reads", async ({
  page,
}) => {
  await page.setViewportSize({ width: 420, height: 900 });
  const reads: Request[] = [];
  const forbiddenRequests: string[] = [];
  page.on("request", (request) => {
    if (
      /tracker\.invalid|\/skills(?:\/|$)|\/viewer\/project-docs|\/context-sync|\/read-state\/|\/presence/u.test(
        request.url(),
      )
    )
      forbiddenRequests.push(request.url());
  });
  await installFeishuFixture(page, { online: () => true });
  await installSupportingFixture(page, { onRead: (request) => reads.push(request) });
  await page.goto(`/feishu?project=${relayProjectRef}`);
  await expect(page.getByText("Release scope", { exact: true })).toBeVisible();
  expect(reads).toHaveLength(0);
  await expect(
    page.getByRole("navigation", { name: "Project sections" }).getByRole("button"),
  ).toHaveCount(4);
  await expect(page.getByRole("button", { name: "Project Docs", exact: true })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Project details" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Skills", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Timeline", exact: true }).click();
  await expect(page.locator(".timeline-event-toggle")).toBeVisible();
  await expect(
    page.locator(".timeline-panel .panel-header, .timeline-audit-header, .timeline-overview"),
  ).toHaveCount(0);
  await expect(page.getByText("Task traceability")).toHaveCount(0);
  await expect(page.getByText("Total tokens")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("timeline-list-narrow.png") });
  await page.locator(".timeline-event-toggle").click();
  await expect(page.getByRole("dialog", { name: "Details" })).toBeVisible();
  await expect(page.locator(".timeline-events .timeline-trace-card")).toHaveCount(0);
  await expect(page.getByText("Dev Observer (operator)")).toBeVisible();
  await expect(page.getByText("Use the accepted release scope.")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("timeline-narrow.png") });
  await expect(page.getByRole("button", { name: "Chat", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Source", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.getByRole("button", { name: "Worklist", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Details" })).toBeVisible();
  await expect(page.locator(".task-detail-card")).toBeVisible();
  await page.getByRole("button", { name: "Close details" }).click();
  await expect(page.getByRole("button", { name: "Tasks", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(new URL(page.url()).pathname).toBe("/feishu");
  expect(forbiddenRequests).toEqual([]);
  const ids = reads.map((request) => request.headers()["x-tutti-feishu-diagnostic-id"]);
  expect(ids.every((id) => /^fdiag_[a-f0-9]{32}$/u.test(id ?? ""))).toBe(true);
  expect(new Set(ids).size).toBe(ids.length);
});

for (const failure of [
  { status: 409, code: "conflict", reason: "host_read_surfaces_unsupported" },
  { status: 429, code: "rate_limited" },
  { status: 404, code: "html" },
])
  test(`isolates supporting ${failure.status} ${failure.code} with new diagnostics on retry`, async ({
    page,
  }) => {
    let failed = true;
    const reads: Request[] = [];
    await installFeishuFixture(page, { online: () => true });
    await installSupportingFixture(page, {
      failure: () => (failed ? failure : undefined),
      onRead: (request) => reads.push(request),
    });
    await page.goto(`/feishu?project=${relayProjectRef}`);
    await page.getByRole("button", { name: "Timeline", exact: true }).click();
    await showDiagnostics(page);
    await expect(page.locator(".embedded-project-diagnostic")).toContainText("project_timeline");
    const firstId = await page
      .locator(".embedded-project-diagnostic-id code")
      .filter({ hasText: /^fdiag_/u })
      .textContent();
    // Dev StrictMode cancels its first subscription; only one request completes.
    expect(
      (await Promise.all(reads.map((request) => request.response()))).filter(Boolean),
    ).toHaveLength(1);
    await expect(page.getByText("no longer connected", { exact: false })).toHaveCount(0);
    await refreshProject(page);
    await expect(page.locator(".embedded-project-diagnostic-id code")).not.toHaveText(firstId!);
    failed = false;
    await refreshProject(page);
    await expect(page.locator(".timeline-event-toggle")).toBeVisible();
    await page.getByRole("button", { name: "Project", exact: true }).click();
    await expect(page.getByText("Release scope", { exact: true })).toBeVisible();
  });

test("retains a labeled offline snapshot but hides refused supporting content and recovers", async ({
  page,
}) => {
  let failure: { status: number; code: string } | undefined;
  await installFeishuFixture(page, { online: () => true });
  await installSupportingFixture(page, {
    failure: () => failure,
  });
  await page.goto(`/feishu?project=${relayProjectRef}`);
  await page.getByRole("button", { name: "Timeline", exact: true }).click();
  await expect(page.locator(".timeline-event-toggle")).toBeVisible();
  failure = { status: 503, code: "internal_error" };
  await refreshProject(page);
  await expect(
    page.getByText("Showing the last loaded snapshot.", { exact: false }).first(),
  ).toBeVisible();
  await expect(page.locator(".timeline-event-toggle")).toBeVisible();
  failure = { status: 403, code: "forbidden" };
  await refreshProject(page);
  await expect(
    page.getByText("Project access could not be verified.", { exact: false }).first(),
  ).toBeVisible();
  await expect(page.locator(".timeline-event-toggle")).toHaveCount(0);
  failure = undefined;
  await refreshProject(page);
  await expect(page.locator(".timeline-event-toggle")).toBeVisible();
});

test("updates Timeline from accepted workspace viewer SSE without Project Docs reads", async ({
  page,
}) => {
  let releaseStream: ((frames: string) => void) | undefined;
  const stream = new Promise<string>((resolve) => {
    releaseStream = resolve;
  });
  let timeline = supportingTimeline;
  const retiredReads: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/viewer/project-docs")) retiredReads.push(request.url());
  });
  await installFeishuFixture(page, { online: () => true, eventStreamFrames: () => stream });
  await installSupportingFixture(page, { timeline: () => timeline });
  await page.goto(`/feishu?project=${relayProjectRef}`);
  await page.getByRole("button", { name: "Timeline", exact: true }).click();
  await page.locator(".timeline-event-toggle").click();
  await expect(page.getByText("Use the accepted release scope.")).toBeVisible();
  timeline = {
    ...supportingTimeline,
    items: supportingTimeline.items.map((item) => ({
      ...item,
      trace_card: {
        ...item.trace_card,
        clarification: {
          ...item.trace_card.clarification,
          answers: item.trace_card.clarification.answers.map((answer) => ({
            ...answer,
            body: "Use the updated release scope.",
          })),
        },
      },
    })),
  };
  releaseStream?.(
    `id: supporting-next\nevent: query.invalidate\ndata: ${JSON.stringify({ event_id: "supporting-next", event_type: "query.invalidate", occurred_at: now, payload: {}, invalidates: [{ kind: "viewer", path: "product.md" }] })}\n\n`,
  );
  await expect(page.getByText("Use the updated release scope.")).toBeVisible();
  expect(retiredReads).toEqual([]);
});

test("retired Skills links open Project; empty Timeline has no invented content or write actions", async ({
  page,
}) => {
  await installFeishuFixture(page, { online: () => true });
  await installSupportingFixture(page, { empty: true });
  await page.goto(`/feishu?project=${relayProjectRef}&view=skills`);
  await expect(page.getByRole("button", { name: "Project", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.getByRole("button", { name: "Timeline", exact: true }).click();
  await expect(page.getByText("No timeline events yet.")).toBeVisible();
  await expect(page.locator('input[type="file"]')).toHaveCount(0);
});

test("closes the core Feishu Project interaction loop without Standalone surfaces", async ({
  page,
}) => {
  const hostReads: string[] = [];
  const hostCommands: FeishuHostCommand[] = [];
  let browserHandoffCreateCount = 0;
  let artifactPreviewSessionCount = 0;
  await page.setViewportSize({ width: 420, height: 900 });
  await installFeishuFixture(page, {
    online: () => true,
    clarificationActive: false,
    clarificationAfterSubmit: true,
    executionStatusProjection: () =>
      hostCommands.length === 0 ? idleExecutionStatus : executionStatus,
    onHostRead: (path) => hostReads.push(path),
    onHostCommand: (command) => hostCommands.push(command),
    onBrowserHandoffCreate: () => {
      browserHandoffCreateCount += 1;
    },
    onArtifactPreviewSession: () => {
      artifactPreviewSessionCount += 1;
    },
  });

  await page.goto(`/feishu?project=${relayProjectRef}`);

  await expect(page.getByText("Launch Room", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Ada · Member · Tenso 0.1.103", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Release scope", { exact: true })).toBeVisible();
  await expect(page.getByText("Confirm the release window", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Approve release check", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open in browser", exact: true })).toHaveCount(0);
  expect(browserHandoffCreateCount).toBe(0);
  expect(artifactPreviewSessionCount).toBe(0);
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeVisible();
  await expect(page).toHaveTitle("Launch Room | Tenso");

  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByText("Scratchpad run started", { exact: true })).toBeVisible();
  await expect
    .poll(() => hostCommands.find((command) => command.path.endsWith("/worklist/submit")))
    .toMatchObject({
      body: {
        command_id: expect.stringMatching(/^idem_/u),
        payload: { expected_scratchpad_updated_at: now },
      },
    });

  await page.getByRole("button", { name: "Review required input" }).click();
  await expect(page.getByRole("dialog", { name: "Needs your input" })).toBeVisible();
  await page.getByRole("textbox", { name: "Round message" }).fill("Use the Tuesday window.");
  await page.getByRole("button", { name: "Send round message" }).click();
  await expect(page.getByText("Use the Tuesday window.", { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      hostCommands.find(
        (command) =>
          command.path.endsWith(`/clarifications/rounds/${clarificationRoundId}/messages`) &&
          (command.body as { payload?: { body?: string } }).payload?.body !== undefined,
      ),
    )
    .toMatchObject({
      body: {
        command_id: expect.stringMatching(/^idem_/u),
        payload: { body: "Use the Tuesday window." },
      },
    });

  await page.getByRole("button", { name: "Submit round" }).click();
  await expect(page.getByText("Reply submitted", { exact: true })).toBeVisible();
  await expect(page.getByText("Confirm the release window", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Approve release check", { exact: true }).last()).toBeVisible();
  await expect
    .poll(() =>
      hostCommands.find((command) =>
        command.path.endsWith(`/clarifications/rounds/${clarificationRoundId}/submit`),
      ),
    )
    .toMatchObject({
      body: {
        command_id: expect.stringMatching(/^idem_/u),
        payload: { expected_answer_revision: 1 },
      },
    });

  await page.getByRole("button", { name: "Allow once" }).click();
  await expect(page.getByText("Allowed once by Ada", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Allow once" })).toHaveCount(0);
  await expect
    .poll(() =>
      hostCommands.find((command) => command.path.endsWith(`/approvals/${approvalId}/decide`)),
    )
    .toMatchObject({
      body: {
        command_id: expect.stringMatching(/^idem_/u),
        payload: { decision_id: "allow_once" },
      },
    });

  await page.getByRole("button", { name: "Close details" }).click();
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Prepare the release", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Details" })).toBeVisible();
  await expect(page.getByText("Prepare the release", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Task contract", { exact: true })).toBeVisible();
  await expect(page.getByText("Run result history", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Retry/u })).toHaveCount(0);
  await expect(page.getByText("Chat", { exact: true })).toHaveCount(0);
  await expect(page.getByText(relayProjectRef, { exact: true })).toHaveCount(0);
  await expect(page.getByText("tutti/mainline", { exact: true })).toHaveCount(0);
  await expect(page.getByText("https://tenso.work", { exact: true })).toHaveCount(0);
  await expect(page.getByText("openai", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  expect(hostReads).toContain(
    `${`/api/v1/platform-sessions/feishu/projects/${relayProjectRef}`}/host/api/v1/tasks/${taskId}/run-results?limit=5`,
  );

  await page.getByRole("button", { name: "Close details" }).click();
  await expect(
    page.getByRole("button", { name: "Prepare the release", exact: true }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Artifacts", exact: true }).click();
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Open in browser", exact: true }).click();
  const popup = await popupPromise;
  await expect.poll(() => browserHandoffCreateCount).toBe(1);
  expect(artifactPreviewSessionCount).toBe(1);
  await expect.poll(() => new URL(popup.url()).searchParams.get("view")).toBe("artifacts");
  await expect.poll(() => new URL(popup.url()).searchParams.get("lk_jump_to_browser")).toBe("true");
  await expect(page).toHaveURL(new RegExp(`/feishu\\?project=${relayProjectRef}&view=artifacts$`, "u"));
  await popup.close();
});

test("retries a failed Feishu task once against its latest result and refreshes the result", async ({
  page,
}) => {
  await installFeishuFixture(page, {
    online: () => true,
    clarificationActive: false,
    executionStatusProjection: () => idleExecutionStatus,
  });
  let retried = false;
  let calls = 0;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**/host/api/v1/tasks/${taskId}/detail`, (route) => {
    const detail = taskDetail(taskId);
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ...detail,
        task: { ...detail.task, status: retried ? "running" : "failed" },
        detail: {
          ...detail.detail,
          result: {
            ...detail.detail.result,
            result_kind: "failed",
            retry_action: retried ? "retried" : "retryable",
          },
        },
      }),
    });
  });
  await page.route(`**/host/api/v1/tasks/${taskId}/retry`, async (route) => {
    calls++;
    const request = route.request();
    expect(request.method()).toBe("POST");
    expect(request.headers()["x-tutti-feishu-diagnostic-id"]).toMatch(/^fdiag_/);
    const command = request.postDataJSON() as { command_id: string; payload: unknown };
    expect(command.payload).toEqual({
      expected_latest_run_result_id: "run_result_01K6NW6J2J9VEJ2FDE9YFSJZ9K",
    });
    await held;
    retried = true;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        command_id: command.command_id,
        disposition: { kind: "accepted" },
        invalidates: [{ kind: "all" }],
      }),
    });
  });
  await page.goto(`/feishu?project=${relayProjectRef}&view=work`);
  await page.getByRole("button", { name: "Prepare the release", exact: true }).click();
  await page.getByRole("button", { name: "Retry", exact: true }).evaluate((element) => {
    (element as HTMLButtonElement).click();
    (element as HTMLButtonElement).click();
  });
  await expect.poll(() => calls).toBe(1);
  await expect(page.getByRole("button", { name: "Retrying", exact: true })).toBeDisabled();
  release();
  await expect(page.getByText("Task retry started", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Retried", exact: true })).toBeDisabled();
  expect(calls).toBe(1);
});

test("opens an Artifact menu browser intent once after lease readiness, with an anchor fallback", async ({
  page,
}) => {
  let ready = false;
  let creates = 0;
  const commands: FeishuHostCommand[] = [];
  await page.addInitScript(() => {
    window.open = () => null;
  });
  await installFeishuFixture(page, {
    online: () => true,
    onHostCommand: (command) => commands.push(command),
    artifactProjection: () =>
      ready
        ? artifactProjection
        : {
            artifact: { ...artifactProjection.artifact, preview: { status: "idle" } },
          },
    onArtifactLease: () => {
      ready = true;
    },
    onBrowserHandoffCreate: () => {
      creates += 1;
      expect(ready).toBe(true);
    },
  });
  await page.goto(`/feishu?project=${relayProjectRef}&view=artifacts&open=browser`);
  const fallback = page.getByRole("link", { name: "Open in browser", exact: true });
  await expect(fallback).toBeVisible();
  expect(creates).toBe(1);
  const url = new URL((await fallback.getAttribute("href"))!);
  expect(url.origin).toBe(browserOrigin);
  expect(url.searchParams.get("lk_jump_to_browser")).toBe("true");
  expect(url.searchParams.get("view")).toBe("artifacts");
  expect(url.searchParams.has("open")).toBe(false);
  expect(url.hash).toBe(`#tutti_feishu_handoff=${browserHandoffToken}`);
  expect(new URL(page.url()).searchParams.has("open")).toBe(false);
  await refreshProject(page);
  await expect(page.locator(".embedded-project-refresh")).toBeEnabled();
  expect(creates).toBe(1);
  await page.reload();
  await expect(page.getByRole("button", { name: "Open in browser", exact: true })).toBeVisible();
  expect(creates).toBe(1);
  expect(commands).toHaveLength(0);
});

test("opens the ready Artifact browser menu without a second in-page click", async ({ page }) => {
  let creates = 0;
  await installFeishuFixture(page, {
    online: () => true,
    onBrowserHandoffCreate: () => {
      creates += 1;
    },
  });
  const popupPromise = page.waitForEvent("popup");
  await page.goto(`/feishu?project=${relayProjectRef}&view=artifacts&open=browser`);
  const popup = await popupPromise;
  await expect.poll(() => new URL(popup.url()).searchParams.get("lk_jump_to_browser")).toBe("true");
  expect(creates).toBe(1);
  await popup.close();
});

test("does not issue menu handoffs for an unavailable Artifact or rejected session", async ({
  page,
}) => {
  let creates = 0;
  await installFeishuFixture(page, {
    online: () => true,
    artifactProjection: () => ({ artifact: { status: "not_declared" } }),
    onBrowserHandoffCreate: () => {
      creates += 1;
    },
  });
  await page.goto(`/feishu?project=${relayProjectRef}&view=artifacts&open=browser`);
  await expect(page.getByText("Artifact preview is not ready", { exact: true })).toBeVisible();
  expect(creates).toBe(0);
  await page.route(`**/platform-sessions/feishu/projects/${relayProjectRef}`, (route) =>
    route.fulfill({
      status: 403,
      json: {
        error: { code: "project_membership_required", message: "Forbidden", retryable: false },
      },
    }),
  );
  await page.goto(`/feishu?project=${relayProjectRef}&view=artifacts&open=browser`);
  await expect(
    page.getByText("Your Feishu account must belong to the project group.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  expect(creates).toBe(0);
});

test("cancels a pending menu browser intent when the user switches sections", async ({ page }) => {
  let ready = false;
  let creates = 0;
  await installFeishuFixture(page, {
    online: () => true,
    artifactProjection: () =>
      ready
        ? artifactProjection
        : {
            artifact: {
              ...artifactProjection.artifact,
              preview: { status: "starting" },
            },
          },
    onBrowserHandoffCreate: () => {
      creates += 1;
    },
  });
  await page.goto(`/feishu?project=${relayProjectRef}&view=artifacts&open=browser`);
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  ready = true;
  await refreshProject(page);
  await expect(page.locator(".embedded-project-refresh")).toBeEnabled();
  await page.getByRole("button", { name: "Artifacts", exact: true }).click();
  await expect(page.getByRole("button", { name: "Open in browser", exact: true })).toBeVisible();
  expect(creates).toBe(0);
});

test("bounds menu preview preparation and stops polling without a late browser launch", async ({
  page,
}) => {
  let ready = false;
  let creates = 0;
  let reads = 0;
  await page.clock.install();
  await installFeishuFixture(page, {
    online: () => true,
    artifactProjection: () => {
      reads += 1;
      return ready
        ? artifactProjection
        : { artifact: { ...artifactProjection.artifact, preview: { status: "starting" } } };
    },
    onBrowserHandoffCreate: () => {
      creates += 1;
    },
  });
  await page.goto(`/feishu?project=${relayProjectRef}&view=artifacts&open=browser`);
  await expect(page.getByRole("button", { name: "Open in browser", exact: true })).toBeVisible();
  await page.clock.fastForward(20_500);
  await expect(page.getByText("Artifact browser entry unavailable", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Preview preparation timed out. Use Open in browser when it is ready.", {
      exact: true,
    }),
  ).toBeVisible();
  ready = true;
  const count = reads;
  await page.clock.fastForward(3000);
  expect(reads).toBe(count);
  expect(creates).toBe(0);
});

test("keeps failed menu handoffs diagnostic and requires a fresh explicit retry", async ({
  page,
}) => {
  let creates = 0;
  await installFeishuFixture(page, { online: () => true });
  await page.route(
    `**/platform-sessions/feishu/projects/${relayProjectRef}/browser-handoffs`,
    (route) => {
      creates += 1;
      return route.fulfill({
        status: 403,
        json: {
          error: { code: "project_membership_required", message: "Forbidden", retryable: false },
        },
      });
    },
  );
  await page.goto(`/feishu?project=${relayProjectRef}&view=artifacts&open=browser`);
  await expect(page.getByText("Browser handoff failed", { exact: true })).toBeVisible();
  const handoffFailure = page.getByRole("alert").filter({ hasText: "Browser handoff failed" });
  await handoffFailure.locator("summary").click();
  await expect(handoffFailure.locator("pre")).toContainText("browser_handoff_create");
  await expect(handoffFailure.locator("pre")).toContainText("fdiag_");
  expect(creates).toBe(1);
  await refreshProject(page);
  await expect(page.locator(".embedded-project-refresh")).toBeEnabled();
  expect(creates).toBe(1);
  await page.getByRole("button", { name: "Open in browser", exact: true }).click();
  await expect.poll(() => creates).toBe(2);
});

test("consumes a browser handoff and opens only the raw Artifact presentation", async ({
  page,
}) => {
  let consumeCount = 0;
  let previewSessionCount = 0;
  const hostReads: string[] = [];
  await installFeishuFixture(page, {
    online: () => true,
    onHostRead: (path) => hostReads.push(path),
    onBrowserHandoffConsume: () => {
      consumeCount += 1;
    },
    onArtifactPreviewSession: () => {
      previewSessionCount += 1;
    },
  });
  await page.route("**/artifact-preview-fixture", async (route) => {
    await route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: "<main>Raw Artifact presentation</main>",
    });
  });

  await page.goto(
    `/feishu?project=${relayProjectRef}&lk_jump_to_browser=true&view=artifacts#tutti_feishu_handoff=${browserHandoffToken}`,
  );

  await expect(page).toHaveURL(/\/artifact-preview-fixture$/u);
  await expect(page.getByText("Raw Artifact presentation", { exact: true })).toBeVisible();
  await expect(page.getByText("Launch Room", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Project", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Artifacts", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open in browser" })).toHaveCount(0);
  expect(consumeCount).toBe(1);
  expect(previewSessionCount).toBe(1);
  const artifactProjectionPath = `/api/v1/platform-sessions/feishu/projects/${relayProjectRef}/host/api/v1/artifacts`;
  expect(hostReads.length).toBeGreaterThan(0);
  expect(hostReads.every((path) => path === artifactProjectionPath)).toBe(true);
});

test("keeps browser handoff inside Feishu until an Artifact preview is ready", async ({ page }) => {
  let browserHandoffCreateCount = 0;
  await installFeishuFixture(page, {
    online: () => true,
    artifactProjection: () => ({ artifact: { status: "not_declared" } }),
    onBrowserHandoffCreate: () => {
      browserHandoffCreateCount += 1;
    },
  });

  await page.goto(`/feishu?project=${relayProjectRef}&view=artifacts`);
  await page.getByRole("button", { name: "Open in browser", exact: true }).click();

  await expect(page.getByText("Artifact preview is not ready", { exact: true })).toBeVisible();
  expect(browserHandoffCreateCount).toBe(0);
  expect(new URL(page.url()).searchParams.get("view")).toBe("artifacts");
});

test("recovers the same Feishu surface after the local Host returns", async ({ page }) => {
  let online = false;
  await installFeishuFixture(page, { online: () => online });

  await page.goto(`/feishu?project=${relayProjectRef}`);
  await expect(
    page.getByText("The project’s local Tenso runtime is offline or temporarily unavailable."),
  ).toBeVisible();

  await expect(page.locator(".embedded-project-diagnostic-id")).toBeHidden();
  await page.setViewportSize({ width: 385, height: 680 });
  await page.screenshot({ path: test.info().outputPath("project-offline.png") });
  online = true;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText("Launch Room", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Release scope", { exact: true })).toBeVisible();
});

test("updates the Feishu Scratchpad from Host SSE without manual Refresh", async ({ page }) => {
  let releaseEventStream: ((frames: string) => void) | undefined;
  const eventStreamFrames = new Promise<string>((resolve) => {
    releaseEventStream = resolve;
  });
  let currentScratchpad = scratchpad;
  const hostReads: string[] = [];
  await installFeishuFixture(page, {
    online: () => true,
    onHostRead: (path) => hostReads.push(path),
    eventStreamFrames: () => eventStreamFrames,
    scratchpadProjection: () => currentScratchpad,
  });

  await page.goto(`/feishu?project=${relayProjectRef}`);
  await expect(page.getByText("Release scope", { exact: true })).toBeVisible();
  await expect
    .poll(() => hostReads.some((path) => path.endsWith("/events?after=event_cursor_fixture")))
    .toBe(true);

  currentScratchpad = {
    ...scratchpad,
    topic: "Release scope updated automatically",
    updated_at: "2026-08-26T12:01:00.000Z",
  };
  releaseEventStream?.(
    [
      "id: event_cursor_next",
      "event: scratchpad.updated",
      `data: ${JSON.stringify({
        event_id: "event_cursor_next",
        event_type: "scratchpad.updated",
        occurred_at: "2026-08-26T12:01:00.000Z",
        payload: {},
        invalidates: [{ kind: "scratchpad" }],
      })}`,
      "",
      "",
    ].join("\n"),
  );

  await expect(
    page.getByText("Release scope updated automatically", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".overflow-menu > summary")).toBeVisible();
});

test("shows a persistent Chinese submission failure in the narrow Feishu sidebar", async ({
  page,
}) => {
  let posts = 0;
  const workflow = createWorkflowInvocationRef();
  await page.addInitScript(() => localStorage.setItem("tenso.user-language", "zh-Hans"));
  await page.setViewportSize({ width: 385, height: 680 });
  await installFeishuFixture(page, {
    online: () => true,
    clarificationActive: false,
    executionStatusProjection: () => idleExecutionStatus,
    submissionProjection: () => ({
      operation: { kind: "worklist_submit", ref: workflow },
      activity_ref: createActivityRef(),
      created_at: now,
      status: "failed",
      phase: "settled",
      failure: {
        code: "provider_quota_or_billing_required",
        category: "access",
        recovery: "check_provider",
        diagnostic_id: "wf_fixture",
      },
    }),
  });
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/worklist/submit")) posts += 1;
  });
  await page.goto(`/feishu?project=${relayProjectRef}`);
  const failure = page.locator(".scratchpad-panel .failure-notice");
  await expect(failure).toContainText("模型服务因额度不可用拒绝了这次请求");
  await expect(failure).toContainText("本次提交尚未开始执行任务");
  await expect(failure.locator("details")).not.toHaveAttribute("open");
  await expect(page.getByRole("button", { name: "运行", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({
    path: test.info().outputPath("feishu-failure-zh.png"),
    animations: "disabled",
  });
  await failure.locator("summary").click();
  await expect(failure.locator("pre")).toContainText("wf_fixture");
  await expect(page.getByRole("button", { name: "运行", exact: true })).toBeVisible();
  expect(posts).toBe(0);
});

test("restores durable submission evidence after response loss and reload without replay", async ({
  page,
}) => {
  const workflow = createWorkflowInvocationRef();
  const activity = createActivityRef();
  let status: WorklistSubmissionStatus | null = null;
  let posts = 0;
  let statusReads = 0;
  await installFeishuFixture(page, {
    online: () => true,
    clarificationActive: false,
    executionStatusProjection: () => idleExecutionStatus,
    submissionProjection: () => {
      statusReads += 1;
      return status;
    },
  });
  await page.route("**/host/api/v1/worklist/submit", async (route) => {
    posts += 1;
    status = {
      operation: { kind: "worklist_submit", ref: workflow },
      activity_ref: activity,
      created_at: now,
      status: "running",
      phase: "task_compile",
    };
    await route.abort("failed");
  });
  await page.goto(`/feishu?project=${relayProjectRef}`);
  await expect.poll(() => statusReads).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByText("Request acceptance not confirmed", { exact: true })).toBeVisible();
  await expect(
    page.locator(".embedded-project-header").getByRole("button", { name: /Running/ }),
  ).toBeDisabled();
  await page.reload();
  await expect(
    page.locator(".embedded-project-header").getByRole("button", { name: /Running/ }),
  ).toBeDisabled();
  status = {
    operation: { kind: "worklist_submit", ref: workflow },
    activity_ref: activity,
    created_at: now,
    status: "succeeded",
    phase: "settled",
  };
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
  expect(posts).toBe(1);
});

test("gives repeated failed commands distinct diagnostics without duplicating a pending request", async ({
  page,
}) => {
  await installFeishuFixture(page, {
    online: () => true,
    clarificationActive: false,
    executionStatusProjection: () => idleExecutionStatus,
  });
  const ids: string[] = [];
  let release: (() => void) | undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    `**/api/v1/platform-sessions/feishu/projects/${relayProjectRef}/host/api/v1/worklist/submit`,
    async (route) => {
      ids.push(route.request().headers()["x-tutti-feishu-diagnostic-id"] ?? "");
      await held;
      await route.fulfill({
        status: 503,
        json: {
          error: { code: "internal_error", message: "private upstream error", retryable: true },
        },
      });
    },
  );
  await page.goto(`/feishu?project=${relayProjectRef}`);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => ids.length).toBe(1);
  await expect(
    page.locator(".embedded-project-header").getByRole("button", { name: /Running/u }),
  ).toBeDisabled();
  release?.();
  const notice = page.getByRole("alert").filter({ hasText: "Request acceptance not confirmed" });
  await expect(notice).toContainText(ids[0]!);
  await expect(notice).toContainText("worklist_submit");
  await expect(notice).not.toContainText("private upstream error");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => ids.length).toBe(2);
  await expect(page.getByRole("alert").filter({ hasText: ids[1]! })).toBeVisible();
  expect(new Set(ids).size).toBe(2);
});

test("keeps Feishu Run locked through accepted, flush, clarification and continuation without SSE", async ({
  page,
}) => {
  let execution = idleExecutionStatus;
  let currentScratchpad = scratchpad;
  let clarification: ActiveClarificationProjection = { state: "none" };
  let executionReads = 0;
  const commands: FeishuHostCommand[] = [];
  await installFeishuFixture(page, {
    online: () => true,
    clarificationActive: false,
    clarificationProjection: () => clarification,
    executionStatusProjection: () => execution,
    scratchpadProjection: () => currentScratchpad,
    onHostRead: (path) => {
      if (path.endsWith("/execution-status")) executionReads += 1;
    },
    onHostCommand: (command) => commands.push(command),
  });
  await page.goto(`/feishu?project=${relayProjectRef}`);
  const running = page
    .locator(".embedded-project-header")
    .getByRole("button", { name: /Running/u });
  // Two DOM activations in one turn must still produce only one command.
  await page
    .getByRole("button", { name: "Run", exact: true })
    .evaluate((element: HTMLButtonElement) => {
      element.click();
      element.click();
    });
  await expect(page.getByText("Scratchpad run started", { exact: true })).toBeVisible();
  await expect(running).toBeDisabled();
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    body: {
      command_id: expect.stringMatching(/^idem_/u),
      payload: { expected_scratchpad_updated_at: now },
    },
  });
  const activityRef = "activity_01K6NW6J2J9VEJ2FDE9YFSJZ9R";
  const workflowRef = "workflow_01K6NW6J2J9VEJ2FDE9YFSJZ9S";
  const nextPoll = async () => {
    const before = executionReads;
    await expect.poll(() => executionReads).toBeGreaterThan(before);
    await expect(running).toBeDisabled();
  };
  await nextPoll(); // HTTP accepted, but Host reads are still old idle/ready.
  execution = {
    ...idleExecutionStatus,
    status: "running",
    active_activity: {
      activity_ref: activityRef,
      activity_kind: "procedure",
      workflow_kind: "scratchpad_refresh",
    },
  };
  await nextPoll();
  execution = {
    ...idleExecutionStatus,
    last_conclusion: {
      kind: "completed",
      activity_ref: activityRef,
      summary: "Flush completed",
      occurred_at: now,
    },
  };
  await nextPoll(); // A stage completion must not release the accepted chain.
  clarification = {
    ...activeClarification,
    thread: {
      ...activeClarification.thread,
      owner: { kind: "task_compile", workflow_ref: workflowRef },
    },
  };
  execution = {
    ...idleExecutionStatus,
    status: "pending",
    blocked_by: {
      kind: "clarification",
      thread_id: clarificationThreadId,
      round_id: clarificationRoundId,
    },
  };
  await expect(page.getByRole("button", { name: "Review required input" })).toBeVisible();
  await expect(running).toBeDisabled();
  clarification = { state: "none" };
  execution = idleExecutionStatus;
  await nextPoll(); // Sealed round -> successor not yet visible.
  execution = {
    ...idleExecutionStatus,
    status: "running",
    active_activity: {
      activity_ref: "activity_01K6NW6J2J9VEJ2FDE9YFSJZ9U",
      activity_kind: "procedure",
      workflow_ref: workflowRef,
      workflow_kind: "task_compile",
    },
  };
  await nextPoll();
  execution = idleExecutionStatus;
  currentScratchpad = {
    ...scratchpad,
    topic: "Next cycle",
    receipts: [
      {
        workflow_ref: workflowRef,
        activity_ref: "activity_01K6NW6J2J9VEJ2FDE9YFSJZ9U",
        topic: "Submitted cycle",
        background_summary: "",
        current_consensus: [],
        open_questions: [],
        task_changes: [],
        submitted_at: now,
        compiled_tasks: [],
      },
    ],
  };
  await expect(page.getByText("Next cycle", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
  expect(commands).toHaveLength(1);
});

test("reports an asynchronous Feishu compile failure with the original command diagnostic", async ({
  page,
}) => {
  let execution = idleExecutionStatus;
  let commandDiagnostic = "";
  page.on("request", (request) => {
    if (request.url().endsWith("/worklist/submit")) {
      commandDiagnostic = request.headers()["x-tutti-feishu-diagnostic-id"] ?? "";
    }
  });
  await installFeishuFixture(page, {
    online: () => true,
    clarificationActive: false,
    executionStatusProjection: () => execution,
  });
  await page.goto(`/feishu?project=${relayProjectRef}`);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByText("Scratchpad run started", { exact: true })).toBeVisible();
  execution = {
    ...idleExecutionStatus,
    last_conclusion: {
      kind: "failed",
      workflow_ref: "workflow_01K6NW6J2J9VEJ2FDE9YFSJZ9S",
      activity_ref: "activity_01K6NW6J2J9VEJ2FDE9YFSJZ9U",
      summary: "private provider failure",
      occurred_at: now,
    },
  };
  const notice = page.getByRole("alert").filter({ hasText: "Tasks could not be prepared" });
  await expect(notice).toContainText("submit_chain_failed");
  expect(commandDiagnostic).toMatch(/^fdiag_/u);
  await expect(notice).toContainText(commandDiagnostic);
  await expect(notice).not.toContainText("private provider failure");
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
});

test("bounds unconfirmed Feishu submission tracking without automatically resubmitting", async ({
  page,
}) => {
  await page.clock.install();
  const commands: FeishuHostCommand[] = [];
  await installFeishuFixture(page, {
    online: () => true,
    clarificationActive: false,
    executionStatusProjection: () => idleExecutionStatus,
    onHostCommand: (command) => commands.push(command),
  });
  await page.goto(`/feishu?project=${relayProjectRef}`);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByText("Scratchpad run started", { exact: true })).toBeVisible();
  await page.clock.fastForward(61_000);
  const notice = page
    .getByRole("alert")
    .filter({ hasText: "Scratchpad status could not be confirmed" });
  await expect(notice).toContainText("submit_status_unconfirmed");
  await expect(notice).toContainText("fdiag_");
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
  expect(commands).toHaveLength(1);
});

test("does not time out Feishu tracking while the accepted compile is still active", async ({
  page,
}) => {
  await page.clock.install();
  let execution = idleExecutionStatus;
  let commands = 0;
  await installFeishuFixture(page, {
    online: () => true,
    clarificationActive: false,
    executionStatusProjection: () => execution,
    onHostCommand: () => {
      commands += 1;
      execution = {
        ...idleExecutionStatus,
        status: "running",
        active_activity: {
          activity_ref: "activity_01K6NW6J2J9VEJ2FDE9YFSJZ9R",
          activity_kind: "procedure",
          workflow_kind: "task_compile",
          workflow_ref: "workflow_01K6NW6J2J9VEJ2FDE9YFSJZ9S",
        },
      };
    },
  });
  await page.goto(`/feishu?project=${relayProjectRef}`);
  const observed = page.waitForResponse(
    async (response) =>
      response.url().endsWith("/execution-status") &&
      ((await response.json()) as ExecutionStatusProjection).status === "running",
  );
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await observed;
  await expect(page.getByText("Scratchpad run started", { exact: true })).toBeVisible();
  // The HTTP response can arrive before React applies its projection. Advance
  // the simulated clock only once the active compile is visible to the UI.
  await expect(page.locator(".embedded-project-brand")).toContainText("Preparing tasks");
  await page.clock.fastForward(120_000);
  await expect(
    page.locator(".embedded-project-header").getByRole("button", { name: "Running", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByText("Scratchpad status could not be confirmed", { exact: true }),
  ).toHaveCount(0);
  expect(commands).toBe(1);
});

test("releases the Feishu request guard after a business rejection", async ({ page }) => {
  await installFeishuFixture(page, {
    online: () => true,
    clarificationActive: false,
    executionStatusProjection: () => idleExecutionStatus,
  });
  let commands = 0;
  await page.route(`**/host/api/v1/worklist/submit`, async (route) => {
    commands += 1;
    await route.fulfill({
      json: {
        command_id: readCommandEnvelope(route.request()).command_id,
        disposition: { kind: "provider_not_configured" },
        invalidates: [],
      },
    });
  });
  await page.goto(`/feishu?project=${relayProjectRef}`);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByText("Scratchpad run not started", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
  expect(commands).toBe(1);
});

for (const state of ["compile", "clarification", "refresh", "run"] as const) {
  test(`restores the Feishu Scratchpad ${state} guard without a local submit tracker`, async ({
    page,
  }) => {
    const execution: ExecutionStatusProjection =
      state === "run"
        ? executionStatus
        : state === "clarification"
          ? idleExecutionStatus
          : {
              ...idleExecutionStatus,
              status: "running",
              active_activity: {
                activity_ref: "activity_01K6NW6J2J9VEJ2FDE9YFSJZ9R",
                activity_kind: "procedure",
                workflow_kind: state === "compile" ? "task_compile" : "scratchpad_refresh",
                lane: state === "compile" ? "foreground" : "scratchpad_background",
              },
            };
    const commands: FeishuHostCommand[] = [];
    await installFeishuFixture(page, {
      online: () => true,
      clarificationActive: state === "clarification",
      executionStatusProjection: () => execution,
      onHostCommand: (command) => commands.push(command),
    });
    await page.goto(`/feishu?project=${relayProjectRef}`);
    const label = state === "refresh" ? "Refreshing" : state === "run" ? "Run" : "Running";
    await expect(
      page.locator(".embedded-project-header").getByRole("button", { name: label, exact: true }),
    ).toBeDisabled();
    expect(commands).toHaveLength(0);
  });
}

for (const profile of ["docx", "wiki_docx", "drive_file"] as const) {
  test(`authorizes a read-triggered ${profile} request before returning to the project`, async ({
    page,
  }) => {
    const reads: string[] = [];
    await installFeishuFixture(page, {
      online: () => true,
      onHostRead: (path) => reads.push(path),
    });
    await page.addInitScript(() =>
      Object.assign(window, {
        tt: {
          requestAccess: (input: { state: string; success: (value: unknown) => void }) =>
            input.success({ code: "fixture-code", state: input.state }),
        },
      }),
    );
    const base = `/api/v1/platform-sessions/feishu/projects/${relayProjectRef}`;
    const authorizationRef = `ref_auth_${"a".repeat(32)}`;
    let authorized = false,
      exchanges = 0;
    const ids: string[] = [];
    await page.route(`**${base}/external-references`, async (route) => {
      expect(route.request().method()).toBe("POST");
      expect(route.request().postDataJSON()).toEqual({ authorization_ref: authorizationRef });
      ids.push(route.request().headers()["x-tutti-feishu-diagnostic-id"] ?? "");
      await route.fulfill({
        json: {
          authorization_ref: authorizationRef,
          profile,
          status: authorized ? "authorized" : "pending",
          expires_at: "2099-01-01T00:00:00.000Z",
        },
      });
    });
    await page.route(`**${base}/document-authorizations/*`, async (route) => {
      if (route.request().url().endsWith("/bootstrap")) {
        expect(route.request().postDataJSON()).toEqual({ profile });
        await route.fulfill({
          json: {
            app_id: "cli_fixture",
            state: "fixture-state",
            authorization_scopes: ["docx:document:readonly", "offline_access"],
          },
        });
      } else {
        authorized = true;
        exchanges++;
        await route.fulfill({ json: { authorized_at: now } });
      }
    });
    await page.goto(`/feishu?project=${relayProjectRef}&access_request=${authorizationRef}`);
    await expect(page.getByRole("button", { name: "Authorize document access" })).toBeVisible();
    expect(exchanges).toBe(0);
    expect(reads).toEqual([]);
    await page.getByRole("button", { name: "Authorize document access" }).click();
    await expect(page.getByRole("navigation", { name: "Project sections" })).toBeVisible();
    await expect(page).not.toHaveURL(/access_request/);
    await page.reload();
    await expect(page.getByRole("navigation", { name: "Project sections" })).toBeVisible();
    expect(exchanges).toBe(1);
    expect(reads.some((path) => path.endsWith("/bootstrap"))).toBe(true);
    expect(ids.every((id) => /^fdiag_[a-f0-9]{32}$/u.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(2);
  });
}

test("authorization returns to the previous project tab; the logo goes home without submitting work", async ({
  page,
}) => {
  const commands: FeishuHostCommand[] = [];
  await installFeishuFixture(page, {
    online: () => true,
    clarificationActive: false,
    executionStatusProjection: () => idleExecutionStatus,
    onHostCommand: (command) => commands.push(command),
  });
  await page.goto(`/feishu?project=${relayProjectRef}`);
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await expect(page).toHaveURL(/view=work/);
  const ref = `ref_auth_${"c".repeat(32)}`;
  await page.route("**/external-references", (route) =>
    route.fulfill({
      json: {
        authorization_ref: ref,
        profile: "docx",
        status: "authorized",
        expires_at: "2099-01-01T00:00:00.000Z",
      },
    }),
  );
  await page.goto(`/feishu?project=${relayProjectRef}&access_request=${ref}`);
  await expect(page.getByRole("button", { name: "Tasks", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page).not.toHaveURL(/access_request/);
  await page.getByRole("button", { name: "Back to project", exact: true }).click();
  await expect(page.getByRole("button", { name: "Project", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByText("FOR CONSIDERATION", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/view=project/);
  expect(commands).toHaveLength(0);
});

test("leaving the authorization page ignores a late status response", async ({ page }) => {
  await installFeishuFixture(page, { online: () => true, clarificationActive: false });
  const ref = `ref_auth_${"d".repeat(32)}`;
  let release: (() => void) | undefined;
  await page.route("**/external-references", async (route) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    await route.fulfill({
      json: {
        authorization_ref: ref,
        profile: "docx",
        status: "authorized",
        expires_at: "2099-01-01T00:00:00.000Z",
      },
    });
  });
  await page.goto(`/feishu?project=${relayProjectRef}&view=work&access_request=${ref}`);
  await expect.poll(() => !!release).toBe(true);
  await page.getByRole("button", { name: "Back to project", exact: true }).click();
  await expect(page.getByRole("button", { name: "Project", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  release!();
  await expect(page).toHaveURL(/view=project/);
});

test("access failures have unique diagnostics; expired requests never invoke OAuth", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 480 });
  await installFeishuFixture(page, { online: () => true });
  const ids: string[] = [];
  let expired = false;
  const authorizationRef = `ref_auth_${"b".repeat(32)}`;
  await page.route(`**/external-references`, async (route) => {
    ids.push(route.request().headers()["x-tutti-feishu-diagnostic-id"] ?? "");
    await route.fulfill(
      expired
        ? {
            json: {
              authorization_ref: authorizationRef,
              profile: "docx",
              status: "expired",
              expires_at: now,
            },
          }
        : {
            status: 403,
            json: {
              error: {
                code: "forbidden",
                message: "Forbidden",
                retryable: false,
                details: { reason_code: "reference_owner_required" },
              },
            },
          },
    );
  });
  await page.goto(`/feishu?project=${relayProjectRef}&access_request=${authorizationRef}`);
  await expect(page.getByText("Document access unavailable.")).toBeVisible();
  await expect(page.getByText(ids[0]!, { exact: true })).toBeHidden();
  await showDiagnostics(page);
  await expect(page.getByText(ids[0]!, { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "Copy diagnostics", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(page.getByRole("button", { name: "Copy diagnostics", exact: true })).toBeInViewport({
    ratio: 1,
  });
  await refreshProject(page);
  await expect.poll(() => ids.length).toBe(2);
  await showDiagnostics(page);
  await expect(page.getByText(ids[1]!, { exact: true })).toBeVisible();
  expect(ids[1]).not.toBe(ids[0]);
  expired = true;
  await refreshProject(page);
  await expect(page.getByText(/This access request expired/u)).toBeVisible();
  await expect(page.getByRole("button", { name: "Authorize document access" })).toHaveCount(0);
});

test("distinguishes document maintenance, task preparation and Run in the compact header", async ({
  page,
}) => {
  let execution: ExecutionStatusProjection = idleExecutionStatus;
  await installFeishuFixture(page, {
    online: () => true,
    clarificationActive: false,
    executionStatusProjection: () => execution,
  });
  await page.goto(`/feishu?project=${relayProjectRef}`);
  await expect(page.getByText("Release scope", { exact: true })).toBeVisible();
  const header = page.locator(".embedded-project-header");
  const status = header.locator(".embedded-project-brand .scope-chip");
  const logo = header.locator(".brand-logo");
  await expect(logo).toBeVisible();
  const refresh = page.locator(".overflow-menu > summary");
  for (const width of [320, 385, 420]) {
    await page.setViewportSize({ width, height: 700 });
    for (const [workflow, label] of [
      ["context_sync", "Updating docs"],
      ["task_compile", "Preparing tasks"],
    ] as const) {
      execution = {
        status: "running",
        summary: label,
        active_activity: {
          activity_ref: createActivityRef(),
          activity_kind: "procedure",
          workflow_kind: workflow,
          started_at: now,
        },
        updated_at: now,
      };
      await refreshProject(page);
      await expect(status).toHaveText(label);
      await expect(logo).toHaveCount(0);
      await expect(refresh).toBeInViewport({ ratio: 1 });
      await expect(status).toBeInViewport({ ratio: 1 });
      await expect(
        page.locator(".embedded-project-header").getByRole("button", { name: /Run/u }),
      ).toBeDisabled();
      const statusBox = (await status.boundingBox())!;
      const refreshBox = (await refresh.boundingBox())!;
      expect(statusBox.x + statusBox.width).toBeLessThanOrEqual(refreshBox.x);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      if (width === 385) {
        await page.screenshot({ path: test.info().outputPath(`${workflow}-status-385.png`) });
      }
    }
    execution = executionStatus;
    await refreshProject(page);
    await expect(status).toHaveText("Running task");
    execution = idleExecutionStatus;
    await refreshProject(page);
    await expect(status).toHaveCount(0);
    await expect(logo).toBeVisible();
    await expect(
      page.locator(".embedded-project-header").getByRole("button", { name: "Run", exact: true }),
    ).toBeEnabled();
  }
  for (const [state, label] of [
    ["pending", "Needs input"],
    ["failed", "Needs attention"],
  ] as const) {
    execution = { ...idleExecutionStatus, status: state };
    await refreshProject(page);
    await expect(status).toHaveText(label);
    await expect(logo).toHaveCount(0);
  }
});

test("keeps the title-free header, four tabs and Run fixed while only Scratchpad content scrolls", async ({
  page,
}) => {
  const reads: string[] = [];
  await installFeishuFixture(page, {
    online: () => true,
    clarificationActive: false,
    executionStatusProjection: () => idleExecutionStatus,
    onHostRead: (path) => reads.push(path),
    scratchpadProjection: () => ({
      ...scratchpad,
      current_consensus: Array.from(
        { length: 35 },
        (_, i) => `Confirmed decision ${i}: keep the project scoped and verify the output.`,
      ),
    }),
  });
  await page.goto(`/feishu?project=${relayProjectRef}`);
  await expect(page.getByText("Release scope", { exact: true })).toBeVisible();
  const more = page.locator(".overflow-menu > summary");
  await expect(page.getByRole("combobox", { name: "Language" })).toHaveCount(0);
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("combobox", { name: "Language" })).toBeVisible();
  await page.getByRole("combobox", { name: "Language" }).selectOption("en");
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await expect(page.locator(".overflow-menu")).not.toHaveAttribute("open");
  await more.click();
  await page.setViewportSize({ width: 385, height: 700 });
  await page.screenshot({ path: test.info().outputPath("project-options.png") });
  await page.getByRole("button", { name: "Project", exact: true }).click();
  await expect(page.locator(".overflow-menu")).not.toHaveAttribute("open");
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await expect(page.locator(".overflow-menu")).not.toHaveAttribute("open");
  await page.getByRole("button", { name: "Project", exact: true }).click();
  for (const width of [320, 420, 760]) {
    await page.setViewportSize({ width, height: 700 });
    const header = page.locator(".embedded-project-header"),
      tabs = page.getByRole("navigation", { name: "Project sections" }),
      run = page.locator(".embedded-project-header").getByRole("button", { name: /Run/u });
    const before = await Promise.all([header.boundingBox(), tabs.boundingBox(), run.boundingBox()]);
    await page.locator(".scratchpad-content").evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const after = await Promise.all([header.boundingBox(), tabs.boundingBox(), run.boundingBox()]);
    expect(after).toEqual(before);
    await expect(page.locator(".embedded-project-top")).toHaveClass(/is-scrolled/u);
    await expect(run).toBeInViewport();
    await expect(page.locator(".overflow-menu > summary")).toBeInViewport({ ratio: 1 });
    const logo = await page.locator(".embedded-project-brand .brand-logo").boundingBox();
    expect(logo?.width).toBe(46);
    await expect(header.locator(".embedded-project-identity")).toHaveCount(0);
    const moreBox = (await more.boundingBox())!;
    const runBox = (await run.boundingBox())!;
    const headerBox = (await header.boundingBox())!;
    expect(moreBox.x + moreBox.width).toBeLessThan(runBox.x);
    expect(headerBox.x + headerBox.width - runBox.x - runBox.width).toBeCloseTo(12, 0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  }
  expect(reads.some((path) => /references|viewer\/file/u.test(path))).toBe(false);
  await expect(page.getByRole("button", { name: "References", exact: true })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("compact-project.png") });
});

test("keeps Run and the Artifact browser action after More in the header across viewport sizes", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/artifact-preview-fixture", (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: "<!doctype html><title>Example artifact</title><main><h1>Project preview</h1><p>Original artifact content, without Tenso chrome.</p></main>",
    }),
  );
  let empty = false;
  await installFeishuFixture(page, {
    online: () => true,
    clarificationActive: false,
    executionStatusProjection: () => idleExecutionStatus,
    scratchpadProjection: () =>
      empty
        ? {
            ...scratchpad,
            state: "empty",
            topic: "",
            background_summary: "",
            current_consensus: [],
            open_questions: [],
          }
        : scratchpad,
  });
  await page.goto(`/feishu?project=${relayProjectRef}`);
  await expect(page.getByText("Release scope", { exact: true })).toBeVisible();
  for (const size of [
    { width: 320, height: 580 },
    { width: 420, height: 1100 },
    { width: 760, height: 900 },
  ]) {
    await page.setViewportSize(size);
    for (const tab of ["Project", "Artifacts"] as const) {
      await page.getByRole("button", { name: tab, exact: true }).click();
      expect(
        await page
          .locator(".embedded-project-body")
          .evaluate((element) => element.scrollHeight <= element.clientHeight),
      ).toBe(true);
      if (tab === "Artifacts") {
        await expect(page.locator(".artifacts-panel .panel-header")).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Open in browser", exact: true }),
        ).toBeInViewport({ ratio: 1 });
        const browserAction = (await page
          .getByRole("button", { name: "Open in browser", exact: true })
          .boundingBox())!;
        await expect(
          page.getByRole("button", { name: "Open in browser", exact: true }).locator("span"),
        ).toBeVisible();
        expect(browserAction.width).toBeGreaterThan(100);
        expect(browserAction.height).toBe(32);
        const logo = (await page.locator(".embedded-project-brand").boundingBox())!;
        const more = (await page.locator(".overflow-menu > summary").boundingBox())!;
        expect(browserAction.y + browserAction.height / 2).toBeCloseTo(logo.y + logo.height / 2, 1);
        expect(more.x + more.width).toBeLessThan(browserAction.x);
        await expect(
          page.locator(".embedded-project-header .embedded-project-browser-action"),
        ).toBeVisible();
        await expect(page.locator(".embedded-project-artifact-actions")).toHaveCount(0);
        const preview = (await page.locator(".artifact-preview-frame").boundingBox())!;
        expect(size.height - preview.y - preview.height).toBeCloseTo(12, 0);
        expect(preview.width).toBeLessThanOrEqual(390);
        expect(preview.width).toBeGreaterThanOrEqual(Math.min(390, size.width - 26));
        await expect(page.getByRole("group", { name: "Preview size" })).toHaveCount(0);
      } else {
        const run = page
          .locator(".embedded-project-header")
          .getByRole("button", { name: "Run", exact: true });
        await expect(run).toBeInViewport({ ratio: 1 });
        await expect(run).toBeEnabled();
        await expect(page.locator(".scratchpad-footer")).toHaveCount(0);
        const box = (await run.boundingBox())!;
        expect(box.height).toBe(32);
        const more = (await page.locator(".overflow-menu > summary").boundingBox())!;
        expect(more.x + more.width).toBeLessThan(box.x);
        const header = (await page.locator(".embedded-project-header").boundingBox())!;
        expect(header.x + header.width - box.x - box.width).toBeCloseTo(12, 0);
        await expect(
          page.getByRole("button", { name: "Open in browser", exact: true }),
        ).toHaveCount(0);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    }
    if (size.width === 320) {
      await page.screenshot({
        path: test.info().outputPath("artifact-narrow.png"),
        animations: "disabled",
      });
    }
  }
  await page.setViewportSize({ width: 420, height: 900 });
  await expect(
    page
      .getByTitle("Feishu launch review artifact preview")
      .contentFrame()
      .getByText("Project preview", { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath("artifact-docked.png"),
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Project", exact: true }).click();
  await page.screenshot({
    path: test.info().outputPath("short-project-docked.png"),
    animations: "disabled",
  });
  empty = true;
  await refreshProject(page);
  await expect(page.getByText("Start with a conversation in the group.")).toBeVisible();
  await expect(
    page.locator(".embedded-project-header").getByRole("button", { name: /Run/u }),
  ).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".embedded-project-header .scratchpad-submit-button")).toBeDisabled();
  await expect(page.locator(".scratchpad-footer")).toHaveCount(0);
});

test("keeps Timeline time readable and shares compact Details controls with Tasks", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await installFeishuFixture(page, { online: () => true });
  await installSupportingFixture(page, {
    timeline: () => ({
      ...supportingTimeline,
      items: Array.from({ length: 16 }, (_, index) => ({
        ...supportingTimeline.items[0]!,
        id: `audit-${index}`,
        title: `Release ${index}: verify the complete accepted scope and the latest project documentation`,
      })),
    }),
  });
  await page.goto(`/feishu?project=${relayProjectRef}&view=timeline`);
  for (const width of [320, 420, 760]) {
    await page.setViewportSize({ width, height: 800 });
    const item = page.locator(".timeline-event-toggle").first();
    await expect(item).toBeVisible();
    const time = (await item.locator("time").boundingBox())!;
    const title = (await item.locator("h4").boundingBox())!;
    expect(time.y).toBeGreaterThanOrEqual(title.y + title.height);
    expect(time.x).toBe(title.x);
    expect(time.x + time.width).toBeLessThan(width);
    // Safari does not focus buttons on pointer clicks. Enter through the
    // keyboard so the return-focus assertion checks the same contract everywhere.
    await item.focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: "Details" });
    await expect(sheet).toBeVisible();
    const close = sheet.getByRole("button", { name: "Close details" });
    const closeBox = (await close.boundingBox())!;
    const moreBox = (await page.locator(".overflow-menu > summary").boundingBox())!;
    expect(closeBox.width).toBe(36);
    expect(closeBox.height).toBeCloseTo(36, 1);
    expect(moreBox.width).toBe(30);
    expect(moreBox.height).toBe(32);
    const header = (await sheet.locator(".bottom-sheet-header").boundingBox())!;
    expect(header.x + header.width - closeBox.x - closeBox.width).toBeLessThan(20);
    await expect(sheet.getByText("Use the accepted release scope.")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(item).toBeFocused();
    await page.keyboard.press("Enter");
    await close.click();
    await expect(item).toBeFocused();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  }
  await page.setViewportSize({ width: 420, height: 900 });
  await page.screenshot({ path: test.info().outputPath("timeline-many-narrow.png") });
  await page.locator(".timeline-event-toggle").first().click();
  await page.screenshot({
    path: test.info().outputPath("timeline-details-narrow.png"),
    animations: "disabled",
  });
  await page.locator(".bottom-sheet-overlay").click({ position: { x: 8, y: 8 } });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await page.locator(".task-row").first().click();
  const details = page.getByRole("dialog", { name: "Details" });
  await expect(details.locator(".task-detail-card")).toBeVisible();
  expect((await details.getByRole("button", { name: "Close details" }).boundingBox())?.width).toBe(
    36,
  );
  await page.screenshot({
    path: test.info().outputPath("task-details-narrow.png"),
    animations: "disabled",
  });
});

test("keeps a live Artifact preview in the Feishu sidebar and refreshes it from Host SSE", async ({
  page,
}) => {
  let releaseEventStream: ((frames: string) => void) | undefined;
  const eventStreamFrames = new Promise<string>((resolve) => {
    releaseEventStream = resolve;
  });
  let previewGeneration = "generation-feishu-fixture";
  let previewSessionCount = 0;
  let leaseCount = 0;
  let browserHandoffCreateCount = 0;
  await page.setViewportSize({ width: 420, height: 900 });
  await page.route("**/artifact-preview-fixture", async (route) => {
    await route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<main>Artifact preview ${previewGeneration}</main>`,
    });
  });
  await installFeishuFixture(page, {
    online: () => true,
    eventStreamFrames: () => eventStreamFrames,
    artifactProjection: () => ({
      artifact: {
        ...artifactProjection.artifact,
        preview_generation: previewGeneration,
        preview: {
          ...artifactProjection.artifact.preview,
          url: `/artifacts/preview/index.html?g=${previewGeneration}`,
        },
      },
    }),
    onArtifactLease: () => {
      leaseCount += 1;
    },
    onArtifactPreviewSession: () => {
      previewSessionCount += 1;
    },
    onBrowserHandoffCreate: () => {
      browserHandoffCreateCount += 1;
    },
  });

  await page.goto(`/feishu?project=${relayProjectRef}&view=artifacts`);
  await expect(page.getByRole("button", { name: "Artifacts", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByTitle("Feishu launch review artifact preview")).toBeVisible();
  await expect(
    page
      .getByTitle("Feishu launch review artifact preview")
      .contentFrame()
      .getByText("Artifact preview generation-feishu-fixture", { exact: true }),
  ).toBeVisible();
  await expect.poll(() => leaseCount).toBeGreaterThan(0);
  await expect.poll(() => previewSessionCount).toBe(1);
  expect(browserHandoffCreateCount).toBe(0);
  await page.setViewportSize({ width: 760, height: 900 });
  const iframe = page.getByTitle("Feishu launch review artifact preview");
  expect((await iframe.boundingBox())!.width).toBeLessThanOrEqual(390);
  expect(
    await iframe
      .contentFrame()
      .locator("body")
      .evaluate(() => window.innerWidth),
  ).toBeLessThanOrEqual(390);
  expect(previewSessionCount).toBe(1);
  await expect(page.getByRole("button", { name: "Restart", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);

  previewGeneration = "generation-feishu-next";
  releaseEventStream?.(
    [
      "id: event_cursor_artifact_next",
      "event: query.invalidate",
      `data: ${JSON.stringify({
        event_id: "event_cursor_artifact_next",
        event_type: "query.invalidate",
        occurred_at: "2026-08-26T12:03:00.000Z",
        payload: {},
        invalidates: [{ kind: "artifacts" }],
      })}`,
      "",
      "",
    ].join("\n"),
  );

  await expect.poll(() => previewSessionCount).toBe(2);
  await expect(
    page
      .getByTitle("Feishu launch review artifact preview")
      .contentFrame()
      .getByText("Artifact preview generation-feishu-next", { exact: true }),
  ).toBeVisible();
  expect(browserHandoffCreateCount).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});
test("group connection form stays visible and authorizes only an explicit submit", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await installFeishuFixture(page, { online: () => true });
  await page.addInitScript(() =>
    Object.assign(window, {
      tt: {
        requestAccess: (input: { state: string; success: (result: unknown) => void }) =>
          input.success({ code: "auth-code-fixture", state: input.state }),
      },
    }),
  );
  const entry = `fe_entry_${"a".repeat(32)}`;
  const calls: string[] = [];
  await page.route("**/api/v1/platform-sessions/feishu/connections/*", async (route) => {
    const action = new URL(route.request().url()).pathname.split("/").at(-1)!;
    calls.push(action);
    const body = route.request().postDataJSON() as Record<string, unknown>;
    expect(body.entry_ref).toBe(entry);
    expect(route.request().url()).not.toContain("ABCDEFGHIJKLMNOPQRST");
    expect(route.request().headers()["x-tutti-feishu-diagnostic-id"]).toMatch(/^fdiag_/u);
    if (action === "bootstrap")
      await route.fulfill({
        json: {
          app_id: "cli_fixture",
          state: "s".repeat(43),
          expires_at: "2099-01-01T00:00:00.000Z",
        },
      });
    else if (action === "connect") {
      expect(body.input).toBe("/tenso connect ABCDEFGHIJKLMNOPQRST");
      expect(body.authorization_code).toBe("auth-code-fixture");
      await route.fulfill({ json: { kind: "bound", relay_project_ref: relayProjectRef } });
    } else await route.fulfill({ json: { kind: "unbound" } });
  });
  await page.goto(`/feishu?entry=${entry}`);
  const input = page.getByLabel("Connection code or command");
  await expect(input).toBeVisible();
  const box = await input.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(42);
  expect(box!.width).toBeGreaterThan(200);
  await input.fill("/tenso connect ABCDEFGHIJKLMNOPQRST");
  // StrictMode may start then abort a mount read; neither mount nor input starts OAuth/binding.
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.every((action) => action === "resolve")).toBe(true);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page).toHaveURL(/\/feishu\?project=/u);
  expect(calls.filter((action) => action === "connect")).toHaveLength(1);
  await expect(page.getByRole("navigation", { name: "Project sections" })).toBeVisible();
});

test("Feishu entry, project reads and events use the configured Feishu origin", async ({
  page,
  baseURL,
}) => {
  const requests: URL[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/v1/platform-sessions/feishu/")) {
      requests.push(new URL(request.url()));
    }
  });
  await installFeishuFixture(page, {
    online: () => true,
    eventStreamFrames: () => Promise.resolve(": ready\n\n"),
  });
  await page.route("**/api/v1/platform-sessions/feishu/connections/resolve", (route) =>
    route.fulfill({ json: { kind: "bound", relay_project_ref: relayProjectRef } }),
  );
  await page.goto(`/feishu?entry=fe_entry_${"a".repeat(32)}`);
  await expect(page.getByRole("navigation", { name: "Project sections" })).toBeVisible();
  await expect.poll(() => requests.some((url) => url.pathname.endsWith("/events"))).toBe(true);
  const expectedOrigin =
    process.env.VITE_TUTTI_FEISHU_WEB_URL === baseURL
      ? baseURL
      : new URL(process.env.VITE_TUTTI_RELAY_URL ?? "http://127.0.0.1:4370").origin;
  expect(new Set(requests.map((url) => url.origin))).toEqual(new Set([expectedOrigin]));
  expect(requests.some((url) => url.pathname.endsWith("/connections/resolve"))).toBe(true);
  expect(requests.some((url) => url.pathname.endsWith("/host/api/v1/bootstrap"))).toBe(true);
  const count = requests.length;
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Project sections" })).toBeVisible();
  expect(requests.length).toBeGreaterThan(count);
  expect(new Set(requests.map((url) => url.origin))).toEqual(new Set([expectedOrigin]));
});

test("bound group entry goes to its offline project, never a new connection form", async ({
  page,
}) => {
  await installFeishuFixture(page, { online: () => false });
  await page.route("**/api/v1/platform-sessions/feishu/connections/resolve", (route) =>
    route.fulfill({ json: { kind: "bound", relay_project_ref: relayProjectRef } }),
  );
  await page.goto(`/feishu?entry=fe_entry_${"b".repeat(32)}`);
  await expect(page).toHaveURL(/\/feishu\?project=/u);
  await expect(
    page.getByText("The project’s local Tenso runtime is offline or temporarily unavailable.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByLabel("Connection code or command")).toHaveCount(0);
});

test("failed connection resolves show distinct diagnostics and do not offer binding", async ({
  page,
}) => {
  const ids: string[] = [];
  await page.route("**/api/v1/platform-sessions/feishu/connections/resolve", async (route) => {
    ids.push(route.request().headers()["x-tutti-feishu-diagnostic-id"]!);
    await route.fulfill({
      status: 503,
      json: {
        error: {
          code: "internal_error",
          message: "Connection unavailable",
          retryable: true,
          details: { reason_code: "connection_control_unavailable" },
        },
      },
    });
  });
  await page.goto(`/feishu?entry=fe_entry_${"c".repeat(32)}`);
  const diagnostic = page.getByText(/^fdiag_[a-f0-9]{32}$/u, { exact: true });
  await showDiagnostics(page);
  await expect(diagnostic).toBeVisible();
  const first = await diagnostic.textContent();
  expect(ids).toContain(first);
  const initialCount = ids.length;
  await refreshProject(page);
  await expect.poll(() => ids.length).toBe(initialCount + 1);
  await showDiagnostics(page);
  await expect(diagnostic).toBeVisible();
  await expect(diagnostic).not.toHaveText(first!);
  expect(ids).toContain(await diagnostic.textContent());
  await expect(page.getByLabel("Connection code or command")).toHaveCount(0);
});

test("Feishu browser-jump group entry resolves without claiming an expired connection", async ({
  page,
}) => {
  const entry = `fe_entry_${"d".repeat(32)}`;
  const resolves: string[] = [];
  await page.route("**/api/v1/platform-sessions/feishu/**", async (route) => {
    if (route.request().url().endsWith("/connections/resolve")) {
      const body = route.request().postDataJSON() as { entry_ref: string };
      resolves.push(body.entry_ref);
      await route.fulfill({ json: { kind: "bound", relay_project_ref: relayProjectRef } });
      return;
    }
    const bootstrap = new URL(route.request().url()).pathname.endsWith("/bootstrap");
    await route.fulfill({
      status: bootstrap ? 200 : 401,
      json: bootstrap
        ? {
            platform: "feishu",
            app_id: "cli_fixture",
            state: "s".repeat(43),
            expires_at: "2099-01-01T00:00:00.000Z",
          }
        : { error: { code: "unauthorized", message: "No session", retryable: false } },
    });
  });
  await page.route("**/h5-js-sdk-*.js", (route) => route.fulfill({ body: "" }));
  await page.goto(`/feishu?entry=${entry}&lk_jump_to_browser=true`);
  await expect(page).toHaveURL(/\/feishu\?project=/u);
  expect(resolves.length).toBeGreaterThan(0);
  expect(resolves.every((ref) => ref === entry)).toBe(true);
  await expect(
    page.getByText("Open this project through the Feishu app entry, not a regular browser link.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByLabel("Connection code or command")).toHaveCount(0);
  await expect(page.getByText(/This group entry is unavailable/u)).toHaveCount(0);
});

test("Bilingual Feishu failure switches in place without resolving or connecting again", async ({
  page,
}) => {
  let requests = 0;
  await page.setViewportSize({ width: 385, height: 680 });
  await page.route("**/api/v1/platform-sessions/feishu/connections/resolve", (route) => {
    requests++;
    return route.fulfill({
      status: 503,
      json: {
        error: {
          code: "internal_error",
          message: "private upstream",
          details: { reason_code: "connection_control_unavailable" },
        },
      },
    });
  });
  await page.goto(`/feishu?entry=fe_entry_${"c".repeat(32)}`);
  await expect(page.getByText("Connection entry unavailable.", { exact: true })).toBeVisible();
  const before = requests;
  await openProjectOptions(page);
  await page.getByRole("combobox", { name: "Language", exact: true }).selectOption("zh-Hans");
  await page.keyboard.press("Escape");
  await expect(page.getByText("连接入口暂不可用。", { exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("private upstream");
  const diagnostic = page.getByText(/^fdiag_[a-f0-9]{32}$/u, { exact: true });
  await expect(diagnostic).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({
    path: test.info().outputPath("feishu-entry-error-zh.png"),
    animations: "disabled",
  });
  expect(requests).toBe(before);
});

test("Feishu completed files preserve result and selection through authenticated browser handoff", async ({
  page,
  browserName,
}) => {
  const resultId = "run_result_01K6NW6J2J9VEJ2FDE9YFSJZ9E";
  const path = "outputs/报告.md";
  const bytes = "# Saved report\n\nImmutable finished output.";
  let consumed = 0,
    previews = 0;
  await page.addInitScript(() => {
    window.open = () => null;
  });
  await installFeishuFixture(page, {
    online: () => true,
    completedResults: true,
    artifactProjection: () => ({ artifact: { status: "not_declared" } }),
    onBrowserHandoffConsume: () => {
      consumed += 1;
    },
    onArtifactPreviewSession: () => {
      previews += 1;
    },
  });
  await page.route("**/host/api/v1/artifacts/results**", async (route) => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get("result_id")).toBe(resultId);
    if (url.pathname.endsWith("/file")) {
      expect(url.searchParams.get("path")).toBe(path);
      await route.fulfill({
        body: bytes,
        headers: {
          "content-type": "text/markdown",
          "content-disposition": "attachment; filename=report.md",
        },
      });
    } else
      await route.fulfill({
        json: {
          result: {
            id: resultId,
            task_id: taskId,
            title: "Completed report",
            summary: "Ready to download.",
            created_at: now,
            snapshot_available: true,
            files_truncated: false,
            files: [
              {
                path,
                name: "报告.md",
                size_bytes: Buffer.byteLength(bytes),
                media_type: "text/markdown",
                preview: "markdown",
                downloadable: true,
              },
            ],
          },
        },
      });
  });

  await page.setViewportSize({ width: 420, height: 820 });
  await page.goto(`/feishu?project=${relayProjectRef}&view=artifacts&result=${resultId}`);
  await expect(page.getByRole("heading", { name: "Completed report" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Saved report" })).toBeVisible();
  await page.screenshot({
    path: "../../.tutti-dev/result-delivery-review/feishu-completed-files.png",
  });
  await page.getByRole("button", { name: "Download 报告.md" }).click();
  const link = page.getByRole("link", { name: "Open in browser", exact: true });
  await expect(link).toBeVisible();
  const handoffUrl = (await link.getAttribute("href"))!;
  const target = new URL(handoffUrl);
  const sidebarUrl = new URL(page.url());
  expect(target.origin).toBe(browserOrigin);
  expect(target.origin).not.toBe(sidebarUrl.origin);
  expect(target.searchParams.get("result")).toBe(resultId);
  expect(target.searchParams.get("file")).toBe(path);
  expect(target.searchParams.get("mode")).toBe("result");
  // Production serves the same Web build on both sites. Mirror that locally
  // without relying on a running Relay or contacting the public service.
  await page.route(`${target.origin}/**`, async (route) => {
    const requestUrl = new URL(route.request().url());
    if (requestUrl.pathname.startsWith("/api/")) return route.fallback();
    const response = await route.fetch({
      url: new URL(`${requestUrl.pathname}${requestUrl.search}`, sidebarUrl.origin).toString(),
    });
    await route.fulfill({ response });
  });
  await page.goto(handoffUrl);
  expect(new URL(page.url()).origin).toBe(browserOrigin);
  await expect(page.getByRole("heading", { name: "Saved report" })).toBeVisible();
  expect(page.url()).not.toContain(browserHandoffToken);
  expect(consumed).toBe(1);
  expect(previews).toBe(0);
  const downloadLink = page.getByRole("link", { name: "Download 报告.md" });
  await expect(downloadLink).toHaveAttribute("download", "报告.md");
  expect(new URL((await downloadLink.getAttribute("href"))!).origin).toBe(browserOrigin);
  if (browserName === "chromium") {
    // Same-origin download-attribute requests bypass Playwright HTTP routing.
    // Exercise the same endpoint via its Content-Disposition response.
    await downloadLink.evaluate((element) => element.removeAttribute("download"));
    const downloadPromise = page.waitForEvent("download");
    await downloadLink.click();
    const download = await downloadPromise;
    expect(readFileSync(await download.path(), "utf8")).toBe(bytes);
  } else {
    // WebKit does not emit a download for this mocked attachment response.
    // Check its authenticated URL and bytes; native saving needs a live server.
    const downloaded = await downloadLink.evaluate(async (element) => {
      const response = await fetch((element as HTMLAnchorElement).href, {
        credentials: "include",
      });
      return { status: response.status, body: await response.text() };
    });
    expect(downloaded).toEqual({ status: 200, body: bytes });
  }
  await page.reload();
  await expect(page.getByRole("heading", { name: "Saved report" })).toBeVisible();
  expect(consumed).toBe(1);
  await page.route("**/platform-sessions/feishu/projects/*", (route) =>
    route.fulfill({
      status: 401,
      json: { error: { code: "platform_session_invalid", message: "Expired" } },
    }),
  );
  await page.reload();
  await expect(
    page.getByText("Open this result from the Feishu project again to restore access."),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Download 报告.md" })).toHaveCount(0);
});
