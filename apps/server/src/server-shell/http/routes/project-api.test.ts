import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  symlinkSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { InjectOptions } from "light-my-request";
import { describe, expect, it } from "vitest";

import {
  createActivityRef,
  createEventRef,
  createIdempotencyKey,
  createProjectId,
  createRecoverySummaryId,
  createRelayAccountRef,
  createRelayClientSessionId,
  createRelayPlatformSessionRef,
  createRelayProjectRef,
  createRelayUploadRef,
  createRunResultId,
  createTaskId,
  createTaskModuleId,
  createWorkflowInvocationRef,
  type ClarificationRoundRef,
  type ProjectId,
} from "@tutti/shared/ids";
import type {
  ProviderUsageProjection,
  GetCompletedResultResponse,
  RelayUploadPurpose,
  StagedUploadReference,
} from "@tutti/shared/schemas/api";
import { REDACTION_FIXTURES } from "@tutti/shared/utils";
import type {
  ContextSyncWorkflowInput,
  ContextSyncWorkflowOutput,
  ReferenceFileSummaryWorkflowInput,
  ReferenceFileSummaryWorkflowOutput,
  ScratchpadRefreshWorkflowOutput,
  TaskCompileWorkflowOutput,
  ProcedureWorkflowRunner,
  ProcedureWorkflowRunnerResolution,
} from "../../../control-plane/workflows/index.js";

import { ApprovalRequestManager } from "../../../approvals/index.js";
import { ArtifactPreviewManager } from "../../../artifacts/index.js";
import type { ReadOnlyChatAssistantHandle } from "../../../chat-assistant/index.js";
import { insertChatRequest } from "../../../chat-assistant/requests.js";
import {
  Phase5ControlPlane,
  type RunPipelineInput,
  type RunPipelineResolution,
} from "../../../control-plane/index.js";
import {
  applyTaskCompileProposal,
  createClarificationRoundMessage,
  createMainChatAgentMessage,
  createMainChatMessage,
  markTaskRunStarted,
  materializeClarificationSuccessor,
  materializeTaskBoundRunSuccessor,
  openTaskCompileClarificationRound,
  readActiveClarificationProjection,
  readClarificationRoundMessagesWindow,
  readMainChatMessageWindow,
  readScratchpadProjection,
  readTaskDetailProjection,
  readTaskRunResultsPage,
  readWorklistProjection,
  recordRunNeedsHumanResult,
  recordRunResult,
  submitClarificationRound,
  upsertScratchpadProjection,
} from "../../../collaboration-state/index.js";
import { openHostProjectStore, type HostProjectStore } from "../../../store/index.js";
import { recordProviderUsageEvent } from "../../../provider-usage/index.js";
import { getProjectUserSkillsRoot } from "../../../skills/index.js";
import {
  readProjectTimelineEventItems,
  recordProjectTimelineEvent,
} from "../../../project-timeline/index.js";
import { createHostServer } from "../create-server.js";
import { WorkspaceEventBus } from "../workspace-events.js";
import {
  createTrustedRelaySessionMetadataStore,
  TRUSTED_RELAY_METADATA_REQUEST_HEADER,
} from "../../session/relay-session-context.js";
import {
  MAX_REFERENCE_UPLOAD_BYTES,
  REFERENCE_IMAGE_ASSET_CACHE_VERSION,
  readReferenceSummaryIndex,
  readReferenceSummaryTargets,
} from "../../../workspace-ops/index.js";
import { HOST_MAINLINE_BRANCH, type HostProjectApiRouteOptions } from "./project-api.js";

const migrationsDirectory = fileURLToPath(new URL("../../../../migrations", import.meta.url));
const GIT_ROUTE_TEST_TIMEOUT_MS = 60_000;
const ARTIFACT_ROUTE_TEST_TIMEOUT_MS = 120_000;
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAE0lEQVQImWP4z8DwnwGM/zMwAAAf7gP9qS/A4gAAAABJRU5ErkJggg==",
  "base64",
);
const REGULAR_ZIP_FILE_MODE = 0o100644;

type ZipEntryFixture = {
  path: string;
  body: string | Buffer;
  mode?: number;
};

type StagedUploadFixture = StagedUploadReference & {
  purpose: RelayUploadPurpose;
  content: Buffer;
  terminalStatuses: Array<"completed" | "aborted">;
};

function providerUsageProjectionFixture(
  overrides: Partial<ProviderUsageProjection> = {},
): ProviderUsageProjection {
  const emptyBreakdown = {
    input_tokens: 0,
    cached_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 0,
    event_count: 0,
  };

  return {
    total_tokens: 0,
    totals: { ...emptyBreakdown },
    by_source: [],
    by_model: [],
    recent_windows: {
      today: { ...emptyBreakdown },
      last_7_days: { ...emptyBreakdown },
      last_30_days: { ...emptyBreakdown },
    },
    ...overrides,
  };
}

function relaySessionContext(
  relayProjectRef = createRelayProjectRef(),
  label: "owner" | "member" = "owner",
) {
  return {
    account_ref: createRelayAccountRef(),
    display_name: "Ada",
    avatar: { kind: "initials", initials: "AD", color: "green" },
    membership: {
      label,
      relay_project_ref: relayProjectRef,
      joined_at: "2026-05-12T11:30:00.000Z",
    },
    client_session_id: createRelayClientSessionId(),
    client_session_created_at: "2026-05-12T12:00:00.000Z",
  };
}

function feishuPlatformSessionContext(relayProjectRef = createRelayProjectRef()) {
  return {
    platform_session_ref: createRelayPlatformSessionRef(),
    account_ref: createRelayAccountRef(),
    display_name: "Ada",
    avatar: { kind: "initials" as const, initials: "AD", color: "green" as const },
    membership: {
      label: "member" as const,
      relay_project_ref: relayProjectRef,
      joined_at: "2026-05-13T00:00:00.000Z",
    },
    binding_ref: "binding_fixture",
    installation_ref: "installation_fixture",
    external_subject_ref: "open_id:member_fixture",
    platform_session_created_at: "2026-05-13T00:00:01.000Z",
    platform_session_expires_at: "2026-05-13T12:00:01.000Z",
  };
}

function sha256(content: Buffer): StagedUploadReference["sha256"] {
  return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}

function stagedUploadFixture(options: {
  purpose: RelayUploadPurpose;
  fileName: string;
  content: Buffer;
  mediaType?: string;
}): StagedUploadFixture {
  return {
    upload_id: createRelayUploadRef(),
    purpose: options.purpose,
    file_name: options.fileName,
    size_bytes: options.content.byteLength,
    sha256: sha256(options.content),
    content: options.content,
    terminalStatuses: [],
    ...(options.mediaType === undefined ? {} : { media_type: options.mediaType }),
  };
}

function createProjectApiTestServer(
  options: {
    projectId?: ProjectId;
    relayProjectRef?: ReturnType<typeof createRelayProjectRef>;
    store?: HostProjectStore;
    events?: WorkspaceEventBus;
    workflowRunner?: ProcedureWorkflowRunner;
    workflowRunnerResolution?: ProcedureWorkflowRunnerResolution;
    runPipelineResolution?: RunPipelineResolution;
    mainlineClean?: boolean;
    approvalManager?: ApprovalRequestManager;
    chatAssistant?: ReadOnlyChatAssistantHandle;
    artifactPreview?: HostProjectApiRouteOptions["artifactPreview"];
    artifactPreviewManager?: ArtifactPreviewManager;
    tuttiHome?: string;
    workspaceRoot?: string;
    resolveResultDownload?: HostProjectApiRouteOptions["resolveResultDownload"];
    stagedUploads?: readonly StagedUploadFixture[];
    relayState?: HostProjectApiRouteOptions["relay"]["getState"];
    refreshJoinUrl?: HostProjectApiRouteOptions["relay"]["refreshJoinUrl"];
    now?: () => Date;
    providerModel?: HostProjectApiRouteOptions["providerModel"];
    getProviderConfig?: HostProjectApiRouteOptions["getProviderConfig"];
    surfaceProfile?: HostProjectApiRouteOptions["surfaceProfile"];
    requestStatusCapability?: boolean;
  } = {},
) {
  const relayProjectRef = options.relayProjectRef ?? createRelayProjectRef();
  const projectId = options.projectId ?? createProjectId();
  const trustedMetadataStore = createTrustedRelaySessionMetadataStore();
  const now = options.now ?? (() => new Date("2026-05-13T00:00:00.000Z"));
  const events = options.events ?? new WorkspaceEventBus({ now });
  const stagedUploads = new Map(
    (options.stagedUploads ?? []).map((upload) => [upload.upload_id, upload]),
  );
  const workflowRunnerResolution =
    options.workflowRunnerResolution ??
    (options.workflowRunner === undefined
      ? undefined
      : ({
          kind: "ready",
          runner: options.workflowRunner,
        } satisfies ProcedureWorkflowRunnerResolution));
  const controlPlane =
    options.store === undefined ||
    (workflowRunnerResolution === undefined && options.runPipelineResolution === undefined)
      ? undefined
      : new Phase5ControlPlane({
          store: options.store,
          events,
          now,
          readMainlineStatus: () => ({
            mainline_clean: options.mainlineClean ?? true,
          }),
          ...(options.approvalManager === undefined
            ? {}
            : {
                readActiveApproval: () =>
                  options.approvalManager?.getActiveApproval() ?? { state: "none" },
              }),
          ...(options.workspaceRoot === undefined
            ? {}
            : {
                projectContext: {
                  workspaceRoot: options.workspaceRoot,
                  projectName: "Example",
                },
              }),
          resolveWorkflowRunner: () =>
            workflowRunnerResolution ?? {
              kind: "not_configured",
            },
          ...(options.runPipelineResolution === undefined
            ? {}
            : { resolveRunPipeline: () => options.runPipelineResolution as RunPipelineResolution }),
        });
  const app = createHostServer({
    logger: false,
    now,
    projectApi: {
      ...(options.surfaceProfile === undefined ? {} : { surfaceProfile: options.surfaceProfile }),
      project: {
        project_id: projectId,
        display_name: "Example",
        identity_source: "git_config",
      },
      server: {
        version: "0.0.0",
        started_at: "2026-05-12T00:00:00.000Z",
        mode: "development",
      },
      relay: {
        getState:
          options.relayState ??
          (() => ({
            status: "connected",
            relay_url: "http://127.0.0.1:4370",
            relay_project_ref: relayProjectRef,
            join_url: "http://127.0.0.1:4370/join/visible-token",
            join_url_visibility: "visible_once",
            join_token_expires_at: "2026-05-14T00:00:00.000Z",
            join_token_reusable: true,
          })),
        ...(options.refreshJoinUrl === undefined ? {} : { refreshJoinUrl: options.refreshJoinUrl }),
      },
      trustedMetadataStore,
      ...(options.artifactPreview === undefined
        ? {}
        : { artifactPreview: options.artifactPreview }),
      ...(options.artifactPreviewManager === undefined
        ? {}
        : { artifactPreviewManager: options.artifactPreviewManager }),
      ...(options.resolveResultDownload
        ? { resolveResultDownload: options.resolveResultDownload }
        : {}),
      ...(options.store === undefined ? {} : { store: options.store }),
      events,
      ...(controlPlane === undefined ? {} : { controlPlane }),
      ...(options.approvalManager === undefined
        ? {}
        : { approvalManager: options.approvalManager }),
      ...(options.chatAssistant === undefined ? {} : { chatAssistant: options.chatAssistant }),
      ...(options.tuttiHome === undefined ? {} : { tuttiHome: options.tuttiHome }),
      ...(stagedUploads.size === 0
        ? {}
        : {
            resolveStagedUpload: (uploadId) => {
              const upload = stagedUploads.get(uploadId);
              if (upload === undefined) {
                return Promise.reject(new Error("Unknown staged upload"));
              }

              return Promise.resolve({
                upload: {
                  upload_id: upload.upload_id,
                  relay_project_ref: relayProjectRef,
                  purpose: upload.purpose,
                  file_name: upload.file_name,
                  size_bytes: upload.size_bytes,
                  sha256: upload.sha256,
                  expires_at: "2026-05-13T00:10:00.000Z",
                  ...(upload.media_type === undefined ? {} : { media_type: upload.media_type }),
                },
                get: {
                  method: "GET" as const,
                  url: `data:application/octet-stream;base64,${upload.content.toString("base64")}`,
                },
                delete: { method: "DELETE" as const, url: "data:," },
                complete: (status) => {
                  upload.terminalStatuses.push(status);
                  return Promise.resolve();
                },
              });
            },
          }),
      capabilities: {
        clarification: controlPlane !== undefined,
        repo_viewer: options.workspaceRoot !== undefined,
        ...(options.requestStatusCapability === undefined
          ? {}
          : { request_status_v1: options.requestStatusCapability }),
      },
      getProviderConfig:
        options.getProviderConfig ??
        (() => ({
          status: "configured",
          provider: "openai",
          auth_kind: "api_key",
          redacted_key: "sk-proj...CRET",
          default_model: "gpt-5.5",
          validated_at: "2026-05-12T00:00:00.000Z",
        })),
      ...(options.providerModel === undefined ? {} : { providerModel: options.providerModel }),
      getProviderUsage: () => providerUsageProjectionFixture(),
      getRepo: () => ({
        mainline_branch: HOST_MAINLINE_BRANCH,
        mainline_head: {
          oid: "1234567890abcdef",
          short_oid: "1234567890ab",
        },
        mainline_timeline: {
          entries: [
            {
              oid: "1234567890abcdef",
              committed_at: "2026-05-12T00:00:00.000Z",
            },
          ],
        },
        mainline_clean: true,
      }),
      ...(options.workspaceRoot === undefined
        ? {}
        : {
            workspaceOps: {
              workspaceRoot: options.workspaceRoot,
              viewerAssetCacheRoot: join(
                options.workspaceRoot,
                ".tutti-test-cache",
                "viewer-assets",
              ),
            },
          }),
      getCurrentEventCursor: () => "cursor-1",
      now,
    },
  });

  return { app, relayProjectRef, trustedMetadataStore, controlPlane, projectId };
}

async function withTempStore<T>(fn: (store: HostProjectStore) => Promise<T>): Promise<T> {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-project-api-"));
  const store = openHostProjectStore({
    localStoreRoot: join(tempDir, "store"),
    projectId: createProjectId(),
    migrationsDirectory,
    now: () => new Date("2026-05-13T00:00:00.000Z"),
  });

  try {
    return await fn(store);
  } finally {
    store.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function git(workspaceRoot: string, args: readonly string[]): string {
  const result = spawnSync("git", args, {
    cwd: workspaceRoot,
    encoding: "utf8",
    shell: false,
  });

  if (result.status !== 0) {
    throw new Error(result.stderr);
  }

  return result.stdout.trim();
}

async function withViewerWorkspace<T>(fn: (workspaceRoot: string) => T | Promise<T>): Promise<T> {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "tutti-project-api-viewer-"));
  try {
    git(workspaceRoot, ["init", "-b", HOST_MAINLINE_BRANCH]);
    git(workspaceRoot, ["config", "user.email", "tutti@example.test"]);
    git(workspaceRoot, ["config", "user.name", "Tutti Test"]);
    return await fn(workspaceRoot);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}

function commitAll(workspaceRoot: string, message: string): void {
  git(workspaceRoot, ["add", "."]);
  git(workspaceRoot, ["commit", "-m", message]);
}

function skillMd(name: string, description = "Read main chat context."): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let index = 0; index < 8; index += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zip(entries: ZipEntryFixture[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.path, "utf8");
    const body = Buffer.isBuffer(entry.body) ? entry.body : Buffer.from(entry.body, "utf8");
    const crc = crc32(body);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(body.byteLength, 18);
    localHeader.writeUInt32LE(body.byteLength, 22);
    localHeader.writeUInt16LE(name.byteLength, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, name, body);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(body.byteLength, 20);
    centralHeader.writeUInt32LE(body.byteLength, 24);
    centralHeader.writeUInt16LE(name.byteLength, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(((entry.mode ?? REGULAR_ZIP_FILE_MODE) << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, name);
    offset += localHeader.byteLength + name.byteLength + body.byteLength;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.byteLength, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirectory, end]);
}

function fakeCommandApprovalRequest() {
  return {
    id: "approval-request-1",
    method: "item/commandExecution/requestApproval",
    params: {
      command: "npm install",
      cwd: "/tmp/workspace",
      reason: "Install dependencies requested by Codex.",
    },
  };
}

function fakeApprovalContext() {
  return {
    requestedAt: "2026-05-13T00:00:00.000Z",
    expiresAt: "2026-05-13T00:01:00.000Z",
    workspaceRoot: "/tmp/workspace",
    sensitiveValues: ["sk-test-secret"],
  };
}

async function readStreamUntil(options: {
  url: string;
  headers: Record<string, string>;
  marker: string;
}): Promise<string> {
  const controller = new AbortController();
  const response = await fetch(options.url, {
    headers: options.headers,
    signal: controller.signal,
  });
  expect(response.status).toBe(200);
  expect(response.body).not.toBeNull();

  const reader = response.body?.getReader();
  if (reader === undefined) {
    throw new Error("expected response body stream");
  }

  const decoder = new TextDecoder();
  let text = "";
  try {
    while (!text.includes(options.marker)) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }

      const value: unknown = chunk.value;
      if (!(value instanceof Uint8Array)) {
        throw new Error("expected Uint8Array stream chunk");
      }
      text += decoder.decode(value, { stream: true });
      if (text.length > 20_000) {
        throw new Error("SSE stream marker was not found");
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    controller.abort();
  }

  return text;
}

describe("host project API empty state routes", () => {
  it("serves browser-facing OpenAPI diagnostics without control schemas", async () => {
    const { app } = createProjectApiTestServer();

    const response = await app.inject({
      method: "GET",
      url: "/api/v1/openapi.json",
    });
    await app.close();

    expect(response.statusCode).toBe(200);
    const document = response.json<{
      openapi: string;
      paths: Record<string, unknown>;
    }>();
    expect(document.openapi).toBe("3.1.0");
    expect(JSON.stringify(document.paths["/api/v1/bootstrap"])).toContain("summary");
    expect(document.paths["/api/v1/read-state"]).toBeDefined();
    expect(document.paths["/api/v1/read-state/mark-read"]).toBeDefined();
    expect(JSON.stringify(document.paths["/api/v1/scheduler/run-now"])).toContain("requestBody");
    expect(JSON.stringify(document.paths["/api/v1/tasks/{task_id}/retry"])).toContain(
      "requestBody",
    );
    expect(document.paths["/api/v1/provider/config"]).toBeDefined();
    expect(document.paths["/api/v1/provider/models"]).toBeDefined();
    expect(document.paths["/api/v1/provider/default-model"]).toBeDefined();
    expect(document.paths["/api/v1/provider/usage"]).toBeDefined();
    expect(document.paths["/api/v1/project-timeline"]).toBeDefined();
    expect(document.paths["/api/v1/skills"]).toBeDefined();
    expect(document.paths["/api/v1/skills/{skill_name}"]).toBeDefined();
    expect(document.paths["/api/v1/skills/import"]).toBeDefined();
    expect(document.paths["/api/v1/skills/delete"]).toBeDefined();
    expect(document.paths["/api/v1/artifacts"]).toBeDefined();
    expect(document.paths["/api/v1/approvals/active"]).toBeDefined();
    expect(document.paths["/api/v1/approvals/{approval_id}/decide"]).toBeDefined();
    expect(document.paths["/artifacts/preview/{path}"]).toBeUndefined();
    expect(document.paths["/internal/agent-context/messages"]).toBeUndefined();
    const serialized = JSON.stringify(document);
    expect(serialized).not.toContain("/host-local/");
    expect(serialized).not.toContain("/internal/agent-context");
    expect(serialized).not.toContain("agent_context_token");
    expect(serialized).not.toContain("built_in");
    expect(serialized).not.toContain("host-control");
    expect(serialized).not.toContain("local-control");
    expect(serialized).not.toContain("ConfigureProviderPayload");
    expect(serialized).not.toContain("credential_ref");
    expect(serialized).not.toContain("host_registration_secret");
    expect(serialized).not.toContain("sk-proj-example-secret");
    expect(serialized).not.toContain("workspace_root");
    expect(serialized).not.toContain("run_workspace");
    for (const fixture of REDACTION_FIXTURES) {
      expect(serialized).not.toContain(fixture);
    }
  });

  it("serializes managed provider mode in config, workspace and bootstrap without BYOK fields", async () => {
    const provider = { status: "managed", funding_kind: "trial" } as const;
    const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
      getProviderConfig: () => provider,
    });
    try {
      for (const path of ["/api/v1/provider/config", "/api/v1/workspace", "/api/v1/bootstrap"]) {
        const requestId = trustedMetadataStore.stage({
          relay_session_context: relaySessionContext(relayProjectRef),
        });
        const response = await app.inject({
          method: "GET",
          url: path,
          headers: { [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: requestId },
        });
        expect(response.statusCode).toBe(200);
        const body = response.json<{ provider?: unknown }>();
        if (path.endsWith("/config")) expect(body).toEqual(provider);
        else if (path.endsWith("/workspace")) expect(body.provider).toEqual({ status: "managed" });
        else
          expect(body).toMatchObject({
            provider_config: provider,
            workspace: { provider: { status: "managed" } },
          });
        expect(response.body).not.toMatch(/redacted_key|api_key|auth_kind|default_model/);
      }
    } finally {
      await app.close();
    }
  });

  it("advertises request status only with its owner available and honors explicit disable", async () => {
    await withTempStore(async (store) => {
      for (const ownerAvailable of [false, true]) {
        for (const override of [undefined, false, true]) {
          const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
            store,
            ...(ownerAvailable ? { workflowRunnerResolution: { kind: "not_configured" } } : {}),
            ...(override === undefined ? {} : { requestStatusCapability: override }),
          });
          try {
            const response = await app.inject({
              url: "/api/v1/bootstrap",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: relaySessionContext(relayProjectRef),
                }),
              },
            });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({
              workspace: {
                capabilities: { request_status_v1: ownerAvailable && (override ?? true) },
              },
            });
          } finally {
            await app.close();
          }
        }
      }
    });
  });

  it("returns session, workspace, and bootstrap projections from trusted Relay metadata", async () => {
    const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer();
    const context = relaySessionContext(relayProjectRef);
    const requestId = trustedMetadataStore.stage({
      relay_session_context: context,
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/v1/bootstrap",
      headers: {
        [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: requestId,
        "x-tutti-account-ref": createRelayAccountRef(),
        "x-forwarded-user": "mallory@example.com",
      },
    });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      generated_at: "2026-05-13T00:00:00.000Z",
      event_cursor: "cursor-1",
      session: {
        account: {
          account_ref: context.account_ref,
          display_name: "Ada",
          avatar: { kind: "initials", initials: "AD", color: "green" },
        },
        membership: {
          label: "owner",
          relay_project_ref: relayProjectRef,
          joined_at: "2026-05-12T11:30:00.000Z",
        },
        client_session: {
          client_session_id: context.client_session_id,
          transport: "relay_tunnel",
          connected_at: "2026-05-12T12:00:00.000Z",
        },
      },
      workspace: {
        project: {
          display_name: "Example",
          identity_source: "git_config",
        },
        relay: {
          status: "connected",
          relay_url: "http://127.0.0.1:4370",
          join_url_visibility: "visible_once",
          join_token_reusable: true,
        },
        repo: {
          mainline_branch: "tutti/mainline",
          mainline_timeline: {
            entries: [
              {
                oid: "1234567890abcdef",
                committed_at: "2026-05-12T00:00:00.000Z",
              },
            ],
          },
          mainline_clean: true,
        },
        capabilities: {
          sse: true,
          relay_join: true,
          repo_viewer: false,
          provider_config_query: true,
          browser_secret_write: false,
        },
      },
      provider_config: {
        status: "configured",
        provider: "openai",
        auth_kind: "api_key",
        redacted_key: "sk-proj...CRET",
      },
      snapshots: {},
    });
    expect(response.body).not.toContain("mallory");
  });

  it(
    "returns project timeline events with token usage overview",
    async () => {
      await withTempStore(async (store) => {
        await withViewerWorkspace(async (workspaceRoot) => {
          writeFileSync(join(workspaceRoot, "README.md"), "# Example\n", "utf8");
          mkdirSync(join(workspaceRoot, "packages/ui/src/components/workspace"), {
            recursive: true,
          });
          writeFileSync(
            join(workspaceRoot, "packages/ui/src/components/workspace/timeline-old.tsx"),
            "export const Timeline = null;\n",
            "utf8",
          );
          writeFileSync(join(workspaceRoot, "legacy.txt"), "legacy\n", "utf8");
          commitAll(workspaceRoot, "Initial project");
          mkdirSync(join(workspaceRoot, "apps/web/src/ui/mappers"), { recursive: true });
          mkdirSync(join(workspaceRoot, "z-audit"), { recursive: true });
          writeFileSync(join(workspaceRoot, "README.md"), "# Example\n\nTimeline audit.\n", "utf8");
          writeFileSync(
            join(workspaceRoot, "apps/web/src/ui/mappers/workspace-timeline.ts"),
            "export const timelineMapper = true;\n",
            "utf8",
          );
          writeFileSync(join(workspaceRoot, "z-audit/first.md"), "# First audit note\n", "utf8");
          writeFileSync(join(workspaceRoot, "z-audit/second.md"), "# Second audit note\n", "utf8");
          writeFileSync(join(workspaceRoot, "z-audit/third.md"), "# Third audit note\n", "utf8");
          git(workspaceRoot, [
            "mv",
            "packages/ui/src/components/workspace/timeline-old.tsx",
            "packages/ui/src/components/workspace/timeline.tsx",
          ]);
          git(workspaceRoot, ["rm", "legacy.txt"]);
          commitAll(workspaceRoot, "Implement Timeline audit");
          const promotionCommitOid = git(workspaceRoot, ["rev-parse", "HEAD"]);

          const moduleId = createTaskModuleId();
          const taskId = createTaskId();
          const taskBoundTaskId = createTaskId();
          const workflowRef = createWorkflowInvocationRef();
          const taskBoundWorkflowRef = createWorkflowInvocationRef();
          const activityRef = createActivityRef();
          const taskBoundNeedsInputActivityRef = createActivityRef();
          const taskBoundContinuationActivityRef = createActivityRef();
          const skippedChecksActivityRef = createActivityRef();
          const runResultId = createRunResultId();
          const skippedChecksRunResultId = createRunResultId();
          const eventRef = createEventRef();
          const skippedChecksEventRef = createEventRef();
          const taskCompileActivityRef = createActivityRef();
          const procedureWorkflowRef = createWorkflowInvocationRef();
          const procedureActivityRef = createActivityRef();
          const clarificationActivityRef = createActivityRef();
          const recoverySummaryId = createRecoverySummaryId();

          store.db
            .prepare<[string, string, string, number, string, string]>(
              `
              INSERT INTO task_modules (
                id, name, summary, sort_order, created_at, updated_at
              )
              VALUES (?, ?, ?, ?, ?, ?)
            `,
            )
            .run(
              moduleId,
              "Timeline",
              "Timeline work.",
              1,
              "2026-05-13T00:00:00.000Z",
              "2026-05-13T00:00:00.000Z",
            );
          store.db
            .prepare<[string, string, string, string, string, number, string, string, string]>(
              `
              INSERT INTO tasks (
                id,
                module_id,
                title,
                summary,
                status,
                sort_order,
                created_from_workflow_ref,
                created_at,
                updated_at
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            `,
            )
            .run(
              taskId,
              moduleId,
              "Build Timeline page",
              "Expose timeline projection.",
              "done",
              1,
              workflowRef,
              "2026-05-13T00:01:00.000Z",
              "2026-05-13T00:02:00.000Z",
            );
          store.db
            .prepare<[string, string, string, string, string, number, string, string, string]>(
              `
              INSERT INTO tasks (
                id,
                module_id,
                title,
                summary,
                status,
                sort_order,
                created_from_workflow_ref,
                created_at,
                updated_at
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            `,
            )
            .run(
              taskBoundTaskId,
              moduleId,
              "Configure Timeline filters",
              "Decide which filters remain hidden.",
              "todo",
              2,
              taskBoundWorkflowRef,
              "2026-05-13T00:02:10.000Z",
              "2026-05-13T00:02:10.000Z",
            );
          store.db
            .prepare<[string, string, string]>(
              `
              INSERT INTO task_details (
                task_id,
                contract_json,
                result_json,
                updated_at
              )
              VALUES (?, ?, '{}', ?)
            `,
            )
            .run(
              taskId,
              JSON.stringify({
                goal: "Build a task traceability timeline.",
                scope: [
                  "Render accepted tasks",
                  "Render task result trace cards",
                  "Show task status icons",
                  "Keep evidence flat",
                  "Expand long scope lists",
                  "Expand changed files",
                ],
              }),
              "2026-05-13T00:01:00.000Z",
            );
          store.db
            .prepare<[string, string, string]>(
              `
              INSERT INTO task_details (
                task_id,
                contract_json,
                result_json,
                updated_at
              )
              VALUES (?, ?, '{}', ?)
            `,
            )
            .run(
              taskBoundTaskId,
              JSON.stringify({
                goal: "Keep Timeline focused on audit evidence.",
                scope: ["Confirm hidden filters", "Document the decision"],
              }),
              "2026-05-13T00:02:10.000Z",
            );
          const firstSourceMessage = createMainChatMessage(store.db, {
            body: "Timeline should become task-level audit, not just runtime events.",
            author: {
              kind: "human",
              ref: createRelayAccountRef(),
              display_name: "Ada",
            },
            now: () => new Date("2026-05-13T00:00:20.000Z"),
          });
          const secondSourceMessage = createMainChatMessage(store.db, {
            body: "Keep token overview, but make each task node explain source and result.",
            author: {
              kind: "human",
              ref: createRelayAccountRef(),
              display_name: "Lin",
            },
            now: () => new Date("2026-05-13T00:00:40.000Z"),
          });
          store.db
            .prepare<[string, string, string, string, string, string, string, string]>(
              `
              INSERT INTO scratchpad_receipts (
                workflow_ref,
                activity_ref,
                topic,
                background_summary,
                current_consensus_json,
                open_questions_json,
                task_changes_json,
                submitted_at
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `,
            )
            .run(
              workflowRef,
              taskCompileActivityRef,
              "Timeline traceability",
              "The team agreed Timeline should show task-level audit evidence.",
              JSON.stringify(["Default timeline nodes should be task-level."]),
              JSON.stringify([]),
              JSON.stringify(["Replace runtime event rows with trace cards."]),
              "2026-05-13T00:01:05.000Z",
            );
          const insertReceiptSource = store.db.prepare<[string, string, string, string]>(
            `
              INSERT INTO scratchpad_receipt_sources (
                workflow_ref,
                message_id,
                source_scope,
                created_at
              )
              VALUES (?, ?, ?, ?)
            `,
          );
          insertReceiptSource.run(
            workflowRef,
            firstSourceMessage.id,
            "main_chat",
            firstSourceMessage.created_at,
          );
          insertReceiptSource.run(
            workflowRef,
            secondSourceMessage.id,
            "main_chat",
            secondSourceMessage.created_at,
          );
          store.db
            .prepare<[string, string, string, string, string, string, string, string]>(
              `
              INSERT INTO run_results (
                id,
                activity_ref,
                task_id,
                source_event_ref,
                run_lineage_json,
                result_kind,
                result_json,
                created_at
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `,
            )
            .run(
              runResultId,
              activityRef,
              taskId,
              eventRef,
              JSON.stringify({ attempt: 1, kind: "initial" }),
              "finished",
              JSON.stringify({
                outcome: "completed",
                summary: "Timeline page implemented.",
                checks: "passed",
                docs: "updated",
                changed_paths: [
                  "apps/web/src/ui/mappers/workspace-timeline.ts",
                  "packages/ui/src/components/workspace/timeline.tsx",
                ],
                promotion: { status: "promoted", commit_oid: promotionCommitOid },
              }),
              "2026-05-13T00:03:00.000Z",
            );
          store.db
            .prepare<[string, string, string, string, string, string, string, string]>(
              `
              INSERT INTO run_results (
                id,
                activity_ref,
                task_id,
                source_event_ref,
                run_lineage_json,
                result_kind,
                result_json,
                created_at
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `,
            )
            .run(
              skippedChecksRunResultId,
              skippedChecksActivityRef,
              taskId,
              skippedChecksEventRef,
              JSON.stringify({ attempt: 2, kind: "continuation" }),
              "finished",
              JSON.stringify({
                outcome: "completed",
                summary: "No validation command was available.",
                checks: "skipped",
                docs: "sync_deferred",
                changed_paths: [],
                skip_reason_code: "no_validation_command",
                skip_reason_summary: "No validation command discovered.",
                promotion: { status: "not_attempted" },
              }),
              "2026-05-13T00:03:20.000Z",
            );
          recordProviderUsageEvent(store.db, {
            provider: "openai",
            source: "workspace_write_run",
            model: "gpt-5.5",
            usage: {
              input_tokens: 20,
              cached_input_tokens: 5,
              output_tokens: 8,
              reasoning_output_tokens: 3,
              total_tokens: 31,
            },
            activity_ref: activityRef,
            workflow_ref: workflowRef,
            task_id: taskId,
            run_result_id: runResultId,
            run_lineage_kind: "initial",
            now: () => new Date("2026-05-13T00:02:00.000Z"),
          });
          recordProviderUsageEvent(store.db, {
            provider: "openai",
            source: "task_compile",
            model: "gpt-5.5",
            usage: {
              input_tokens: 4,
              cached_input_tokens: 0,
              output_tokens: 2,
              reasoning_output_tokens: 1,
              total_tokens: 7,
            },
            activity_ref: taskCompileActivityRef,
            workflow_ref: workflowRef,
            now: () => new Date("2026-05-13T00:01:10.000Z"),
          });
          recordProviderUsageEvent(store.db, {
            provider: "openai",
            source: "task_compile",
            model: "gpt-5.5",
            usage: {
              input_tokens: 8,
              cached_input_tokens: 1,
              output_tokens: 3,
              reasoning_output_tokens: 1,
              total_tokens: 11,
            },
            activity_ref: procedureActivityRef,
            workflow_ref: procedureWorkflowRef,
            now: () => new Date("2026-05-13T00:02:30.000Z"),
          });
          recordProviderUsageEvent(store.db, {
            provider: "openai",
            source: "context_sync",
            model: "gpt-5.5",
            usage: {
              input_tokens: 9,
              cached_input_tokens: 1,
              output_tokens: 3,
              reasoning_output_tokens: 0,
              total_tokens: 13,
            },
            activity_ref: procedureActivityRef,
            workflow_ref: procedureWorkflowRef,
            now: () => new Date("2026-05-13T00:03:35.000Z"),
          });
          const clarification = openTaskCompileClarificationRound(store.db, {
            workflow_ref: workflowRef,
            activity_ref: clarificationActivityRef,
            request_payload: {
              title: "Timeline scope",
              summary: "Confirm which observability nodes should appear first.",
              request: "Should timeline show non-token milestone nodes?",
            },
            now: () => new Date("2026-05-13T00:01:30.000Z"),
          });
          const clarificationAnswer = createClarificationRoundMessage(store.db, {
            round_id: clarification.round.id as ClarificationRoundRef,
            body: "Show non-token nodes when they are durable records.",
            author: {
              kind: "human",
              ref: createRelayAccountRef(),
              display_name: "Ada",
            },
            now: () => new Date("2026-05-13T00:01:40.000Z"),
          });
          submitClarificationRound(store.db, {
            round_id: clarification.round.id as ClarificationRoundRef,
            accepted_command_id: createIdempotencyKey(),
            now: () => new Date("2026-05-13T00:01:50.000Z"),
          });
          materializeClarificationSuccessor(store.db, {
            round_id: clarification.round.id as ClarificationRoundRef,
            successor_ref: { kind: "proposal_applied", workflow_ref: workflowRef },
            close_thread: true,
            closed_reason: "resolved",
            now: () => new Date("2026-05-13T00:02:00.000Z"),
          });
          markTaskRunStarted(store.db, {
            task_id: taskBoundTaskId,
            activity_ref: taskBoundNeedsInputActivityRef,
            now: () => new Date("2026-05-13T00:03:30.000Z"),
          });
          const taskBoundNeedsInput = recordRunNeedsHumanResult(store.db, {
            task_id: taskBoundTaskId,
            activity_ref: taskBoundNeedsInputActivityRef,
            run_lineage: { attempt: 1, kind: "initial" },
            result: {
              result_kind: "needs_human",
              summary: "Need confirmation before exposing Timeline filters.",
              clarification_request_payload: {
                title: "Timeline filters",
                summary: "Confirm whether filter controls should remain hidden.",
                request: "Should the first traceability version expose timeline filters?",
              },
            },
            now: () => new Date("2026-05-13T00:03:45.000Z"),
          });
          const taskBoundAnswer = createClarificationRoundMessage(store.db, {
            round_id: taskBoundNeedsInput.round.id as ClarificationRoundRef,
            body: "Keep filters hidden until the trace cards settle.",
            author: {
              kind: "human",
              ref: createRelayAccountRef(),
              display_name: "Lin",
            },
            now: () => new Date("2026-05-13T00:04:00.000Z"),
          });
          submitClarificationRound(store.db, {
            round_id: taskBoundNeedsInput.round.id as ClarificationRoundRef,
            accepted_command_id: createIdempotencyKey(),
            now: () => new Date("2026-05-13T00:04:10.000Z"),
          });
          materializeTaskBoundRunSuccessor(store.db, {
            round_id: taskBoundNeedsInput.round.id as ClarificationRoundRef,
            activity_ref: taskBoundContinuationActivityRef,
            now: () => new Date("2026-05-13T00:04:20.000Z"),
          });
          const taskBoundCompleted = recordRunResult(store.db, {
            task_id: taskBoundTaskId,
            activity_ref: taskBoundContinuationActivityRef,
            run_lineage: { attempt: 1, kind: "continuation" },
            result: {
              result_kind: "finished",
              outcome: "completed",
              summary: "Timeline filters stay hidden for the first traceability release.",
              checks: "passed",
              docs: "checked_no_change",
              changed_paths: ["docs/reference/timeline/filters.md"],
              promotion: {
                status: "not_attempted",
                summary: "Decision-only update; no repo promotion was required.",
              },
            },
            now: () => new Date("2026-05-13T00:05:00.000Z"),
          });
          store.db
            .prepare<[string, string, string, string]>(
              `
              INSERT INTO recovery_summaries (
                id,
                affected_activities_json,
                summary,
                created_at
              )
              VALUES (?, ?, ?, ?)
            `,
            )
            .run(
              recoverySummaryId,
              JSON.stringify([activityRef]),
              "Recovered stale running activity after host restart.",
              "2026-05-13T00:03:30.000Z",
            );
          const contextSyncEventId = recordProjectTimelineEvent(store.db, {
            event_kind: "context_sync",
            status: "completed",
            summary: "Project docs synchronized after task completion.",
            activity_ref: procedureActivityRef,
            workflow_ref: procedureWorkflowRef,
            commit_oid: "fedcba0987654321",
            meta: ["updated paths: 2"],
            now: () => new Date("2026-05-13T00:03:40.000Z"),
          });
          const referenceSummaryEventId = recordProjectTimelineEvent(store.db, {
            event_kind: "reference_summary",
            status: "completed",
            summary: "Updated 1 reference summaries.",
            activity_ref: procedureActivityRef,
            workflow_ref: procedureWorkflowRef,
            meta: ["target count: 1", "updated paths: 1"],
            now: () => new Date("2026-05-13T00:03:50.000Z"),
          });
          const promotionReconcileEventId = recordProjectTimelineEvent(store.db, {
            event_kind: "promotion_reconcile",
            status: "completed",
            summary: "Promotion reconciled and promoted.",
            activity_ref: activityRef,
            task_id: taskId,
            commit_oid: "0123456789abcdef",
            meta: ["changed paths: 1"],
            now: () => new Date("2026-05-13T00:03:55.000Z"),
          });
          const checkpointMessage = createMainChatAgentMessage(store.db, {
            body: "Completed 1 task\n\n- Done: Build Timeline page",
            refs: {
              scratchpad_source: "exclude",
              worklist_feedback: {
                kind: "worklist_terminal",
                status: "completed",
                reason: "all_tasks_done",
                title: "Completed 1 task",
                feedback_key: "completed:timeline-page",
                counters: { completed: 1, failed: 0, remaining: 0 },
                items: [
                  {
                    task_id: taskId,
                    title: "Build Timeline page",
                    status: "done",
                    summary: "Timeline page implemented.",
                    module_name: "Timeline",
                    latest_run_result_id: runResultId,
                  },
                ],
                final_note: "Timeline traceability is ready for review.",
                generated_files: [
                  {
                    path: "docs/reference/timeline/summary.md",
                    name: "summary.md",
                    group: "timeline",
                    size_bytes: 128,
                    media_type: "text/markdown",
                  },
                ],
                primary_task_id: taskId,
              },
            },
            now: () => new Date("2026-05-13T00:03:58.000Z"),
          });

          const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
            store,
            workspaceRoot,
            now: () => new Date("2026-05-13T00:04:00.000Z"),
          });
          const requestId = trustedMetadataStore.stage({
            relay_session_context: relaySessionContext(relayProjectRef),
          });

          const response = await app.inject({
            method: "GET",
            url: "/api/v1/project-timeline",
            headers: {
              [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: requestId,
            },
          });
          await app.close();

          expect(response.statusCode).toBe(200);
          const body = response.json<{
            usage_overview: {
              total_tokens: number;
              by_source: Array<{ source: string; label: string; category: string }>;
            };
            items: Array<{
              id: string;
              kind: string;
              title: string;
              task_title?: string;
              summary?: string;
              message_id?: string;
              update_state?: string;
              token_usage?: { total_tokens: number; event_count: number };
              usage_sources?: Array<{ source: string; label: string; total_tokens: number }>;
              usage_models?: Array<{ model: string; total_tokens: number }>;
              trace_card?: {
                origin?: { title?: string; summary?: string; unavailable_reason?: string };
                decisions?: Array<{ title?: string; summary: string; source?: string }>;
                clarification?: {
                  title?: string;
                  summary?: string;
                  request?: string;
                  status?: string;
                  answer_count?: number;
                  answers?: Array<{
                    message_id: string;
                    author: string;
                    body: string;
                    created_at: string;
                  }>;
                };
                contract?: { goal: string; scope: string[] };
                result?: { summary: string };
                changes?: {
                  items: Array<{ status: string; path: string; previous_path?: string }>;
                  total_count: number;
                  truncated?: boolean;
                };
                verification?: { checks: string; skip_reason_summary?: string };
                promotion?: { status: string; commit_short_oid?: string; summary?: string };
                checkpoint?: {
                  counters: { completed: number; failed: number; remaining: number };
                  items: Array<{ task_id: string; title: string; status: string; summary: string }>;
                  generated_files?: Array<{ path: string; name: string }>;
                };
                links: Array<{
                  kind: string;
                  label: string;
                  task_id?: string;
                  message_id?: string;
                  path?: string;
                }>;
              };
            }>;
          }>();
          expect(body.usage_overview.total_tokens).toBe(62);
          expect(body.usage_overview.by_source).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                source: "workspace_write_run",
                label: "Implementation",
                category: "implementation",
              }),
              expect.objectContaining({
                source: "task_compile",
                label: "Worklist planning",
                category: "planning",
              }),
              expect.objectContaining({
                source: "context_sync",
                label: "Docs sync",
                category: "context",
              }),
            ]),
          );
          const acceptedItem = body.items.find((item) => item.id === `task_accepted:${taskId}`);
          const updateItem = body.items.find((item) => item.id === `task_update:${runResultId}`);
          const taskBoundNeedsInputItem = body.items.find(
            (item) => item.id === `task_update:${taskBoundNeedsInput.run_result.id}`,
          );
          const taskBoundCompletedItem = body.items.find(
            (item) => item.id === `task_update:${taskBoundCompleted.run_result.id}`,
          );
          const checkpointItem = body.items.find(
            (item) => item.id === `checkpoint:${checkpointMessage.id}`,
          );

          expect(acceptedItem).toBeDefined();
          expect(updateItem).toBeDefined();
          expect(taskBoundNeedsInputItem).toBeDefined();
          expect(taskBoundCompletedItem).toBeDefined();
          expect(checkpointItem).toBeDefined();
          if (
            acceptedItem === undefined ||
            updateItem === undefined ||
            taskBoundNeedsInputItem === undefined ||
            taskBoundCompletedItem === undefined ||
            checkpointItem === undefined
          ) {
            throw new Error("Expected timeline audit items to be present");
          }

          expect(acceptedItem).toMatchObject({
            kind: "task_accepted",
            title: "Task accepted: Build Timeline page",
            task_title: "Build Timeline page",
            summary: "Expose timeline projection.",
          });
          expect(acceptedItem.trace_card?.origin).toEqual({
            title: "Timeline traceability",
            summary: "The team agreed Timeline should show task-level audit evidence.",
            source_count: 2,
            snippets: [
              {
                message_id: firstSourceMessage.id,
                author: "Ada",
                body: "Timeline should become task-level audit, not just runtime events.",
                created_at: "2026-05-13T00:00:20.000Z",
              },
              {
                message_id: secondSourceMessage.id,
                author: "Lin",
                body: "Keep token overview, but make each task node explain source and result.",
                created_at: "2026-05-13T00:00:40.000Z",
              },
            ],
          });
          expect(acceptedItem.trace_card?.decisions?.map((decision) => decision.summary)).toContain(
            "Default timeline nodes should be task-level.",
          );
          expect(acceptedItem.trace_card?.decisions).toContainEqual({
            title: "Clarified decision",
            summary: "Show non-token nodes when they are durable records.",
            source: "clarification",
          });
          expect(acceptedItem.trace_card?.clarification).toEqual({
            title: "Timeline scope",
            summary: "Confirm which observability nodes should appear first.",
            request: "Should timeline show non-token milestone nodes?",
            status: "resolved",
            answer_count: 1,
            answers: [
              {
                message_id: clarificationAnswer.id,
                author: "Ada",
                body: "Show non-token nodes when they are durable records.",
                created_at: "2026-05-13T00:01:40.000Z",
              },
            ],
          });
          expect(acceptedItem.trace_card?.contract).toEqual({
            goal: "Build a task traceability timeline.",
            scope: [
              "Render accepted tasks",
              "Render task result trace cards",
              "Show task status icons",
              "Keep evidence flat",
              "Expand long scope lists",
              "Expand changed files",
            ],
          });
          expect(acceptedItem.trace_card?.links).toEqual([
            {
              kind: "worklist_task",
              label: "Open Worklist Task",
              task_id: taskId,
            },
            {
              kind: "chat_message",
              label: "Open source in Chat",
              message_id: firstSourceMessage.id,
            },
            {
              kind: "chat_message",
              label: "Open source 2 in Chat",
              message_id: secondSourceMessage.id,
            },
            {
              kind: "chat_message",
              label: "Open clarification in Chat",
              message_id: clarification.card_message.id,
            },
          ]);

          expect(updateItem).toMatchObject({
            kind: "task_update",
            title: "Task completed: Build Timeline page",
            task_title: "Build Timeline page",
            summary: "Timeline page implemented.",
            update_state: "completed",
          });
          expect(updateItem.trace_card?.result).toEqual({ summary: "Timeline page implemented." });
          expect(updateItem.trace_card?.changes?.total_count).toBe(7);
          expect(updateItem.trace_card?.changes?.truncated).toBe(false);
          expect(updateItem.trace_card?.changes?.items).toHaveLength(7);
          expect(updateItem.trace_card?.changes?.items).toEqual(
            expect.arrayContaining([
              { status: "modified", path: "README.md" },
              { status: "added", path: "apps/web/src/ui/mappers/workspace-timeline.ts" },
              { status: "deleted", path: "legacy.txt" },
              {
                status: "renamed",
                previous_path: "packages/ui/src/components/workspace/timeline-old.tsx",
                path: "packages/ui/src/components/workspace/timeline.tsx",
              },
              { status: "added", path: "z-audit/first.md" },
              { status: "added", path: "z-audit/second.md" },
              { status: "added", path: "z-audit/third.md" },
            ]),
          );
          expect(updateItem.trace_card?.verification).toEqual({ checks: "passed" });
          expect(updateItem.trace_card?.promotion).toMatchObject({
            status: "promoted",
            commit_short_oid: promotionCommitOid.slice(0, 12),
          });
          expect(updateItem.trace_card?.links).toEqual(
            expect.arrayContaining([
              {
                kind: "worklist_task",
                label: "Open Worklist Task",
                task_id: taskId,
              },
              expect.objectContaining({
                kind: "repo_path",
                path: "apps/web/src/ui/mappers/workspace-timeline.ts",
              }),
              expect.objectContaining({
                kind: "repo_path",
                path: "packages/ui/src/components/workspace/timeline.tsx",
              }),
            ]),
          );

          expect(taskBoundNeedsInputItem).toMatchObject({
            kind: "task_update",
            title: "Task needs input: Configure Timeline filters",
            task_title: "Configure Timeline filters",
            summary: "Need confirmation before exposing Timeline filters.",
            status: "needs_human",
            update_state: "needs_input",
          });
          expect(taskBoundNeedsInputItem.trace_card?.clarification).toEqual({
            title: "Timeline filters",
            summary: "Confirm whether filter controls should remain hidden.",
            request: "Should the first traceability version expose timeline filters?",
            status: "resolved",
            answer_count: 1,
            answers: [
              {
                message_id: taskBoundAnswer.id,
                author: "Lin",
                body: "Keep filters hidden until the trace cards settle.",
                created_at: "2026-05-13T00:04:00.000Z",
              },
            ],
          });
          expect(taskBoundNeedsInputItem.trace_card?.links).toEqual([
            {
              kind: "worklist_task",
              label: "Open Worklist Task",
              task_id: taskBoundTaskId,
            },
            {
              kind: "chat_message",
              label: "Open clarification in Chat",
              message_id: taskBoundNeedsInput.card_message.id,
            },
          ]);

          expect(taskBoundCompletedItem).toMatchObject({
            kind: "task_update",
            title: "Task completed: Configure Timeline filters",
            task_title: "Configure Timeline filters",
            summary: "Timeline filters stay hidden for the first traceability release.",
            update_state: "completed",
          });
          expect(taskBoundCompletedItem.trace_card?.changes).toEqual({
            items: [{ status: "unknown", path: "docs/reference/timeline/filters.md" }],
            total_count: 1,
            truncated: false,
          });
          expect(taskBoundCompletedItem.trace_card?.verification).toEqual({ checks: "passed" });
          expect(taskBoundCompletedItem.trace_card?.promotion).toEqual({
            status: "not_attempted",
            summary: "Decision-only update; no repo promotion was required.",
          });
          expect(taskBoundCompletedItem.trace_card?.clarification).toEqual({
            title: "Timeline filters",
            summary: "Confirm whether filter controls should remain hidden.",
            request: "Should the first traceability version expose timeline filters?",
            status: "resolved",
            answer_count: 1,
            answers: [
              {
                message_id: taskBoundAnswer.id,
                author: "Lin",
                body: "Keep filters hidden until the trace cards settle.",
                created_at: "2026-05-13T00:04:00.000Z",
              },
            ],
          });
          expect(taskBoundCompletedItem.trace_card?.links).toEqual([
            {
              kind: "worklist_task",
              label: "Open Worklist Task",
              task_id: taskBoundTaskId,
            },
            {
              kind: "chat_message",
              label: "Open clarification in Chat",
              message_id: taskBoundNeedsInput.card_message.id,
            },
            {
              kind: "repo_path",
              label: "Open changed file",
              path: "docs/reference/timeline/filters.md",
            },
          ]);

          expect(checkpointItem).toMatchObject({
            kind: "checkpoint",
            title: "Completed 1 task",
            message_id: checkpointMessage.id,
          });
          expect(checkpointItem.trace_card?.checkpoint).toEqual({
            counters: { completed: 1, failed: 0, remaining: 0 },
            items: [
              {
                task_id: taskId,
                title: "Build Timeline page",
                status: "done",
                summary: "Timeline page implemented.",
              },
            ],
            generated_files: [
              {
                path: "docs/reference/timeline/summary.md",
                name: "summary.md",
              },
            ],
          });
          expect(checkpointItem.trace_card?.links).toEqual([
            {
              kind: "chat_message",
              label: "Open in Chat",
              message_id: checkpointMessage.id,
            },
          ]);
          expect(new Set(body.items.map((item) => item.kind))).toEqual(
            new Set(["task_accepted", "task_update", "checkpoint"]),
          );
          expect(body.items.some((item) => item.kind === "checks")).toBe(false);
          expect(body.items.some((item) => item.kind === "procedure")).toBe(false);
          expect(body.items.some((item) => item.kind === "clarification")).toBe(false);
          expect(body.items.some((item) => item.kind === "recovery")).toBe(false);
          expect(body.items.some((item) => item.kind === "commit")).toBe(false);
          expect(body.items.some((item) => item.kind === "promotion")).toBe(false);
          expect(
            body.items.find((item) => item.id === `event:${contextSyncEventId}`),
          ).toBeUndefined();
          expect(
            body.items.find((item) => item.id === `event:${referenceSummaryEventId}`),
          ).toBeUndefined();
          expect(
            body.items.find((item) => item.id === `event:${promotionReconcileEventId}`),
          ).toBeUndefined();
          expect(
            body.items.find((item) => item.id === `recovery:${recoverySummaryId}`),
          ).toBeUndefined();
          expect(
            body.items.find(
              (item) => item.id === `clarification:${clarification.round.id}:requested`,
            ),
          ).toBeUndefined();
          expect(
            body.items.find((item) => item.id === `task_update:${skippedChecksRunResultId}`)
              ?.trace_card?.verification,
          ).toEqual({
            checks: "skipped",
            skip_reason_code: "no_validation_command",
            skip_reason_summary: "No validation command discovered.",
          });
          expect(
            body.items.find((item) => item.id === `task_update:${runResultId}`)?.token_usage,
          ).toEqual(expect.objectContaining({ total_tokens: 31, event_count: 1 }));
          expect(
            body.items.find((item) => item.id === `task_accepted:${taskId}`)?.token_usage,
          ).toEqual(expect.objectContaining({ total_tokens: 7, event_count: 1 }));
          expect(
            body.items.find((item) => item.id === `task_accepted:${taskId}`)?.usage_sources,
          ).toEqual([
            expect.objectContaining({
              source: "task_compile",
              label: "Worklist planning",
              total_tokens: 7,
            }),
          ]);
          expect(
            body.items.find((item) => item.id === `task_update:${runResultId}`)?.usage_sources,
          ).toEqual([
            expect.objectContaining({
              source: "workspace_write_run",
              label: "Implementation",
              total_tokens: 31,
            }),
          ]);
          expect(
            body.items.find((item) => item.id === `task_update:${runResultId}`)?.usage_models,
          ).toEqual([expect.objectContaining({ model: "gpt-5.5", total_tokens: 31 })]);
          expect(body.items.some((item) => item.title === "Worklist planning")).toBe(false);
          expect(body.items.some((item) => item.title === "Docs sync")).toBe(false);
        });
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );

  it("refreshes near-expired workspace join links before returning Settings data", async () => {
    const relayProjectRef = createRelayProjectRef();
    let refreshed = false;
    const { app, trustedMetadataStore } = createProjectApiTestServer({
      relayProjectRef,
      relayState: () => ({
        status: "connected",
        relay_url: "http://127.0.0.1:4370",
        relay_project_ref: relayProjectRef,
        join_url: "http://127.0.0.1:4370/join/old-token",
        join_url_visibility: "visible_once",
        join_token_expires_at: "2026-05-13T00:04:00.000Z",
        join_token_reusable: true,
      }),
      refreshJoinUrl: () => {
        refreshed = true;
        return Promise.resolve({
          status: "connected",
          relay_url: "http://127.0.0.1:4370",
          relay_project_ref: relayProjectRef,
          join_url: "http://127.0.0.1:4370/join/fresh-token",
          join_url_visibility: "visible_once",
          join_token_expires_at: "2026-05-14T00:00:00.000Z",
          join_token_reusable: true,
        });
      },
    });
    const requestId = trustedMetadataStore.stage({
      relay_session_context: relaySessionContext(relayProjectRef),
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/v1/workspace",
      headers: {
        [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: requestId,
      },
    });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(refreshed).toBe(true);
    expect(response.json()).toMatchObject({
      relay: {
        join_url: "http://127.0.0.1:4370/join/fresh-token",
        join_token_expires_at: "2026-05-14T00:00:00.000Z",
      },
    });
  });

  it("rejects a Standalone browser session for a Feishu project surface", async () => {
    const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
      surfaceProfile: { kind: "feishu", version: 1 },
    });
    const requestId = trustedMetadataStore.stage({
      relay_session_context: relaySessionContext(relayProjectRef),
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/v1/bootstrap",
      headers: {
        [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: requestId,
      },
    });
    await app.close();

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: { code: "forbidden" } });
  });

  it("updates project display name through the workspace command", async () => {
    await withTempStore(async (store) => {
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({ store });
      const baseContext = relaySessionContext(relayProjectRef);
      const context = {
        ...baseContext,
        avatar: {
          kind: "image" as const,
          image_url: `/api/v1/accounts/${baseContext.account_ref}/avatar`,
          initials: "AD",
          color: "green" as const,
        },
      };
      const requestId = trustedMetadataStore.stage({
        relay_session_context: context,
      });

      const update = await app.inject({
        method: "POST",
        url: "/api/v1/workspace/project-display-name",
        headers: {
          [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: requestId,
        },
        payload: {
          command_id: createIdempotencyKey(),
          issued_at: "2026-05-13T00:00:00.000Z",
          payload: { display_name: "Launch Room" },
        },
      });
      const workspaceRequestId = trustedMetadataStore.stage({
        relay_session_context: context,
      });
      const workspace = await app.inject({
        method: "GET",
        url: "/api/v1/workspace",
        headers: {
          [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: workspaceRequestId,
        },
      });
      await app.close();

      expect(update.statusCode).toBe(200);
      expect(update.json()).toMatchObject({
        disposition: { kind: "updated" },
        result: { project: { display_name: "Launch Room" } },
        invalidates: [{ kind: "workspace" }, { kind: "bootstrap" }],
      });
      expect(workspace.json()).toMatchObject({
        project: { display_name: "Launch Room" },
      });
    });
  });

  it("updates and clears project description through the workspace command", async () => {
    await withTempStore(async (store) => {
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({ store });
      const context = relaySessionContext(relayProjectRef);
      const updateRequestId = trustedMetadataStore.stage({
        relay_session_context: context,
      });

      const update = await app.inject({
        method: "POST",
        url: "/api/v1/workspace/project-description",
        headers: {
          [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: updateRequestId,
        },
        payload: {
          command_id: createIdempotencyKey(),
          issued_at: "2026-05-13T00:00:00.000Z",
          payload: { description: "A concise shared project room." },
        },
      });
      const workspaceWithDescriptionRequestId = trustedMetadataStore.stage({
        relay_session_context: context,
      });
      const workspaceWithDescription = await app.inject({
        method: "GET",
        url: "/api/v1/workspace",
        headers: {
          [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: workspaceWithDescriptionRequestId,
        },
      });
      const clearRequestId = trustedMetadataStore.stage({
        relay_session_context: context,
      });
      const clear = await app.inject({
        method: "POST",
        url: "/api/v1/workspace/project-description",
        headers: {
          [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: clearRequestId,
        },
        payload: {
          command_id: createIdempotencyKey(),
          issued_at: "2026-05-13T00:00:01.000Z",
          payload: { description: "" },
        },
      });
      const workspaceAfterClearRequestId = trustedMetadataStore.stage({
        relay_session_context: context,
      });
      const workspaceAfterClear = await app.inject({
        method: "GET",
        url: "/api/v1/workspace",
        headers: {
          [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: workspaceAfterClearRequestId,
        },
      });
      await app.close();

      expect(update.statusCode).toBe(200);
      expect(update.json()).toMatchObject({
        disposition: { kind: "updated" },
        result: { project: { description: "A concise shared project room." } },
        invalidates: [{ kind: "workspace" }, { kind: "bootstrap" }],
      });
      expect(workspaceWithDescription.json()).toMatchObject({
        project: { description: "A concise shared project room." },
      });
      expect(clear.statusCode).toBe(200);
      expect(clear.json()).toMatchObject({
        disposition: { kind: "updated" },
        result: { project: { description: "" } },
        invalidates: [{ kind: "workspace" }, { kind: "bootstrap" }],
      });
      expect(workspaceAfterClear.body).not.toContain('"description"');
    });
  });

  it("returns and marks read-state projections for the current account", async () => {
    await withTempStore(async (store) => {
      createMainChatMessage(store.db, {
        body: "Grace added a product note.",
        author: {
          kind: "human",
          ref: createRelayAccountRef(),
          display_name: "Grace",
        },
        now: () => new Date("2026-05-12T13:00:00.000Z"),
      });
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        store,
      });
      const context = relaySessionContext(relayProjectRef);

      const readState = await app.inject({
        method: "GET",
        url: "/api/v1/read-state",
        headers: {
          [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
            relay_session_context: context,
          }),
        },
      });
      const bootstrap = await app.inject({
        method: "GET",
        url: "/api/v1/bootstrap",
        headers: {
          [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
            relay_session_context: context,
          }),
        },
      });
      const markRead = await app.inject({
        method: "POST",
        url: "/api/v1/read-state/mark-read",
        headers: {
          [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
            relay_session_context: context,
          }),
        },
        payload: {
          command_id: createIdempotencyKey(),
          issued_at: "2026-05-13T00:00:00.000Z",
          payload: { scope: "chat" },
        },
      });
      const afterMark = await app.inject({
        method: "GET",
        url: "/api/v1/read-state",
        headers: {
          [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
            relay_session_context: context,
          }),
        },
      });
      await app.close();

      expect(readState.statusCode).toBe(200);
      expect(readState.json()).toMatchObject({
        scopes: {
          chat: { has_unread: true, latest_event_cursor: 1, read_event_cursor: 0 },
          worklist: { has_unread: false },
        },
      });
      expect(bootstrap.statusCode).toBe(200);
      expect(bootstrap.json()).toMatchObject({
        snapshots: {
          read_state: {
            scopes: {
              chat: { has_unread: true, latest_event_cursor: 1, read_event_cursor: 0 },
            },
          },
        },
      });
      expect(markRead.statusCode).toBe(200);
      expect(markRead.json()).toMatchObject({
        disposition: { kind: "marked" },
        result: {
          read_state: {
            scopes: {
              chat: { has_unread: false, latest_event_cursor: 1, read_event_cursor: 1 },
            },
          },
        },
        invalidates: [{ kind: "read_state" }, { kind: "bootstrap" }],
      });
      expect(afterMark.json()).toMatchObject({
        scopes: {
          chat: { has_unread: false, latest_event_cursor: 1, read_event_cursor: 1 },
        },
      });
    });
  });

  it("returns no active approval when the runtime manager is unavailable", async () => {
    const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer();
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/approvals/active",
      headers: {
        [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
          relay_session_context: relaySessionContext(relayProjectRef),
        }),
      },
    });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ state: "none" });
  });

  it("returns, decides, and replays active approval requests through Host API", async () => {
    await withTempStore(async (store) => {
      const approvalManager = new ApprovalRequestManager({
        now: () => new Date("2026-05-13T00:00:00.000Z"),
      });
      const awaitedApproval = approvalManager.awaitApproval({
        request: fakeCommandApprovalRequest(),
        context: fakeApprovalContext(),
        timeoutMs: 10_000,
      });
      const active = approvalManager.getActiveApproval();
      if (active.state !== "pending") {
        throw new Error("Expected pending approval");
      }

      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        store,
        approvalManager,
      });
      const context = relaySessionContext(relayProjectRef);
      const commandId = createIdempotencyKey();
      const decisionPayload = {
        command_id: commandId,
        issued_at: "2026-05-13T00:00:00.000Z",
        payload: { decision_id: "allow_once" },
      };

      const pending = await app.inject({
        method: "GET",
        url: "/api/v1/approvals/active",
        headers: {
          [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
            relay_session_context: context,
          }),
        },
      });
      const bootstrap = await app.inject({
        method: "GET",
        url: "/api/v1/bootstrap",
        headers: {
          [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
            relay_session_context: context,
          }),
        },
      });
      const decide = await app.inject({
        method: "POST",
        url: `/api/v1/approvals/${active.request.approval_id}/decide`,
        headers: {
          [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
            relay_session_context: context,
          }),
        },
        payload: decisionPayload,
      });
      const replay = await app.inject({
        method: "POST",
        url: `/api/v1/approvals/${active.request.approval_id}/decide`,
        headers: {
          [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
            relay_session_context: context,
          }),
        },
        payload: decisionPayload,
      });
      const stale = await app.inject({
        method: "POST",
        url: `/api/v1/approvals/${active.request.approval_id}/decide`,
        headers: {
          [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
            relay_session_context: context,
          }),
        },
        payload: {
          ...decisionPayload,
          command_id: createIdempotencyKey(),
        },
      });
      await app.close();

      expect(pending.statusCode).toBe(200);
      expect(pending.json()).toMatchObject({
        state: "pending",
        request: {
          approval_id: active.request.approval_id,
          request_kind: "command_execution",
          command: { text: "npm install", cwd_label: "workspace" },
        },
      });
      expect(bootstrap.statusCode).toBe(200);
      expect(bootstrap.json()).toMatchObject({
        snapshots: {
          active_approval: {
            state: "pending",
            request: { approval_id: active.request.approval_id },
          },
        },
      });
      expect(decide.statusCode, decide.body).toBe(200);
      expect(decide.json()).toMatchObject({
        command_id: commandId,
        disposition: { kind: "accepted" },
        result: {
          approval: {
            state: "resolved",
            resolution: {
              decision_id: "allow_once",
              outcome: "accepted",
              decided_by: {
                account_ref: context.account_ref,
                display_name: context.display_name,
              },
            },
          },
        },
        invalidates: [{ kind: "approval" }, { kind: "execution_status" }, { kind: "bootstrap" }],
      });
      await expect(awaitedApproval).resolves.toEqual({
        kind: "result",
        result: { decision: "accept" },
      });
      expect(replay.statusCode).toBe(200);
      expect(replay.json()).toMatchObject({
        command_id: commandId,
        disposition: { kind: "accepted" },
      });
      expect(replay.json<{ result?: unknown }>().result).toBeUndefined();
      expect(stale.statusCode).toBe(200);
      expect(stale.json()).toMatchObject({
        disposition: { kind: "stale_approval" },
        result: { approval: { state: "resolved" } },
      });
    });
  });

  it("rejects direct loopback project API calls without trusted tunnel metadata", async () => {
    const { app } = createProjectApiTestServer();

    const response = await app.inject({
      method: "GET",
      url: "/api/v1/session",
      headers: {
        "x-tutti-account-ref": createRelayAccountRef(),
        "x-tutti-session-client-session-id": createRelayClientSessionId(),
      },
    });
    const health = await app.inject({ method: "GET", url: "/health" });
    await app.close();

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({
      error: {
        code: "relay_session_invalid",
      },
    });
    expect(health.statusCode).toBe(200);
  });

  it("rejects trusted metadata for a different Relay project", async () => {
    const { app, trustedMetadataStore } = createProjectApiTestServer({
      relayProjectRef: createRelayProjectRef(),
    });
    const requestId = trustedMetadataStore.stage({
      relay_session_context: relaySessionContext(createRelayProjectRef()),
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/v1/workspace",
      headers: {
        [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: requestId,
      },
    });
    await app.close();

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      error: {
        code: "forbidden",
      },
    });
  });
});

describe("host project API viewer routes", () => {
  it(
    "serves project docs, tree entries, and file content from committed mainline",
    async () => {
      await withViewerWorkspace(async (workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "docs", "reference"), { recursive: true });
        mkdirSync(join(workspaceRoot, "src"), { recursive: true });
        writeFileSync(join(workspaceRoot, "product.md"), "# Product\n", "utf8");
        writeFileSync(join(workspaceRoot, "docs", "reference", "brief.md"), "# Brief\n", "utf8");
        writeFileSync(join(workspaceRoot, "src", "index.ts"), "export const ok = true;\n", "utf8");
        commitAll(workspaceRoot, "Initial project docs");
        writeFileSync(join(workspaceRoot, "draft.md"), "not committed\n", "utf8");

        const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
          workspaceRoot,
          now: () => new Date("2026-05-20T00:00:00.000Z"),
        });
        const context = relaySessionContext(relayProjectRef);

        try {
          const docs = await app.inject({
            method: "GET",
            url: "/api/v1/viewer/project-docs",
            headers: {
              [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                relay_session_context: context,
              }),
            },
          });
          const tree = await app.inject({
            method: "GET",
            url: "/api/v1/viewer/tree?depth=2",
            headers: {
              [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                relay_session_context: context,
              }),
            },
          });
          const file = await app.inject({
            method: "GET",
            url: "/api/v1/viewer/files?path=product.md&max_bytes=4",
            headers: {
              [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                relay_session_context: context,
              }),
            },
          });
          const productDoc = await app.inject({
            method: "GET",
            url: "/api/v1/viewer/project-docs/product",
            headers: {
              [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                relay_session_context: context,
              }),
            },
          });

          expect(docs.statusCode).toBe(200);
          const docsBody = docs.json<{ docs: unknown[] }>();
          expect(docsBody).toMatchObject({
            snapshot: {
              source: "mainline",
              branch: "tutti/mainline",
              mainline_clean: false,
              generated_at: "2026-05-20T00:00:00.000Z",
            },
          });
          expect(docsBody.docs).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                doc_key: "product",
                path: "product.md",
                status: "available",
              }),
              expect.objectContaining({
                doc_key: "development",
                path: "development.md",
                status: "missing",
              }),
            ]),
          );

          expect(tree.statusCode).toBe(200);
          const treeBody = tree.json<{ items: Array<{ path: string; text_read: unknown }> }>();
          expect(treeBody.items.map((entry) => entry.path)).toEqual([
            "docs",
            "docs/reference",
            "src",
            "src/index.ts",
            "product.md",
          ]);
          expect(tree.body).not.toContain("draft.md");
          expect(treeBody.items.find((entry) => entry.path === "product.md")).toMatchObject({
            text_read: { can_read: true },
          });

          expect(file.statusCode).toBe(200);
          expect(file.json()).toMatchObject({
            file: {
              path: "product.md",
              kind: "file",
              extension: "md",
              language_hint: "markdown",
            },
            content: {
              kind: "text",
              encoding: "utf-8",
              text: "# Pr",
              truncated: true,
              bytes_returned: 4,
              total_bytes: 10,
            },
          });

          expect(productDoc.statusCode).toBe(200);
          expect(productDoc.json()).toMatchObject({
            doc: { doc_key: "product", status: "available" },
            content: { kind: "text", text: "# Product\n" },
          });
        } finally {
          await app.close();
        }
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );

  it(
    "maps viewer path and file errors to API errors",
    async () => {
      await withViewerWorkspace(async (workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "docs"), { recursive: true });
        writeFileSync(join(workspaceRoot, ".env"), "SECRET=1\n", "utf8");
        writeFileSync(join(workspaceRoot, "docs", "guide.md"), "# Guide\n", "utf8");
        commitAll(workspaceRoot, "Docs");

        const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
          workspaceRoot,
        });
        const context = relaySessionContext(relayProjectRef);

        try {
          const restricted = await app.inject({
            method: "GET",
            url: "/api/v1/viewer/files?path=.env",
            headers: {
              [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                relay_session_context: context,
              }),
            },
          });
          const missing = await app.inject({
            method: "GET",
            url: "/api/v1/viewer/files?path=missing.md",
            headers: {
              [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                relay_session_context: context,
              }),
            },
          });
          const directoryAsFile = await app.inject({
            method: "GET",
            url: "/api/v1/viewer/files?path=docs",
            headers: {
              [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                relay_session_context: context,
              }),
            },
          });

          expect(restricted.statusCode).toBe(403);
          expect(restricted.json()).toMatchObject({ error: { code: "forbidden" } });
          expect(missing.statusCode).toBe(404);
          expect(missing.json()).toMatchObject({ error: { code: "not_found" } });
          expect(directoryAsFile.statusCode).toBe(422);
          expect(directoryAsFile.json()).toMatchObject({
            error: { code: "validation_failed" },
          });
        } finally {
          await app.close();
        }
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );
});

describe("host project API artifacts routes", () => {
  it(
    "reads the live workspace declaration and activates static preview after a viewer lease",
    async () => {
      await withViewerWorkspace(async (workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "dist", "assets"), { recursive: true });
        writeFileSync(
          join(workspaceRoot, "dist", "index.html"),
          '<link rel="stylesheet" href="/assets/index.css"><h1>Artifact</h1>\n',
          "utf8",
        );
        writeFileSync(join(workspaceRoot, "dist", "assets", "index.css"), "body{}\n", "utf8");
        writeFileSync(
          join(workspaceRoot, "tutti.artifact.json"),
          JSON.stringify({
            version: 1,
            artifact: {
              title: "Landing Page",
              kind: "static",
              root: "dist",
              entry: "index.html",
              network: false,
            },
          }),
          "utf8",
        );
        commitAll(workspaceRoot, "Add artifact");
        writeFileSync(join(workspaceRoot, "dist", "draft.html"), "<h1>Draft</h1>\n", "utf8");

        const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
          workspaceRoot,
        });
        const requestId = trustedMetadataStore.stage({
          relay_session_context: relaySessionContext(relayProjectRef),
        });

        const initialResponse = await app.inject({
          method: "GET",
          url: "/api/v1/artifacts",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: requestId,
          },
        });
        expect(initialResponse.statusCode).toBe(200);
        expect(initialResponse.json()).toMatchObject({
          artifact: {
            status: "declared",
            preview: { status: "idle" },
          },
        });

        const lease = await app.inject({
          method: "POST",
          url: "/api/v1/artifacts/preview/lease",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: relaySessionContext(relayProjectRef),
            }),
          },
        });
        expect(lease.statusCode).toBe(204);

        const response = await app.inject({
          method: "GET",
          url: "/api/v1/artifacts",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: relaySessionContext(relayProjectRef),
            }),
          },
        });
        const body = response.json<{
          artifact: {
            status: "declared";
            preview_generation: string;
            preview: { status: string; url?: string };
          };
        }>();
        const previewRequestId = trustedMetadataStore.stage({
          relay_session_context: relaySessionContext(relayProjectRef),
        });
        const preview = await app.inject({
          method: "GET",
          url: `/artifacts/preview/index.html?g=${body.artifact.preview_generation}`,
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: previewRequestId,
          },
        });
        const stalePreviewRequestId = trustedMetadataStore.stage({
          relay_session_context: relaySessionContext(relayProjectRef),
        });
        const stalePreview = await app.inject({
          method: "GET",
          url: "/artifacts/preview/index.html?g=stale-generation",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: stalePreviewRequestId,
          },
        });
        writeFileSync(join(workspaceRoot, "dist", "app.js.map"), "{}", "utf8");
        commitAll(workspaceRoot, "Add source map");
        const blockedRequestId = trustedMetadataStore.stage({
          relay_session_context: relaySessionContext(relayProjectRef),
        });
        const blocked = await app.inject({
          method: "GET",
          url: `/artifacts/preview/app.js.map?g=${body.artifact.preview_generation}`,
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: blockedRequestId,
          },
        });
        await app.close();

        expect(response.statusCode).toBe(200);
        expect(body.artifact).toMatchObject({
          status: "declared",
          artifact: {
            title: "Landing Page",
            kind: "static",
            network: false,
          },
          preview: {
            status: "ready",
          },
        });
        expect(body.artifact.preview.url).toMatch(
          new RegExp(
            `^/artifacts/preview/index\\.html\\?g=${body.artifact.preview_generation}$`,
            "u",
          ),
        );
        expect(preview.statusCode).toBe(200);
        expect(preview.headers["content-type"]).toContain("text/html");
        expect(preview.headers["x-content-type-options"]).toBe("nosniff");
        expect(preview.headers["content-security-policy"]).toContain("default-src 'none'");
        expect(preview.headers["content-security-policy"]).toContain("script-src 'self' https:");
        expect(preview.headers["content-security-policy"]).toContain("worker-src 'self' blob:");
        expect(preview.headers["content-security-policy"]).toContain("frame-src https:");
        expect(preview.body).toBe(
          '<link rel="stylesheet" href="assets/index.css"><h1>Artifact</h1>\n',
        );
        expect(stalePreview.statusCode).toBe(404);
        expect(blocked.statusCode).toBe(403);
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );

  it(
    "returns not_declared and invalid manifest states without exposing file contents",
    async () => {
      await withViewerWorkspace(async (workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial project");

        const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
          workspaceRoot,
        });
        const firstRequestId = trustedMetadataStore.stage({
          relay_session_context: relaySessionContext(relayProjectRef),
        });
        const missing = await app.inject({
          method: "GET",
          url: "/api/v1/artifacts",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: firstRequestId,
          },
        });
        await app.close();

        expect(missing.statusCode).toBe(200);
        expect(missing.json()).toEqual({ artifact: { status: "not_declared" } });

        writeFileSync(
          join(workspaceRoot, "tutti.artifact.json"),
          "{ SECRET=should-not-leak",
          "utf8",
        );
        commitAll(workspaceRoot, "Bad artifact manifest");
        const next = createProjectApiTestServer({ workspaceRoot });
        const secondRequestId = next.trustedMetadataStore.stage({
          relay_session_context: relaySessionContext(next.relayProjectRef),
        });
        const invalid = await next.app.inject({
          method: "GET",
          url: "/api/v1/artifacts",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: secondRequestId,
          },
        });
        await next.app.close();

        expect(invalid.statusCode).toBe(200);
        expect(invalid.json()).toMatchObject({
          artifact: {
            status: "invalid",
            error: { code: "invalid_json" },
          },
        });
        expect(invalid.body).not.toContain("SECRET=should-not-leak");
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );

  it(
    "renews Artifact preview leases without a command envelope",
    async () => {
      await withTempStore(async (store) => {
        await withViewerWorkspace(async (workspaceRoot) => {
          mkdirSync(join(workspaceRoot, "dist"), { recursive: true });
          writeFileSync(join(workspaceRoot, "dist", "index.html"), "<h1>Artifact</h1>\n", "utf8");
          writeFileSync(
            join(workspaceRoot, "tutti.artifact.json"),
            JSON.stringify({
              version: 1,
              artifact: {
                title: "Landing Page",
                kind: "static",
                root: "dist",
                entry: "index.html",
                network: false,
              },
            }),
            "utf8",
          );
          commitAll(workspaceRoot, "Add artifact");
          const events = new WorkspaceEventBus({
            now: () => new Date("2026-05-13T00:00:00.000Z"),
          });
          const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
            store,
            events,
            workspaceRoot,
          });
          const context = relaySessionContext(relayProjectRef);

          const lease = await app.inject({
            method: "POST",
            url: "/api/v1/artifacts/preview/lease",
            headers: {
              [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                relay_session_context: context,
              }),
            },
          });
          const rejectedLeaseBody = await app.inject({
            method: "POST",
            url: "/api/v1/artifacts/preview/lease",
            headers: {
              [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                relay_session_context: context,
              }),
            },
            payload: { client_session_id: "browser-supplied" },
          });

          const removedStart = await app.inject({
            method: "POST",
            url: "/api/v1/artifacts/preview/start",
          });
          const removedHeartbeat = await app.inject({
            method: "POST",
            url: "/api/v1/artifacts/preview/heartbeat",
          });
          const removedStop = await app.inject({
            method: "POST",
            url: "/api/v1/artifacts/preview/stop",
          });
          await app.close();

          expect(lease.statusCode).toBe(204);
          expect(lease.body).toBe("");
          expect(rejectedLeaseBody.statusCode).toBe(400);
          expect(rejectedLeaseBody.json()).toMatchObject({
            error: {
              code: "bad_request",
              message: "Artifact preview lease does not accept a request body",
            },
          });
          expect(removedStart.statusCode).toBe(404);
          expect(removedHeartbeat.statusCode).toBe(404);
          expect(removedStop.statusCode).toBe(404);
        });
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );

  it(
    "proxies a managed server Artifact POST API without forwarding Tenso credentials",
    async () => {
      await withTempStore(async (store) => {
        await withViewerWorkspace(async (workspaceRoot) => {
          writeFileSync(
            join(workspaceRoot, "package.json"),
            JSON.stringify({
              scripts: { "artifact:preview": "node artifact-server.mjs" },
            }),
            "utf8",
          );
          writeFileSync(
            join(workspaceRoot, "artifact-server.mjs"),
            [
              'import { createServer } from "node:http";',
              "const server = createServer((request, response) => {",
              '  const url = new URL(request.url ?? "/", "http://preview.local");',
              '  if (request.method === "GET" && url.pathname === "/") {',
              '    response.writeHead(200, { "content-type": "text/html" });',
              '    response.end("<!doctype html><h1>Server Artifact</h1>");',
              "    return;",
              "  }",
              '  if (request.method === "POST" && url.pathname === "/api/echo") {',
              '    let body = "";',
              '    request.setEncoding("utf8");',
              '    request.on("data", (chunk) => { body += chunk; });',
              '    request.on("end", () => {',
              '      response.writeHead(200, { "content-type": "application/json", "set-cookie": "preview_secret=value", "x-api-token": "response-secret" });',
              "      response.end(JSON.stringify({ method: request.method, body: JSON.parse(body), cookie: request.headers.cookie ?? null, authorization: request.headers.authorization ?? null, origin: request.headers.origin ?? null }));",
              "    });",
              "    return;",
              "  }",
              '  if (request.method === "OPTIONS" && url.pathname === "/api/echo") {',
              '    response.writeHead(204, { allow: "POST, OPTIONS" });',
              "    response.end();",
              "    return;",
              "  }",
              '  if (url.pathname === "/redirect") {',
              '    response.writeHead(302, { location: "/next" });',
              "    response.end();",
              "    return;",
              "  }",
              '  if (url.pathname === "/large") {',
              '    response.writeHead(200, { "content-type": "text/plain" });',
              '    response.end("x".repeat(5 * 1024 * 1024 + 1));',
              "    return;",
              "  }",
              "  response.writeHead(404);",
              '  response.end("not found");',
              "});",
              "server.listen(Number(process.env.PORT), process.env.HOST);",
              'process.on("SIGTERM", () => server.close(() => process.exit(0)));',
            ].join("\n"),
            "utf8",
          );
          writeFileSync(
            join(workspaceRoot, "tutti.artifact.json"),
            JSON.stringify({
              version: 1,
              artifact: {
                title: "Server Artifact",
                kind: "server",
                cwd: ".",
                entry: "/",
                network: false,
              },
            }),
            "utf8",
          );
          commitAll(workspaceRoot, "Add server Artifact fixture");

          const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
            store,
            workspaceRoot,
            artifactPreview: { requestTimeoutMs: 60_000 },
          });
          const context = relaySessionContext(relayProjectRef);
          try {
            const lease = await app.inject({
              method: "POST",
              url: "/api/v1/artifacts/preview/lease",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
            });
            expect(lease.statusCode).toBe(204);

            let previewUrl: string | undefined;
            for (let attempt = 0; attempt < 100; attempt += 1) {
              const projection = await app.inject({
                method: "GET",
                url: "/api/v1/artifacts",
                headers: {
                  [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                    relay_session_context: context,
                  }),
                },
              });
              const body = projection.json<{
                artifact: { preview?: { status: string; url?: string } };
              }>();
              if (body.artifact.preview?.status === "ready") {
                previewUrl = body.artifact.preview.url;
                break;
              }
              await new Promise<void>((resolvePoll) => setTimeout(resolvePoll, 25));
            }
            expect(previewUrl).toMatch(/^\/artifacts\/preview\/\?/u);
            const previewQuery = previewUrl?.split("?")[1];
            if (previewQuery === undefined) {
              throw new Error("Expected a ready server preview URL");
            }

            const post = await app.inject({
              method: "POST",
              url: `/artifacts/preview/api/echo?${previewQuery}`,
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
                cookie: "tutti_account=secret",
                authorization: "Bearer secret",
                "x-tutti-account-ref": "account-secret",
                origin: "https://tenso.work",
              },
              payload: { name: "demo" },
            });
            const optionsResponse = await app.inject({
              method: "OPTIONS",
              url: `/artifacts/preview/api/echo?${previewQuery}`,
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
                origin: "https://tenso.work",
              },
            });
            const redirect = await app.inject({
              method: "GET",
              url: `/artifacts/preview/redirect?${previewQuery}`,
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
            });
            const oversizedResponse = await app.inject({
              method: "GET",
              url: `/artifacts/preview/large?${previewQuery}`,
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
            });
            const oversizedRequest = await app.inject({
              method: "POST",
              url: `/artifacts/preview/api/echo?${previewQuery}`,
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
                "content-type": "text/plain",
              },
              payload: "x".repeat(1024 * 1024 + 1),
            });
            const traceRequest = {
              method: "TRACE",
              url: `/artifacts/preview/?${previewQuery}`,
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
            } as unknown as InjectOptions;
            const trace = await app.inject(traceRequest);

            expect(post.statusCode, post.body).toBe(200);
            const postBody = post.json<{
              method: string;
              body: { name: string };
              cookie: string | null;
              authorization: string | null;
              origin: string | null;
            }>();
            expect(postBody).toMatchObject({
              method: "POST",
              body: { name: "demo" },
              cookie: null,
              authorization: null,
            });
            expect(postBody.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
            expect(post.headers["set-cookie"]).toBeUndefined();
            expect(post.headers["x-api-token"]).toBeUndefined();
            expect(optionsResponse.statusCode).toBe(204);
            expect(redirect.statusCode, redirect.body).toBe(302);
            expect(redirect.headers.location).toContain("/artifacts/preview/next?");
            expect(redirect.headers.location).not.toMatch(/127\.0\.0\.1|localhost/iu);
            expect(oversizedResponse.statusCode).toBe(422);
            expect(oversizedResponse.json()).toMatchObject({
              error: { code: "validation_failed" },
            });
            expect(oversizedRequest.statusCode).toBe(413);
            expect(trace.statusCode).toBe(405);
            expect(trace.headers.allow).toBe("GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
          } finally {
            await app.close();
          }
        });
      });
    },
    ARTIFACT_ROUTE_TEST_TIMEOUT_MS,
  );
});

describe("host project API reference files routes", () => {
  it("uses the staged upload size limit for reference assets", () => {
    expect(MAX_REFERENCE_UPLOAD_BYTES).toBe(100 * 1024 * 1024);
  });

  it(
    "returns an empty reference directory state when docs/reference is missing",
    async () => {
      await withViewerWorkspace(async (workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial project");
        const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
          workspaceRoot,
        });
        const context = relaySessionContext(relayProjectRef);

        try {
          const response = await app.inject({
            method: "GET",
            url: "/api/v1/references/files",
            headers: {
              [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                relay_session_context: context,
              }),
            },
          });

          expect(response.statusCode).toBe(200);
          expect(response.json()).toMatchObject({
            directory: {
              path: "docs/reference",
              status: "missing",
              index_path: "docs/reference/README.md",
              files_path: "docs/reference/files",
              images_path: "docs/reference/images",
              index_status: "missing",
            },
            items: [],
            page: {
              has_more: false,
              limit: 200,
            },
          });
        } finally {
          await app.close();
        }
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );

  it(
    "uploads reference files, lists them, and replays without a duplicate write",
    async () => {
      await withTempStore(async (store) => {
        await withViewerWorkspace(async (workspaceRoot) => {
          writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
          commitAll(workspaceRoot, "Initial project");
          const staged = stagedUploadFixture({
            purpose: "reference_file",
            fileName: "Product Brief.md",
            content: Buffer.from("# Brief\n", "utf8"),
            mediaType: "text/markdown",
          });
          const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
            store,
            workspaceRoot,
            stagedUploads: [staged],
            now: () => new Date("2026-05-20T00:00:00.000Z"),
          });
          const context = relaySessionContext(relayProjectRef);
          const commandId = createIdempotencyKey();
          const payload = {
            command_id: commandId,
            issued_at: "2026-05-20T00:00:00.000Z",
            payload: {
              upload_id: staged.upload_id,
              file_name: staged.file_name,
              size_bytes: staged.size_bytes,
              sha256: staged.sha256,
              media_type: "text/markdown",
              note: "Initial reference",
            },
          };

          try {
            const upload = await app.inject({
              method: "POST",
              url: "/api/v1/references/files",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
              payload,
            });
            const replay = await app.inject({
              method: "POST",
              url: "/api/v1/references/files",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
              payload,
            });
            const list = await app.inject({
              method: "GET",
              url: "/api/v1/references/files",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
            });

            expect(upload.statusCode, upload.body).toBe(200);
            const uploadBody = upload.json<{
              result: {
                file: {
                  path: string;
                  name: string;
                  category: string;
                  summary?: { status: string };
                };
                message: { id: string; body: string; refs?: { reference_file?: { path: string } } };
                index_path: string;
              };
            }>();
            expect(uploadBody).toMatchObject({
              disposition: { kind: "created" },
              invalidates: [
                { kind: "viewer", path: "docs/reference" },
                { kind: "messages", scope: "main_chat" },
                { kind: "execution_status" },
                { kind: "workspace" },
                { kind: "read_state" },
                { kind: "bootstrap" },
              ],
              result: {
                index_path: "docs/reference/README.md",
                message: {
                  scope: { kind: "main_chat" },
                  author: {
                    kind: "human",
                    ref: context.account_ref,
                    display_name: context.display_name,
                  },
                  message_kind: "user_text",
                },
              },
            });
            expect(uploadBody.result.file.summary).toEqual({ status: "missing" });
            expect(uploadBody.result.message.body).toContain("Uploaded file:");
            expect(uploadBody.result.file.path).toBe("docs/reference/files/Product Brief.md");
            expect(uploadBody.result.file.category).toBe("file");
            expect(uploadBody.result.file.name).toBe("Product Brief.md");
            expect(uploadBody.result.message.refs?.reference_file?.path).toBe(
              uploadBody.result.file.path,
            );
            expect(replay.statusCode).toBe(200);
            expect(staged.terminalStatuses).toEqual(["completed"]);
            expect(replay.json()).toMatchObject({
              command_id: commandId,
              disposition: { kind: "created" },
            });
            expect(replay.json<{ result?: unknown }>().result).toBeUndefined();

            expect(list.statusCode).toBe(200);
            expect(list.json()).toMatchObject({
              directory: {
                status: "available",
                index_status: "available",
              },
              items: [
                {
                  path: uploadBody.result.file.path,
                  name: uploadBody.result.file.name,
                  category: "file",
                  extension: "md",
                  language_hint: "markdown",
                  media_type: "text/markdown",
                  text_read: { can_read: true },
                  summary: { status: "missing" },
                },
              ],
            });
            const messages = readMainChatMessageWindow(store.db);
            expect(messages.items).toHaveLength(1);
            expect(messages.items[0]?.refs?.reference_file?.path).toBe(uploadBody.result.file.path);
            const readStateAfterUpload = await app.inject({
              method: "GET",
              url: "/api/v1/read-state",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
            });
            expect(readStateAfterUpload.statusCode).toBe(200);
            expect(readStateAfterUpload.json()).toMatchObject({
              scopes: {
                references: { has_unread: true, latest_event_cursor: 2, read_event_cursor: 0 },
              },
            });
            expect(
              git(workspaceRoot, ["log", "--oneline", "--", "docs/reference"]).split("\n"),
            ).toHaveLength(1);
            expect(
              git(workspaceRoot, [
                "show",
                `${HOST_MAINLINE_BRANCH}:${uploadBody.result.file.path}`,
              ]),
            ).toBe("# Brief");
            const idempotencyRecord =
              store.db
                .prepare<[string], { disposition_json: string }>(
                  `
                  SELECT disposition_json
                  FROM command_idempotency_records
                  WHERE command_id = ?
                `,
                )
                .get(commandId) ?? null;
            expect(idempotencyRecord?.disposition_json).toBe(JSON.stringify({ kind: "created" }));
            expect(idempotencyRecord?.disposition_json).not.toContain("Brief");
          } finally {
            await app.close();
          }
        });
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );

  it(
    "lists root, nested, and legacy files from the shared Reference directory recursively",
    async () => {
      await withViewerWorkspace(async (workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "docs/reference/reports/weekly/final"), {
          recursive: true,
        });
        mkdirSync(join(workspaceRoot, "docs/reference/tutti/legacy"), { recursive: true });
        writeFileSync(join(workspaceRoot, "docs/reference/README.md"), "# References\n", "utf8");
        writeFileSync(join(workspaceRoot, "docs/reference/report.pdf"), "report\n", "utf8");
        writeFileSync(
          join(workspaceRoot, "docs/reference/reports/weekly/final/summary.md"),
          "summary\n",
          "utf8",
        );
        writeFileSync(
          join(workspaceRoot, "docs/reference/tutti/legacy/archive.txt"),
          "legacy\n",
          "utf8",
        );
        commitAll(workspaceRoot, "Shared reference tree");
        const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
          workspaceRoot,
        });
        const context = relaySessionContext(relayProjectRef);

        try {
          const response = await app.inject({
            method: "GET",
            url: "/api/v1/references/files",
            headers: {
              [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                relay_session_context: context,
              }),
            },
          });

          expect(response.statusCode, response.body).toBe(200);
          const body = response.json<{
            directory: Record<string, unknown>;
            items: Array<{ path: string; source?: string }>;
          }>();
          expect(body.directory).not.toHaveProperty("tutti_path");
          expect(body.items.map((item) => item.path).sort()).toEqual([
            "docs/reference/report.pdf",
            "docs/reference/reports/weekly/final/summary.md",
            "docs/reference/tutti/legacy/archive.txt",
          ]);
          expect(body.items.every((item) => item.source === undefined)).toBe(true);
        } finally {
          await app.close();
        }
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );

  it("restricts Feishu summary retry to an Owner and one Reference path", async () => {
    const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
      surfaceProfile: { kind: "feishu", version: 1 },
    });
    const context = feishuPlatformSessionContext(relayProjectRef);
    try {
      for (const [label, payload, status] of [
        ["member", { paths: ["docs/reference/brief.txt"] }, 403],
        ["owner", {}, 400],
        ["owner", { paths: ["README.md"] }, 400],
        ["owner", { paths: ["docs/reference/a.txt", "docs/reference/b.txt"] }, 400],
      ] as const) {
        const response = await app.inject({
          method: "POST",
          url: "/api/v1/references/summaries/refresh",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              feishu_platform_session_context: {
                ...context,
                membership: { ...context.membership, label },
              },
            }),
          },
          payload: {
            command_id: createIdempotencyKey(),
            issued_at: "2026-05-13T00:00:00.000Z",
            payload,
          },
        });
        expect(response.statusCode, response.body).toBe(status);
      }
    } finally {
      await app.close();
    }
  });

  it.each(["standalone", "feishu"] as const)(
    "refreshes reference summaries through the %s control plane",
    async (surface) => {
      await withTempStore(async (store) => {
        await withViewerWorkspace(async (workspaceRoot) => {
          mkdirSync(join(workspaceRoot, "docs", "reference", "files"), { recursive: true });
          writeFileSync(
            join(workspaceRoot, "docs", "reference", "files", "brief.md"),
            "# Brief\nReference body\n",
            "utf8",
          );
          commitAll(workspaceRoot, "Reference file");
          const observedInputs: ReferenceFileSummaryWorkflowInput[] = [];
          const workflowRunner: ProcedureWorkflowRunner = {
            runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            runReferenceFileSummary(
              input: ReferenceFileSummaryWorkflowInput,
            ): Promise<ReferenceFileSummaryWorkflowOutput> {
              observedInputs.push(input);
              return Promise.resolve({
                decision: "summarized",
                summary: "Brief contains reference body notes for the project.",
                unavailable_reason: "",
                read_paths: [input.file.path],
              });
            },
          };
          const events = new WorkspaceEventBus({
            now: () => new Date("2026-05-20T00:00:00.000Z"),
          });
          const liveFrames: string[] = [];
          const unsubscribe = events.subscribe((frame) => {
            liveFrames.push(frame);
          });
          const { app, relayProjectRef, trustedMetadataStore, controlPlane } =
            createProjectApiTestServer({
              store,
              events,
              workflowRunner,
              workspaceRoot,
              surfaceProfile: { kind: surface, version: 1 },
              now: () => new Date("2026-05-20T00:00:00.000Z"),
            });
          const feishuContext = feishuPlatformSessionContext(relayProjectRef);
          const metadata =
            surface === "feishu"
              ? {
                  feishu_platform_session_context: {
                    ...feishuContext,
                    membership: { ...feishuContext.membership, label: "owner" as const },
                  },
                }
              : { relay_session_context: relaySessionContext(relayProjectRef) };
          const payload = surface === "feishu" ? { paths: ["docs/reference/files/brief.md"] } : {};
          const commandId = createIdempotencyKey();

          try {
            const refresh = await app.inject({
              method: "POST",
              url: "/api/v1/references/summaries/refresh",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage(metadata),
              },
              payload: {
                command_id: commandId,
                issued_at: "2026-05-20T00:00:00.000Z",
                payload,
              },
            });
            const replay = await app.inject({
              method: "POST",
              url: "/api/v1/references/summaries/refresh",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage(metadata),
              },
              payload: {
                command_id: commandId,
                issued_at: "2026-05-20T00:00:00.000Z",
                payload,
              },
            });

            expect(refresh.statusCode, refresh.body).toBe(200);
            const refreshBody = refresh.json<{
              disposition: { kind: string };
              result?: { activity_ref?: string; workflow_ref?: string; target_count?: number };
              invalidates?: unknown[];
            }>();
            expect(refreshBody).toMatchObject({
              disposition: { kind: "accepted" },
              result: { target_count: 1 },
              invalidates: [{ kind: "execution_status" }, { kind: "bootstrap" }],
            });
            expect(refreshBody.result?.activity_ref).toMatch(/^act_/u);
            expect(refreshBody.result?.workflow_ref).toMatch(/^wf_/u);
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toMatchObject({
              command_id: commandId,
              disposition: { kind: "accepted" },
            });
            expect(replay.json<{ result?: unknown }>().result).toBeUndefined();

            await controlPlane?.waitForIdle();

            expect(observedInputs).toHaveLength(1);
            expect(observedInputs[0]?.file).toMatchObject({
              path: "docs/reference/files/brief.md",
              name: "brief.md",
              category: "file",
              media_type: "text/markdown",
            });
            const list = await app.inject({
              method: "GET",
              url: "/api/v1/references/files",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage(metadata),
              },
            });
            expect(list.statusCode, list.body).toBe(200);
            expect(list.json()).toMatchObject({
              items: [
                {
                  path: "docs/reference/files/brief.md",
                  summary: {
                    status: "available",
                    text: "Brief contains reference body notes for the project.",
                    read_paths: ["docs/reference/files/brief.md"],
                  },
                },
              ],
            });
            expect(
              readFileSync(join(workspaceRoot, "docs", "reference", "README.md"), "utf8"),
            ).toContain("Brief contains reference body notes for the project.");
            expect(
              git(workspaceRoot, ["log", "--oneline", "--", "docs/reference"]).split("\n"),
            ).toHaveLength(2);
            expect(readProjectTimelineEventItems(store.db)).toEqual(
              expect.arrayContaining([
                expect.objectContaining({
                  kind: "procedure",
                  title: "Reference summaries refreshed",
                  summary: "Updated 1 reference summaries.",
                  status: "completed",
                  workflow_ref: refreshBody.result?.workflow_ref,
                  activity_ref: refreshBody.result?.activity_ref,
                  meta: [
                    "target count: 1",
                    "updated paths: 1",
                    "failed targets: 0",
                    "adapter unavailable: 0",
                  ],
                }),
              ]),
            );
            expect(liveFrames.join("\n")).toContain('"kind":"project_timeline"');
          } finally {
            unsubscribe();
            await app.close();
          }
        });
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );

  it(
    "serializes reference summaries and drains uploads coalesced during an active batch",
    async () => {
      await withTempStore(async (store) => {
        await withViewerWorkspace(async (workspaceRoot) => {
          mkdirSync(join(workspaceRoot, "docs", "reference", "files"), { recursive: true });
          for (const name of ["a.md", "b.md", "c.md"]) {
            writeFileSync(
              join(workspaceRoot, "docs", "reference", "files", name),
              `# ${name}\n`,
              "utf8",
            );
          }
          commitAll(workspaceRoot, "Initial references");

          let activeCount = 0;
          let maxActiveCount = 0;
          let resolveFirstTarget: (() => void) | undefined;
          const firstTargetStarted = new Promise<void>((resolve) => {
            resolveFirstTarget = resolve;
          });
          let releaseBatch: (() => void) | undefined;
          const batchGate = new Promise<void>((resolve) => {
            releaseBatch = resolve;
          });
          const observedPaths: string[] = [];
          const workflowRunner: ProcedureWorkflowRunner = {
            runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            async runReferenceFileSummary(
              input: ReferenceFileSummaryWorkflowInput,
            ): Promise<ReferenceFileSummaryWorkflowOutput> {
              observedPaths.push(input.file.path);
              activeCount += 1;
              maxActiveCount = Math.max(maxActiveCount, activeCount);
              if (observedPaths.length === 1) {
                resolveFirstTarget?.();
              }
              await batchGate;
              activeCount -= 1;
              return {
                decision: "summarized",
                summary: `Summary for ${input.file.name}`,
                unavailable_reason: "",
                read_paths: [input.file.path],
              };
            },
          };
          const events = new WorkspaceEventBus();
          const { app, controlPlane } = createProjectApiTestServer({
            store,
            events,
            workflowRunner,
            workspaceRoot,
          });

          try {
            expect(controlPlane?.startReferenceSummaryRefresh({})).toMatchObject({
              disposition: { kind: "accepted" },
              result: { target_count: 3 },
            });
            await firstTargetStarted;
            expect(observedPaths).toHaveLength(1);
            expect(maxActiveCount).toBe(1);

            const latePath = "docs/reference/files/d.md";
            writeFileSync(join(workspaceRoot, ...latePath.split("/")), "# d.md\n", "utf8");
            commitAll(workspaceRoot, "Late reference");
            expect(controlPlane?.startReferenceSummaryRefresh({ paths: [latePath] })).toMatchObject(
              { disposition: { kind: "already_running" } },
            );

            releaseBatch?.();
            await controlPlane?.waitForIdle();

            expect(maxActiveCount).toBe(1);
            expect(observedPaths.sort()).toEqual([
              "docs/reference/files/a.md",
              "docs/reference/files/b.md",
              "docs/reference/files/c.md",
              latePath,
            ]);
            expect(readReferenceSummaryTargets({ workspaceRoot })).toEqual([]);
            const index = readReferenceSummaryIndex({ workspaceRoot });
            expect(index.get(latePath)).toMatchObject({
              status: "available",
              summary: "Summary for d.md",
            });
            expect(
              git(workspaceRoot, ["log", "--format=%s", "--", "docs/reference/README.md"])
                .split("\n")
                .filter(Boolean),
            ).toHaveLength(2);
          } finally {
            releaseBatch?.();
            await app.close();
          }
        });
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );

  it(
    "retries thrown reference summaries once and records terminal unavailable results",
    async () => {
      await withTempStore(async (store) => {
        await withViewerWorkspace(async (workspaceRoot) => {
          mkdirSync(join(workspaceRoot, "docs", "reference", "files"), { recursive: true });
          for (const name of ["retry.md", "failed.md"]) {
            writeFileSync(
              join(workspaceRoot, "docs", "reference", "files", name),
              `# ${name}\n`,
              "utf8",
            );
          }
          commitAll(workspaceRoot, "References");
          const attempts = new Map<string, number>();
          const workflowRunner: ProcedureWorkflowRunner = {
            runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            runReferenceFileSummary(
              input: ReferenceFileSummaryWorkflowInput,
            ): Promise<ReferenceFileSummaryWorkflowOutput> {
              const attempt = (attempts.get(input.file.path) ?? 0) + 1;
              attempts.set(input.file.path, attempt);
              if (input.file.name === "failed.md" || attempt === 1) {
                return Promise.reject(new Error("transient summary failure"));
              }
              return Promise.resolve({
                decision: "summarized",
                summary: "Retry succeeded.",
                unavailable_reason: "",
                read_paths: [input.file.path],
              });
            },
          };
          const events = new WorkspaceEventBus();
          const { app, controlPlane } = createProjectApiTestServer({
            store,
            events,
            workflowRunner,
            workspaceRoot,
          });

          try {
            expect(controlPlane?.startReferenceSummaryRefresh({})).toMatchObject({
              disposition: { kind: "accepted" },
            });
            await controlPlane?.waitForIdle();

            expect([...attempts.values()]).toEqual([2, 2]);
            const index = readReferenceSummaryIndex({ workspaceRoot });
            expect(index.get("docs/reference/files/retry.md")).toMatchObject({
              status: "available",
              summary: "Retry succeeded.",
            });
            expect(index.get("docs/reference/files/failed.md")).toMatchObject({
              status: "unavailable",
              unavailable_reason: "summary_failed",
            });
          } finally {
            await app.close();
          }
        });
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );

  it(
    "does not retry a late target after an active batch persists terminal unavailable",
    async () => {
      await withTempStore(async (store) => {
        await withViewerWorkspace(async (workspaceRoot) => {
          mkdirSync(join(workspaceRoot, "docs", "reference", "files"), { recursive: true });
          const initialPath = "docs/reference/files/initial.md";
          writeFileSync(join(workspaceRoot, ...initialPath.split("/")), "# Initial\n", "utf8");
          commitAll(workspaceRoot, "Initial reference");

          let notifyInitialStarted: (() => void) | undefined;
          const initialStarted = new Promise<void>((resolve) => {
            notifyInitialStarted = resolve;
          });
          let releaseInitial: (() => void) | undefined;
          const initialGate = new Promise<void>((resolve) => {
            releaseInitial = resolve;
          });
          const attempts = new Map<string, number>();
          const workflowRunner: ProcedureWorkflowRunner = {
            runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            async runReferenceFileSummary(
              input: ReferenceFileSummaryWorkflowInput,
            ): Promise<ReferenceFileSummaryWorkflowOutput> {
              attempts.set(input.file.path, (attempts.get(input.file.path) ?? 0) + 1);
              if (input.file.path === initialPath) {
                notifyInitialStarted?.();
                await initialGate;
                return {
                  decision: "summarized",
                  summary: "Initial project notes.",
                  unavailable_reason: "",
                  read_paths: [input.file.path],
                };
              }

              return {
                decision: "unavailable",
                summary: "",
                unavailable_reason: "unsupported_format",
                read_paths: [input.file.path],
              };
            },
          };
          const events = new WorkspaceEventBus();
          const { app, controlPlane } = createProjectApiTestServer({
            store,
            events,
            workflowRunner,
            workspaceRoot,
          });

          try {
            expect(controlPlane?.startReferenceSummaryRefresh({})).toMatchObject({
              disposition: { kind: "accepted" },
            });
            await initialStarted;

            const latePath = "docs/reference/files/late.bin";
            writeFileSync(join(workspaceRoot, ...latePath.split("/")), "opaque\n", "utf8");
            commitAll(workspaceRoot, "Late reference");
            expect(controlPlane?.startReferenceSummaryRefresh({ paths: [latePath] })).toMatchObject(
              { disposition: { kind: "already_running" } },
            );
            expect(controlPlane?.startReferenceSummaryRefresh()).toMatchObject({
              disposition: { kind: "already_running" },
            });

            releaseInitial?.();
            await controlPlane?.waitForIdle();

            expect(attempts.get(initialPath)).toBe(1);
            expect(attempts.get(latePath)).toBe(1);
            expect(readReferenceSummaryIndex({ workspaceRoot }).get(latePath)).toMatchObject({
              status: "unavailable",
              unavailable_reason: "unsupported_format",
            });
          } finally {
            releaseInitial?.();
            await app.close();
          }
        });
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );

  it("manages user skills with command idempotency and skills invalidation", async () => {
    await withTempStore(async (store) => {
      const tempDir = mkdtempSync(join(tmpdir(), "tutti-project-api-skills-"));
      const tuttiHome = join(tempDir, "home");
      const projectId = createProjectId();
      const projectSkillsRoot = getProjectUserSkillsRoot(tuttiHome, projectId);
      const legacyGlobalSkillDirectory = join(tuttiHome, "skills", "legacy-global");
      mkdirSync(legacyGlobalSkillDirectory, { recursive: true });
      writeFileSync(join(legacyGlobalSkillDirectory, "SKILL.md"), skillMd("legacy-global"), "utf8");
      const now = () => new Date("2026-06-02T00:00:00.000Z");
      const events = new WorkspaceEventBus({ now });
      const liveFrames: string[] = [];
      const unsubscribe = events.subscribe((frame) => {
        liveFrames.push(frame);
      });
      const skillArchive = zip([
        { path: "SKILL.md", body: skillMd("read-main-chat") },
        { path: "references/guide.md", body: "Guide" },
        { path: "scripts/run.sh", body: "#!/usr/bin/env bash\necho skill\n", mode: 0o100755 },
        { path: "package.json", body: '{"type":"module"}' },
      ]);
      const staged = stagedUploadFixture({
        purpose: "skill_zip",
        fileName: "read-main-chat.zip",
        content: skillArchive,
        mediaType: "application/zip",
      });
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        projectId,
        store,
        events,
        tuttiHome,
        stagedUploads: [staged],
        now,
      });
      const context = relaySessionContext(relayProjectRef);
      const commandId = createIdempotencyKey();
      const payload = {
        command_id: commandId,
        issued_at: "2026-06-02T00:00:00.000Z",
        payload: {
          upload_id: staged.upload_id,
          file_name: staged.file_name,
          size_bytes: staged.size_bytes,
          sha256: staged.sha256,
          media_type: "application/zip",
        },
      };
      const headers = () => ({
        [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
          relay_session_context: context,
        }),
      });

      try {
        const noSession = await app.inject({ method: "GET", url: "/api/v1/skills" });
        expect(noSession.statusCode).toBe(401);

        const emptyList = await app.inject({
          method: "GET",
          url: "/api/v1/skills",
          headers: headers(),
        });
        expect(emptyList.statusCode).toBe(200);
        expect(emptyList.json()).toEqual({ items: [] });

        const imported = await app.inject({
          method: "POST",
          url: "/api/v1/skills/import",
          headers: headers(),
          payload,
        });
        expect(imported.statusCode, imported.body).toBe(200);
        expect(imported.json()).toMatchObject({
          command_id: commandId,
          disposition: { kind: "created", skill_name: "read-main-chat" },
          result: {
            skill: {
              name: "read-main-chat",
              description: "Read main chat context.",
              source: "user",
              enabled: true,
            },
          },
          invalidates: [{ kind: "skills" }, { kind: "read_state" }, { kind: "bootstrap" }],
        });
        expect(imported.body).toContain("# read-main-chat");
        expect(existsSync(join(projectSkillsRoot, "read-main-chat", "SKILL.md"))).toBe(true);
        expect(existsSync(join(tuttiHome, "skills", "read-main-chat", "SKILL.md"))).toBe(false);
        expect(liveFrames).toHaveLength(1);
        expect(liveFrames[0]).toContain("event: query.invalidate");
        expect(liveFrames[0]).toContain('"kind":"skills"');
        expect(liveFrames[0]).toContain('"kind":"read_state"');
        const readStateAfterImport = await app.inject({
          method: "GET",
          url: "/api/v1/read-state",
          headers: headers(),
        });
        expect(readStateAfterImport.statusCode).toBe(200);
        expect(readStateAfterImport.json()).toMatchObject({
          scopes: {
            skills: { has_unread: true, latest_event_cursor: 1, read_event_cursor: 0 },
          },
        });

        const replay = await app.inject({
          method: "POST",
          url: "/api/v1/skills/import",
          headers: headers(),
          payload,
        });
        expect(replay.statusCode).toBe(200);
        expect(replay.json()).toMatchObject({
          command_id: commandId,
          disposition: { kind: "created", skill_name: "read-main-chat" },
          invalidates: [{ kind: "skills" }, { kind: "read_state" }, { kind: "bootstrap" }],
        });
        expect(replay.json<{ result?: unknown }>().result).toBeUndefined();
        expect(liveFrames).toHaveLength(1);

        const mismatch = await app.inject({
          method: "POST",
          url: "/api/v1/skills/import",
          headers: headers(),
          payload: {
            ...payload,
            payload: {
              ...payload.payload,
              upload_id: createRelayUploadRef(),
              file_name: "read-worklist.zip",
            },
          },
        });
        expect(mismatch.statusCode).toBe(409);
        expect(mismatch.json()).toMatchObject({
          error: { code: "command_replay_mismatch" },
        });

        const list = await app.inject({
          method: "GET",
          url: "/api/v1/skills",
          headers: headers(),
        });
        expect(list.statusCode).toBe(200);
        expect(list.json()).toMatchObject({
          items: [{ name: "read-main-chat", description: "Read main chat context." }],
        });

        const detail = await app.inject({
          method: "GET",
          url: "/api/v1/skills/read-main-chat",
          headers: headers(),
        });
        expect(detail.statusCode).toBe(200);
        expect(detail.json()).toMatchObject({
          skill: {
            name: "read-main-chat",
          },
        });
        expect(detail.body).toContain("# read-main-chat");
        expect(detail.body).not.toContain(tuttiHome);

        const idempotencyRecord =
          store.db
            .prepare<[string], { disposition_json: string }>(
              `
                SELECT disposition_json
                FROM command_idempotency_records
                WHERE command_id = ?
              `,
            )
            .get(commandId) ?? null;
        expect(idempotencyRecord?.disposition_json).toBe(
          JSON.stringify({ kind: "created", skill_name: "read-main-chat" }),
        );
        expect(idempotencyRecord?.disposition_json).not.toContain("Read main chat context");
        expect(idempotencyRecord?.disposition_json).not.toContain(staged.upload_id);

        for (const expected_revision of [undefined, "0".repeat(64)]) {
          const refused = await app.inject({
            method: "POST",
            url: "/api/v1/skills/delete",
            headers: headers(),
            payload: {
              command_id: createIdempotencyKey(),
              issued_at: "2026-06-02T00:00:01.000Z",
              payload: {
                skill_name: "read-main-chat",
                ...(expected_revision ? { expected_revision } : {}),
              },
            },
          });
          expect(refused.statusCode).toBe(409);
          expect(refused.json<{ error: { code: string } }>().error.code).toBe(
            "skill_state_changed",
          );
          expect(existsSync(join(projectSkillsRoot, "read-main-chat", "SKILL.md"))).toBe(true);
        }
        const deleteCommandId = createIdempotencyKey();
        const deleted = await app.inject({
          method: "POST",
          url: "/api/v1/skills/delete",
          headers: headers(),
          payload: {
            command_id: deleteCommandId,
            issued_at: "2026-06-02T00:00:01.000Z",
            payload: {
              skill_name: "read-main-chat",
              expected_revision: detail.json<{ skill: { revision: string } }>().skill.revision,
            },
          },
        });
        expect(deleted.statusCode).toBe(200);
        expect(deleted.json()).toMatchObject({
          disposition: { kind: "deleted", skill_name: "read-main-chat" },
          invalidates: [{ kind: "skills" }, { kind: "read_state" }, { kind: "bootstrap" }],
        });
        expect(liveFrames).toHaveLength(2);

        const missingDetail = await app.inject({
          method: "GET",
          url: "/api/v1/skills/read-main-chat",
          headers: headers(),
        });
        expect(missingDetail.statusCode).toBe(404);
      } finally {
        unsubscribe();
        await app.close();
        rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });

  it(
    "uploads reference images and serves committed image assets",
    async () => {
      await withTempStore(async (store) => {
        await withViewerWorkspace(async (workspaceRoot) => {
          writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
          commitAll(workspaceRoot, "Initial project");
          const staged = stagedUploadFixture({
            purpose: "reference_file",
            fileName: "Mockup.png",
            content: TINY_PNG,
            mediaType: "image/png",
          });
          const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
            store,
            workspaceRoot,
            stagedUploads: [staged],
          });
          const context = relaySessionContext(relayProjectRef);

          try {
            const upload = await app.inject({
              method: "POST",
              url: "/api/v1/references/files",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
              payload: {
                command_id: createIdempotencyKey(),
                issued_at: "2026-05-20T00:00:00.000Z",
                payload: {
                  upload_id: staged.upload_id,
                  file_name: staged.file_name,
                  size_bytes: staged.size_bytes,
                  sha256: staged.sha256,
                  media_type: "image/png",
                },
              },
            });
            expect(upload.statusCode, upload.body).toBe(200);
            const uploadBody = upload.json<{
              result: {
                file: { path: string; category: string; blob_oid: string };
                message: { refs?: { reference_file?: { blob_oid?: string; path?: string } } };
              };
            }>();
            expect(uploadBody.result.file.path).toBe("docs/reference/images/Mockup.png");
            expect(uploadBody.result.file.category).toBe("image");
            expect(uploadBody.result.message.refs?.reference_file?.path).toBe(
              uploadBody.result.file.path,
            );
            expect(uploadBody.result.message.refs?.reference_file?.blob_oid).toBe(
              uploadBody.result.file.blob_oid,
            );

            const asset = await app.inject({
              method: "GET",
              url: `/api/v1/viewer/assets?path=${encodeURIComponent(
                uploadBody.result.file.path,
              )}&variant=thumbnail&v=${encodeURIComponent(uploadBody.result.file.blob_oid)}`,
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
            });
            expect(asset.statusCode).toBe(200);
            expect(asset.headers["content-type"]).toBe("image/webp");
            expect(asset.headers["x-content-type-options"]).toBe("nosniff");
            const thumbnailEtag = `"${uploadBody.result.file.blob_oid}:thumbnail:${REFERENCE_IMAGE_ASSET_CACHE_VERSION}"`;
            expect(asset.headers["etag"]).toBe(thumbnailEtag);
            expect(asset.headers["cache-control"]).toBe("private, max-age=31536000, immutable");
            expect(asset.rawPayload.equals(TINY_PNG)).toBe(false);
            expect(asset.rawPayload.subarray(0, 4).toString("ascii")).toBe("RIFF");

            const notModified = await app.inject({
              method: "GET",
              url: `/api/v1/viewer/assets?path=${encodeURIComponent(
                uploadBody.result.file.path,
              )}&variant=thumbnail&v=${encodeURIComponent(uploadBody.result.file.blob_oid)}`,
              headers: {
                "if-none-match": thumbnailEtag,
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
            });
            expect(notModified.statusCode).toBe(304);
            expect(notModified.headers["etag"]).toBe(thumbnailEtag);
            expect(notModified.body).toBe("");
          } finally {
            await app.close();
          }
        });
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );

  it(
    "commits owned reference paths without consuming unrelated dirty state and rejects invalid staged metadata",
    async () => {
      await withTempStore(async (store) => {
        await withViewerWorkspace(async (workspaceRoot) => {
          writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
          commitAll(workspaceRoot, "Initial project");
          writeFileSync(join(workspaceRoot, "draft.md"), "dirty\n", "utf8");
          const staged = stagedUploadFixture({
            purpose: "reference_file",
            fileName: "brief.md",
            content: Buffer.from("brief\n", "utf8"),
          });
          const invalidStaged = stagedUploadFixture({
            purpose: "reference_file",
            fileName: "invalid.md",
            content: Buffer.from("invalid\n", "utf8"),
          });
          const rejectedStaged = stagedUploadFixture({
            purpose: "reference_file",
            fileName: ".env",
            content: Buffer.from("SECRET=not-persisted\n", "utf8"),
          });
          const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
            store,
            workspaceRoot,
            stagedUploads: [staged, invalidStaged, rejectedStaged],
          });
          const context = relaySessionContext(relayProjectRef);

          try {
            const dirty = await app.inject({
              method: "POST",
              url: "/api/v1/references/files",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
              payload: {
                command_id: createIdempotencyKey(),
                issued_at: "2026-05-20T00:00:00.000Z",
                payload: {
                  upload_id: staged.upload_id,
                  file_name: staged.file_name,
                  size_bytes: staged.size_bytes,
                  sha256: staged.sha256,
                },
              },
            });
            const invalidMetadata = await app.inject({
              method: "POST",
              url: "/api/v1/references/files",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
              payload: {
                command_id: createIdempotencyKey(),
                issued_at: "2026-05-20T00:00:00.000Z",
                payload: {
                  upload_id: invalidStaged.upload_id,
                  file_name: invalidStaged.file_name,
                  size_bytes: invalidStaged.size_bytes,
                  sha256: "sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
                },
              },
            });
            const rejectedContent = await app.inject({
              method: "POST",
              url: "/api/v1/references/files",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
              payload: {
                command_id: createIdempotencyKey(),
                issued_at: "2026-05-20T00:00:00.000Z",
                payload: {
                  upload_id: rejectedStaged.upload_id,
                  file_name: rejectedStaged.file_name,
                  size_bytes: rejectedStaged.size_bytes,
                  sha256: rejectedStaged.sha256,
                },
              },
            });

            expect(dirty.statusCode, dirty.body).toBe(200);
            const dirtyBody = dirty.json<{ result: { file: { path: string } } }>();
            expect(dirtyBody).toMatchObject({ disposition: { kind: "created" } });
            expect(git(workspaceRoot, ["status", "--porcelain=v1", "--", "draft.md"])).toBe(
              "?? draft.md",
            );
            expect(
              git(workspaceRoot, ["ls-tree", "-r", "--name-only", "HEAD", "--", "draft.md"]),
            ).toBe("");
            expect(git(workspaceRoot, ["show", `HEAD:${dirtyBody.result.file.path}`])).toBe(
              "brief",
            );
            expect(invalidMetadata.statusCode).toBe(422);
            expect(invalidMetadata.json()).toMatchObject({
              error: { code: "validation_failed" },
            });
            expect(rejectedContent.statusCode).toBe(422);
            expect(rejectedContent.json()).toMatchObject({
              error: { code: "validation_failed" },
            });
            expect(staged.terminalStatuses).toEqual(["completed"]);
            expect(rejectedStaged.terminalStatuses).toEqual(["aborted"]);
          } finally {
            await app.close();
          }
        });
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );
});

describe("host project API project docs commands", () => {
  it(
    "initializes missing project docs and reports project docs state",
    async () => {
      await withTempStore(async (store) => {
        await withViewerWorkspace(async (workspaceRoot) => {
          writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
          commitAll(workspaceRoot, "Initial project");
          const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
            store,
            workspaceRoot,
            now: () => new Date("2026-05-20T00:00:00.000Z"),
          });
          const context = relaySessionContext(relayProjectRef);

          try {
            const before = await app.inject({
              method: "GET",
              url: "/api/v1/viewer/project-docs",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
            });
            const init = await app.inject({
              method: "POST",
              url: "/api/v1/viewer/project-docs/init",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
              payload: {
                command_id: createIdempotencyKey(),
                issued_at: "2026-05-20T00:00:01.000Z",
                payload: {},
              },
            });
            const after = await app.inject({
              method: "GET",
              url: "/api/v1/viewer/project-docs",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
            });

            expect(before.statusCode).toBe(200);
            const beforeBody = before.json<{ docs: Array<{ doc_key: string; status: string }> }>();
            expect(beforeBody.docs).toEqual(
              expect.arrayContaining([
                expect.objectContaining({ doc_key: "product", status: "missing" }),
                expect.objectContaining({ doc_key: "development", status: "missing" }),
              ]),
            );
            expect(init.statusCode).toBe(200);
            expect(init.json()).toMatchObject({
              disposition: { kind: "created" },
              result: {
                created_paths: ["product.md", "development.md"],
              },
              invalidates: [{ kind: "viewer" }, { kind: "workspace" }, { kind: "bootstrap" }],
            });
            expect(after.statusCode).toBe(200);
            const afterBody = after.json<{ docs: Array<{ doc_key: string; status: string }> }>();
            expect(afterBody.docs).toEqual(
              expect.arrayContaining([
                expect.objectContaining({ doc_key: "product", status: "available" }),
                expect.objectContaining({ doc_key: "development", status: "available" }),
              ]),
            );
            expect(git(workspaceRoot, ["log", "-1", "--format=%B"])).toContain(
              "Initialize project docs",
            );
          } finally {
            await app.close();
          }
        });
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );

  it(
    "starts read-only context sync procedures with minimal trace input",
    async () => {
      await withTempStore(async (store) => {
        await withViewerWorkspace(async (workspaceRoot) => {
          writeFileSync(
            join(workspaceRoot, "README.md"),
            "# Project\nOPENAI_API_KEY=example\n",
            "utf8",
          );
          writeFileSync(join(workspaceRoot, "tech.md"), "# Tech\n", "utf8");
          writeFileSync(
            join(workspaceRoot, "package.json"),
            JSON.stringify(
              {
                scripts: { test: "vitest" },
                dependencies: { "@vitejs/plugin-react": "latest" },
                devDependencies: { vitest: "latest" },
              },
              null,
              2,
            ),
            "utf8",
          );
          mkdirSync(join(workspaceRoot, "src"), { recursive: true });
          mkdirSync(join(workspaceRoot, "docs"), { recursive: true });
          writeFileSync(join(workspaceRoot, "docs", "index.md"), "# Docs home\n", "utf8");
          writeFileSync(
            join(workspaceRoot, "compose.yaml"),
            "services:\n  web:\n    build: .\n",
            "utf8",
          );
          writeFileSync(
            join(workspaceRoot, "src", "index.ts"),
            "export const ok = true;\n",
            "utf8",
          );
          writeFileSync(join(workspaceRoot, ".env"), "API_TOKEN=SECRET\n", "utf8");
          commitAll(workspaceRoot, "Initial docs");
          writeFileSync(join(workspaceRoot, "draft.md"), "uncommitted draft\n", "utf8");
          const observedInputs: ContextSyncWorkflowInput[] = [];
          const workflowRunner: ProcedureWorkflowRunner = {
            runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            runContextSync(input: ContextSyncWorkflowInput): Promise<ContextSyncWorkflowOutput> {
              observedInputs.push(input);
              return Promise.resolve({
                summary: "Existing docs do not need repository-backed updates.",
                updates: [],
              });
            },
          };
          const { app, relayProjectRef, trustedMetadataStore, controlPlane } =
            createProjectApiTestServer({
              store,
              workflowRunner,
              workspaceRoot,
              now: () => new Date("2026-05-20T00:00:00.000Z"),
            });
          const context = relaySessionContext(relayProjectRef);

          try {
            const syncCommandId = createIdempotencyKey();
            const sync = await app.inject({
              method: "POST",
              url: "/api/v1/viewer/project-docs/context-sync",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
              payload: {
                command_id: syncCommandId,
                issued_at: "2026-05-20T00:00:00.000Z",
                payload: {},
              },
            });
            const syncReplay = await app.inject({
              method: "POST",
              url: "/api/v1/viewer/project-docs/context-sync",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
              payload: {
                command_id: syncCommandId,
                issued_at: "2026-05-20T00:00:00.000Z",
                payload: {},
              },
            });
            expect(sync.statusCode, sync.body).toBe(200);
            const syncBody = sync.json<{
              disposition: { kind: string };
              result?: { activity_ref?: string; workflow_ref?: string };
              invalidates?: unknown[];
            }>();
            expect(syncBody).toMatchObject({
              disposition: { kind: "accepted" },
              invalidates: [{ kind: "execution_status" }, { kind: "bootstrap" }],
            });
            expect(syncBody.result?.activity_ref).toMatch(/^act_/u);
            expect(syncBody.result?.workflow_ref).toMatch(/^wf_/u);
            expect(syncReplay.statusCode, syncReplay.body).toBe(200);
            expect(syncReplay.json()).toMatchObject({
              command_id: syncCommandId,
              disposition: { kind: "accepted" },
            });
            expect(syncReplay.json<{ result?: unknown }>().result).toBeUndefined();
            await controlPlane?.waitForIdle();

            expect(observedInputs).toHaveLength(1);
            expect(observedInputs[0]?.workflow_ref).toBe(syncBody.result?.workflow_ref);
            expect(observedInputs[0]?.activity_ref).toBe(syncBody.result?.activity_ref);
            expect(observedInputs[0]?.trigger).toEqual({ kind: "manual" });
            expect(readMainChatMessageWindow(store.db).items).toEqual([]);
          } finally {
            await app.close();
          }
        });
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );

  it(
    "supports explicitly requested documentation tasks without automatic initialization",
    async () => {
      await withTempStore(async (store) => {
        await withViewerWorkspace(async (workspaceRoot) => {
          git(workspaceRoot, ["commit", "--allow-empty", "-m", "Bootstrap empty project"]);
          const observedScratchpadMessages: string[] = [];
          const taskCompileOutputs: TaskCompileWorkflowOutput[] = [
            {
              decision: "needs_human",
              clarification_request_payload: {
                title: "Documentation priority needed",
                summary: "Need a first documentation focus before taskizing.",
                request: "Which baseline context files should be completed first?",
              },
            },
            {
              decision: "ready",
              proposal: {
                modules: [
                  {
                    temp_key: "project_docs",
                    name: "Project Docs",
                  },
                ],
                tasks: [
                  {
                    module_temp_key: "project_docs",
                    title: "Complete initial Product and Tech docs",
                    summary:
                      "Use the empty-repo discussion and clarification answer to complete the first stable docs.",
                    contract: {
                      goal: "Complete initial Product and Tech docs",
                      scope: ["product.md", "tech.md"],
                    },
                  },
                ],
              },
            },
          ];
          let briefCalls = 0;
          const workflowRunner: ProcedureWorkflowRunner = {
            runProjectBriefRefresh() {
              briefCalls += 1;
              return Promise.reject(new Error("No automatic Brief generation"));
            },
            runScratchpadRefresh(input): Promise<ScratchpadRefreshWorkflowOutput> {
              observedScratchpadMessages.push(...input.messages.map((message) => message.text));
              return Promise.resolve({
                decision: "ready",
                scratchpad_snapshot: {
                  topic: "Recipe Planner",
                  background_summary:
                    "The team is starting from an empty repository and wants a local recipe planner for home cooks.",
                  current_consensus: [
                    "Create the baseline context files before implementation",
                    "Treat product and tech details as human-confirmed only when discussed",
                  ],
                  open_questions: ["Which docs should be completed first?"],
                  task_changes: ["Complete Product and Tech docs"],
                },
              });
            },
            runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
              const output = taskCompileOutputs.shift();
              if (output === undefined) {
                return Promise.reject(new Error("unexpected task_compile call"));
              }
              return Promise.resolve(output);
            },
          };
          const { app, relayProjectRef, trustedMetadataStore, controlPlane } =
            createProjectApiTestServer({
              store,
              workflowRunner,
              workspaceRoot,
              now: () => new Date("2026-05-21T00:00:00.000Z"),
            });
          const context = relaySessionContext(relayProjectRef);

          try {
            for (const [index, body] of [
              "We are starting from an empty repository.",
              "The product should be a local recipe planner for home cooks.",
              "Before implementation, create the baseline context files and keep unknown stack choices explicit.",
            ].entries()) {
              const message = await app.inject({
                method: "POST",
                url: "/api/v1/messages",
                headers: {
                  [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                    relay_session_context: context,
                  }),
                },
                payload: {
                  command_id: createIdempotencyKey(),
                  issued_at: `2026-05-21T00:00:0${index}.000Z`,
                  payload: { body },
                },
              });
              expect(message.statusCode, message.body).toBe(200);
            }

            expect(controlPlane?.startScratchpadRefresh().disposition).toEqual({
              kind: "accepted",
            });
            await controlPlane?.waitForIdle();

            const expectedScratchpadMessages = [
              "We are starting from an empty repository.",
              "The product should be a local recipe planner for home cooks.",
              "Before implementation, create the baseline context files and keep unknown stack choices explicit.",
            ];
            expect(observedScratchpadMessages).toHaveLength(1);
            for (const body of expectedScratchpadMessages) {
              expect(observedScratchpadMessages[0]).toContain(body);
            }
            expect(readScratchpadProjection(store.db)).toMatchObject({
              state: "ready",
              topic: "Recipe Planner",
              task_changes: ["Complete Product and Tech docs"],
            });

            const submit = await app.inject({
              method: "POST",
              url: "/api/v1/worklist/submit",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
              payload: {
                command_id: createIdempotencyKey(),
                issued_at: "2026-05-21T00:00:04.000Z",
                payload: {},
              },
            });
            expect(submit.statusCode, submit.body).toBe(200);
            await controlPlane?.waitForIdle();

            const active = await app.inject({
              method: "GET",
              url: "/api/v1/clarifications/active",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
            });
            expect(active.statusCode, active.body).toBe(200);
            expect(active.json()).toMatchObject({
              state: "active",
              round: {
                request_payload: {
                  title: "Documentation priority needed",
                },
              },
            });
            const activeBody = active.json<{
              state: "active";
              thread: { id: string };
              round: { id: string };
            }>();
            const roundId = activeBody.round.id as ClarificationRoundRef;

            const answer = await app.inject({
              method: "POST",
              url: `/api/v1/clarifications/rounds/${roundId}/messages`,
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
              payload: {
                command_id: createIdempotencyKey(),
                issued_at: "2026-05-21T00:00:05.000Z",
                payload: {
                  body: "Complete product.md and tech.md first; structure can stay pending.",
                },
              },
            });
            const roundMessages = await app.inject({
              method: "GET",
              url: `/api/v1/clarifications/rounds/${roundId}/messages`,
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
            });
            expect(answer.statusCode, answer.body).toBe(200);
            expect(roundMessages.statusCode, roundMessages.body).toBe(200);
            const roundMessagesBody = roundMessages.json<{ items: Array<{ body: string }> }>();
            expect(
              roundMessagesBody.items.some(
                (message) =>
                  message.body ===
                  "Complete product.md and tech.md first; structure can stay pending.",
              ),
            ).toBe(true);

            const roundSubmit = await app.inject({
              method: "POST",
              url: `/api/v1/clarifications/rounds/${roundId}/submit`,
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
              payload: {
                command_id: createIdempotencyKey(),
                issued_at: "2026-05-21T00:00:06.000Z",
                payload: {},
              },
            });
            expect(roundSubmit.statusCode, roundSubmit.body).toBe(200);
            await controlPlane?.waitForIdle();

            expect(git(workspaceRoot, ["ls-tree", "-r", "--name-only", "HEAD"])).toBe("");
            const init = await app.inject({
              method: "POST",
              url: "/api/v1/viewer/project-docs/init",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
              payload: {
                command_id: createIdempotencyKey(),
                issued_at: "2026-05-21T00:00:07.000Z",
                payload: {},
              },
            });
            expect(init.statusCode, init.body).toBe(200);
            expect(init.json()).toMatchObject({
              disposition: { kind: "created" },
              result: {
                created_paths: ["product.md", "development.md"],
              },
            });

            const docs = await app.inject({
              method: "GET",
              url: "/api/v1/viewer/project-docs",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
            });
            const productDoc = await app.inject({
              method: "GET",
              url: "/api/v1/viewer/project-docs/product",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
            });
            expect(docs.statusCode, docs.body).toBe(200);
            const docsBody = docs.json<{
              docs: Array<{ doc_key: string; status: string }>;
            }>();
            expect(
              Object.fromEntries(docsBody.docs.map((doc) => [doc.doc_key, doc.status])),
            ).toEqual({
              product: "available",
              development: "available",
            });
            expect(productDoc.statusCode, productDoc.body).toBe(200);
            const productDocBody = productDoc.json<{
              content: { kind: "text"; text: string } | { kind: "omitted" };
            }>();
            expect(productDocBody.content.kind).toBe("text");
            if (productDocBody.content.kind !== "text") {
              throw new Error("expected text product doc");
            }
            expect(productDocBody.content.text).toBe("# Example\n");
            await controlPlane?.waitForIdle();
            expect(briefCalls).toBe(0);
            expect(productDocBody.content.text).not.toContain("To be confirmed");
            expect(readActiveClarificationProjection(store.db)).toEqual({ state: "none" });
            const worklistModules = readWorklistProjection(store.db).modules;
            expect(worklistModules[0]?.module.name).toBe("Project Docs");
            expect(worklistModules[0]?.tasks[0]).toMatchObject({
              title: "Complete initial Product and Tech docs",
              status: "todo",
            });
            expect(git(workspaceRoot, ["log", "-1", "--format=%B"])).toContain(
              "Initialize project docs",
            );
          } finally {
            await app.close();
          }
        });
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );

  it(
    "returns provider and running dispositions for read-only project docs analysis",
    async () => {
      await withTempStore(async (store) => {
        await withViewerWorkspace(async (workspaceRoot) => {
          writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
          commitAll(workspaceRoot, "Initial docs");
          const unconfigured = createProjectApiTestServer({
            store,
            workspaceRoot,
            workflowRunnerResolution: { kind: "not_configured" },
            now: () => new Date("2026-05-20T00:00:00.000Z"),
          });
          const context = relaySessionContext(unconfigured.relayProjectRef);

          try {
            const response = await unconfigured.app.inject({
              method: "POST",
              url: "/api/v1/viewer/project-docs/context-sync",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: unconfigured.trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
              payload: {
                command_id: createIdempotencyKey(),
                issued_at: "2026-05-20T00:00:00.000Z",
                payload: {},
              },
            });

            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({
              disposition: { kind: "provider_not_configured" },
              invalidates: [{ kind: "execution_status" }, { kind: "bootstrap" }],
            });
            expect(readMainChatMessageWindow(store.db).items).toEqual([]);
          } finally {
            await unconfigured.app.close();
          }
        });
      });

      await withTempStore(async (store) => {
        await withViewerWorkspace(async (workspaceRoot) => {
          writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
          commitAll(workspaceRoot, "Initial docs");
          let releaseContextSync: ((output: ContextSyncWorkflowOutput) => void) | undefined;
          const workflowRunner: ProcedureWorkflowRunner = {
            runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            runContextSync(): Promise<ContextSyncWorkflowOutput> {
              return new Promise((resolve) => {
                releaseContextSync = resolve;
              });
            },
          };
          const { app, relayProjectRef, trustedMetadataStore, controlPlane } =
            createProjectApiTestServer({
              store,
              workflowRunner,
              workspaceRoot,
              now: () => new Date("2026-05-20T00:00:00.000Z"),
            });
          const context = relaySessionContext(relayProjectRef);

          try {
            const first = await app.inject({
              method: "POST",
              url: "/api/v1/viewer/project-docs/context-sync",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
              payload: {
                command_id: createIdempotencyKey(),
                issued_at: "2026-05-20T00:00:00.000Z",
                payload: {},
              },
            });
            const second = await app.inject({
              method: "POST",
              url: "/api/v1/viewer/project-docs/context-sync",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: context,
                }),
              },
              payload: {
                command_id: createIdempotencyKey(),
                issued_at: "2026-05-20T00:00:01.000Z",
                payload: {},
              },
            });

            expect(first.statusCode, first.body).toBe(200);
            const firstBody = first.json<{
              result?: { activity_ref?: string };
            }>();
            expect(firstBody.result?.activity_ref).toMatch(/^act_/u);
            expect(second.statusCode, second.body).toBe(200);
            expect(second.json()).toMatchObject({
              disposition: {
                kind: "already_running",
                activity_ref: firstBody.result?.activity_ref,
              },
              invalidates: [{ kind: "execution_status" }, { kind: "bootstrap" }],
            });
            releaseContextSync?.({
              summary: "Repository context sync finished.",
              updates: [],
            });
            await controlPlane?.waitForIdle();
          } finally {
            await app.close();
          }
        });
      });
    },
    GIT_ROUTE_TEST_TIMEOUT_MS,
  );
});

describe("host project API messages routes", () => {
  it("creates one generation-bound Artifact feedback message and replays it after preview changes", async () => {
    await withTempStore(async (store) => {
      const workspaceRoot = mkdtempSync(join(tmpdir(), "tutti-artifact-feedback-route-"));
      mkdirSync(join(workspaceRoot, "public"), { recursive: true });
      writeFileSync(
        join(workspaceRoot, "tutti.artifact.json"),
        JSON.stringify({
          version: 1,
          artifact: {
            title: "Team settings",
            kind: "static",
            root: "public",
            entry: "index.html",
            network: false,
          },
        }),
        "utf8",
      );
      writeFileSync(join(workspaceRoot, "public", "index.html"), "<h1>Team settings</h1>", "utf8");
      const artifactPreviewManager = new ArtifactPreviewManager();
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        store,
        workspaceRoot,
        artifactPreviewManager,
      });
      const context = relaySessionContext(relayProjectRef);
      const sessionHeaders = () => ({
        [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
          relay_session_context: context,
        }),
      });

      try {
        const lease = await app.inject({
          method: "POST",
          url: "/api/v1/artifacts/preview/lease",
          headers: sessionHeaders(),
        });
        expect(lease.statusCode).toBe(204);
        const artifact = await app.inject({
          method: "GET",
          url: "/api/v1/artifacts",
          headers: sessionHeaders(),
        });
        const generation = artifact.json<{
          artifact: { status: "declared"; preview_generation: string };
        }>().artifact.preview_generation;
        const commandId = createIdempotencyKey();
        const payload = {
          command_id: commandId,
          issued_at: "2026-05-13T00:09:59.000Z",
          payload: {
            artifact_feedback: {
              expected_preview_generation: generation,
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
                      state: { disabled: false },
                    },
                    anchor: {
                      version: 1,
                      stable_attributes: { id: "invite-button" },
                      semantic_path: [{ role: "button", accessible_name: "Invite" }],
                      selector_path: [{ root: "document", selector: "#invite-button" }],
                    },
                  },
                },
              ],
            },
          },
        };
        const created = await app.inject({
          method: "POST",
          url: "/api/v1/messages",
          headers: sessionHeaders(),
          payload,
        });
        expect(created.statusCode, created.body).toBe(200);
        const createdPayload = created.json<{
          disposition: { kind: string };
          result: { message: { body: string; refs: Record<string, unknown> } };
        }>();
        expect(createdPayload).toMatchObject({
          disposition: { kind: "created" },
          result: {
            message: {
              refs: {
                artifact_feedback: {
                  kind: "artifact_feedback",
                  preview_generation: generation,
                  artifact_title: "Team settings",
                  annotations: [
                    {
                      comment: "Increase the visual priority of this action.",
                      target: {
                        anchor: {
                          selector_path: [{ root: "document", selector: "#invite-button" }],
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        });
        expect(createdPayload.result.message.body).toContain("Artifact feedback: Team settings");
        expect(createdPayload.result.message.body).not.toContain("selector_path");

        artifactPreviewManager.beginWorkspaceUpdate();
        artifactPreviewManager.settleWorkspaceUpdate({ workspaceRoot });
        const replay = await app.inject({
          method: "POST",
          url: "/api/v1/messages",
          headers: sessionHeaders(),
          payload,
        });
        const replayPayload = replay.json<{ result: unknown }>();
        expect(replayPayload.result).toEqual(createdPayload.result);

        const changed = await app.inject({
          method: "POST",
          url: "/api/v1/messages",
          headers: sessionHeaders(),
          payload: { ...payload, command_id: createIdempotencyKey() },
        });
        expect(changed.json()).toMatchObject({ disposition: { kind: "artifact_changed" } });
        expect(changed.json()).not.toHaveProperty("result");
        expect(readMainChatMessageWindow(store.db).items).toHaveLength(1);
      } finally {
        await app.close();
        rmSync(workspaceRoot, { recursive: true, force: true });
      }
    });
  });

  it("writes main chat messages from trusted session context and reads the timeline", async () => {
    await withTempStore(async (store) => {
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        store,
        now: () => new Date("2026-05-13T00:10:00.000Z"),
      });
      const context = relaySessionContext(relayProjectRef);
      const commandId = createIdempotencyKey();

      try {
        const postRequestId = trustedMetadataStore.stage({
          relay_session_context: context,
        });
        const post = await app.inject({
          method: "POST",
          url: "/api/v1/messages",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: postRequestId,
            "x-tutti-account-ref": createRelayAccountRef(),
          },
          payload: {
            command_id: commandId,
            issued_at: "2026-05-13T00:09:59.000Z",
            payload: {
              body: "Start Phase 4 chat.",
            },
          },
        });

        expect(post.statusCode).toBe(200);
        expect(post.json()).toMatchObject({
          command_id: commandId,
          disposition: { kind: "created" },
          result: {
            message: {
              scope: { kind: "main_chat" },
              author: {
                kind: "human",
                ref: context.account_ref,
                display_name: context.display_name,
                avatar: context.avatar,
              },
              message_kind: "user_text",
              body: "Start Phase 4 chat.",
              created_at: "2026-05-13T00:10:00.000Z",
            },
          },
          invalidates: [
            { kind: "messages", scope: "main_chat" },
            { kind: "read_state" },
            { kind: "bootstrap" },
          ],
        });
        expect(post.body).not.toContain("x-tutti-account-ref");

        const getRequestId = trustedMetadataStore.stage({
          relay_session_context: context,
        });
        const get = await app.inject({
          method: "GET",
          url: "/api/v1/messages",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: getRequestId,
          },
        });

        expect(get.statusCode).toBe(200);
        expect(get.json()).toMatchObject({
          items: [
            {
              author: {
                ref: context.account_ref,
                display_name: context.display_name,
                avatar: context.avatar,
              },
              body: "Start Phase 4 chat.",
            },
          ],
          window: {
            has_older: false,
            has_newer: false,
            limit: 100,
          },
        });

        const idempotencyRecord =
          store.db
            .prepare<[string], { request_hash: string; disposition_json: string }>(
              `
                SELECT request_hash, disposition_json
                FROM command_idempotency_records
                WHERE command_id = ?
              `,
            )
            .get(commandId) ?? null;
        expect(idempotencyRecord).not.toBeNull();
        expect(idempotencyRecord?.request_hash).toMatch(/^sha256:[a-f0-9]{64}$/);
        expect(JSON.parse(idempotencyRecord?.disposition_json ?? "{}")).toMatchObject({
          kind: "created",
          message_id: post.json<{ result: { message: { id: string } } }>().result.message.id,
        });
      } finally {
        await app.close();
      }
    });
  });

  it("replays matching message commands and rejects replay mismatches", async () => {
    await withTempStore(async (store) => {
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        store,
      });
      const context = relaySessionContext(relayProjectRef);
      const commandId = createIdempotencyKey();
      const payload = {
        command_id: commandId,
        issued_at: "2026-05-13T00:09:59.000Z",
        payload: { body: "Idempotent hello." },
      };

      try {
        const first = await app.inject({
          method: "POST",
          url: "/api/v1/messages",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload,
        });
        const replay = await app.inject({
          method: "POST",
          url: "/api/v1/messages",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload,
        });
        const mismatch = await app.inject({
          method: "POST",
          url: "/api/v1/messages",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload: {
            ...payload,
            payload: { body: "Different text." },
          },
        });

        expect(first.statusCode).toBe(200);
        expect(replay.statusCode).toBe(200);
        const replayBody = replay.json<{
          command_id: string;
          disposition: { kind: string };
          result?: unknown;
        }>();
        expect(replayBody).toMatchObject({
          command_id: commandId,
          disposition: { kind: "created" },
        });
        expect(replayBody.result).toEqual(first.json<{ result: unknown }>().result);
        expect(mismatch.statusCode).toBe(409);
        const mismatchBody = mismatch.json<{ error: { code: string } }>();
        expect(mismatchBody).toMatchObject({
          error: {
            code: "command_replay_mismatch",
          },
        });

        const window = await app.inject({
          method: "GET",
          url: "/api/v1/messages",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });
        const windowBody = window.json<{ items: unknown[] }>();
        expect(windowBody.items).toHaveLength(1);
      } finally {
        await app.close();
      }
    });
  });

  it("reads durable Chat status only through trusted project authority", async () => {
    await withTempStore(async (store) => {
      const message = createMainChatMessage(store.db, {
        body: "@tenso private-question",
        author: { kind: "human" },
      });
      insertChatRequest(store.db, message.id, "2026-09-17T00:00:00.000Z");
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({ store });
      try {
        const url = `/api/v1/chat-requests/${message.id}`;
        expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
        const response = await app.inject({
          method: "GET",
          url,
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: relaySessionContext(relayProjectRef),
            }),
          },
        });
        expect(response.statusCode).toBe(200);
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(response.json()).toMatchObject({
          operation: { kind: "chat_answer", ref: message.id },
          status: "queued",
          revision: 1,
        });
        expect(response.body).not.toContain("private-question");
        expect(
          (
            await app.inject({
              method: "GET",
              url,
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: relaySessionContext(createRelayProjectRef()),
                }),
              },
            })
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await app.inject({
              method: "GET",
              url: "/api/v1/chat-requests/not-a-message",
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: relaySessionContext(relayProjectRef),
                }),
              },
            })
          ).statusCode,
        ).toBe(400);
        const absent = createMainChatMessage(store.db, {
          body: "ordinary discussion",
          author: { kind: "human" },
        });
        expect(
          (
            await app.inject({
              method: "GET",
              url: `/api/v1/chat-requests/${absent.id}`,
              headers: {
                [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                  relay_session_context: relaySessionContext(relayProjectRef),
                }),
              },
            })
          ).statusCode,
        ).toBe(404);
      } finally {
        await app.close();
      }
    });
  });

  it("hands newly created @tenso messages to the chat assistant without replay duplication", async () => {
    await withTempStore(async (store) => {
      const triggeredBodies: string[] = [];
      const chatAssistant: ReadOnlyChatAssistantHandle = {
        register() {},
        enqueue(input) {
          triggeredBodies.push(input.message.body);
          return { triggered: input.message.body.includes("@tenso") };
        },
        async waitForIdle() {},
        stopAccepting() {},
      };
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        store,
        chatAssistant,
      });
      const context = relaySessionContext(relayProjectRef);
      const commandId = createIdempotencyKey();
      const payload = {
        command_id: commandId,
        issued_at: "2026-05-13T00:09:59.000Z",
        payload: { body: "@tenso 这个项目入口在哪里？" },
      };

      try {
        const first = await app.inject({
          method: "POST",
          url: "/api/v1/messages",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload,
        });
        const replay = await app.inject({
          method: "POST",
          url: "/api/v1/messages",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload,
        });

        expect(first.statusCode).toBe(200);
        expect(replay.statusCode).toBe(200);
        expect(triggeredBodies).toEqual(["@tenso 这个项目入口在哪里？"]);
      } finally {
        await app.close();
      }
    });
  });

  it("hands newly created clarification-round @tenso messages to the chat assistant without replay duplication", async () => {
    await withTempStore(async (store) => {
      const triggered: Array<{ body: string; scope: string }> = [];
      const chatAssistant: ReadOnlyChatAssistantHandle = {
        register() {},
        enqueue(input) {
          triggered.push({ body: input.message.body, scope: input.message.scope.kind });
          return { triggered: input.message.body.includes("@tenso") };
        },
        async waitForIdle() {},
        stopAccepting() {},
      };
      const opened = openTaskCompileClarificationRound(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        request_payload: {
          title: "Clarify MVP login",
          summary: "Need to decide the first login path.",
          request: "Which login path should be implemented first?",
        },
        now: () => new Date("2026-05-13T00:10:00.000Z"),
      });
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        store,
        chatAssistant,
        workflowRunnerResolution: { kind: "not_configured" },
      });
      const context = relaySessionContext(relayProjectRef);
      const commandId = createIdempotencyKey();
      const payload = {
        command_id: commandId,
        issued_at: "2026-05-13T00:10:01.000Z",
        payload: { body: "@tenso 这里还缺什么信息？" },
      };

      try {
        const first = await app.inject({
          method: "POST",
          url: `/api/v1/clarifications/rounds/${opened.round.id}/messages`,
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload,
        });
        const replay = await app.inject({
          method: "POST",
          url: `/api/v1/clarifications/rounds/${opened.round.id}/messages`,
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload,
        });

        expect(first.statusCode, first.body).toBe(200);
        expect(replay.statusCode, replay.body).toBe(200);
        expect(triggered).toEqual([
          { body: "@tenso 这里还缺什么信息？", scope: "clarification_round" },
        ]);
      } finally {
        await app.close();
      }
    });
  });

  it("validates message command payload and timeline cursors", async () => {
    await withTempStore(async (store) => {
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        store,
      });
      const context = relaySessionContext(relayProjectRef);

      try {
        const empty = await app.inject({
          method: "POST",
          url: "/api/v1/messages",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload: {
            command_id: createIdempotencyKey(),
            issued_at: "2026-05-13T00:09:59.000Z",
            payload: { body: "   " },
          },
        });
        const conflictingCursors = await app.inject({
          method: "GET",
          url: "/api/v1/messages?before=abc&after=def",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });
        const invalidCursor = await app.inject({
          method: "GET",
          url: "/api/v1/messages?before=abc",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });

        expect(empty.statusCode).toBe(422);
        expect(empty.json()).toMatchObject({
          error: { code: "validation_failed" },
        });
        expect(conflictingCursors.statusCode).toBe(400);
        expect(conflictingCursors.json()).toMatchObject({
          error: { code: "bad_request" },
        });
        expect(invalidCursor.statusCode).toBe(400);
        expect(invalidCursor.json()).toMatchObject({
          error: { code: "bad_request" },
        });
      } finally {
        await app.close();
      }
    });
  });

  it("streams replayed message.created events and connection.ready over direct Host SSE", async () => {
    await withTempStore(async (store) => {
      const events = new WorkspaceEventBus({
        now: () => new Date("2026-05-13T00:10:00.000Z"),
        initialCursor: "cursor-0",
        createEventId: () => "evt-message-1",
      });
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        store,
        events,
        now: () => new Date("2026-05-13T00:10:00.000Z"),
      });
      const context = relaySessionContext(relayProjectRef);

      try {
        const create = await app.inject({
          method: "POST",
          url: "/api/v1/messages",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload: {
            command_id: createIdempotencyKey(),
            issued_at: "2026-05-13T00:09:59.000Z",
            payload: { body: "SSE hello." },
          },
        });
        expect(create.statusCode).toBe(200);

        await app.listen({ host: "127.0.0.1", port: 0 });
        const address = app.server.address();
        if (address === null || typeof address === "string") {
          throw new Error("expected TCP server address");
        }

        const streamText = await readStreamUntil({
          url: `http://127.0.0.1:${address.port}/api/v1/events?after=cursor-0`,
          marker: "event: connection.ready",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });

        expect(streamText).toContain("event: message.created");
        expect(streamText).toContain("id: evt-message-1");
        expect(streamText).toContain("SSE hello.");
        expect(streamText).toContain("event: connection.ready");
        expect(streamText).toContain('"status":"replayed"');
        expect(streamText).toContain('"replayed_event_count":1');
      } finally {
        await app.close();
      }
    });
  });
});

describe("host project API provider model routes", () => {
  it("allows only owners to discover and idempotently update the default model", async () => {
    await withTempStore(async (store) => {
      const events = new WorkspaceEventBus({
        now: () => new Date("2026-08-17T00:00:00.000Z"),
      });
      let discoveryCalls = 0;
      let updateCalls = 0;
      const providerModel: NonNullable<HostProjectApiRouteOptions["providerModel"]> = {
        discover: () => {
          discoveryCalls += 1;
          return Promise.resolve({ status: "available", models: ["model-a", "model-b"] });
        },
        update: (payload) => {
          updateCalls += 1;
          expect(payload).toEqual({
            default_model: "model-b",
            expected_default_model: "model-a",
          });
          return Promise.resolve({
            disposition: { kind: "updated" },
            provider_config: {
              status: "configured",
              provider: "openai",
              auth_kind: "api_key",
              redacted_key: "sk-proj...CRET",
              default_model: "model-b",
              validated_at: "2026-08-17T00:00:00.000Z",
            },
          });
        },
      };
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        store,
        events,
        providerModel,
      });
      const owner = relaySessionContext(relayProjectRef, "owner");
      const member = relaySessionContext(relayProjectRef, "member");
      const commandId = createIdempotencyKey();
      const payload = {
        command_id: commandId,
        issued_at: "2026-08-17T00:00:00.000Z",
        payload: {
          default_model: "model-b",
          expected_default_model: "model-a",
        },
      };

      try {
        const discovery = await app.inject({
          method: "GET",
          url: "/api/v1/provider/models",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: owner,
            }),
          },
        });
        const update = await app.inject({
          method: "POST",
          url: "/api/v1/provider/default-model",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: owner,
            }),
          },
          payload,
        });
        const replay = await app.inject({
          method: "POST",
          url: "/api/v1/provider/default-model",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: owner,
            }),
          },
          payload,
        });
        const memberDiscovery = await app.inject({
          method: "GET",
          url: "/api/v1/provider/models",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: member,
            }),
          },
        });
        const memberUpdate = await app.inject({
          method: "POST",
          url: "/api/v1/provider/default-model",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: member,
            }),
          },
          payload: {
            ...payload,
            command_id: createIdempotencyKey(),
          },
        });

        expect(discovery.statusCode).toBe(200);
        expect(discovery.json()).toEqual({
          status: "available",
          models: ["model-a", "model-b"],
        });
        expect(update.statusCode).toBe(200);
        expect(update.json()).toEqual({
          command_id: commandId,
          disposition: { kind: "updated" },
          invalidates: [{ kind: "provider_config" }, { kind: "workspace" }, { kind: "bootstrap" }],
        });
        expect(replay.json()).toEqual(update.json());
        expect(memberDiscovery.statusCode).toBe(403);
        expect(memberUpdate.statusCode).toBe(403);
        expect(discoveryCalls).toBe(1);
        expect(updateCalls).toBe(1);
        const replayedEvents = events.replayAfter("workspace_sse_cursor_0");
        expect(replayedEvents.status).toBe("replayed");
        expect(replayedEvents.frames.map((frame) => frame.frame).join("\n")).toContain(
          "event: provider_config.changed",
        );
      } finally {
        await app.close();
      }
    });
  });

  it("rejects untrimmed model names before calling the provider service", async () => {
    await withTempStore(async (store) => {
      let updateCalls = 0;
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        store,
        providerModel: {
          discover: () => Promise.resolve({ status: "unavailable", reason: "model_list_empty" }),
          update: () => {
            updateCalls += 1;
            return Promise.resolve({ disposition: { kind: "unchanged" } });
          },
        },
      });
      const owner = relaySessionContext(relayProjectRef, "owner");

      try {
        const response = await app.inject({
          method: "POST",
          url: "/api/v1/provider/default-model",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: owner,
            }),
          },
          payload: {
            command_id: createIdempotencyKey(),
            issued_at: "2026-08-17T00:00:00.000Z",
            payload: {
              default_model: " model-b ",
              expected_default_model: "model-a",
            },
          },
        });

        expect(response.statusCode).toBe(400);
        expect(updateCalls).toBe(0);
      } finally {
        await app.close();
      }
    });
  });
});

describe("host project API collaboration query routes", () => {
  it("returns provider config and bootstrap Phase 4 snapshots", async () => {
    await withTempStore(async (store) => {
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        store,
        now: () => new Date("2026-05-13T00:10:00.000Z"),
      });
      const context = relaySessionContext(relayProjectRef);

      try {
        const create = await app.inject({
          method: "POST",
          url: "/api/v1/messages",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload: {
            command_id: createIdempotencyKey(),
            issued_at: "2026-05-13T00:09:59.000Z",
            payload: { body: "Bootstrap me." },
          },
        });
        const provider = await app.inject({
          method: "GET",
          url: "/api/v1/provider/config",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });
        const bootstrap = await app.inject({
          method: "GET",
          url: "/api/v1/bootstrap",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });

        expect(create.statusCode).toBe(200);
        expect(provider.statusCode).toBe(200);
        expect(provider.json()).toMatchObject({
          status: "configured",
          provider: "openai",
          redacted_key: "sk-proj...CRET",
        });
        expect(bootstrap.statusCode).toBe(200);
        expect(bootstrap.json()).toMatchObject({
          provider_config: {
            status: "configured",
            provider: "openai",
          },
          snapshots: {
            main_chat: {
              items: [{ body: "Bootstrap me." }],
              window: { limit: 100 },
            },
            scratchpad: {
              state: "empty",
              receipts: [],
            },
            worklist: {
              modules: [],
            },
            execution_status: {
              status: "idle",
              updated_at: "2026-05-13T00:10:00.000Z",
            },
          },
        });
      } finally {
        await app.close();
      }
    });
  });

  it("omits Standalone chat and read state from the Feishu bootstrap", async () => {
    await withTempStore(async (store) => {
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        store,
        surfaceProfile: { kind: "feishu", version: 1 },
        now: () => new Date("2026-05-13T00:10:00.000Z"),
      });

      try {
        const response = await app.inject({
          method: "GET",
          url: "/api/v1/bootstrap",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              feishu_platform_session_context: feishuPlatformSessionContext(relayProjectRef),
            }),
          },
        });
        const body: { snapshots: Record<string, unknown> } = response.json();

        expect(response.statusCode).toBe(200);
        expect(body.snapshots).toMatchObject({
          scratchpad: { state: "empty" },
          worklist: { modules: [] },
          execution_status: { status: "idle" },
        });
        expect(body.snapshots).not.toHaveProperty("main_chat");
        expect(body.snapshots).not.toHaveProperty("read_state");
      } finally {
        await app.close();
      }
    });
  });

  it("allows only trusted Feishu metadata to read the Project and Work projections", async () => {
    await withTempStore(async (store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "feishu", name: "Feishu" }],
          tasks: [
            {
              module_temp_key: "feishu",
              title: "Read the project surface",
              summary: "Exercise the E.3 read-only projection routes.",
              contract: {
                goal: "Read the project surface",
                scope: ["Project", "Work"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-13T00:09:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        store,
        surfaceProfile: { kind: "feishu", version: 1 },
        now: () => new Date("2026-05-13T00:10:00.000Z"),
      });

      try {
        for (const url of [
          "/api/v1/scratchpad",
          "/api/v1/worklist",
          "/api/v1/execution-status",
          `/api/v1/tasks/${taskId}/detail`,
          `/api/v1/tasks/${taskId}/run-results?limit=5`,
        ]) {
          const response = await app.inject({
            method: "GET",
            url,
            headers: {
              [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                feishu_platform_session_context: feishuPlatformSessionContext(relayProjectRef),
              }),
            },
          });
          expect(response.statusCode, url).toBe(200);
        }

        const mixed = await app.inject({
          method: "GET",
          url: "/api/v1/worklist",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: relaySessionContext(relayProjectRef),
              feishu_platform_session_context: feishuPlatformSessionContext(relayProjectRef),
            }),
          },
        });
        expect(mixed.statusCode).toBe(403);
        expect(mixed.json()).toMatchObject({ error: { code: "forbidden" } });
      } finally {
        await app.close();
      }
    });
  });

  it("returns empty scratchpad, worklist, and idle execution status projections", async () => {
    await withTempStore(async (store) => {
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        store,
        now: () => new Date("2026-05-13T00:10:00.000Z"),
      });
      const context = relaySessionContext(relayProjectRef);

      try {
        const scratchpad = await app.inject({
          method: "GET",
          url: "/api/v1/scratchpad",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });
        const worklist = await app.inject({
          method: "GET",
          url: "/api/v1/worklist",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });
        const executionStatus = await app.inject({
          method: "GET",
          url: "/api/v1/execution-status",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });

        expect(scratchpad.statusCode).toBe(200);
        expect(scratchpad.json()).toMatchObject({
          id: "current",
          state: "empty",
          current_consensus: [],
          receipts: [],
        });
        expect(worklist.statusCode).toBe(200);
        expect(worklist.json()).toEqual({ modules: [] });
        expect(executionStatus.statusCode).toBe(200);
        expect(executionStatus.json()).toEqual({
          status: "idle",
          summary: "Idle",
          updated_at: "2026-05-13T00:10:00.000Z",
        });
      } finally {
        await app.close();
      }
    });
  });

  it("manually schedules the next Worklist task with run-now", async () => {
    await withTempStore(async (store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "run", name: "Run" }],
          tasks: [
            {
              module_temp_key: "run",
              title: "Implement first run task",
              summary: "Exercise the manual scheduler.",
              contract: {
                goal: "Implement first run task",
                scope: ["scheduler"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-25T00:00:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }
      const observedTasks: string[] = [];
      const { app, relayProjectRef, trustedMetadataStore, controlPlane } =
        createProjectApiTestServer({
          store,
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask(input) {
                observedTasks.push(input.task.id);
                return Promise.resolve({
                  result_kind: "finished",
                  outcome: "completed",
                  summary: "Task implemented.",
                  checks: "passed",
                  docs: "checked_no_change",
                  changed_paths: ["src/main.ts"],
                  promotion: {
                    status: "promoted",
                    summary: "Fast-forwarded mainline.",
                    commit_oid: "1234567890abcdef",
                  },
                });
              },
            },
          },
          now: () => new Date("2026-05-25T00:01:00.000Z"),
        });
      const context = relaySessionContext(relayProjectRef);

      try {
        const response = await app.inject({
          method: "POST",
          url: "/api/v1/scheduler/run-now",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload: {
            command_id: createIdempotencyKey(),
            issued_at: "2026-05-25T00:01:00.000Z",
            payload: {},
          },
        });

        expect(response.statusCode, response.body).toBe(200);
        const body = response.json<{
          disposition: {
            kind: string;
            task_id: string;
            queued_task_ids: string[];
          };
          invalidates: unknown[];
        }>();
        expect(body.disposition).toMatchObject({
          kind: "scheduled",
          task_id: taskId,
          queued_task_ids: [taskId],
        });
        expect(body.invalidates).toEqual(
          expect.arrayContaining([
            { kind: "worklist" },
            { kind: "task", task_id: taskId },
            { kind: "execution_status" },
          ]),
        );
        expect(body).toMatchObject({
          disposition: {
            kind: "scheduled",
            task_id: taskId,
            queued_task_ids: [taskId],
          },
        });

        await controlPlane?.waitForIdle();

        expect(observedTasks).toEqual([taskId]);
        expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
          id: taskId,
          status: "done",
        });
        expect(readTaskDetailProjection(store.db, taskId)?.detail.result).toMatchObject({
          result_kind: "finished",
          outcome: "completed",
          summary: "Task implemented.",
          checks: "passed",
          docs: "checked_no_change",
          changed_paths: ["src/main.ts"],
          promotion: {
            status: "promoted",
          },
        });
        expect(readTaskRunResultsPage(store.db, taskId)?.items).toMatchObject([
          {
            result_kind: "finished",
            outcome: "completed",
            summary: "Task implemented.",
          },
        ]);
      } finally {
        await app.close();
      }
    });
  });

  it("retries the latest failed Task with CAS, lineage, and shared invalidations", async () => {
    await withTempStore(async (store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "retry", name: "Retry" }],
          tasks: [
            {
              module_temp_key: "retry",
              title: "Recover failed task",
              summary: "Exercise manual Retry.",
              contract: { goal: "Recover failed task", scope: ["src"] },
            },
          ],
        },
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }
      const failedActivityRef = createActivityRef();
      markTaskRunStarted(store.db, { task_id: taskId, activity_ref: failedActivityRef });
      const failed = recordRunResult(store.db, {
        activity_ref: failedActivityRef,
        task_id: taskId,
        run_lineage: { kind: "initial", attempt: 1 },
        result: {
          result_kind: "failed",
          summary: "Checks failed.",
          error_code: "checks_failed",
          retryable: false,
          promotion: { status: "not_attempted", summary: "No checkpoint was created." },
        },
      });
      const observed: RunPipelineInput[] = [];
      const { app, relayProjectRef, trustedMetadataStore, controlPlane } =
        createProjectApiTestServer({
          store,
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask(input) {
                observed.push(input);
                return Promise.resolve({
                  result_kind: "finished",
                  outcome: "completed",
                  summary: "Recovered without repository changes.",
                  checks: "skipped",
                  checks_skipped_reason: "No repository changes were required.",
                  docs: "checked_no_change",
                  changed_paths: [],
                  promotion: { status: "not_attempted", summary: "No checkpoint required." },
                });
              },
            },
          },
        });
      const context = relaySessionContext(relayProjectRef, "member");

      try {
        const commandId = createIdempotencyKey();
        const response = await app.inject({
          method: "POST",
          url: `/api/v1/tasks/${taskId}/retry`,
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload: {
            command_id: commandId,
            issued_at: "2026-08-20T01:00:00.000Z",
            payload: { expected_latest_run_result_id: failed.run_result.id },
          },
        });

        expect(response.statusCode, response.body).toBe(200);
        const responseBody = response.json<{
          command_id: string;
          disposition: Record<string, unknown>;
          invalidates: unknown[];
        }>();
        expect(responseBody).toMatchObject({
          command_id: commandId,
          disposition: {
            kind: "accepted",
            task_id: taskId,
            retried_run_result_id: failed.run_result.id,
          },
        });
        expect(responseBody.invalidates).toEqual(
          expect.arrayContaining([
            { kind: "messages", scope: "main_chat" },
            { kind: "worklist" },
            { kind: "task", task_id: taskId },
            { kind: "task_detail", task_id: taskId },
            { kind: "task_run_results", task_id: taskId },
            { kind: "execution_status" },
            { kind: "project_timeline" },
          ]),
        );
        await controlPlane?.waitForIdle();
        expect(observed).toHaveLength(1);
        expect(observed[0]?.run_lineage).toEqual({
          kind: "retry",
          attempt: 2,
          parent_activity_ref: failedActivityRef,
          root_activity_ref: failedActivityRef,
        });
        expect(observed[0]?.correction_context).toMatchObject({
          previous_provider_result: { decision: "failed", summary: "Checks failed." },
          reason_code: "checks_failed",
        });
        expect(readTaskRunResultsPage(store.db, taskId)?.items).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: failed.run_result.id, retry_action: "retried" }),
          ]),
        );
      } finally {
        await app.close();
      }
    });
  });

  it("records explicit no-repo-change Run completion through run-now", async () => {
    await withTempStore(async (store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "run", name: "Run" }],
          tasks: [
            {
              module_temp_key: "run",
              title: "Delete temporary trigger file",
              summary: "Exercise a task with no repository candidate changes.",
              contract: {
                goal: "Delete an external temporary trigger file.",
                scope: ["The task does not require repository file changes."],
              },
            },
          ],
        },
        now: () => new Date("2026-05-25T00:00:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }
      const observedTasks: string[] = [];
      const { app, relayProjectRef, trustedMetadataStore, controlPlane } =
        createProjectApiTestServer({
          store,
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask(input) {
                observedTasks.push(input.task.id);
                return Promise.resolve({
                  result_kind: "finished",
                  outcome: "completed",
                  summary: "Removed the external temporary trigger file.",
                  checks: "skipped",
                  docs: "checked_no_change",
                  skip_reason_code: "validation_not_applicable",
                  skip_reason_summary: "No repository validation was required for this task.",
                  changed_paths: [],
                  promotion: {
                    status: "not_attempted",
                    reason_code: "no_repo_changes_required",
                    summary: "No repository candidate changes were required for this task.",
                  },
                });
              },
            },
          },
          now: () => new Date("2026-05-25T00:01:00.000Z"),
        });
      const context = relaySessionContext(relayProjectRef);

      try {
        const response = await app.inject({
          method: "POST",
          url: "/api/v1/scheduler/run-now",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload: {
            command_id: createIdempotencyKey(),
            issued_at: "2026-05-25T00:01:00.000Z",
            payload: {},
          },
        });

        expect(response.statusCode, response.body).toBe(200);
        expect(
          response.json<{ disposition: { kind: string; task_id: string } }>().disposition,
        ).toMatchObject({
          kind: "scheduled",
          task_id: taskId,
        });

        await controlPlane?.waitForIdle();

        expect(observedTasks).toEqual([taskId]);
        expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
          id: taskId,
          status: "done",
        });
        expect(readTaskDetailProjection(store.db, taskId)?.detail.result).toMatchObject({
          result_kind: "finished",
          outcome: "completed",
          summary: "Removed the external temporary trigger file.",
          checks: "skipped",
          docs: "checked_no_change",
          skip_reason_code: "validation_not_applicable",
          changed_paths: [],
          promotion: {
            status: "not_attempted",
            reason_code: "no_repo_changes_required",
          },
        });
      } finally {
        await app.close();
      }
    });
  });

  it("schedules a Run even when the project workspace is dirty", async () => {
    await withTempStore(async (store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "run", name: "Run" }],
          tasks: [
            {
              module_temp_key: "run",
              title: "Continue dirty workspace task",
              summary: "Should run on the persistent dirty project workspace.",
              contract: {
                goal: "Continue from the existing project workspace state.",
                scope: [],
              },
            },
          ],
        },
        now: () => new Date("2026-05-25T00:00:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }
      const observedTasks: string[] = [];
      const { app, relayProjectRef, trustedMetadataStore, controlPlane } =
        createProjectApiTestServer({
          store,
          mainlineClean: false,
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask(input) {
                observedTasks.push(input.task.id);
                return Promise.resolve({
                  result_kind: "finished",
                  outcome: "completed",
                  summary: "Continued from the dirty project workspace.",
                  checks: "skipped",
                  docs: "checked_no_change",
                  skip_reason_code: "validation_not_applicable",
                  skip_reason_summary: "No repository validation was required for this fixture.",
                  changed_paths: [],
                  promotion: {
                    status: "not_attempted",
                    reason_code: "no_repo_changes_required",
                    summary: "No repository candidate changes were required for this fixture.",
                  },
                });
              },
            },
          },
        });
      const context = relaySessionContext(relayProjectRef);

      try {
        const response = await app.inject({
          method: "POST",
          url: "/api/v1/scheduler/run-now",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload: {
            command_id: createIdempotencyKey(),
            issued_at: "2026-05-25T00:01:00.000Z",
            payload: {},
          },
        });

        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({
          disposition: {
            kind: "scheduled",
            task_id: taskId,
          },
        });
        await controlPlane?.waitForIdle();
        expect(observedTasks).toEqual([taskId]);
        expect(readWorklistProjection(store.db).modules[0]?.tasks[0]?.status).toBe("done");
      } finally {
        await app.close();
      }
    });
  });

  it("returns task, task detail, and run result projections", async () => {
    await withTempStore(async (store) => {
      const moduleId = createTaskModuleId();
      const taskId = createTaskId();
      const workflowRef = createWorkflowInvocationRef();
      const activityRef = createActivityRef();
      const runResultId = createRunResultId();
      const eventRef = createEventRef();

      store.db
        .prepare<[string, string, string, number, string, string]>(
          `
            INSERT INTO task_modules (
              id, name, summary, sort_order, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?)
          `,
        )
        .run(
          moduleId,
          "Collaboration Core",
          "State routes.",
          1,
          "2026-05-13T00:00:00.000Z",
          "2026-05-13T00:01:00.000Z",
        );
      store.db
        .prepare<[string, string, string, string, string, number, string, string, string]>(
          `
            INSERT INTO tasks (
              id,
              module_id,
              title,
              summary,
              status,
              sort_order,
              created_from_workflow_ref,
              created_at,
              updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `,
        )
        .run(
          taskId,
          moduleId,
          "Expose query routes",
          "Return repository projections.",
          "done",
          2,
          workflowRef,
          "2026-05-13T00:01:00.000Z",
          "2026-05-13T00:02:00.000Z",
        );
      store.db
        .prepare<[string, string, string, string, string]>(
          `
            INSERT INTO task_details (
              task_id,
              contract_json,
              result_json,
              frozen_contract_since_activity_ref,
              updated_at
            )
            VALUES (?, ?, ?, ?, ?)
          `,
        )
        .run(
          taskId,
          JSON.stringify({
            goal: "Expose query routes",
            scope: ["worklist"],
          }),
          JSON.stringify({
            latest_run_result_id: runResultId,
            result_kind: "finished",
            outcome: "completed",
            summary: "Routes complete.",
            checks: "passed",
            docs: "updated",
          }),
          activityRef,
          "2026-05-13T00:03:00.000Z",
        );
      store.db
        .prepare<[string, string, string, string, string, string, string, string]>(
          `
            INSERT INTO run_results (
              id,
              activity_ref,
              task_id,
              source_event_ref,
              run_lineage_json,
              result_kind,
              result_json,
              created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `,
        )
        .run(
          runResultId,
          activityRef,
          taskId,
          eventRef,
          JSON.stringify({ attempt: 1, kind: "initial" }),
          "finished",
          JSON.stringify({
            outcome: "completed",
            summary: "Routes complete.",
            checks: "passed",
            docs: "updated",
          }),
          "2026-05-13T00:04:00.000Z",
        );
      store.db
        .prepare<[string, string]>("UPDATE tasks SET latest_run_result_id = ? WHERE id = ?")
        .run(runResultId, taskId);

      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        store,
      });
      const context = relaySessionContext(relayProjectRef);

      try {
        const worklist = await app.inject({
          method: "GET",
          url: "/api/v1/worklist",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });
        const task = await app.inject({
          method: "GET",
          url: `/api/v1/tasks/${taskId}`,
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });
        const detail = await app.inject({
          method: "GET",
          url: `/api/v1/tasks/${taskId}/detail`,
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });
        const runResults = await app.inject({
          method: "GET",
          url: `/api/v1/tasks/${taskId}/run-results`,
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });

        expect(worklist.statusCode).toBe(200);
        expect(worklist.json()).toMatchObject({
          modules: [
            {
              module: { id: moduleId, name: "Collaboration Core" },
              tasks: [{ id: taskId, latest_run_result_id: runResultId }],
            },
          ],
        });
        expect(task.statusCode).toBe(200);
        expect(task.json()).toMatchObject({
          id: taskId,
          title: "Expose query routes",
          latest_run_result_id: runResultId,
        });
        expect(detail.statusCode).toBe(200);
        expect(detail.json()).toMatchObject({
          detail: {
            task_id: taskId,
            contract: {
              goal: "Expose query routes",
            },
            result: {
              latest_run_result_id: runResultId,
              summary: "Routes complete.",
            },
          },
        });
        expect(runResults.statusCode).toBe(200);
        expect(runResults.json()).toMatchObject({
          items: [
            {
              id: runResultId,
              activity_ref: activityRef,
              result_kind: "finished",
              summary: "Routes complete.",
            },
          ],
          page: {
            has_more: false,
            limit: 100,
          },
        });
      } finally {
        await app.close();
      }
    });
  });

  it("runs worklist submit through the control plane without a manual Scratchpad refresh route", async () => {
    await withTempStore(async (store) => {
      const taskCompileOutputs: TaskCompileWorkflowOutput[] = [
        {
          decision: "ready",
          proposal: {
            modules: [{ temp_key: "procedure_core", name: "Procedure Core" }],
            tasks: [
              {
                module_temp_key: "procedure_core",
                title: "Compile Worklist",
                summary: "Convert Scratchpad into tasks.",
                contract: {
                  goal: "Compile Worklist",
                  scope: ["task_compile"],
                },
              },
            ],
          },
        },
      ];
      const workflowRunner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.resolve({
            decision: "ready",
            scratchpad_snapshot: {
              topic: "Procedure Core",
              background_summary: "Phase 5 is ready.",
              current_consensus: ["Start with Procedure Core"],
              open_questions: [],
              task_changes: ["Compile Worklist"],
            },
          });
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          const output = taskCompileOutputs.shift();
          if (output === undefined) {
            return Promise.reject(new Error("unexpected task_compile call"));
          }
          return Promise.resolve(output);
        },
      };
      const { app, relayProjectRef, trustedMetadataStore, controlPlane } =
        createProjectApiTestServer({
          store,
          workflowRunner,
          now: () => new Date("2026-05-13T00:10:00.000Z"),
        });
      const context = relaySessionContext(relayProjectRef);

      try {
        const message = await app.inject({
          method: "POST",
          url: "/api/v1/messages",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload: {
            command_id: createIdempotencyKey(),
            issued_at: "2026-05-13T00:09:59.000Z",
            payload: { body: "Start with Procedure Core." },
          },
        });
        expect(message.statusCode).toBe(200);

        const removedRefresh = await app.inject({
          method: "POST",
          url: "/api/v1/scratchpad/refresh",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload: {
            command_id: createIdempotencyKey(),
            issued_at: "2026-05-13T00:10:00.000Z",
            payload: {},
          },
        });
        expect(removedRefresh.statusCode).toBe(404);

        const submit = await app.inject({
          method: "POST",
          url: "/api/v1/worklist/submit",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload: {
            command_id: createIdempotencyKey(),
            issued_at: "2026-05-13T00:10:01.000Z",
            payload: {},
          },
        });
        expect(submit.statusCode).toBe(200);
        expect(submit.json()).toMatchObject({
          disposition: { kind: "accepted" },
        });
        await controlPlane?.waitForIdle();

        const accepted = submit.json<{ command_id: string; result: { submission_ref: string } }>();
        expect(accepted.result.submission_ref).toMatch(/^wf_/);
        const statusUrl = `/api/v1/worklist/submission?command_id=${accepted.command_id}`;
        const status = await app.inject({
          url: statusUrl,
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });
        expect(status.statusCode).toBe(200);
        expect(status.headers["cache-control"]).toContain("no-store");
        expect(status.json()).toMatchObject({
          request: { status: "succeeded", operation: { ref: accepted.result.submission_ref } },
        });
        const replay = await app.inject({
          method: "POST",
          url: "/api/v1/worklist/submit",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload: {
            command_id: accepted.command_id,
            issued_at: "2026-05-13T00:10:01.000Z",
            payload: {},
          },
        });
        expect(replay.statusCode).toBe(200);
        expect(replay.json()).toMatchObject({
          result: { submission_ref: accepted.result.submission_ref },
        });
        expect((await app.inject({ url: statusUrl })).statusCode).toBe(401);
        const missingStatus = await app.inject({
          url: `/api/v1/worklist/submission?command_id=${createIdempotencyKey()}`,
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });
        expect(missingStatus.json()).toEqual({ request: null });
        for (const query of [
          "extra=1",
          "workflow_ref=wrong",
          `workflow_ref=${accepted.result.submission_ref}&command_id=${accepted.command_id}`,
        ]) {
          const invalid = await app.inject({
            url: `/api/v1/worklist/submission?${query}`,
            headers: {
              [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
                relay_session_context: context,
              }),
            },
          });
          expect(invalid.statusCode).toBe(400);
          const failure = invalid.json<{ error: { code: string; request_id: string } }>();
          expect(failure.error.code).toBe("bad_request");
          expect(failure.error.request_id).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
        }

        const worklist = await app.inject({
          method: "GET",
          url: "/api/v1/worklist",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });
        expect(worklist.statusCode).toBe(200);
        expect(worklist.json()).toMatchObject({
          modules: [
            {
              module: { name: "Procedure Core" },
              tasks: [{ title: "Compile Worklist" }],
            },
          ],
        });
      } finally {
        await app.close();
      }
    });
  });

  it("exposes workflow-bound clarification routes and submit continuation", async () => {
    await withTempStore(async (store) => {
      upsertScratchpadProjection(store.db, {
        topic: "Procedure Core",
        background_summary: "Needs priority.",
        current_consensus: [],
        open_questions: ["Which task first?"],
        task_changes: [],
        now: () => new Date("2026-05-13T00:00:00.000Z"),
      });
      const taskCompileOutputs: TaskCompileWorkflowOutput[] = [
        {
          decision: "needs_human",
          clarification_request_payload: {
            title: "Priority needed",
            summary: "Need a first task decision.",
            request: "Which task should come first?",
          },
        },
        {
          decision: "ready",
          proposal: {
            modules: [{ temp_key: "procedure_core", name: "Procedure Core" }],
            tasks: [
              {
                module_temp_key: "procedure_core",
                title: "Refresh Scratchpad",
                summary: "Create a stable Scratchpad.",
                contract: {
                  goal: "Refresh Scratchpad",
                  scope: ["scratchpad_refresh"],
                },
              },
            ],
          },
        },
      ];
      const workflowRunner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          const output = taskCompileOutputs.shift();
          if (output === undefined) {
            return Promise.reject(new Error("unexpected task_compile call"));
          }
          return Promise.resolve(output);
        },
      };
      const { app, relayProjectRef, trustedMetadataStore, controlPlane } =
        createProjectApiTestServer({
          store,
          workflowRunner,
          now: () => new Date("2026-05-13T00:10:00.000Z"),
        });
      const context = relaySessionContext(relayProjectRef);

      try {
        const submit = await app.inject({
          method: "POST",
          url: "/api/v1/worklist/submit",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload: {
            command_id: createIdempotencyKey(),
            issued_at: "2026-05-13T00:10:00.000Z",
            payload: {},
          },
        });
        expect(submit.statusCode).toBe(200);
        await controlPlane?.waitForIdle();

        const active = await app.inject({
          method: "GET",
          url: "/api/v1/clarifications/active",
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });
        expect(active.statusCode).toBe(200);
        expect(active.json()).toMatchObject({
          state: "active",
          round: {
            request_payload: {
              title: "Priority needed",
            },
          },
        });
        const activeBody = active.json<{
          state: "active";
          thread: { id: string };
          round: { id: string };
        }>();
        const roundId = activeBody.round.id as ClarificationRoundRef;

        const thread = await app.inject({
          method: "GET",
          url: `/api/v1/clarifications/${activeBody.thread.id}`,
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });
        expect(thread.statusCode).toBe(200);
        expect(thread.json()).toMatchObject({
          rounds: [{ title: "Priority needed", status: "writable" }],
        });

        const message = await app.inject({
          method: "POST",
          url: `/api/v1/clarifications/rounds/${roundId}/messages`,
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload: {
            command_id: createIdempotencyKey(),
            issued_at: "2026-05-13T00:10:01.000Z",
            payload: { body: "Start with Scratchpad refresh." },
          },
        });
        expect(message.statusCode).toBe(200);
        expect(message.json()).toMatchObject({
          disposition: { kind: "created" },
        });

        const roundSubmit = await app.inject({
          method: "POST",
          url: `/api/v1/clarifications/rounds/${roundId}/submit`,
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
          payload: {
            command_id: createIdempotencyKey(),
            issued_at: "2026-05-13T00:10:02.000Z",
            payload: {},
          },
        });
        expect(roundSubmit.statusCode).toBe(200);
        expect(roundSubmit.json()).toMatchObject({
          disposition: { kind: "accepted" },
        });
        await controlPlane?.waitForIdle();

        expect(readActiveClarificationProjection(store.db)).toEqual({ state: "none" });
        expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
          title: "Refresh Scratchpad",
        });
        expect(readScratchpadProjection(store.db)).toMatchObject({
          state: "submitted",
          receipts: [{ topic: "Procedure Core" }],
        });
        expect(
          readClarificationRoundMessagesWindow(store.db, roundId)?.items.some(
            (item) => item.body === "Worklist updated with 1 new task(s).",
          ),
        ).toBe(false);
        expect(
          readMainChatMessageWindow(store.db).items.some(
            (item) => item.body === "Worklist updated with 1 new task(s).",
          ),
        ).toBe(false);
      } finally {
        await app.close();
      }
    });
  });

  it("returns not_found for missing tasks", async () => {
    await withTempStore(async (store) => {
      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        store,
      });
      const context = relaySessionContext(relayProjectRef);

      try {
        const response = await app.inject({
          method: "GET",
          url: `/api/v1/tasks/${createTaskId()}`,
          headers: {
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
              relay_session_context: context,
            }),
          },
        });

        expect(response.statusCode).toBe(404);
        expect(response.json()).toMatchObject({
          error: { code: "not_found" },
        });
      } finally {
        await app.close();
      }
    });
  });

  it("reads recovery summaries through trusted Relay sessions", async () => {
    await withTempStore(async (store) => {
      const olderRecoveryId = createRecoverySummaryId();
      const newerRecoveryId = createRecoverySummaryId();
      const olderActivityRef = createActivityRef();
      const newerActivityRef = createActivityRef();
      store.db
        .prepare<[string, string, string, string]>(
          `
            INSERT INTO recovery_summaries (
              id, affected_activities_json, summary, created_at
            )
            VALUES (?, ?, ?, ?)
          `,
        )
        .run(
          olderRecoveryId,
          JSON.stringify([olderActivityRef]),
          "Recovered an older interrupted activity.",
          "2026-05-25T00:00:00.000Z",
        );
      store.db
        .prepare<[string, string, string, string]>(
          `
            INSERT INTO recovery_summaries (
              id, affected_activities_json, summary, created_at
            )
            VALUES (?, ?, ?, ?)
          `,
        )
        .run(
          newerRecoveryId,
          JSON.stringify([newerActivityRef]),
          "Recovered a newer interrupted activity.",
          "2026-05-26T00:00:00.000Z",
        );

      const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
        store,
      });
      const context = relaySessionContext(relayProjectRef);
      const headers = () => ({
        [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
          relay_session_context: context,
        }),
      });

      try {
        const list = await app.inject({
          method: "GET",
          url: "/api/v1/recovery-summaries?limit=1",
          headers: headers(),
        });
        expect(list.statusCode, list.body).toBe(200);
        const listBody = list.json<{
          items: Array<{
            recovery_summary_id: string;
            affected_activities: string[];
            affected_activity_count: number;
            summary: string;
          }>;
          page: { has_more: boolean; next_cursor?: string; limit: number };
        }>();
        expect(listBody.items).toEqual([
          {
            recovery_summary_id: newerRecoveryId,
            summary: "Recovered a newer interrupted activity.",
            affected_activities: [newerActivityRef],
            affected_activity_count: 1,
            created_at: "2026-05-26T00:00:00.000Z",
          },
        ]);
        expect(listBody.page).toMatchObject({ has_more: true, limit: 1 });
        expect(listBody.page.next_cursor).toBeDefined();

        const detail = await app.inject({
          method: "GET",
          url: `/api/v1/recovery-summaries/${newerRecoveryId}`,
          headers: headers(),
        });
        expect(detail.statusCode, detail.body).toBe(200);
        expect(detail.json()).toEqual({
          recovery_summary: {
            recovery_summary_id: newerRecoveryId,
            summary: "Recovered a newer interrupted activity.",
            affected_activities: [newerActivityRef],
            affected_activity_count: 1,
            created_at: "2026-05-26T00:00:00.000Z",
          },
        });

        const missing = await app.inject({
          method: "GET",
          url: `/api/v1/recovery-summaries/${createRecoverySummaryId()}`,
          headers: headers(),
        });
        expect(missing.statusCode).toBe(404);
        expect(missing.json()).toMatchObject({
          error: { code: "not_found" },
        });
        expect(list.body).not.toContain("run-workspaces");
        expect(detail.body).not.toContain("/Users/");
      } finally {
        await app.close();
      }
    });
  });
});

it("manages official connectors with Owner authority, CAS and exact command replay", async () => {
  await withTempStore(async (store) => {
    const root = mkdtempSync(join(tmpdir(), "tenso-connector-api-"));
    const projectId = createProjectId();
    mkdirSync(getProjectUserSkillsRoot(root, projectId), { recursive: true });
    const f = createProjectApiTestServer({ store, tuttiHome: root, projectId });
    const headers = (label: "owner" | "member" = "owner") => ({
      [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: f.trustedMetadataStore.stage({
        relay_session_context: relaySessionContext(f.relayProjectRef, label),
      }),
    });
    try {
      expect((await f.app.inject({ url: "/api/v1/connectors" })).statusCode).toBe(401);
      const initial = (await f.app.inject({ url: "/api/v1/connectors", headers: headers() })).json<{
        revision: string;
      }>();
      const command = {
        command_id: createIdempotencyKey(),
        issued_at: "2026-10-10T00:00:00.000Z",
        payload: { id: "openai_docs", enabled: true, expected_revision: initial.revision },
      };
      expect(
        (
          await f.app.inject({
            method: "POST",
            url: "/api/v1/connectors/set",
            headers: headers("member"),
            payload: command,
          })
        ).statusCode,
      ).toBe(403);
      const changed = await f.app.inject({
        method: "POST",
        url: "/api/v1/connectors/set",
        headers: headers(),
        payload: command,
      });
      expect(changed.statusCode).toBe(200);
      expect(changed.json<{ disposition: { kind: string } }>().disposition.kind).toBe("updated");
      expect(
        (
          await f.app.inject({
            method: "POST",
            url: "/api/v1/connectors/set",
            headers: headers(),
            payload: command,
          })
        ).json(),
      ).toEqual(changed.json());
      const stale = await f.app.inject({
        method: "POST",
        url: "/api/v1/connectors/set",
        headers: headers(),
        payload: {
          ...command,
          command_id: createIdempotencyKey(),
          payload: { ...command.payload, id: "cloudflare_docs" },
        },
      });
      expect(stale.json<{ disposition: { kind: string } }>().disposition.kind).toBe(
        "state_changed",
      );
      const custom = await f.app.inject({
        method: "POST",
        url: "/api/v1/connectors/set",
        headers: headers(),
        payload: {
          ...command,
          command_id: createIdempotencyKey(),
          payload: { ...command.payload, url: "https://untrusted.example" },
        },
      });
      expect(custom.statusCode).toBe(400);
      expect(
        (await f.app.inject({ url: "/api/v1/connectors", headers: headers("member") })).json(),
      ).toMatchObject({
        can_manage: false,
        items: [
          { id: "openai_docs", enabled: true },
          { id: "cloudflare_docs", enabled: false },
        ],
      });
    } finally {
      await f.app.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("completed result delivery", () => {
  it("paginates an immutable result beyond 200 files and reads a later-page file", async () => {
    await withTempStore(async (store) =>
      withViewerWorkspace(async (workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "outputs"), { recursive: true });
        const paths = Array.from(
          { length: 225 },
          (_, index) => `outputs/report-${String(index).padStart(3, "0")}.txt`,
        );
        for (const path of paths) writeFileSync(join(workspaceRoot, path), path);
        commitAll(workspaceRoot, "Paged result");
        const task = applyTaskCompileProposal(store.db, {
          workflow_ref: createWorkflowInvocationRef(),
          proposal: {
            modules: [{ temp_key: "m", name: "Files" }],
            tasks: [
              {
                module_temp_key: "m",
                title: "Reports",
                summary: "Reports",
                contract: { goal: "Reports", scope: ["outputs"] },
              },
            ],
          },
        }).changed_task_ids[0]!;
        const result = recordRunResult(store.db, {
          task_id: task,
          activity_ref: createActivityRef(),
          run_lineage: { kind: "initial", attempt: 1 },
          result: {
            result_kind: "finished",
            outcome: "completed",
            summary: "Done",
            checks: "passed",
            docs: "checked_no_change",
            changed_paths: paths,
            promotion: {
              status: "promoted",
              commit_oid: git(workspaceRoot, ["rev-parse", "HEAD"]),
            },
          },
        }).run_result;
        const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
          store,
          workspaceRoot,
        });
        const headers = () => ({
          [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
            relay_session_context: relaySessionContext(relayProjectRef, "member"),
          }),
        });
        try {
          let cursor: string | undefined;
          const observed: string[] = [];
          const lengths: number[] = [];
          do {
            const query = new URLSearchParams({
              result_id: result.id,
              ...(cursor ? { cursor } : {}),
            });
            const response = await app.inject({
              url: `/api/v1/artifacts/results?${query.toString()}`,
              headers: headers(),
            });
            expect(response.statusCode).toBe(200);
            const page = response.json<GetCompletedResultResponse>().result!;
            observed.push(...page.files.map((file) => file.path));
            lengths.push(page.files.length);
            cursor = page.next_cursor;
          } while (cursor);
          expect(lengths).toEqual([100, 100, 25]);
          expect(observed).toEqual(paths);
          writeFileSync(join(workspaceRoot, paths[224]!), "UNACCEPTED");
          const response = await app.inject({
            url: `/api/v1/artifacts/results/file?${new URLSearchParams({ result_id: result.id, path: paths[224]! }).toString()}`,
            headers: headers(),
          });
          expect(response.statusCode).toBe(200);
          expect(response.body).toBe(paths[224]);
          expect(
            (
              await app.inject({
                url: "/api/v1/artifacts/results?cursor=invalid",
                headers: headers(),
              })
            ).statusCode,
          ).toBe(400);
        } finally {
          await app.close();
        }
      }),
    );
  }, 30_000);

  it("downloads only a member's exact completed checkpoint, excluding private and live files", async () => {
    await withTempStore(async (store) =>
      withViewerWorkspace(async (workspaceRoot) => {
        const accepted = "# 已完成\n第一版\n";
        const paths = [
          "outputs/report.md",
          "outputs/data.csv",
          "outputs/credentials.json",
          "outputs/.env",
          "outputs/cache/temp.txt",
          "outputs/private.sqlite",
          "docs/reference/README.md",
          "src/app.ts",
        ];
        for (const path of paths) {
          mkdirSync(join(workspaceRoot, path, ".."), { recursive: true });
          writeFileSync(
            join(workspaceRoot, path),
            path.endsWith("report.md") ? accepted : "fixture",
          );
        }
        symlinkSync("../src/app.ts", join(workspaceRoot, "outputs/link.txt"));
        writeFileSync(
          join(workspaceRoot, "outputs/huge.txt"),
          Buffer.alloc(16 * 1024 * 1024 + 1, 65),
        );
        commitAll(workspaceRoot, "Completed result");
        const commit = git(workspaceRoot, ["rev-parse", "HEAD"]);
        const task = applyTaskCompileProposal(store.db, {
          workflow_ref: createWorkflowInvocationRef(),
          proposal: {
            modules: [{ temp_key: "m", name: "Delivery" }],
            tasks: [
              {
                module_temp_key: "m",
                title: "Report",
                summary: "Deliver report",
                contract: { goal: "Report", scope: ["outputs"] },
              },
            ],
          },
        }).changed_task_ids[0]!;
        const result = recordRunResult(store.db, {
          task_id: task,
          activity_ref: createActivityRef(),
          run_lineage: { kind: "initial", attempt: 1 },
          result: {
            result_kind: "finished",
            outcome: "completed",
            summary: "Report is ready",
            checks: "passed",
            docs: "checked_no_change",
            changed_paths: [...paths, "outputs/link.txt", "outputs/huge.txt"],
            promotion: { status: "promoted", commit_oid: commit },
          },
        }).run_result;
        writeFileSync(join(workspaceRoot, "outputs/report.md"), "IN PROGRESS");
        writeFileSync(join(workspaceRoot, "outputs/unaccepted.md"), "unaccepted");
        const { app, relayProjectRef, trustedMetadataStore } = createProjectApiTestServer({
          store,
          workspaceRoot,
        });
        const headers = () => ({
          [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage({
            relay_session_context: relaySessionContext(relayProjectRef, "member"),
          }),
        });
        const fileUrl = (path: string, id = result.id) =>
          `/api/v1/artifacts/results/file?${new URLSearchParams({ result_id: id, path }).toString()}`;
        try {
          expect((await app.inject({ url: "/api/v1/artifacts/results" })).statusCode).toBe(401);
          const direct = createProjectApiTestServer({
            store,
            workspaceRoot,
            relayProjectRef,
            resolveResultDownload: () =>
              Promise.resolve({
                status: "ready",
                url: "https://objects.example/short-lived",
                expires_at: "2026-10-16T00:00:00Z",
              }),
          });
          const directHeaders = () => ({
            [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: direct.trustedMetadataStore.stage({
              relay_session_context: relaySessionContext(relayProjectRef, "member"),
            }),
          });
          const query = { result_id: result.id, path: "outputs/huge.txt" };
          const downloadPath = "/api/v1/artifacts/results/download";
          try {
            expect(
              (await direct.app.inject({ method: "POST", url: downloadPath, payload: query }))
                .statusCode,
            ).toBe(401);
            const projection = (
              await direct.app.inject({
                url: "/api/v1/artifacts/results",
                headers: directHeaders(),
              })
            ).json<GetCompletedResultResponse>();
            expect(projection.result?.download_delivery).toBe("r2");
            expect(
              projection.result?.files.find((file) => file.path === query.path)?.downloadable,
            ).toBe(true);
            expect(
              (
                await direct.app.inject({
                  method: "POST",
                  url: downloadPath,
                  payload: query,
                  headers: directHeaders(),
                })
              ).json(),
            ).toEqual({ status: "preparing" });
            const suffix = new URLSearchParams(query).toString();
            expect(
              (
                await direct.app.inject({
                  url: `${downloadPath}?${suffix}&extra=1`,
                  headers: directHeaders(),
                })
              ).statusCode,
            ).toBe(400);
            expect(
              (
                await direct.app.inject({
                  method: "POST",
                  url: downloadPath,
                  payload: { ...query, blob_oid: "a".repeat(40) },
                  headers: directHeaders(),
                })
              ).statusCode,
            ).toBe(400);

            const status = await direct.app.inject({
              url: `${downloadPath}?${suffix}`,
              headers: directHeaders(),
            });
            expect(status.json()).toEqual({ status: "ready" });
            const redirect = await direct.app.inject({
              url: `${downloadPath}/file?${suffix}`,
              headers: directHeaders(),
            });
            expect(redirect.statusCode).toBe(302);
            expect(redirect.headers.location).toBe("https://objects.example/short-lived");
            expect(redirect.rawPayload.length).toBe(0);
            expect(redirect.headers["cache-control"]).toBe("no-store");
            expect(
              (await direct.app.inject({ url: `${downloadPath}/file?${suffix}` })).statusCode,
            ).toBe(401);
            expect(
              (
                await direct.app.inject({
                  method: "POST",
                  url: downloadPath,
                  payload: { ...query, path: "../private" },
                  headers: directHeaders(),
                })
              ).statusCode,
            ).toBe(403);
            expect(
              (
                await direct.app.inject({
                  method: "POST",
                  url: downloadPath,
                  payload: { ...query, path: "outputs/unaccepted.md" },
                  headers: directHeaders(),
                })
              ).statusCode,
            ).toBe(404);
            expect(
              (await direct.app.inject({ url: fileUrl(query.path), headers: directHeaders() }))
                .statusCode,
            ).toBe(422);
          } finally {
            await direct.app.close();
          }
          const list = await app.inject({ url: "/api/v1/artifacts/results", headers: headers() });
          expect(list.statusCode).toBe(200);
          expect(list.json<GetCompletedResultResponse>().result!).toMatchObject({
            id: result.id,
            snapshot_available: true,
          });
          expect(
            list
              .json<GetCompletedResultResponse>()
              .result!.files.map((file: { path: string }) => file.path),
          ).toEqual(["outputs/data.csv", "outputs/huge.txt", "outputs/report.md"]);
          expect(list.json<GetCompletedResultResponse>().result!.files[1]!.downloadable).toBe(
            false,
          );
          const download = await app.inject({
            url: fileUrl("outputs/report.md"),
            headers: headers(),
          });
          expect(download.statusCode).toBe(200);
          expect(download.body).toBe(accepted);
          const later = recordRunResult(store.db, {
            task_id: task,
            activity_ref: createActivityRef(),
            run_lineage: { kind: "initial", attempt: 2 },
            result: {
              result_kind: "finished",
              outcome: "completed",
              summary: "Newer result, missing checkpoint",
              checks: "passed",
              docs: "checked_no_change",
              changed_paths: ["outputs/report.md"],
              promotion: { status: "promoted", commit_oid: "b".repeat(40) },
            },
            now: () => new Date("2099-01-01T00:00:00.000Z"),
          }).run_result;
          const latest = await app.inject({ url: "/api/v1/artifacts/results", headers: headers() });
          expect(latest.json<GetCompletedResultResponse>().result!).toMatchObject({
            id: later.id,
            snapshot_available: false,
            files: [],
          });
          expect(
            (await app.inject({ url: fileUrl("outputs/report.md", later.id), headers: headers() }))
              .statusCode,
          ).toBe(409);
          expect(
            (await app.inject({ url: fileUrl("outputs/report.md"), headers: headers() })).body,
          ).toBe(accepted);
          const failed = recordRunResult(store.db, {
            task_id: task,
            activity_ref: createActivityRef(),
            run_lineage: { kind: "initial", attempt: 3 },
            result: {
              result_kind: "failed",
              summary: "Interrupted",
              error_code: "interrupted",
              retryable: true,
            },
            now: () => new Date("2099-01-02T00:00:00.000Z"),
          }).run_result;
          expect(
            (
              await app.inject({
                url: `/api/v1/artifacts/results?result_id=${failed.id}`,
                headers: headers(),
              })
            ).statusCode,
          ).toBe(404);
          expect(
            (
              await app.inject({ url: "/api/v1/artifacts/results", headers: headers() })
            ).json<GetCompletedResultResponse>().result!.id,
          ).toBe(later.id);
          expect(download.headers["cache-control"]).toBe("no-store");
          expect(download.headers["content-disposition"]).toContain("attachment;");
          for (const path of [
            "outputs/link.txt",
            "outputs/unaccepted.md",
            "outputs/../src/app.ts",
            "outputs/.env",
            "outputs/credentials.json",
            "outputs/cache/temp.txt",
            "docs/reference/README.md",
          ]) {
            expect(
              (await app.inject({ url: fileUrl(path), headers: headers() })).statusCode,
            ).toBeGreaterThanOrEqual(400);
          }
          expect(
            (await app.inject({ url: fileUrl("outputs/huge.txt"), headers: headers() })).statusCode,
          ).toBe(422);
          expect(
            (
              await app.inject({
                url: `/api/v1/artifacts/results?result_id=${createRunResultId()}`,
                headers: headers(),
              })
            ).statusCode,
          ).toBe(404);
          expect(
            (
              await app.inject({
                url: "/api/v1/artifacts/results?result_id=HEAD",
                headers: headers(),
              })
            ).statusCode,
          ).toBe(400);
          expect(
            (
              await app.inject({
                url: fileUrl("outputs/report.md"),
                headers: { "x-tutti-account-ref": "forged" },
              })
            ).statusCode,
          ).toBe(401);
          expect(readFileSync(join(workspaceRoot, "outputs/report.md"), "utf8")).toBe(
            "IN PROGRESS",
          );
        } finally {
          await app.close();
        }
      }),
    );
  }, 30000);
});
