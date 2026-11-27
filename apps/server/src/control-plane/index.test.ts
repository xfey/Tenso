import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createActivityRef,
  createApprovalRequestId,
  createEventRef,
  createIdempotencyKey,
  createProjectId,
  createRunResultId,
  createWorkflowInvocationRef,
  type ClarificationRoundRef,
  type MessageId,
  type WorkflowInvocationRef,
} from "@tutti/shared/ids";
import { describe, expect, it, vi } from "vitest";

import {
  applyTaskCompileProposal,
  captureTaskCompileContext,
  createMainChatAgentMessage,
  createClarificationRoundMessage,
  createMainChatMessage,
  createMainChatSystemMessage,
  markTaskRunStarted,
  markScratchpadSourceDirty,
  markScratchpadRefreshSucceeded,
  markScratchpadRefreshStarted,
  openTaskCompileClarificationRound,
  readActiveClarificationProjection,
  readActiveTaskCompileContext,
  readClarificationRoundMessagesWindow,
  readClarificationRoundProjection,
  readMainChatMessageWindow,
  readPendingTaskCompileSubmission,
  readRecoverySummariesPage,
  readScratchpadProjection,
  readScratchpadReceiptSourceRefs,
  readScratchpadSourceState,
  readTaskDetailProjection,
  readTaskRunResultsPage,
  readWorklistProjection,
  recordRunNeedsHumanResult,
  recordTaskCompileSubmission,
  submitClarificationRound,
  upsertScratchpadProjection,
} from "../collaboration-state/index.js";
import { readProjectTimelineEventItems } from "../project-timeline/index.js";
import {
  readCommunicationLanguage,
  writeCommunicationLanguage,
} from "../collaboration-state/communication-language.js";
import { openHostProjectStore, type HostProjectStore } from "../store/index.js";
import { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import { readTaskCompileRequestStatus } from "./task-compile-request-status.js";
import type {
  ProcedureWorkflowRunner,
  ProcedureWorkflowRunnerResolver,
  ContextSyncWorkflowInput,
  FollowUpCheckWorkflowInput,
  ContextSyncWorkflowOutput,
  ProjectBriefRefreshWorkflowInput,
  ReferenceFileSummaryWorkflowInput,
  ReferenceFileSummaryWorkflowOutput,
  FollowUpCheckWorkflowOutput,
  ScratchpadRefreshWorkflowInput,
  ScratchpadRefreshWorkflowOutput,
  TaskCompileWorkflowOutput,
} from "./workflows/index.js";
import {
  Phase5ControlPlane,
  type RunPipelineInput,
  type RunPipelineResolution,
  type RunPipelineResult,
} from "./index.js";
import {
  enqueueControlPlaneIntent,
  readControlPlaneIntentByDedupeKey,
} from "./dispatch-intents.js";
import type { ActiveApprovalProjection } from "@tutti/shared/schemas/api";
import {
  readProjectBriefProjection,
  readProjectBriefSourceDocuments,
  upsertProjectBriefProjection,
} from "../project-brief/index.js";
import {
  initializeProjectDocs,
  readReferenceSummaryIndex,
  readReferenceSummaryTargets,
} from "../workspace-ops/index.js";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));
const GIT_RECOVERY_TEST_TIMEOUT_MS = 60_000;

function withTempStore<T>(fn: (store: HostProjectStore) => Promise<T>): Promise<T> {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-control-plane-"));
  const store = openHostProjectStore({
    localStoreRoot: join(tempDir, "store"),
    projectId: createProjectId(),
    migrationsDirectory,
    now: () => new Date("2026-05-18T00:00:00.000Z"),
  });

  return fn(store).finally(() => {
    store.close();
    rmSync(tempDir, { recursive: true, force: true });
  });
}

function createControlPlane(
  store: HostProjectStore,
  runner: ProcedureWorkflowRunner,
  options: {
    logger?: { info: (fields: Record<string, unknown>, message: string) => void };
    projectContext?: {
      workspaceRoot: string;
      projectName: string;
    };
    readActiveApproval?: () => ActiveApprovalProjection;
    runPipelineResolution?: RunPipelineResolution;
    runLifecycle?: {
      started: () => void;
      settled: () => void;
    };
    projectSurface?: "feishu";
    mainlineClean?: boolean;
    events?: WorkspaceEventBus;
  } = {},
): Phase5ControlPlane {
  const resolver: ProcedureWorkflowRunnerResolver = () => ({ kind: "ready", runner });
  return new Phase5ControlPlane({
    store,
    ...(options.projectSurface ? { projectSurface: options.projectSurface } : {}),
    events:
      options.events ??
      new WorkspaceEventBus({
        now: () => new Date("2026-05-18T04:00:00.000Z"),
      }),
    resolveWorkflowRunner: resolver,
    readMainlineStatus: () => ({ mainline_clean: options.mainlineClean ?? true }),
    ...(options.readActiveApproval === undefined
      ? {}
      : { readActiveApproval: options.readActiveApproval }),
    ...(options.runPipelineResolution === undefined
      ? {}
      : { resolveRunPipeline: () => options.runPipelineResolution as RunPipelineResolution }),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
    ...(options.projectContext === undefined ? {} : { projectContext: options.projectContext }),
    ...(options.runLifecycle === undefined ? {} : { runLifecycle: options.runLifecycle }),
    now: () => new Date("2026-05-18T04:00:00.000Z"),
  });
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

function withGitWorkspace<T>(fn: (workspaceRoot: string) => Promise<T>): Promise<T> {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "tutti-control-plane-repo-"));
  git(workspaceRoot, ["init", "-b", "tutti/mainline"]);
  git(workspaceRoot, ["config", "user.email", "tests@tutti.local"]);
  git(workspaceRoot, ["config", "user.name", "Tutti Tests"]);
  return fn(workspaceRoot).finally(() => {
    rmSync(workspaceRoot, { recursive: true, force: true });
  });
}

function commitAll(workspaceRoot: string, message: string): void {
  git(workspaceRoot, ["add", "."]);
  git(workspaceRoot, ["commit", "-m", message]);
}

function createProcedureFailure(): Error & {
  code: string;
  details: Record<string, unknown>;
} {
  const error = new Error(
    "ENOTEMPTY /private/var/folders/example/T/tutti-codex-readonly stderr=sk-test-secret",
  ) as Error & {
    code: string;
    details: Record<string, unknown>;
  };
  error.name = "CodexAppServerReadOnlyProcedureError";
  error.code = "turn_failed";
  error.details = {
    turn_status: "failed",
    turn_error_code: "rate_limit_exceeded",
    turn_error_http_status: 429,
    notification_count: 8,
    stderr_excerpt: "/Users/ada/project raw stderr sk-test-secret",
  };

  return error;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((innerResolve) => {
    resolve = innerResolve;
  });

  return { promise, resolve };
}

function seedReferenceBackedScratchpad(
  store: HostProjectStore,
  workspaceRoot: string,
): { path: string; blobOid: string } {
  writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
  commitAll(workspaceRoot, "Initial project");
  initializeProjectDocs({ workspaceRoot, projectName: "Reference project" });
  const path = "docs/reference/files/schedule.xlsx";
  mkdirSync(join(workspaceRoot, "docs", "reference", "files"), { recursive: true });
  writeFileSync(join(workspaceRoot, ...path.split("/")), "schedule data\n", "utf8");
  commitAll(workspaceRoot, "Add schedule reference");
  const blobOid = git(workspaceRoot, ["rev-parse", `HEAD:${path}`]);
  const source = createMainChatMessage(store.db, {
    body: "Uploaded schedule.xlsx",
    author: { kind: "human", display_name: "Ada" },
    refs: {
      reference_file: {
        path,
        name: "schedule.xlsx",
        source: "human_upload",
        category: "file",
        blob_oid: blobOid,
        media_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        size_bytes: 14,
        text_read: { can_read: false, blocked_reason: "binary" },
      },
    },
    now: () => new Date("2026-05-18T03:49:00.000Z"),
  });
  upsertScratchpadProjection(store.db, {
    topic: "Community schedule",
    background_summary: "Use the uploaded schedule in implementation.",
    current_consensus: ["The uploaded schedule is relevant."],
    open_questions: [],
    task_changes: ["Implement the schedule."],
    source_refs: [
      {
        message_id: source.id as MessageId,
        source_scope: "main_chat",
        created_at: source.created_at,
      },
    ],
    now: () => new Date("2026-05-18T03:50:00.000Z"),
  });
  markScratchpadRefreshSucceeded(store.db, {
    refreshed_through_cursor: {
      created_at: source.created_at,
      message_id: source.id as MessageId,
    },
    now: () => new Date("2026-05-18T03:50:00.000Z"),
  });

  return { path, blobOid };
}

function readyReferenceTaskCompileOutput(): TaskCompileWorkflowOutput {
  return {
    decision: "ready",
    proposal: {
      modules: [{ temp_key: "references", name: "References" }],
      tasks: [
        {
          module_temp_key: "references",
          title: "Implement schedule",
          summary: "Implement the uploaded schedule.",
          contract: {
            goal: "Implement the uploaded schedule.",
            scope: ["Use the relevant reference source."],
          },
        },
      ],
    },
  };
}

function createQueuedTask(store: HostProjectStore, title = "Run queued task"): string {
  const applied = applyTaskCompileProposal(store.db, {
    workflow_ref: createWorkflowInvocationRef(),
    proposal: {
      modules: [{ temp_key: "phase_parallel", name: "Parallel" }],
      tasks: [
        {
          module_temp_key: "phase_parallel",
          title,
          summary: "Exercise workflow parallelization.",
          contract: {
            goal: title,
            scope: ["workflow parallelization"],
          },
        },
      ],
    },
    now: () => new Date("2026-05-18T03:50:00.000Z"),
  });
  const taskId = applied.changed_task_ids[0];
  if (taskId === undefined) {
    throw new Error("expected task id");
  }

  return taskId;
}

describe("Phase 5 Control Plane", () => {
  it("runs scratchpad_refresh and writes the canonical Scratchpad", async () => {
    await withTempStore(async (store) => {
      createMainChatMessage(store.db, {
        body: "We need Procedure Core first.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T03:59:00.000Z"),
      });
      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.resolve({
            decision: "ready",
            scratchpad_snapshot: {
              topic: "Procedure Core",
              background_summary: "The team agreed to start Phase 5.",
              current_consensus: ["Implement scratchpad_refresh first"],
              open_questions: [],
              task_changes: ["Compile Procedure Core tasks"],
            },
          });
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
      };
      const controlPlane = createControlPlane(store, runner);

      const start = controlPlane.startScratchpadRefresh();
      expect(start.disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      expect(readScratchpadProjection(store.db)).toMatchObject({
        state: "ready",
        topic: "Procedure Core",
        current_consensus: ["Implement scratchpad_refresh first"],
      });
      expect(readMainChatMessageWindow(store.db, { anchor: "start" }).items).toMatchObject([
        {
          author: { kind: "human", display_name: "Ada" },
          body: "We need Procedure Core first.",
        },
      ]);
      expect(controlPlane.getExecutionStatus()).toMatchObject({
        status: "idle",
        last_conclusion: {
          kind: "completed",
          summary: "Scratchpad refreshed.",
        },
      });
    });
  });

  it("passes ready Project Brief into scratchpad_refresh as background context", async () => {
    await withGitWorkspace(async (workspaceRoot) => {
      writeFileSync(
        join(workspaceRoot, "product.md"),
        "# Product\n\nBuild a team notes app.\n",
        "utf8",
      );
      writeFileSync(join(workspaceRoot, "tech.md"), "# Tech\n\nUse React and Fastify.\n", "utf8");
      writeFileSync(
        join(workspaceRoot, "structure.md"),
        "# Structure\n\napps/web owns UI.\n",
        "utf8",
      );
      writeFileSync(
        join(workspaceRoot, "architecture-principles.md"),
        "# Principles\n\nKeep host truth local.\n",
        "utf8",
      );
      commitAll(workspaceRoot, "Add project docs");

      await withTempStore(async (store) => {
        upsertProjectBriefProjection(store.db, {
          product_summary: "Team notes app.",
          tech_summary: "React and Fastify.",
          structure_summary: "apps/web owns UI.",
          principles_summary: "Keep host truth local.",
          source_docs: readProjectBriefSourceDocuments({ workspaceRoot }),
          now: () => new Date("2026-05-18T03:55:00.000Z"),
        });
        createMainChatMessage(store.db, {
          body: "Let's add a blog page next.",
          author: { kind: "human", display_name: "Ada" },
          now: () => new Date("2026-05-18T03:59:00.000Z"),
        });
        const observedInputs: ScratchpadRefreshWorkflowInput[] = [];
        const runner: ProcedureWorkflowRunner = {
          runScratchpadRefresh(
            input: ScratchpadRefreshWorkflowInput,
          ): Promise<ScratchpadRefreshWorkflowOutput> {
            observedInputs.push(input);
            return Promise.resolve({
              decision: "ready",
              scratchpad_snapshot: {
                topic: "Blog page",
                background_summary: "The team wants a blog page in the existing app.",
                current_consensus: ["Add a blog page next"],
                open_questions: ["Can start static unless CMS requirements appear later."],
                task_changes: ["Prepare the blog page UI and route."],
              },
            });
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
        };
        const controlPlane = createControlPlane(store, runner, {
          projectContext: { workspaceRoot, projectName: "Notes Fixture" },
        });

        const start = controlPlane.startScratchpadRefresh();
        expect(start.disposition).toEqual({ kind: "accepted" });
        await controlPlane.waitForIdle();

        expect(observedInputs).toHaveLength(1);
        expect(observedInputs[0]?.project_brief).toEqual({
          product_summary: "Team notes app.",
          tech_summary: "React and Fastify.",
          structure_summary: "apps/web owns UI.",
          principles_summary: "Keep host truth local.",
        });
      });
    });
  }, 60_000);

  it("automatically refreshes Scratchpad after source changes settle", async () => {
    vi.useFakeTimers();
    try {
      await withTempStore(async (store) => {
        const sourceMessage = createMainChatMessage(store.db, {
          body: "Make the onboarding flow more concise.",
          author: { kind: "human", display_name: "Ada" },
          now: () => new Date("2026-05-18T03:50:00.000Z"),
        });
        const observedInputs: ScratchpadRefreshWorkflowInput[] = [];
        const runner: ProcedureWorkflowRunner = {
          runScratchpadRefresh(
            input: ScratchpadRefreshWorkflowInput,
          ): Promise<ScratchpadRefreshWorkflowOutput> {
            observedInputs.push(input);
            return Promise.resolve({
              decision: "ready",
              scratchpad_snapshot: {
                topic: "Onboarding flow",
                background_summary: "The team wants a concise onboarding flow.",
                current_consensus: ["Keep onboarding concise"],
                open_questions: [],
                task_changes: ["Refine the onboarding flow"],
              },
            });
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
        };
        const controlPlane = createControlPlane(store, runner);

        try {
          controlPlane.notifyScratchpadSourceChanged(sourceMessage);
          await vi.advanceTimersByTimeAsync(4_999);
          expect(observedInputs).toHaveLength(0);

          await vi.advanceTimersByTimeAsync(1);
          await controlPlane.waitForIdle();

          expect(observedInputs).toHaveLength(1);
          expect(observedInputs[0]?.messages).toEqual([
            {
              role: "human",
              author_display_name: "Ada",
              text: "Make the onboarding flow more concise.",
            },
          ]);
          expect(readScratchpadProjection(store.db)).toMatchObject({
            state: "ready",
            topic: "Onboarding flow",
          });
        } finally {
          await controlPlane.dispose();
        }
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not dirty Scratchpad when notified about an excluded system message", async () => {
    await withTempStore(async (store) => {
      const systemMessage = createMainChatSystemMessage(store.db, {
        body: "Procedure failed: Compile Worklist.",
        refs: {
          workflow_ref: createWorkflowInvocationRef(),
          activity_ref: createActivityRef(),
        },
      });
      const controlPlane = createControlPlane(store, {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
      });

      try {
        controlPlane.notifyScratchpadSourceChanged(systemMessage);
        expect(readScratchpadSourceState(store.db).dirty_since).toBeUndefined();
      } finally {
        await controlPlane.dispose();
      }
    });
  });

  it("starts automatic scratchpad_refresh while a task Run remains active", async () => {
    vi.useFakeTimers();
    try {
      await withTempStore(async (store) => {
        const sourceMessage = createMainChatMessage(store.db, {
          body: "Capture the next round while the current task is running.",
          author: { kind: "human", display_name: "Ada" },
          now: () => new Date("2026-05-18T03:50:00.000Z"),
        });
        const taskId = createQueuedTask(store);
        const refreshStarted = deferred<void>();
        const refreshResult = deferred<ScratchpadRefreshWorkflowOutput>();
        const runResult = deferred<RunPipelineResult>();
        const runLifecycle: string[] = [];
        const runner: ProcedureWorkflowRunner = {
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            refreshStarted.resolve();
            return refreshResult.promise;
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
        };
        const controlPlane = createControlPlane(store, runner, {
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask() {
                return runResult.promise;
              },
            },
          },
          runLifecycle: {
            started: () => runLifecycle.push("started"),
            settled: () => runLifecycle.push("settled"),
          },
        });

        try {
          expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
            kind: "scheduled",
            task_id: taskId,
          });
          expect(runLifecycle).toEqual(["started"]);
          controlPlane.notifyScratchpadSourceChanged(sourceMessage);

          await vi.advanceTimersByTimeAsync(5_000);
          await refreshStarted.promise;

          expect(controlPlane.getExecutionStatus()).toMatchObject({
            status: "running",
            active_task: {
              id: taskId,
              status: "running",
            },
            active_activity: {
              activity_kind: "run",
            },
            active_activities: [
              { activity_kind: "run" },
              {
                activity_kind: "procedure",
                workflow_kind: "scratchpad_refresh",
                lane: "scratchpad_background",
              },
            ],
          });

          refreshResult.resolve({
            decision: "ready",
            scratchpad_snapshot: {
              topic: "Next round",
              background_summary: "Discussion continued during the active task Run.",
              current_consensus: ["Keep planning while the current task runs"],
              open_questions: [],
              task_changes: ["Prepare the next task batch"],
            },
          });
          runResult.resolve({
            result_kind: "finished",
            outcome: "completed",
            summary: "Run succeeded.",
            checks: "passed",
            docs: "checked_no_change",
          });
          await controlPlane.waitForIdle();
          expect(runLifecycle).toEqual(["started", "settled"]);

          expect(readScratchpadProjection(store.db)).toMatchObject({
            state: "ready",
            topic: "Next round",
          });
        } finally {
          await controlPlane.dispose();
        }
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("blocks Submit to Worklist while a task Run is active", async () => {
    await withTempStore(async (store) => {
      const taskId = createQueuedTask(store);
      const runResult = deferred<RunPipelineResult>();
      const controlPlane = createControlPlane(
        store,
        {
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
        },
        {
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask() {
                return runResult.promise;
              },
            },
          },
        },
      );

      const scheduled = controlPlane.runSchedulerNow({});
      expect(scheduled.disposition).toMatchObject({ kind: "scheduled", task_id: taskId });
      if (scheduled.disposition.kind !== "scheduled") {
        throw new Error("expected scheduled Run");
      }

      expect(controlPlane.startTaskCompile({}).disposition).toEqual({
        kind: "already_running",
        activity_ref: scheduled.disposition.activity_ref,
      });

      runResult.resolve({
        result_kind: "finished",
        outcome: "completed",
        summary: "Run succeeded.",
        checks: "passed",
        docs: "checked_no_change",
      });
      await controlPlane.waitForIdle();
    });
  });

  it("deduplicates a second Submit while the accepted pre-context boundary is active", async () => {
    await withTempStore(async (store) => {
      createMainChatMessage(store.db, {
        body: "Compile this discussion once.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const refreshStarted = deferred<void>();
      const releaseRefresh = deferred<void>();
      const controlPlane = createControlPlane(store, {
        async runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          refreshStarted.resolve();
          await releaseRefresh.promise;
          return {
            decision: "ready",
            scratchpad_snapshot: {
              topic: "One accepted submission",
              background_summary: "The duplicate Submit was deduplicated.",
              current_consensus: ["Compile once"],
              open_questions: [],
              task_changes: ["Create one task"],
            },
          };
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return Promise.resolve({
            decision: "ready",
            proposal: {
              modules: [{ temp_key: "once", name: "Once" }],
              tasks: [
                {
                  module_temp_key: "once",
                  title: "Compile once",
                  summary: "Only one accepted Submit is materialized.",
                  contract: { goal: "Compile once", scope: ["Task Compile"] },
                },
              ],
            },
          });
        },
      });

      const first = controlPlane.startTaskCompile({});
      expect(first.disposition).toEqual({ kind: "accepted" });
      await refreshStarted.promise;
      expect(readPendingTaskCompileSubmission(store.db)).toMatchObject({
        accepted_activity_ref: first.result?.activity_ref,
      });
      expect(controlPlane.startTaskCompile({}).disposition).toEqual({
        kind: "already_running",
        activity_ref: first.result?.activity_ref,
      });

      releaseRefresh.resolve();
      await controlPlane.waitForIdle();
      expect(readWorklistProjection(store.db).modules[0]?.tasks).toHaveLength(1);
    });
  });

  it("allows run-now scheduling while automatic scratchpad_refresh is active", async () => {
    vi.useFakeTimers();
    try {
      await withTempStore(async (store) => {
        const sourceMessage = createMainChatMessage(store.db, {
          body: "Summarize the latest planning note.",
          author: { kind: "human", display_name: "Ada" },
          now: () => new Date("2026-05-18T03:50:00.000Z"),
        });
        const taskId = createQueuedTask(store);
        const refreshStarted = deferred<void>();
        const refreshResult = deferred<ScratchpadRefreshWorkflowOutput>();
        const runResult = deferred<RunPipelineResult>();
        const runner: ProcedureWorkflowRunner = {
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            refreshStarted.resolve();
            return refreshResult.promise;
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
        };
        const controlPlane = createControlPlane(store, runner, {
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask() {
                return runResult.promise;
              },
            },
          },
        });

        try {
          controlPlane.notifyScratchpadSourceChanged(sourceMessage);
          await vi.advanceTimersByTimeAsync(5_000);
          await refreshStarted.promise;

          expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
            kind: "scheduled",
            task_id: taskId,
          });
          expect(controlPlane.getExecutionStatus()).toMatchObject({
            status: "running",
            active_activity: {
              activity_kind: "run",
            },
            active_activities: [
              { activity_kind: "run" },
              {
                workflow_kind: "scratchpad_refresh",
                lane: "scratchpad_background",
              },
            ],
          });

          refreshResult.resolve({
            decision: "ready",
            scratchpad_snapshot: {
              topic: "Latest planning",
              background_summary: "The latest note was summarized.",
              current_consensus: ["Refresh can run in the background"],
              open_questions: [],
              task_changes: [],
            },
          });
          runResult.resolve({
            result_kind: "finished",
            outcome: "completed",
            summary: "Run succeeded.",
            checks: "passed",
            docs: "checked_no_change",
          });
          await controlPlane.waitForIdle();
        } finally {
          await controlPlane.dispose();
        }
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("refreshes the next Scratchpad cycle while pinned task_compile is still running", async () => {
    await withTempStore(async (store) => {
      upsertScratchpadProjection(store.db, {
        topic: "Project A",
        background_summary: "A is ready to compile.",
        current_consensus: ["Submit A"],
        open_questions: [],
        task_changes: ["Build A"],
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const taskCompileStarted = deferred<void>();
      const taskCompileResult = deferred<TaskCompileWorkflowOutput>();
      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(input): Promise<ScratchpadRefreshWorkflowOutput> {
          expect(input.active_task_compile?.topic).toBe("Project A");
          expect(input.messages.map((message) => message.text)).toEqual(["Now discuss B."]);
          return Promise.resolve({
            decision: "ready",
            scratchpad_snapshot: {
              topic: "Project B",
              background_summary: "The next cycle discusses B.",
              current_consensus: ["Prepare B"],
              open_questions: [],
              task_changes: ["Build B"],
            },
          });
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          taskCompileStarted.resolve();
          return taskCompileResult.promise;
        },
      };
      const controlPlane = createControlPlane(store, runner);

      expect(controlPlane.startTaskCompile({}).disposition).toEqual({ kind: "accepted" });
      await taskCompileStarted.promise;
      createMainChatMessage(store.db, {
        body: "Now discuss B.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T04:01:00.000Z"),
      });
      expect(
        controlPlane.startScratchpadRefresh({ lane: "scratchpad_background" }).disposition,
      ).toEqual({ kind: "accepted" });
      await vi.waitFor(() => expect(readScratchpadProjection(store.db).topic).toBe("Project B"));

      taskCompileResult.resolve({
        decision: "ready",
        proposal: {
          modules: [{ temp_key: "a", name: "A" }],
          tasks: [
            {
              module_temp_key: "a",
              title: "Build A",
              summary: "Build the submitted A project.",
              contract: { goal: "Build A", scope: ["A"] },
            },
          ],
        },
      });
      await controlPlane.waitForIdle();

      expect(readScratchpadProjection(store.db)).toMatchObject({
        state: "ready",
        topic: "Project B",
        receipts: [{ topic: "Project A" }],
      });
      expect(readWorklistProjection(store.db).modules[0]?.tasks[0]?.title).toBe("Build A");
    });
  });

  it("keeps scheduler blocked by active foreground Procedures", async () => {
    await withTempStore(async (store) => {
      upsertScratchpadProjection(store.db, {
        topic: "Foreground compile",
        background_summary: "Ready for taskization.",
        current_consensus: ["Keep foreground workflows blocking scheduler"],
        open_questions: [],
        task_changes: ["Compile Worklist"],
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      createQueuedTask(store);
      const taskCompileResult = deferred<TaskCompileWorkflowOutput>();
      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return taskCompileResult.promise;
        },
      };
      const controlPlane = createControlPlane(store, runner, {
        runPipelineResolution: {
          kind: "ready",
          runner: {
            runTask() {
              return Promise.resolve({
                result_kind: "finished",
                outcome: "completed",
                summary: "Run succeeded.",
                checks: "passed",
                docs: "checked_no_change",
              });
            },
          },
        },
      });

      expect(controlPlane.startTaskCompile({}).disposition).toEqual({ kind: "accepted" });
      expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
        kind: "already_running",
        activity_kind: "procedure",
      });

      taskCompileResult.resolve({
        decision: "ready",
        proposal: {
          modules: [],
          tasks: [],
        },
      });
      await controlPlane.waitForIdle();
    });
  });

  it("does not start a submit-time scratchpad_refresh while automatic refresh is active", async () => {
    vi.useFakeTimers();
    try {
      await withTempStore(async (store) => {
        const sourceMessage = createMainChatMessage(store.db, {
          body: "Keep this as the source for a single Scratchpad refresh.",
          author: { kind: "human", display_name: "Ada" },
          now: () => new Date("2026-05-18T03:50:00.000Z"),
        });
        const refreshStarted = deferred<void>();
        const refreshResult = deferred<ScratchpadRefreshWorkflowOutput>();
        let refreshCallCount = 0;
        const runner: ProcedureWorkflowRunner = {
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            refreshCallCount += 1;
            refreshStarted.resolve();
            return refreshResult.promise;
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
        };
        const controlPlane = createControlPlane(store, runner);

        try {
          controlPlane.notifyScratchpadSourceChanged(sourceMessage);
          await vi.advanceTimersByTimeAsync(5_000);
          await refreshStarted.promise;

          expect(controlPlane.startTaskCompile({}).disposition).toMatchObject({
            kind: "already_running",
          });
          expect(refreshCallCount).toBe(1);

          refreshResult.resolve({
            decision: "ready",
            scratchpad_snapshot: {
              topic: "Single refresh",
              background_summary: "Only one Scratchpad refresh ran.",
              current_consensus: ["Keep Scratchpad refresh single-flight"],
              open_questions: [],
              task_changes: [],
            },
          });
          await controlPlane.waitForIdle();
        } finally {
          await controlPlane.dispose();
        }
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not continue Submit-to-Worklist when submit-time Scratchpad refresh needs human input", async () => {
    await withTempStore(async (store) => {
      createMainChatMessage(store.db, {
        body: "We may need a dashboard, but the scope is not decided.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      let taskCompileCallCount = 0;
      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.resolve({
            decision: "needs_human",
            request_payload: {
              title: "Scope needed",
              summary: "Dashboard scope is not clear enough to create tasks.",
              request: "What dashboard should Tenso build first?",
            },
          });
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          taskCompileCallCount += 1;
          return Promise.resolve({
            decision: "ready",
            proposal: {
              modules: [{ temp_key: "dashboard", name: "Dashboard" }],
              tasks: [
                {
                  module_temp_key: "dashboard",
                  title: "Build dashboard",
                  summary: "Build the dashboard.",
                  contract: {
                    goal: "Build dashboard",
                    scope: ["Dashboard"],
                  },
                },
              ],
            },
          });
        },
      };
      const controlPlane = createControlPlane(store, runner);

      expect(controlPlane.startTaskCompile({}).disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      expect(taskCompileCallCount).toBe(0);
      expect(readWorklistProjection(store.db).modules).toEqual([]);
      expect(readPendingTaskCompileSubmission(store.db)).toBeNull();
      expect(
        readTaskCompileRequestStatus(store.db, controlPlane.getExecutionStatus()),
      ).toMatchObject({ status: "failed" });
      expect(readScratchpadProjection(store.db)).toMatchObject({
        state: "empty",
        receipts: [],
      });
      expect(
        readMainChatMessageWindow(store.db).items.some(
          (message) => message.body === "What dashboard should Tenso build first?",
        ),
      ).toBe(true);
      expect(controlPlane.getExecutionStatus()).toMatchObject({
        status: "idle",
        last_conclusion: {
          kind: "needs_human",
          summary: "Dashboard scope is not clear enough to create tasks.",
        },
      });
    });
  });

  it("rebuilds Scratchpad from the complete ordered main-chat cycle", async () => {
    await withTempStore(async (store) => {
      createMainChatMessage(store.db, {
        body: "Old decision already captured.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T03:40:00.000Z"),
      });
      upsertScratchpadProjection(store.db, {
        topic: "Procedure Core",
        background_summary: "Old discussion was already summarized.",
        current_consensus: ["Old decision already captured"],
        open_questions: [],
        task_changes: [],
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      createMainChatMessage(store.db, {
        body: "Add incremental clarification around Scratchpad refresh.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T03:51:00.000Z"),
      });
      createMainChatMessage(store.db, {
        body: "Also keep the prompt concise without hard item limits.",
        author: { kind: "human", display_name: "Lin" },
        now: () => new Date("2026-05-18T03:52:00.000Z"),
      });
      const observedInputs: ScratchpadRefreshWorkflowInput[] = [];
      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(
          input: ScratchpadRefreshWorkflowInput,
        ): Promise<ScratchpadRefreshWorkflowOutput> {
          observedInputs.push(input);
          return Promise.resolve({
            decision: "ready",
            scratchpad_snapshot: {
              topic: "Scratchpad refresh",
              background_summary: "Incremental discussion updates the refresh behavior.",
              current_consensus: ["Use incremental source messages"],
              open_questions: [],
              task_changes: ["Tune the Scratchpad prompt"],
            },
          });
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
      };
      const controlPlane = createControlPlane(store, runner);

      expect(controlPlane.startScratchpadRefresh().disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      expect(observedInputs).toHaveLength(1);
      expect(observedInputs[0]?.messages).toEqual([
        {
          role: "human",
          author_display_name: "Ada",
          text: [
            "Old decision already captured.",
            "Add incremental clarification around Scratchpad refresh.",
          ].join("\n\n--- next message ---\n\n"),
        },
        {
          role: "human",
          author_display_name: "Lin",
          text: "Also keep the prompt concise without hard item limits.",
        },
      ]);
    });
  });

  it("filters Scratchpad source messages to discussion context only", async () => {
    await withTempStore(async (store) => {
      const humanSource = createMainChatMessage(store.db, {
        body: "Human request should be summarized.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      createMainChatSystemMessage(store.db, {
        body: "Task completed internal notice.",
        refs: {
          workflow_ref: createWorkflowInvocationRef(),
          activity_ref: createActivityRef(),
        },
        now: () => new Date("2026-05-18T03:51:00.000Z"),
      });
      const assistantSource = createMainChatAgentMessage(store.db, {
        body: "Readonly @tenso answer can be discussion context.",
        now: () => new Date("2026-05-18T03:52:00.000Z"),
      });
      const includedReminder = createMainChatAgentMessage(store.db, {
        body: "Scratchpad reminder can be used to interpret the human answer.",
        refs: {
          workflow_ref: createWorkflowInvocationRef(),
          activity_ref: createActivityRef(),
          scratchpad_source: "include",
        },
        now: () => new Date("2026-05-18T03:53:00.000Z"),
      });
      createMainChatAgentMessage(store.db, {
        body: "Internal workflow result should not be summarized.",
        refs: {
          workflow_ref: createWorkflowInvocationRef(),
          activity_ref: createActivityRef(),
        },
        now: () => new Date("2026-05-18T03:54:00.000Z"),
      });
      const excludedFailure = createMainChatAgentMessage(store.db, {
        body: "Readonly assistant failure should not be summarized.",
        refs: { scratchpad_source: "exclude" },
        now: () => new Date("2026-05-18T03:55:00.000Z"),
      });
      const observedInputs: ScratchpadRefreshWorkflowInput[] = [];
      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(
          input: ScratchpadRefreshWorkflowInput,
        ): Promise<ScratchpadRefreshWorkflowOutput> {
          observedInputs.push(input);
          return Promise.resolve({
            decision: "ready",
            scratchpad_snapshot: {
              topic: "Filtered context",
              background_summary: "Only discussion source messages are summarized.",
              current_consensus: ["Use filtered Scratchpad source messages"],
              open_questions: [],
              task_changes: [],
            },
          });
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
      };
      const controlPlane = createControlPlane(store, runner);

      expect(controlPlane.startScratchpadRefresh().disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      expect(observedInputs[0]?.messages).toEqual([
        {
          role: "human",
          author_display_name: "Ada",
          text: "Human request should be summarized.",
        },
        {
          role: "assistant",
          author_display_name: "Tenso",
          text: [
            "Readonly @tenso answer can be discussion context.",
            "Scratchpad reminder can be used to interpret the human answer.",
          ].join("\n\n--- next message ---\n\n"),
        },
      ]);
      expect(
        store.db
          .prepare<[], { message_id: string }>(
            `
              SELECT message_id
              FROM scratchpad_source_refs
              WHERE scratchpad_id = 'current'
              ORDER BY created_at ASC, message_id ASC
            `,
          )
          .all()
          .map((row) => row.message_id),
      ).toEqual([humanSource.id, assistantSource.id, includedReminder.id]);
      expect(excludedFailure.id).toMatch(/^msg_/u);
    });
  });

  it("excludes submitted task compile clarification rounds from Scratchpad sources", async () => {
    await withTempStore(async (store) => {
      createMainChatMessage(store.db, {
        body: "We need a photography portfolio blog.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const opened = openTaskCompileClarificationRound(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        activity_ref: createActivityRef(),
        request_payload: {
          title: "Confirm first delivery",
          summary: "The workflow needs the first delivery scope.",
          request:
            "Should the first delivery be a static portfolio prototype or a CMS-backed site?",
        },
        now: () => new Date("2026-05-18T03:51:00.000Z"),
      });
      const roundId = opened.round.id as ClarificationRoundRef;
      createClarificationRoundMessage(store.db, {
        round_id: roundId,
        body: "Start with a static portfolio prototype and sample content.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T03:52:00.000Z"),
      });
      submitClarificationRound(store.db, {
        round_id: roundId,
        accepted_command_id: createIdempotencyKey(),
        now: () => new Date("2026-05-18T03:53:00.000Z"),
      });
      const observedInputs: ScratchpadRefreshWorkflowInput[] = [];
      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(
          input: ScratchpadRefreshWorkflowInput,
        ): Promise<ScratchpadRefreshWorkflowOutput> {
          observedInputs.push(input);
          return Promise.resolve({
            decision: "ready",
            scratchpad_snapshot: {
              topic: "Photography portfolio",
              background_summary: "Clarification answers are part of planning context.",
              current_consensus: ["Start with a static portfolio prototype"],
              open_questions: [],
              task_changes: ["Build the first portfolio prototype"],
            },
          });
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
      };
      const controlPlane = createControlPlane(store, runner);

      expect(controlPlane.startScratchpadRefresh().disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      expect(observedInputs[0]?.messages).toEqual([
        {
          role: "human",
          author_display_name: "Ada",
          text: "We need a photography portfolio blog.",
        },
      ]);
    });
  });

  it("records scratchpad refresh failure without posting a main chat system notice", async () => {
    await withTempStore(async (store) => {
      createMainChatMessage(store.db, {
        body: "Please refresh the Scratchpad.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T03:59:00.000Z"),
      });
      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.reject(new Error("OpenAI structured output response was empty"));
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
      };
      const controlPlane = createControlPlane(store, runner);

      expect(controlPlane.startScratchpadRefresh().disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      expect(controlPlane.getExecutionStatus()).toMatchObject({
        status: "idle",
        last_conclusion: {
          kind: "failed",
          summary:
            "Procedure could not complete. Review its status and available recovery actions before continuing. (procedure_failed)",
        },
      });
      const messages = readMainChatMessageWindow(store.db, { anchor: "start" }).items;
      expect(messages).toMatchObject([
        {
          author: { kind: "human", display_name: "Ada" },
          body: "Please refresh the Scratchpad.",
        },
      ]);
      expect(messages).toHaveLength(1);
    });
  });

  it("posts scratchpad needs_human once and waits for a new human source", async () => {
    vi.useFakeTimers();
    try {
      await withTempStore(async (store) => {
        createMainChatMessage(store.db, {
          body: "Let's train a 4k video model.",
          author: { kind: "human", display_name: "Ada" },
          now: () => new Date("2026-05-18T04:00:00.000Z"),
        });
        const observedInputs: ScratchpadRefreshWorkflowInput[] = [];
        const runner: ProcedureWorkflowRunner = {
          runScratchpadRefresh(
            input: ScratchpadRefreshWorkflowInput,
          ): Promise<ScratchpadRefreshWorkflowOutput> {
            observedInputs.push(input);
            if (observedInputs.length === 1) {
              return Promise.resolve({
                decision: "needs_human",
                request_payload: {
                  summary: "A critical training constraint is missing.",
                  request:
                    "One practical thing to confirm before this goes further: do we have a target training budget or base model in mind?",
                },
              });
            }
            return Promise.resolve({
              decision: "ready",
              scratchpad_snapshot: {
                topic: "4k video model",
                background_summary: "The target base model is now confirmed.",
                current_consensus: ["Start from the compact base model"],
                open_questions: [],
                task_changes: ["Plan the first training experiment"],
              },
            });
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
        };
        const controlPlane = createControlPlane(store, runner);

        try {
          expect(controlPlane.startScratchpadRefresh().disposition).toEqual({ kind: "accepted" });
          await controlPlane.waitForIdle();

          const messages = readMainChatMessageWindow(store.db, { anchor: "start" }).items;
          expect(messages).toHaveLength(2);
          expect(messages.find((message) => message.author.kind === "human")).toMatchObject({
            author: { kind: "human", display_name: "Ada" },
            body: "Let's train a 4k video model.",
          });
          expect(
            messages.find(
              (message) => message.author.kind === "agent" && message.message_kind === "agent_text",
            ),
          ).toMatchObject({
            author: { kind: "agent", ref: "tutti", display_name: "Tenso" },
            message_kind: "agent_text",
            body: "One practical thing to confirm before this goes further: do we have a target training budget or base model in mind?",
            refs: {
              scratchpad_source: "exclude",
            },
          });
          const sourceState = readScratchpadSourceState(store.db);
          expect(sourceState.dirty_since).toBeUndefined();
          expect(sourceState.in_flight).toBeUndefined();
          expect(readScratchpadProjection(store.db).state).toBe("empty");
          expect(controlPlane.getExecutionStatus()).toMatchObject({
            status: "idle",
            last_conclusion: {
              kind: "needs_human",
              summary: "A critical training constraint is missing.",
            },
          });

          await vi.advanceTimersByTimeAsync(60_000);
          expect(observedInputs).toHaveLength(1);

          const answer = createMainChatMessage(store.db, {
            body: "Use the compact base model and keep the first experiment under $500.",
            author: { kind: "human", display_name: "Ada" },
            now: () => new Date("2026-05-18T04:01:00.000Z"),
          });
          controlPlane.notifyScratchpadSourceChanged(answer);
          await vi.advanceTimersByTimeAsync(20_000);
          await controlPlane.waitForIdle();

          expect(observedInputs).toHaveLength(2);
          expect(observedInputs[1]?.messages).toEqual([
            {
              role: "human",
              author_display_name: "Ada",
              text: "Let's train a 4k video model.\n\n--- next message ---\n\nUse the compact base model and keep the first experiment under $500.",
            },
          ]);
          expect(readScratchpadProjection(store.db)).toMatchObject({
            state: "ready",
            topic: "4k video model",
          });
        } finally {
          await controlPlane.dispose();
        }
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs task_compile and appends Worklist tasks", async () => {
    await withTempStore(async (store) => {
      upsertScratchpadProjection(store.db, {
        topic: "Procedure Core",
        background_summary: "Ready for taskization.",
        current_consensus: ["Implement task compile"],
        open_questions: [],
        task_changes: ["Add compile task"],
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return Promise.resolve({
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
          });
        },
      };
      const controlPlane = createControlPlane(store, runner);

      const start = controlPlane.startTaskCompile({});
      expect(start.disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      expect(readWorklistProjection(store.db)).toMatchObject({
        modules: [
          {
            module: { name: "Procedure Core" },
            tasks: [{ title: "Compile Worklist", status: "todo" }],
          },
        ],
      });
      expect(readScratchpadProjection(store.db)).toMatchObject({
        id: "current",
        state: "submitted",
        topic: "Procedure Core",
        receipts: [{ topic: "Procedure Core" }],
      });
      expect(
        readMainChatMessageWindow(store.db).items.some(
          (message) => message.refs?.worklist_compile !== undefined,
        ),
      ).toBe(false);
    });
  });

  it("reuses pinned Task Compile source messages and clarification rounds in every task Run", async () => {
    await withTempStore(async (store) => {
      const firstSource = createMainChatMessage(store.db, {
        body: "FAQ 1: How do I create an account?\nFAQ 2: How does billing work?",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T03:48:00.000Z"),
      });
      const secondSource = createMainChatMessage(store.db, {
        body: "FAQ 4: How do I contact support?\nFAQ 5: How is my data protected?",
        author: { kind: "human", display_name: "Lin" },
        now: () => new Date("2026-05-18T03:49:00.000Z"),
      });
      upsertScratchpadProjection(store.db, {
        topic: "Publish the FAQ",
        background_summary: "The team supplied four of the five FAQ entries.",
        current_consensus: ["Publish five FAQ entries."],
        open_questions: ["FAQ 3 is missing."],
        task_changes: ["Add the FAQ section."],
        source_refs: [
          {
            message_id: firstSource.id as MessageId,
            source_scope: "main_chat",
            created_at: firstSource.created_at,
          },
          {
            message_id: secondSource.id as MessageId,
            source_scope: "main_chat",
            created_at: secondSource.created_at,
          },
        ],
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      markScratchpadRefreshSucceeded(store.db, {
        refreshed_through_cursor: {
          created_at: secondSource.created_at,
          message_id: secondSource.id as MessageId,
        },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });

      const expectedSources = [
        {
          role: "human" as const,
          author_display_name: "Ada",
          text: "FAQ 1: How do I create an account?\nFAQ 2: How does billing work?",
        },
        {
          role: "human" as const,
          author_display_name: "Lin",
          text: "FAQ 4: How do I contact support?\nFAQ 5: How is my data protected?",
        },
      ];
      const observedTaskCompileInputs: Parameters<ProcedureWorkflowRunner["runTaskCompile"]>[0][] =
        [];
      const observedRunInputs: RunPipelineInput[] = [];
      const lifecycleLogs: Array<{
        fields: Record<string, unknown>;
        message: string;
      }> = [];
      let taskCompileCallCount = 0;
      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runTaskCompile(input): Promise<TaskCompileWorkflowOutput> {
          observedTaskCompileInputs.push(input);
          taskCompileCallCount += 1;
          if (taskCompileCallCount === 1) {
            return Promise.resolve({
              decision: "needs_human",
              clarification_request_payload: {
                title: "Missing FAQ entry",
                summary: "The third FAQ entry is missing.",
                request: "Please provide the missing third FAQ entry.",
              },
              communication_language: {
                locale: "en",
                preference: "auto",
                basis: "discussion",
                evidence_index: 0,
              },
            });
          }
          return Promise.resolve({
            decision: "ready",
            proposal: {
              modules: [{ temp_key: "faq", name: "FAQ" }],
              tasks: [
                {
                  module_temp_key: "faq",
                  title: "Publish five FAQ entries",
                  summary: "Add the agreed FAQ section to the site.",
                  contract: {
                    goal: "Publish the five agreed FAQ entries.",
                    scope: ["FAQ section", "Existing site style"],
                  },
                },
              ],
            },
            communication_language: {
              locale: "en",
              preference: "auto",
              basis: "inherited",
              evidence_index: null,
            },
          });
        },
        runFollowUpCheck(): Promise<FollowUpCheckWorkflowOutput> {
          return Promise.resolve({
            decision: "resume",
            summary: "The placement answer resolves the task-bound clarification.",
            communication_language: {
              locale: "zh-Hans",
              preference: "auto",
              basis: "explicit",
              evidence_index: 0,
            },
          });
        },
      };
      const controlPlane = createControlPlane(store, runner, {
        logger: {
          info(fields, message) {
            lifecycleLogs.push({ fields, message });
          },
        },
        runPipelineResolution: {
          kind: "ready",
          runner: {
            runTask(input) {
              observedRunInputs.push(input);
              if (input.run_lineage.kind === "initial") {
                return Promise.resolve({
                  result_kind: "needs_human",
                  summary: "Confirm the FAQ placement.",
                  clarification_request_payload: {
                    title: "FAQ placement",
                    summary: "The page location needs confirmation.",
                    request: "Should the FAQ appear before the footer?",
                  },
                });
              }
              return Promise.resolve({
                result_kind: "finished",
                outcome: "completed",
                summary: "Published all five FAQ entries.",
                checks: "passed",
                docs: "checked_no_change",
              });
            },
          },
        },
      });

      expect(controlPlane.startTaskCompile({}).disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      expect(observedTaskCompileInputs[0]?.source_messages).toEqual(expectedSources);
      expect(observedTaskCompileInputs[0]?.communication_language).toMatchObject({
        pinned: false,
        inherited: null,
      });
      const compileClarification = readActiveClarificationProjection(store.db);
      if (
        compileClarification.state !== "active" ||
        compileClarification.thread.owner.kind !== "task_compile"
      ) {
        throw new Error("expected Task Compile clarification");
      }

      const postBoundary = createMainChatMessage(store.db, {
        body: "Post-submit discussion that belongs to a later Scratchpad cycle.",
        author: { kind: "human", display_name: "Mina" },
        now: () => new Date("2026-05-18T04:01:00.000Z"),
      });
      writeCommunicationLanguage(store.db, {
        owner: { kind: "project", ref: "current" },
        language: { locale: "fr", preference: "fixed", basis: "explicit" },
        now: () => new Date(),
      });
      controlPlane.sendClarificationRoundMessage(
        compileClarification.round.id as ClarificationRoundRef,
        { body: "FAQ 3: How can I cancel my subscription?" },
        {
          account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          display_name: "Ada",
        },
      );
      expect(
        controlPlane.submitClarificationRound(
          compileClarification.round.id as ClarificationRoundRef,
          {},
          createIdempotencyKey(),
        ).disposition,
      ).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      expect(observedTaskCompileInputs[1]?.source_messages).toEqual(expectedSources);
      expect(observedTaskCompileInputs[1]?.communication_language).toMatchObject({
        pinned: true,
        inherited: { locale: "en" },
      });
      expect(JSON.stringify(observedTaskCompileInputs)).not.toContain(postBoundary.body);
      expect(observedRunInputs).toHaveLength(1);
      expect(observedRunInputs[0]?.source_messages).toEqual(expectedSources);
      expect(observedRunInputs[0]?.communication_language).toMatchObject({
        pinned: true,
        inherited: { locale: "en" },
        evidence: [],
      });
      expect(observedRunInputs[0]?.clarification_rounds).toEqual([
        {
          request_payload: {
            title: "Missing FAQ entry",
            summary: "The third FAQ entry is missing.",
            request: "Please provide the missing third FAQ entry.",
          },
          answer_messages: [
            {
              role: "human",
              author_display_name: "Ada",
              text: "FAQ 3: How can I cancel my subscription?",
            },
          ],
        },
      ]);
      expect(JSON.stringify(observedRunInputs[0])).not.toContain(postBoundary.body);

      const taskClarification = readActiveClarificationProjection(store.db);
      if (taskClarification.state !== "active" || taskClarification.thread.owner.kind !== "task") {
        throw new Error("expected task-bound clarification");
      }
      controlPlane.sendClarificationRoundMessage(
        taskClarification.round.id as ClarificationRoundRef,
        { body: "Yes, place it before the footer. 请用中文说明本任务的后续结果。" },
        {
          account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          display_name: "Ada",
        },
      );
      expect(
        controlPlane.submitClarificationRound(
          taskClarification.round.id as ClarificationRoundRef,
          {},
          createIdempotencyKey(),
        ).disposition,
      ).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      expect(observedRunInputs).toHaveLength(2);
      expect(observedRunInputs[1]?.run_lineage.kind).toBe("continuation");
      expect(observedRunInputs[1]?.communication_language).toMatchObject({
        pinned: true,
        inherited: { locale: "zh-Hans" },
        evidence: [],
      });
      expect(readCommunicationLanguage(store.db)?.locale).toBe("fr");
      expect(observedRunInputs[1]?.source_messages).toEqual(expectedSources);
      expect(observedRunInputs[1]?.clarification_rounds).toEqual(
        observedRunInputs[0]?.clarification_rounds,
      );
      expect(JSON.stringify(observedRunInputs[1])).not.toContain(postBoundary.body);
      const serializedLogs = JSON.stringify(lifecycleLogs);
      expect(serializedLogs).not.toContain("FAQ 1: How do I create an account?");
      expect(serializedLogs).not.toContain("FAQ 3: How can I cancel my subscription?");
    });
  });

  it("waits for current-cycle reference summaries before task_compile", async () => {
    await withTempStore(async (store) => {
      await withGitWorkspace(async (workspaceRoot) => {
        const reference = seedReferenceBackedScratchpad(store, workspaceRoot);
        const summaryStarted = deferred<void>();
        const releaseSummary = deferred<void>();
        let taskCompileCalls = 0;
        const observedRunInputs: RunPipelineInput[] = [];
        const runner: ProcedureWorkflowRunner = {
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          async runReferenceFileSummary(
            input: ReferenceFileSummaryWorkflowInput,
          ): Promise<ReferenceFileSummaryWorkflowOutput> {
            expect(input.file.path).toBe(reference.path);
            summaryStarted.resolve();
            await releaseSummary.promise;
            return {
              decision: "summarized",
              summary: "The workbook defines the implementation schedule.",
              unavailable_reason: "",
              read_paths: [input.file.path],
            };
          },
          runTaskCompile(input): Promise<TaskCompileWorkflowOutput> {
            taskCompileCalls += 1;
            expect(input.recent_references).toEqual([
              {
                path: reference.path,
                name: "schedule.xlsx",
                summary: {
                  status: "available",
                  text: "The workbook defines the implementation schedule.",
                },
              },
            ]);
            return Promise.resolve(readyReferenceTaskCompileOutput());
          },
          runFollowUpCheck(): Promise<FollowUpCheckWorkflowOutput> {
            return Promise.resolve({
              decision: "resume",
              summary: "The answer resolves the reference-backed blocker.",
            });
          },
        };
        const controlPlane = createControlPlane(store, runner, {
          projectContext: { workspaceRoot, projectName: "Reference project" },
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask(input) {
                observedRunInputs.push(input);
                if (input.run_lineage.kind === "initial") {
                  return Promise.resolve({
                    result_kind: "needs_human",
                    summary: "Confirm the schedule delivery boundary.",
                    clarification_request_payload: {
                      title: "Schedule boundary",
                      summary: "One schedule decision is needed.",
                      request: "Should the uploaded schedule be included?",
                    },
                  });
                }
                return Promise.resolve({
                  result_kind: "finished",
                  outcome: "completed",
                  summary: "Run used the uploaded schedule.",
                  checks: "passed",
                  docs: "checked_no_change",
                });
              },
            },
          },
        });

        const start = controlPlane.startTaskCompile({});
        expect(start.disposition).toEqual({ kind: "accepted" });
        expect(start.result?.activity_ref).toMatch(/^act_/u);
        await summaryStarted.promise;

        expect(taskCompileCalls).toBe(0);
        const activeContext = readActiveTaskCompileContext(store.db);
        expect(activeContext).toMatchObject({
          captured_by_activity_ref: start.result?.activity_ref,
        });
        expect(activeContext?.sources).toHaveLength(1);
        expect(activeContext?.sources[0]?.message_id).toMatch(/^msg_/u);

        releaseSummary.resolve();
        await controlPlane.waitForIdle();

        expect(taskCompileCalls).toBe(1);
        expect(observedRunInputs).toHaveLength(1);
        expect(observedRunInputs[0]?.recent_references).toEqual([
          {
            path: reference.path,
            name: "schedule.xlsx",
            summary: {
              status: "available",
              text: "The workbook defines the implementation schedule.",
            },
          },
        ]);
        expect(readScratchpadProjection(store.db).state).toBe("submitted");
        expect(
          readControlPlaneIntentByDedupeKey(
            store.db,
            `task_compile_start:${activeContext?.workflow_ref}`,
          )?.state,
        ).toBe("cancelled");
        expect(readReferenceSummaryIndex({ workspaceRoot }).get(reference.path)).toMatchObject({
          status: "available",
          source_blob_oid: reference.blobOid,
        });

        const active = readActiveClarificationProjection(store.db);
        if (active.state !== "active") {
          throw new Error("expected active task-bound clarification");
        }
        const roundId = active.round.id as ClarificationRoundRef;
        controlPlane.sendClarificationRoundMessage(
          roundId,
          { body: "Yes, include it." },
          {
            account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            display_name: "Ada",
          },
        );
        expect(
          controlPlane.submitClarificationRound(roundId, {}, createIdempotencyKey()).disposition,
        ).toEqual({ kind: "accepted" });
        await controlPlane.waitForIdle();

        expect(observedRunInputs).toHaveLength(2);
        expect(observedRunInputs[1]?.run_lineage.kind).toBe("continuation");
        expect(observedRunInputs[1]?.recent_references).toEqual(
          observedRunInputs[0]?.recent_references,
        );
      });
    });
  }, 20_000);

  it("retries a sealed Task Compile clarification after the foreground lane becomes idle", async () => {
    await withTempStore(async (store) => {
      const firstMessage = createMainChatMessage(store.db, {
        body: "Prepare the release checklist.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const secondRefreshStarted = deferred<void>();
      const releaseSecondRefresh = deferred<void>();
      let scratchpadCalls = 0;
      let taskCompileCalls = 0;
      const runner: ProcedureWorkflowRunner = {
        async runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          scratchpadCalls += 1;
          if (scratchpadCalls === 2) {
            secondRefreshStarted.resolve();
            await releaseSecondRefresh.promise;
          }
          return {
            decision: "ready",
            scratchpad_snapshot: {
              topic: "Release checklist",
              background_summary: "The team is preparing the release.",
              current_consensus: ["Validate the release path"],
              open_questions: [],
              task_changes: ["Create the checklist"],
            },
          };
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          taskCompileCalls += 1;
          if (taskCompileCalls === 1) {
            return Promise.resolve({
              decision: "needs_human",
              clarification_request_payload: {
                title: "Release target",
                summary: "The target environment is required.",
                request: "Which environment should the checklist cover?",
              },
            });
          }
          return Promise.resolve({
            decision: "ready",
            proposal: {
              modules: [{ temp_key: "release", name: "Release" }],
              tasks: [
                {
                  module_temp_key: "release",
                  title: "Validate staging release",
                  summary: "Run the staging release checklist.",
                  contract: {
                    goal: "Validate the staging release",
                    scope: ["staging"],
                  },
                },
              ],
            },
          });
        },
      };
      const controlPlane = createControlPlane(store, runner);

      controlPlane.notifyScratchpadSourceChanged(firstMessage);
      expect(controlPlane.startScratchpadRefresh().disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();
      expect(controlPlane.startTaskCompile({}).disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      const clarification = readActiveClarificationProjection(store.db);
      if (clarification.state !== "active" || clarification.thread.owner.kind !== "task_compile") {
        throw new Error("expected Task Compile clarification");
      }
      const laterMessage = createMainChatMessage(store.db, {
        body: "Also refresh the release notes summary.",
        author: { kind: "human", display_name: "Lin" },
        now: () => new Date("2026-05-18T04:01:00.000Z"),
      });
      controlPlane.notifyScratchpadSourceChanged(laterMessage);
      expect(controlPlane.startScratchpadRefresh().disposition).toEqual({ kind: "accepted" });
      await secondRefreshStarted.promise;

      const roundId = clarification.round.id as ClarificationRoundRef;
      controlPlane.sendClarificationRoundMessage(
        roundId,
        { body: "Use staging." },
        {
          account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          display_name: "Ada",
        },
      );
      expect(
        controlPlane.submitClarificationRound(roundId, {}, createIdempotencyKey()).disposition,
      ).toEqual({ kind: "accepted" });
      await Promise.resolve();
      expect(taskCompileCalls).toBe(1);
      expect(readClarificationRoundProjection(store.db, roundId)).toMatchObject({
        status: "sealed",
        successor_status: "not_materialized",
      });

      releaseSecondRefresh.resolve();
      await controlPlane.waitForIdle();

      expect(taskCompileCalls).toBe(2);
      expect(readClarificationRoundProjection(store.db, roundId)).toMatchObject({
        successor_status: "materialized",
        successor_ref: { kind: "proposal_applied" },
      });
      expect(readWorklistProjection(store.db).modules[0]?.tasks[0]?.title).toBe(
        "Validate staging release",
      );
    });
  });

  it.each([false, true])(
    "continues task_compile when a reference summary is unavailable (settlement write failure=%s)",
    async (failSettlement) => {
      await withTempStore(async (store) => {
        await withGitWorkspace(async (workspaceRoot) => {
          const reference = seedReferenceBackedScratchpad(store, workspaceRoot);
          if (failSettlement)
            store.db.exec(
              "CREATE TRIGGER fail_reference_settlement BEFORE UPDATE OF state ON control_plane_intents WHEN OLD.kind='reference_summary_refresh' AND NEW.state IN ('completed','failed') BEGIN SELECT RAISE(ABORT,'temporary settlement failure'); END",
            );
          let taskCompileCalls = 0;
          const observedRunInputs: RunPipelineInput[] = [];
          const runner: ProcedureWorkflowRunner = {
            runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            runTaskCompile(input): Promise<TaskCompileWorkflowOutput> {
              taskCompileCalls += 1;
              expect(input.recent_references).toEqual([
                {
                  path: reference.path,
                  name: "schedule.xlsx",
                  summary: {
                    status: "unavailable",
                    reason: "summary_adapter_unavailable",
                  },
                },
              ]);
              return Promise.resolve(readyReferenceTaskCompileOutput());
            },
          };
          const controlPlane = createControlPlane(store, runner, {
            projectContext: { workspaceRoot, projectName: "Reference project" },
            runPipelineResolution: {
              kind: "ready",
              runner: {
                runTask(input) {
                  observedRunInputs.push(input);
                  return Promise.resolve({
                    result_kind: "finished",
                    outcome: "completed",
                    summary: "Run handled an unavailable summary.",
                    checks: "passed",
                    docs: "checked_no_change",
                  });
                },
              },
            },
          });

          expect(controlPlane.startTaskCompile({}).disposition).toEqual({ kind: "accepted" });
          await controlPlane.waitForIdle();

          expect(taskCompileCalls).toBe(1);
          expect(observedRunInputs[0]?.recent_references).toEqual([
            {
              path: reference.path,
              name: "schedule.xlsx",
              summary: {
                status: "unavailable",
                reason: "summary_adapter_unavailable",
              },
            },
          ]);
          expect(readReferenceSummaryIndex({ workspaceRoot }).get(reference.path)).toMatchObject({
            status: "unavailable",
            source_blob_oid: reference.blobOid,
            unavailable_reason: "summary_adapter_unavailable",
          });
          expect(readScratchpadProjection(store.db).state).toBe("submitted");
        });
      });
    },
    20_000,
  );

  it("reuses the pinned recent reference set across task_compile clarification", async () => {
    await withTempStore(async (store) => {
      await withGitWorkspace(async (workspaceRoot) => {
        const reference = seedReferenceBackedScratchpad(store, workspaceRoot);
        const observedReferences: Array<
          Parameters<ProcedureWorkflowRunner["runTaskCompile"]>[0]["recent_references"]
        > = [];
        let taskCompileCalls = 0;
        const runner: ProcedureWorkflowRunner = {
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          runReferenceFileSummary(
            input: ReferenceFileSummaryWorkflowInput,
          ): Promise<ReferenceFileSummaryWorkflowOutput> {
            return Promise.resolve({
              decision: "summarized",
              summary: "The workbook defines the implementation schedule.",
              unavailable_reason: "",
              read_paths: [input.file.path],
            });
          },
          runTaskCompile(input): Promise<TaskCompileWorkflowOutput> {
            taskCompileCalls += 1;
            observedReferences.push(input.recent_references);
            if (taskCompileCalls === 1) {
              return Promise.resolve({
                decision: "needs_human",
                clarification_request_payload: {
                  title: "Schedule scope needed",
                  summary: "The delivery scope needs confirmation.",
                  request: "Should the schedule be included in the first delivery?",
                },
              });
            }
            return Promise.resolve(readyReferenceTaskCompileOutput());
          },
        };
        const controlPlane = createControlPlane(store, runner, {
          projectContext: { workspaceRoot, projectName: "Reference project" },
        });

        expect(controlPlane.startTaskCompile({}).disposition).toEqual({ kind: "accepted" });
        await controlPlane.waitForIdle();
        const active = readActiveClarificationProjection(store.db);
        if (active.state !== "active" || active.thread.owner.kind !== "task_compile") {
          throw new Error("expected active task_compile clarification");
        }

        const laterPath = "docs/reference/files/later.xlsx";
        writeFileSync(join(workspaceRoot, ...laterPath.split("/")), "later data\n", "utf8");
        commitAll(workspaceRoot, "Add later reference");
        createMainChatMessage(store.db, {
          body: "Uploaded later.xlsx",
          author: { kind: "human", display_name: "Lin" },
          refs: {
            reference_file: {
              path: laterPath,
              name: "later.xlsx",
              source: "human_upload",
              category: "file",
              blob_oid: git(workspaceRoot, ["rev-parse", `HEAD:${laterPath}`]),
              size_bytes: 11,
              text_read: { can_read: false, blocked_reason: "binary" },
            },
          },
          now: () => new Date("2026-05-18T04:00:00.000Z"),
        });

        const roundId = active.round.id as ClarificationRoundRef;
        controlPlane.sendClarificationRoundMessage(
          roundId,
          { body: "Yes, include it." },
          {
            account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            display_name: "Ada",
          },
        );
        expect(
          controlPlane.submitClarificationRound(roundId, {}, createIdempotencyKey()).disposition,
        ).toEqual({ kind: "accepted" });
        await controlPlane.waitForIdle();

        const expected = [
          {
            path: reference.path,
            name: "schedule.xlsx",
            summary: {
              status: "available" as const,
              text: "The workbook defines the implementation schedule.",
            },
          },
        ];
        expect(observedReferences).toEqual([expected, expected]);
        expect(JSON.stringify(observedReferences)).not.toContain("later.xlsx");
      });
    });
  }, 20_000);

  it("joins an active reference summary before continuing task_compile", async () => {
    await withTempStore(async (store) => {
      await withGitWorkspace(async (workspaceRoot) => {
        const reference = seedReferenceBackedScratchpad(store, workspaceRoot);
        const summaryStarted = deferred<void>();
        const releaseSummary = deferred<void>();
        let taskCompileCalls = 0;
        const runner: ProcedureWorkflowRunner = {
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          async runReferenceFileSummary(
            input: ReferenceFileSummaryWorkflowInput,
          ): Promise<ReferenceFileSummaryWorkflowOutput> {
            summaryStarted.resolve();
            await releaseSummary.promise;
            return {
              decision: "summarized",
              summary: "The workbook defines the schedule.",
              unavailable_reason: "",
              read_paths: [input.file.path],
            };
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            taskCompileCalls += 1;
            return Promise.resolve(readyReferenceTaskCompileOutput());
          },
        };
        const controlPlane = createControlPlane(store, runner, {
          projectContext: { workspaceRoot, projectName: "Reference project" },
        });

        const refresh = controlPlane.startReferenceSummaryRefresh({
          paths: [reference.path],
        });
        expect(refresh.disposition).toEqual({ kind: "accepted" });
        await summaryStarted.promise;

        const submit = controlPlane.startTaskCompile({});
        expect(submit).toMatchObject({
          disposition: {
            kind: "already_running",
            activity_ref: refresh.result?.activity_ref,
          },
        });
        expect(readActiveTaskCompileContext(store.db)).toMatchObject({
          captured_by_activity_ref: refresh.result?.activity_ref,
        });
        expect(taskCompileCalls).toBe(0);

        releaseSummary.resolve();
        await controlPlane.waitForIdle();

        expect(taskCompileCalls).toBe(1);
        expect(readScratchpadProjection(store.db).state).toBe("submitted");
        expect(submit.result?.submission_ref).toBeDefined();
        expect(
          readTaskCompileRequestStatus(
            store.db,
            controlPlane.getExecutionStatus(),
            submit.result?.submission_ref,
          ),
        ).toMatchObject({ status: "succeeded" });
      });
    });
  }, 20_000);

  it("logs task_compile Procedure execution errors with bounded details", async () => {
    await withTempStore(async (store) => {
      upsertScratchpadProjection(store.db, {
        topic: "Procedure Core",
        background_summary: "Ready for taskization.",
        current_consensus: ["Implement task compile"],
        open_questions: [],
        task_changes: ["Add compile task"],
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return Promise.reject(createProcedureFailure());
        },
      };
      const logs: Array<{ fields: Record<string, unknown>; message: string }> = [];
      const controlPlane = createControlPlane(store, runner, {
        logger: {
          info(fields, message) {
            logs.push({ fields, message });
          },
        },
      });

      expect(controlPlane.startTaskCompile({}).disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      const errorLog = logs.find((entry) => entry.message === "Procedure execution error");
      expect(errorLog).toBeDefined();
      expect(errorLog?.fields).toMatchObject({
        workflow_kind: "task_compile",
        error_name: "CodexAppServerReadOnlyProcedureError",
        error_code: "turn_failed",
        error_details: {
          turn_status: "failed",
          turn_error_code: "rate_limit_exceeded",
          turn_error_http_status: 429,
        },
      });
      expect(errorLog?.fields).not.toHaveProperty("error_message");
      expect(errorLog?.fields).not.toHaveProperty("error_details.stderr_excerpt");
      expect(controlPlane.getExecutionStatus()).toMatchObject({
        status: "idle",
        last_conclusion: {
          kind: "failed",
          summary:
            "Procedure stopped because the model service is busy. Wait, then review available recovery actions. (provider_rate_limited)",
        },
      });
      const visibleState = JSON.stringify({
        execution: controlPlane.getExecutionStatus(),
        messages: readMainChatMessageWindow(store.db, { anchor: "start" }).items,
      });
      expect(visibleState).not.toContain("/private/var");
      expect(visibleState).not.toContain("/Users/ada");
      expect(visibleState).not.toContain("sk-test-secret");
      expect(visibleState).not.toContain("stderr=");
      expect(readActiveTaskCompileContext(store.db)).toBeNull();
      expect(readScratchpadSourceState(store.db).dirty_since).toBeUndefined();
    });
  });

  it("schedules a newly compiled task when task_compile finishes and the runtime is idle", async () => {
    await withTempStore(async (store) => {
      upsertScratchpadProjection(store.db, {
        topic: "Procedure Core",
        background_summary: "Ready for taskization.",
        current_consensus: ["Implement task compile"],
        open_questions: [],
        task_changes: ["Add compile task"],
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return Promise.resolve({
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
          });
        },
      };
      const observedRunInputs: RunPipelineInput[] = [];
      const controlPlane = createControlPlane(store, runner, {
        runPipelineResolution: {
          kind: "ready",
          runner: {
            runTask(input) {
              observedRunInputs.push(input);
              return Promise.resolve({
                result_kind: "finished",
                outcome: "completed",
                summary: "Run succeeded.",
                checks: "passed",
                docs: "checked_no_change",
              });
            },
          },
        },
      });

      expect(controlPlane.startTaskCompile({}).disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      expect(observedRunInputs).toHaveLength(1);
      expect(observedRunInputs[0]?.dispatch_context.trigger).toBe("task_arrival");
      expect(observedRunInputs[0]).not.toHaveProperty("source_messages");
      expect(observedRunInputs[0]).not.toHaveProperty("clarification_rounds");
      expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
        title: "Compile Worklist",
        status: "done",
      });
    });
  });

  it("opens task_compile clarification when an empty Worklist receives an empty proposal", async () => {
    await withTempStore(async (store) => {
      upsertScratchpadProjection(store.db, {
        topic: "Unclear first task",
        background_summary: "The discussion is not actionable yet.",
        current_consensus: ["Need to decide what should be built."],
        open_questions: [],
        task_changes: ["No concrete deliverable identified."],
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return Promise.resolve({
            decision: "ready",
            proposal: {
              modules: [],
              tasks: [],
            },
          });
        },
      };
      const controlPlane = createControlPlane(store, runner);

      const start = controlPlane.startTaskCompile({});
      expect(start.disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      const active = readActiveClarificationProjection(store.db);
      expect(active).toMatchObject({
        state: "active",
        round: {
          request_payload: {
            title: "Worklist scope needed",
            summary:
              "No existing Worklist task covers this Scratchpad, and no new task was produced.",
          },
        },
      });
      expect(readWorklistProjection(store.db).modules).toEqual([]);
      expect(readScratchpadProjection(store.db)).toMatchObject({
        state: "ready",
        topic: "Unclear first task",
      });
      expect(
        readMainChatMessageWindow(store.db).items.some(
          (message) => message.body === "Worklist is already covered by existing tasks.",
        ),
      ).toBe(false);
    });
  });

  it("treats an empty proposal as covered only when existing tasks are present", async () => {
    await withTempStore(async (store) => {
      applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "existing", name: "Existing Work" }],
          tasks: [
            {
              module_temp_key: "existing",
              title: "Existing task",
              summary: "Already covers the current work.",
              contract: {
                goal: "Keep the existing task.",
                scope: ["Worklist"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-18T03:40:00.000Z"),
      });
      upsertScratchpadProjection(store.db, {
        topic: "Existing task follow-up",
        background_summary: "The Scratchpad repeats existing scope.",
        current_consensus: ["The existing task already covers this."],
        open_questions: [],
        task_changes: ["No new task is needed."],
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return Promise.resolve({
            decision: "ready",
            proposal: {
              modules: [{ temp_key: "unused", name: "Unused Empty Module" }],
              tasks: [],
            },
          });
        },
      };
      const controlPlane = createControlPlane(store, runner);

      expect(controlPlane.startTaskCompile({}).disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      const worklist = readWorklistProjection(store.db);
      expect(worklist.modules).toHaveLength(1);
      expect(worklist.modules[0]?.module.name).toBe("Existing Work");
      expect(worklist.modules[0]?.tasks).toHaveLength(1);
      expect(readScratchpadProjection(store.db)).toMatchObject({
        state: "submitted",
        receipts: [{ topic: "Existing task follow-up" }],
      });
      expect(
        readMainChatMessageWindow(store.db).items.some(
          (message) => message.body === "Worklist is already covered by existing tasks.",
        ),
      ).toBe(false);
    });
  });

  it("schedules one todo task with manual run-now and records the result", async () => {
    await withTempStore(async (store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "phase_7", name: "Phase 7" }],
          tasks: [
            {
              module_temp_key: "phase_7",
              title: "Run first task",
              summary: "Exercise manual run-now.",
              contract: {
                goal: "Run first task",
                scope: ["run-engine"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }
      const controlPlane = createControlPlane(
        store,
        {
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
        },
        {
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask(input) {
                expect(input.dispatch_context.trigger).toBe("manual_run_now");
                expect(input.task.id).toBe(taskId);
                return Promise.resolve({
                  result_kind: "finished",
                  outcome: "completed",
                  summary: "Run succeeded.",
                  user_note_candidate: "Release notes are ready for review.",
                  checks: "passed",
                  docs: "checked_no_change",
                  changed_paths: ["src/run.ts"],
                  promotion: {
                    status: "promoted",
                    summary: "Promoted.",
                    commit_oid: "abcdef1234567890",
                  },
                });
              },
            },
          },
        },
      );

      const started = controlPlane.runSchedulerNow({});
      expect(started.disposition).toMatchObject({
        kind: "scheduled",
        task_id: taskId,
        queued_task_ids: [taskId],
      });
      expect(controlPlane.getExecutionStatus()).toMatchObject({
        status: "running",
        active_task: {
          id: taskId,
          status: "running",
        },
      });

      await controlPlane.waitForIdle();

      expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
        id: taskId,
        status: "done",
      });
      expect(readTaskDetailProjection(store.db, taskId)?.detail.result).toMatchObject({
        result_kind: "finished",
        outcome: "completed",
        summary: "Run succeeded.",
        checks: "passed",
        docs: "checked_no_change",
        changed_paths: ["src/run.ts"],
      });
      expect(
        readProjectTimelineEventItems(store.db).some(
          (event) => event.title === "Promotion reconciled",
        ),
      ).toBe(false);
      const runResultRow = store.db
        .prepare<[string], { result_json: string }>(
          `
            SELECT result_json
            FROM run_results
            WHERE task_id = ?
          `,
        )
        .get(taskId);
      expect(runResultRow?.result_json).not.toContain("timeline_events");
      expect(controlPlane.getExecutionStatus()).toMatchObject({
        status: "idle",
        last_conclusion: {
          kind: "completed",
          task_id: taskId,
        },
      });
    });
  });

  it("uses the task result card instead of a Chat preview card when a Run changes the artifact manifest", async () => {
    await withTempStore(async (store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "artifacts", name: "Artifacts" }],
          tasks: [
            {
              module_temp_key: "artifacts",
              title: "Update artifact preview",
              summary: "Publish a new visual preview manifest.",
              contract: {
                goal: "Update preview",
                scope: ["tutti.artifact.json"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }

      const controlPlane = createControlPlane(
        store,
        {
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
        },
        {
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask(): Promise<RunPipelineResult> {
                return Promise.resolve({
                  result_kind: "finished",
                  outcome: "completed",
                  summary: "Artifact preview manifest updated.",
                  checks: "passed",
                  docs: "checked_no_change",
                  changed_paths: ["tutti.artifact.json"],
                  promotion: {
                    status: "promoted",
                    summary: "Promoted.",
                    commit_oid: "abcdef1234567890",
                  },
                });
              },
            },
          },
        },
      );

      expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
        kind: "scheduled",
        task_id: taskId,
      });
      await controlPlane.waitForIdle();

      const messages = readMainChatMessageWindow(store.db, { anchor: "start" }).items;
      expect(messages.some((message) => message.refs?.artifact_preview !== undefined)).toBe(false);
      const resultMessage = messages.find((message) => message.refs?.task_result !== undefined);
      const runResultId = readTaskRunResultsPage(store.db, taskId)?.items[0]?.id;
      if (runResultId === undefined) {
        throw new Error("expected run result id");
      }
      expect(resultMessage).toMatchObject({
        author: { kind: "agent", ref: "tutti", display_name: "Tenso" },
        message_kind: "agent_text",
        refs: {
          scratchpad_source: "exclude",
          task_id: taskId,
          task_result: {
            kind: "task_result",
            title: "Task completed",
            status: "completed",
            task_id: taskId,
            task_title: "Update artifact preview",
            latest_run_result_id: runResultId,
            summary: "Artifact preview manifest updated.",
          },
        },
      });
    });
  });

  it("projects promoted shared Reference files and automatically summarizes them", async () => {
    await withTempStore(async (store) => {
      await withGitWorkspace(async (workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "docs/reference/reports/weekly"), { recursive: true });
        writeFileSync(join(workspaceRoot, "docs/reference/README.md"), "# References\n", "utf8");
        writeFileSync(join(workspaceRoot, "docs/reference/report.pdf"), "report\n", "utf8");
        writeFileSync(
          join(workspaceRoot, "docs/reference/reports/weekly/summary.md"),
          "summary\n",
          "utf8",
        );
        commitAll(workspaceRoot, "Generated reference files");
        const taskId = createQueuedTask(store, "Create reference deliverables");
        const summarizedPaths: string[] = [];
        const controlPlane = createControlPlane(
          store,
          {
            runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            runReferenceFileSummary(
              input: ReferenceFileSummaryWorkflowInput,
            ): Promise<ReferenceFileSummaryWorkflowOutput> {
              summarizedPaths.push(input.file.path);
              return Promise.resolve({
                decision: "summarized",
                summary: `Summary for ${input.file.name}`,
                unavailable_reason: "",
                read_paths: [input.file.path],
              });
            },
          },
          {
            projectContext: { workspaceRoot, projectName: "Reference project" },
            runPipelineResolution: {
              kind: "ready",
              runner: {
                runTask(): Promise<RunPipelineResult> {
                  return Promise.resolve({
                    result_kind: "finished",
                    outcome: "completed",
                    summary: "Created shared reference deliverables.",
                    checks: "passed",
                    docs: "checked_no_change",
                    changed_paths: [
                      "docs/reference/report.pdf",
                      "docs/reference/reports/weekly/summary.md",
                      "docs/reference/README.md",
                      "src/unrelated.ts",
                    ],
                    promotion: {
                      status: "promoted",
                      summary: "Promoted.",
                      commit_oid: git(workspaceRoot, ["rev-parse", "HEAD"]),
                    },
                  });
                },
              },
            },
          },
        );

        expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
          kind: "scheduled",
          task_id: taskId,
        });
        await controlPlane.waitForIdle();

        const resultMessage = readMainChatMessageWindow(store.db, { anchor: "start" }).items.find(
          (message) => message.refs?.task_result?.task_id === taskId,
        );
        expect(resultMessage?.refs?.task_result?.generated_files).toEqual([
          {
            path: "docs/reference/report.pdf",
            name: "report.pdf",
            size_bytes: 7,
          },
          {
            path: "docs/reference/reports/weekly/summary.md",
            name: "summary.md",
            group: "reports",
            size_bytes: 8,
            media_type: "text/markdown",
          },
        ]);
        expect(summarizedPaths.sort()).toEqual([
          "docs/reference/report.pdf",
          "docs/reference/reports/weekly/summary.md",
        ]);
        expect(readReferenceSummaryTargets({ workspaceRoot })).toEqual([]);

        await controlPlane.dispose();
      });
    });
  });

  it("posts failed task result as a Tenso main chat card", async () => {
    await withTempStore(async (store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "phase_failure", name: "Failure" }],
          tasks: [
            {
              module_temp_key: "phase_failure",
              title: "Run failing task",
              summary: "Exercise failed Run feedback.",
              contract: {
                goal: "Run failing task",
                scope: ["run-engine"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }
      const controlPlane = createControlPlane(
        store,
        {
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
        },
        {
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask() {
                return Promise.resolve({
                  result_kind: "failed",
                  summary: "Checks failed.",
                  error_code: "checks_failed",
                  retryable: false,
                  promotion: {
                    status: "not_attempted",
                    summary: "Promotion did not run.",
                  },
                });
              },
            },
          },
        },
      );

      expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
        kind: "scheduled",
        task_id: taskId,
      });
      await controlPlane.waitForIdle();

      expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
        id: taskId,
        status: "failed",
      });
      const messages = readMainChatMessageWindow(store.db, { anchor: "start" }).items;
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({
        author: { kind: "agent", ref: "tutti", display_name: "Tenso" },
        message_kind: "agent_text",
        refs: {
          scratchpad_source: "exclude",
          task_id: taskId,
          task_result: {
            kind: "task_result",
            status: "failed",
            title: "Task failed",
            task_id: taskId,
            task_title: "Run failing task",
            module_name: "Failure",
            summary: "Checks failed.",
            error_code: "checks_failed",
          },
        },
      });
    });
  });

  it("preserves a committed Run result when post-commit reporting throws", async () => {
    await withTempStore(async (store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "report", name: "Report" }],
          tasks: [
            {
              module_temp_key: "report",
              title: "Complete page",
              summary: "Complete page",
              contract: { goal: "Complete page", scope: ["page"] },
            },
          ],
        },
      });
      const taskId = applied.changed_task_ids[0]!;
      const controlPlane = createControlPlane(
        store,
        {
          runScratchpadRefresh: () => Promise.reject(new Error("unexpected")),
          runTaskCompile: () => Promise.reject(new Error("unexpected")),
        },
        {
          logger: {
            info: (_fields, message) => {
              if (message === "Run pipeline completed") throw new Error("logging unavailable");
            },
          },
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask: () =>
                Promise.resolve({
                  result_kind: "finished",
                  outcome: "completed",
                  summary: "Page completed.",
                  checks: "passed",
                  docs: "checked_no_change",
                }),
            },
          },
        },
      );
      expect(controlPlane.runSchedulerNow({}).disposition.kind).toBe("scheduled");
      await controlPlane.waitForIdle();
      expect(controlPlane.getExecutionStatus().last_conclusion?.kind).toBe("completed");
      expect(readTaskRunResultsPage(store.db, taskId, {})?.items).toHaveLength(1);
      expect(readTaskDetailProjection(store.db, taskId)?.detail.result).toMatchObject({
        result_kind: "finished",
        outcome: "completed",
        summary: "Page completed.",
      });
    });
  });

  it("overlays pending approval on execution status while preserving active Run context", async () => {
    await withTempStore(async (store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "phase_approval", name: "Approval" }],
          tasks: [
            {
              module_temp_key: "phase_approval",
              title: "Install dependencies",
              summary: "Exercise approval overlay.",
              contract: {
                goal: "Install dependencies",
                scope: ["run-engine"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }

      let activeApproval: ActiveApprovalProjection = { state: "none" };
      let finishRun: ((result: RunPipelineResult) => void) | undefined;
      const runFinished = new Promise<RunPipelineResult>((resolve) => {
        finishRun = resolve;
      });
      const controlPlane = createControlPlane(
        store,
        {
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
        },
        {
          readActiveApproval: () => activeApproval,
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask() {
                return runFinished;
              },
            },
          },
        },
      );

      expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
        kind: "scheduled",
        task_id: taskId,
      });
      activeApproval = {
        state: "pending",
        request: {
          approval_id: createApprovalRequestId(),
          request_kind: "command_execution",
          title: "Approve command",
          summary: "Codex wants to run: npm install",
          requested_at: "2026-05-18T04:00:00.000Z",
          decisions: [
            {
              decision_id: "allow_once",
              kind: "allow_once",
              label: "Allow once",
              tone: "primary",
            },
          ],
        },
      };

      expect(controlPlane.getExecutionStatus()).toMatchObject({
        status: "pending",
        summary: "Waiting for approval: Codex wants to run: npm install",
        active_task: {
          id: taskId,
          status: "running",
        },
        active_activity: {
          activity_kind: "run",
        },
        blocked_by: {
          kind: "approval",
          approval_id: activeApproval.request.approval_id,
        },
      });

      activeApproval = { state: "none" };
      finishRun?.({
        result_kind: "finished",
        outcome: "completed",
        summary: "Run succeeded.",
        checks: "passed",
        docs: "checked_no_change",
      });
      await controlPlane.waitForIdle();

      expect(controlPlane.getExecutionStatus()).toMatchObject({
        status: "idle",
        last_conclusion: {
          kind: "completed",
          task_id: taskId,
        },
      });
    });
  });

  it("continues scheduling queued todo tasks after a Run completes", async () => {
    await withTempStore(async (store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "phase_7", name: "Phase 7" }],
          tasks: [
            {
              module_temp_key: "phase_7",
              title: "Run first task",
              summary: "Exercise scheduler continuation.",
              contract: {
                goal: "Run first task",
                scope: ["run-engine"],
              },
            },
            {
              module_temp_key: "phase_7",
              title: "Run second task",
              summary: "Exercise queued scheduler continuation.",
              contract: {
                goal: "Run second task",
                scope: ["run-engine"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const firstTaskId = applied.changed_task_ids[0];
      const secondTaskId = applied.changed_task_ids[1];
      if (firstTaskId === undefined || secondTaskId === undefined) {
        throw new Error("expected task ids");
      }
      const observedRunInputs: RunPipelineInput[] = [];
      const controlPlane = createControlPlane(
        store,
        {
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
        },
        {
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask(input) {
                observedRunInputs.push(input);
                return Promise.resolve({
                  result_kind: "finished",
                  outcome: "completed",
                  summary: `Run succeeded for ${input.task.title}.`,
                  checks: "passed",
                  docs: "checked_no_change",
                });
              },
            },
          },
        },
      );

      expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
        kind: "scheduled",
        task_id: firstTaskId,
        queued_task_ids: [firstTaskId, secondTaskId],
      });
      await controlPlane.waitForIdle();

      expect(observedRunInputs.map((input) => input.task.id)).toEqual([firstTaskId, secondTaskId]);
      expect(observedRunInputs.map((input) => input.dispatch_context.trigger)).toEqual([
        "manual_run_now",
        "task_arrival",
      ]);
      for (const input of observedRunInputs) {
        expect(input).not.toHaveProperty("source_messages");
        expect(input).not.toHaveProperty("clarification_rounds");
      }
      expect(readWorklistProjection(store.db).modules[0]?.tasks).toMatchObject([
        { id: firstTaskId, status: "done" },
        { id: secondTaskId, status: "done" },
      ]);
    });
  });

  it("reports each completed task as a task result card", async () => {
    await withTempStore(async (store) => {
      const firstApplied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "phase_1", name: "Phase 1" }],
          tasks: [
            {
              module_temp_key: "phase_1",
              title: "Run first task",
              summary: "Complete the first increment.",
              contract: {
                goal: "Run first task",
                scope: ["run-engine"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const firstTaskId = firstApplied.changed_task_ids[0];
      if (firstTaskId === undefined) {
        throw new Error("expected first task id");
      }

      const controlPlane = createControlPlane(
        store,
        {
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          runContextSync(): Promise<ContextSyncWorkflowOutput> {
            return Promise.resolve({
              summary: "Stage-completion docs are already current.",
              updates: [],
            });
          },
        },
        {
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask(input) {
                return Promise.resolve({
                  result_kind: "finished",
                  outcome: "completed",
                  summary: `Run succeeded for ${input.task.title}.`,
                  checks: "passed",
                  docs: "checked_no_change",
                });
              },
            },
          },
        },
      );

      expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
        kind: "scheduled",
        task_id: firstTaskId,
      });
      await controlPlane.waitForIdle();

      const secondApplied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "phase_2", name: "Phase 2" }],
          tasks: [
            {
              module_temp_key: "phase_2",
              title: "Run second task",
              summary: "Complete the second increment.",
              contract: {
                goal: "Run second task",
                scope: ["run-engine"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-18T04:10:00.000Z"),
      });
      const secondTaskId = secondApplied.changed_task_ids[0];
      if (secondTaskId === undefined) {
        throw new Error("expected second task id");
      }

      expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
        kind: "scheduled",
        task_id: secondTaskId,
      });
      await controlPlane.waitForIdle();

      const completedResultMessages = readMainChatMessageWindow(store.db, {
        anchor: "start",
        limit: 20,
      }).items.filter((message) => message.refs?.task_result?.status === "completed");

      expect(completedResultMessages).toHaveLength(2);
      expect(completedResultMessages.map((message) => message.refs?.task_result?.title)).toEqual([
        "Task completed",
        "Task completed",
      ]);
      expect(completedResultMessages.map((message) => message.refs?.task_result?.task_id)).toEqual([
        firstTaskId,
        secondTaskId,
      ]);
      expect(completedResultMessages[1]?.refs?.task_result).toMatchObject({
        status: "completed",
        task_id: secondTaskId,
        task_title: "Run second task",
        module_name: "Phase 2",
        summary: "Run succeeded for Run second task.",
      });
    });
  });

  it("projects Run pipeline stage progress through execution status", async () => {
    await withTempStore(async (store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "phase_7", name: "Phase 7" }],
          tasks: [
            {
              module_temp_key: "phase_7",
              title: "Run staged task",
              summary: "Exercise stage projection.",
              contract: {
                goal: "Run staged task",
                scope: ["run-engine"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }

      let resolveStageReported: (() => void) | undefined;
      const stageReported = new Promise<void>((resolve) => {
        resolveStageReported = resolve;
      });
      let resolveRun: ((result: RunPipelineResult) => void) | undefined;
      const runResult = new Promise<RunPipelineResult>((resolve) => {
        resolveRun = resolve;
      });
      const controlPlane = createControlPlane(
        store,
        {
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
        },
        {
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask(input) {
                input.on_stage?.({
                  stage: "checks",
                  summary: "running project checks.",
                });
                resolveStageReported?.();
                return runResult;
              },
            },
          },
        },
      );

      expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
        kind: "scheduled",
        task_id: taskId,
      });
      await stageReported;
      expect(controlPlane.getExecutionStatus()).toMatchObject({
        status: "running",
        summary: "Running task: Run staged task - running project checks.",
        active_task: {
          id: taskId,
        },
        active_activity: {
          activity_kind: "run",
        },
      });

      resolveRun?.({
        result_kind: "finished",
        outcome: "completed",
        summary: "Run succeeded.",
        checks: "passed",
        docs: "checked_no_change",
        changed_paths: ["src/run.ts"],
        promotion: {
          status: "promoted",
          summary: "Promoted.",
          commit_oid: "abcdef1234567890",
        },
      });
      await controlPlane.waitForIdle();
      expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
        id: taskId,
        status: "done",
      });
    });
  });

  it("leaves completed Worklists idle without automatic document maintenance", async () => {
    vi.useFakeTimers();
    try {
      await withTempStore(async (store) => {
        const applied = applyTaskCompileProposal(store.db, {
          workflow_ref: createWorkflowInvocationRef(),
          proposal: {
            modules: [{ temp_key: "release", name: "Release" }],
            tasks: [
              {
                module_temp_key: "release",
                title: "Finish release task",
                summary: "Complete the only task in the batch.",
                contract: {
                  goal: "Finish release task",
                  scope: ["run-engine"],
                },
              },
            ],
          },
          now: () => new Date("2026-05-18T03:50:00.000Z"),
        });
        const taskId = applied.changed_task_ids[0];
        if (taskId === undefined) {
          throw new Error("expected task id");
        }
        const observedContextSyncInputs: ContextSyncWorkflowInput[] = [];
        const controlPlane = createControlPlane(
          store,
          {
            runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            runContextSync(input: ContextSyncWorkflowInput): Promise<ContextSyncWorkflowOutput> {
              observedContextSyncInputs.push(input);
              return Promise.resolve({ summary: "No changes.", updates: [] });
            },
          },
          {
            runPipelineResolution: {
              kind: "ready",
              runner: {
                runTask() {
                  return Promise.resolve({
                    result_kind: "finished",
                    outcome: "completed",
                    summary: "Run succeeded.",
                    user_note_candidate: "Release notes are ready for review.",
                    checks: "passed",
                    docs: "checked_no_change",
                    changed_paths: ["src/run.ts"],
                    promotion: {
                      status: "promoted",
                      summary: "Promoted.",
                      commit_oid: "abcdef1234567890",
                    },
                  });
                },
              },
            },
          },
        );

        try {
          expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
            kind: "scheduled",
            task_id: taskId,
          });
          await vi.advanceTimersByTimeAsync(0);
          expect(observedContextSyncInputs).toHaveLength(0);
          expect(controlPlane.getExecutionStatus()).toMatchObject({
            status: "idle",
            last_conclusion: {
              kind: "completed",
              task_id: taskId,
            },
          });

          await vi.advanceTimersByTimeAsync(60_000);
          expect(observedContextSyncInputs).toHaveLength(0);
          expect(controlPlane.getExecutionStatus().status).toBe("idle");
          expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
            id: taskId,
            status: "done",
          });
        } finally {
          await controlPlane.dispose();
        }
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets a foreground Submit supersede pending automatic context_sync", async () => {
    vi.useFakeTimers();
    try {
      await withTempStore(async (store) => {
        const taskId = createQueuedTask(store, "Finish the current worklist");
        upsertScratchpadProjection(store.db, {
          topic: "Next worklist",
          background_summary: "The team is ready to submit the next planning cycle.",
          current_consensus: ["Submit the next cycle before maintenance"],
          open_questions: [],
          task_changes: [],
          now: () => new Date("2026-05-18T03:55:00.000Z"),
        });
        const runResult = deferred<RunPipelineResult>();
        const runSettled = deferred<void>();
        const contextSyncOutput = deferred<ContextSyncWorkflowOutput>();
        const observedContextSyncInputs: ContextSyncWorkflowInput[] = [];
        const controlPlane = createControlPlane(
          store,
          {
            runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
              return Promise.resolve({
                decision: "ready",
                proposal: { modules: [], tasks: [] },
              });
            },
            runContextSync(input: ContextSyncWorkflowInput): Promise<ContextSyncWorkflowOutput> {
              observedContextSyncInputs.push(input);
              return contextSyncOutput.promise;
            },
          },
          {
            runPipelineResolution: {
              kind: "ready",
              runner: {
                runTask() {
                  return runResult.promise;
                },
              },
            },
            runLifecycle: {
              started() {},
              settled() {
                runSettled.resolve();
              },
            },
          },
        );

        try {
          expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
            kind: "scheduled",
            task_id: taskId,
          });
          runResult.resolve({
            result_kind: "finished",
            outcome: "completed",
            summary: "Run succeeded.",
            checks: "passed",
            docs: "checked_no_change",
          });
          await runSettled.promise;

          expect(controlPlane.startTaskCompile({}).disposition).toEqual({ kind: "accepted" });
          await controlPlane.waitForIdle();
          await vi.advanceTimersByTimeAsync(30_000);

          expect(observedContextSyncInputs).toHaveLength(0);
          expect(controlPlane.getExecutionStatus().status).toBe("idle");
        } finally {
          contextSyncOutput.resolve({
            summary: "Stage-completion docs are already current.",
            updates: [],
          });
          await controlPlane.dispose();
        }
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs startup recovery for stale running tasks", async () => {
    await withTempStore((store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "recovery", name: "Recovery" }],
          tasks: [
            {
              module_temp_key: "recovery",
              title: "Recover stale activity",
              summary: "The task was running before restart.",
              contract: {
                goal: "Recover stale activity.",
                scope: ["src/recovery.ts"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }
      const activityRef = createActivityRef();
      markTaskRunStarted(store.db, {
        task_id: taskId,
        activity_ref: activityRef,
        now: () => new Date("2026-05-18T03:55:00.000Z"),
      });
      const controlPlane = createControlPlane(store, {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
      });

      const recovery = controlPlane.runStartupRecovery({
        interruptedCommandCount: 1,
      });

      expect(recovery).toMatchObject({
        kind: "recovered",
        recovered_run_count: 1,
        accepted_checkpoint_run_count: 0,
        interrupted_command_count: 1,
      });
      expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
        id: taskId,
        status: "failed",
      });
      expect(readTaskDetailProjection(store.db, taskId)?.detail.result).toMatchObject({
        result_kind: "failed",
        error_code: "run_interrupted_by_restart",
      });
      expect(readRecoverySummariesPage(store.db).items[0]).toMatchObject({
        affected_activities: [activityRef],
        summary:
          "Startup recovery completed: 1 stale Run marked failed; 1 in-progress command interrupted.",
      });
      expect(controlPlane.getExecutionStatus()).toMatchObject({
        status: "idle",
        last_conclusion: {
          kind: "recovered",
          activity_ref: activityRef,
        },
      });
      return Promise.resolve();
    });
  });

  it(
    "restores an accepted checkpoint and then replays its result command",
    async () => {
      await withTempStore(async (store) => {
        await withGitWorkspace((workspaceRoot) => {
          writeFileSync(join(workspaceRoot, "README.md"), "# Recovery fixture\n", "utf8");
          commitAll(workspaceRoot, "Initial commit");
          const applied = applyTaskCompileProposal(store.db, {
            workflow_ref: createWorkflowInvocationRef(),
            proposal: {
              modules: [{ temp_key: "recovery", name: "Recovery" }],
              tasks: [
                {
                  module_temp_key: "recovery",
                  title: "Recover accepted activity",
                  summary: "The checkpoint completed before restart.",
                  contract: {
                    goal: "Recover accepted activity.",
                    scope: ["src/recovered.ts"],
                  },
                },
              ],
            },
          });
          const taskId = applied.changed_task_ids[0];
          if (taskId === undefined) {
            throw new Error("expected task id");
          }
          const activityRef = createActivityRef();
          markTaskRunStarted(store.db, { task_id: taskId, activity_ref: activityRef });
          mkdirSync(join(workspaceRoot, "src"), { recursive: true });
          writeFileSync(join(workspaceRoot, "src", "recovered.ts"), "export const ok = true;\n");
          git(workspaceRoot, ["add", "-A"]);
          git(workspaceRoot, [
            "commit",
            "-m",
            "Complete recovery fixture",
            "-m",
            `Task: ${taskId}\nActivity: ${activityRef}\nPrevious-Accepted: none`,
          ]);
          const commandId = createIdempotencyKey();
          store.db
            .prepare<[string, string, string, string]>(
              `
              INSERT INTO command_idempotency_records (
                command_id, command_name, target_ref, request_hash, status, created_at, updated_at
              ) VALUES (?, 'record_run_result', ?, 'sha256:recovery', 'in_progress', ?, ?)
            `,
            )
            .run(commandId, activityRef, "2026-05-18T03:55:00.000Z", "2026-05-18T03:55:00.000Z");

          const frames: string[] = [];
          const events = new WorkspaceEventBus();
          events.subscribe((frame) => frames.push(frame));
          const controlPlane = createControlPlane(
            store,
            {
              runScratchpadRefresh: () => Promise.reject(new Error("not expected")),
              runTaskCompile: () => Promise.reject(new Error("not expected")),
            },
            { events },
          );
          const recovery = controlPlane.runStartupRecovery({
            workspaceRoot,
            recoverInProgressCommands: true,
          });

          expect(recovery).toMatchObject({
            kind: "recovered",
            recovered_run_count: 1,
            accepted_checkpoint_run_count: 1,
            interrupted_command_count: 0,
          });
          expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
            id: taskId,
            status: "done",
          });
          expect(readTaskDetailProjection(store.db, taskId)?.detail.result).toMatchObject({
            result_kind: "finished",
            outcome: "completed",
            checks: "passed",
            docs: "not_checked",
            changed_paths: ["src/recovered.ts"],
            promotion: {
              status: "promoted",
              commit_oid: git(workspaceRoot, ["rev-parse", "HEAD"]),
            },
          });
          expect(git(workspaceRoot, ["rev-parse", `tutti/accepted/${activityRef}^{commit}`])).toBe(
            git(workspaceRoot, ["rev-parse", "HEAD"]),
          );
          expect(
            store.db
              .prepare<
                [string],
                { status: string }
              >("SELECT status FROM command_idempotency_records WHERE command_id = ?")
              .get(commandId),
          ).toEqual({ status: "completed" });
          expect(frames.join("\n")).toContain('"kind":"artifacts"');
          return Promise.resolve();
        });
      });
    },
    GIT_RECOVERY_TEST_TIMEOUT_MS,
  );

  it("replays sealed task-bound clarification rounds during startup recovery", async () => {
    await withTempStore(async (store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "recovery", name: "Recovery" }],
          tasks: [
            {
              module_temp_key: "recovery",
              title: "Replay sealed round",
              summary: "The task is waiting for follow-up replay.",
              contract: {
                goal: "Replay the sealed task-bound round.",
                scope: ["src/replay.ts"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }
      const activityRef = createActivityRef();
      markTaskRunStarted(store.db, {
        task_id: taskId,
        activity_ref: activityRef,
        now: () => new Date("2026-05-18T03:55:00.000Z"),
      });
      const needsHuman = recordRunNeedsHumanResult(store.db, {
        activity_ref: activityRef,
        task_id: taskId,
        run_lineage: { attempt: 1, kind: "initial" },
        result: {
          result_kind: "needs_human",
          summary: "Need a human answer.",
          clarification_request_payload: {
            summary: "Need replay input",
            request: "Provide replay context.",
          },
        },
        now: () => new Date("2026-05-18T03:56:00.000Z"),
      });
      const roundId = needsHuman.round.id as ClarificationRoundRef;
      createClarificationRoundMessage(store.db, {
        round_id: roundId,
        body: "Need another detail.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T03:57:00.000Z"),
      });
      submitClarificationRound(store.db, {
        round_id: roundId,
        accepted_command_id: "cmd_replay_round",
        now: () => new Date("2026-05-18T03:58:00.000Z"),
      });

      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runFollowUpCheck(input: FollowUpCheckWorkflowInput) {
          expect(input.clarification_round_ref).toBe(roundId);
          return Promise.resolve({
            decision: "needs_more_input" as const,
            summary: "More context is needed.",
            clarification_request_payload: {
              summary: "Need one more answer",
              request: "Please provide the missing detail.",
            },
          });
        },
      };
      const controlPlane = createControlPlane(store, runner);

      const recovery = controlPlane.runStartupRecovery();
      expect(recovery).toMatchObject({
        kind: "recovered",
        recovered_run_count: 0,
        replayed_round_ids: [roundId],
      });
      await controlPlane.waitForIdle();

      const previousRound = readClarificationRoundProjection(store.db, roundId);
      expect(previousRound).toMatchObject({
        status: "sealed",
        successor_status: "materialized",
        successor_ref: { kind: "next_round" },
      });
      const active = readActiveClarificationProjection(store.db);
      expect(active).toMatchObject({
        state: "active",
        round: {
          status: "writable",
          request_payload: {
            summary: "Need one more answer",
          },
        },
      });
      expect(readRecoverySummariesPage(store.db).items[0]).toMatchObject({
        affected_activities: [],
        summary: "Startup recovery completed: 1 sealed clarification round replayed.",
      });
    });
  });

  it("clears a stale Scratchpad in-flight owner during startup without losing dirty source", async () => {
    await withTempStore(async (store) => {
      const activityRef = createActivityRef();
      const source = createMainChatMessage(store.db, {
        body: "A message that still needs Scratchpad refresh.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const controlPlane = createControlPlane(store, {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.reject(new Error("not expected during startup assertion"));
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
      });
      controlPlane.notifyScratchpadSourceChanged(source);
      markScratchpadRefreshStarted(store.db, {
        activityRef,
        now: () => new Date("2026-05-18T03:55:00.000Z"),
      });

      const recovery = controlPlane.runStartupRecovery();
      controlPlane.beginShutdown();
      expect(recovery).toMatchObject({
        kind: "recovered",
        recovered_scratchpad_refresh_count: 1,
      });
      expect(readScratchpadSourceState(store.db).dirty_since).toBeDefined();
      expect(readScratchpadSourceState(store.db).in_flight).toBeUndefined();
      await controlPlane.dispose();
    });
  });

  it(
    "requeues an active Task Compile Context whose runtime owner disappeared",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "app.js"), "export const value = 1;\n");
        commitAll(workspaceRoot, "Initial app without project notes");
        const beforeHead = git(workspaceRoot, ["rev-parse", "HEAD"]);
        await withTempStore(async (store) => {
          upsertScratchpadProjection(store.db, {
            topic: "Recovered compile",
            background_summary: "The frozen compile input survived a Host restart.",
            current_consensus: ["Resume from the durable context"],
            open_questions: [],
            task_changes: ["Create the recovered task"],
            now: () => new Date("2026-05-18T03:50:00.000Z"),
          });
          const workflowRef = createWorkflowInvocationRef();
          captureTaskCompileContext(store.db, {
            workflow_ref: workflowRef,
            captured_by_activity_ref: createActivityRef(),
            now: () => new Date("2026-05-18T03:55:00.000Z"),
          });
          let taskCompileCalls = 0;
          const unexpectedDocumentWork = vi.fn(() =>
            Promise.reject(new Error("Document work must not run")),
          );
          const controlPlane = createControlPlane(
            store,
            {
              runProjectBriefRefresh: unexpectedDocumentWork,
              runContextSync: unexpectedDocumentWork,
              runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
                return Promise.reject(new Error("not expected"));
              },
              runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
                taskCompileCalls += 1;
                return Promise.resolve({
                  decision: "ready",
                  proposal: {
                    modules: [{ temp_key: "recovery", name: "Recovery" }],
                    tasks: [
                      {
                        module_temp_key: "recovery",
                        title: "Complete recovered compile",
                        summary: "Verify durable Task Compile recovery.",
                        contract: {
                          goal: "Complete recovered compile",
                          scope: ["control-plane recovery"],
                        },
                      },
                    ],
                  },
                });
              },
            },
            { projectContext: { workspaceRoot, projectName: "Recovered project" } },
          );

          expect(controlPlane.runStartupRecovery()).toMatchObject({
            kind: "recovered",
            recovered_task_compile_count: 1,
          });
          await controlPlane.waitForIdle();

          expect(taskCompileCalls).toBe(1);
          expect(unexpectedDocumentWork).not.toHaveBeenCalled();
          expect(git(workspaceRoot, ["rev-parse", "HEAD"])).toBe(beforeHead);
          expect(git(workspaceRoot, ["status", "--porcelain"])).toBe("");
          expect(readActiveTaskCompileContext(store.db)).toBeNull();
          expect(readWorklistProjection(store.db).modules[0]?.tasks[0]?.title).toBe(
            "Complete recovered compile",
          );
        });
      });
    },
    GIT_RECOVERY_TEST_TIMEOUT_MS,
  );

  it("resumes an accepted Task Compile submission that crashed before context capture", async () => {
    await withTempStore(async (store) => {
      const source = createMainChatMessage(store.db, {
        body: "Turn this accepted submission into a durable task.",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      upsertScratchpadProjection(store.db, {
        topic: "Pre-submit state",
        background_summary: "The source still needs its Submit-time refresh.",
        current_consensus: [],
        open_questions: [],
        task_changes: [],
        now: () => new Date("2026-05-18T03:51:00.000Z"),
      });
      markScratchpadSourceDirty(store.db, {
        now: () => new Date("2026-05-18T03:52:00.000Z"),
      });
      const workflowRef = createWorkflowInvocationRef();
      recordTaskCompileSubmission(store.db, {
        workflow_ref: workflowRef,
        accepted_activity_ref: createActivityRef(),
        source_window: {
          through: {
            created_at: source.created_at,
            message_id: source.id as MessageId,
          },
        },
        now: () => new Date("2026-05-18T03:53:00.000Z"),
      });
      enqueueControlPlaneIntent(store.db, {
        kind: "task_compile_start",
        ownerKind: "task_compile",
        ownerRef: workflowRef,
        dedupeKey: `task_compile_start:${workflowRef}`,
        lane: "foreground",
        priority: 30,
        now: () => new Date("2026-05-18T03:53:00.000Z"),
      });

      let scratchpadCalls = 0;
      let taskCompileCalls = 0;
      const controlPlane = createControlPlane(store, {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          scratchpadCalls += 1;
          return Promise.resolve({
            decision: "ready",
            scratchpad_snapshot: {
              topic: "Recovered accepted submission",
              background_summary: "The pinned source was refreshed after restart.",
              current_consensus: ["Continue the accepted Submit"],
              open_questions: [],
              task_changes: ["Create the recovered task"],
            },
          });
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          taskCompileCalls += 1;
          return Promise.resolve({
            decision: "ready",
            proposal: {
              modules: [{ temp_key: "recovery", name: "Recovery" }],
              tasks: [
                {
                  module_temp_key: "recovery",
                  title: "Resume accepted submission",
                  summary: "Prove the pre-context boundary survives restart.",
                  contract: {
                    goal: "Resume the accepted Task Compile submission",
                    scope: ["durable submission boundary"],
                  },
                },
              ],
            },
          });
        },
      });

      expect(controlPlane.runStartupRecovery()).toMatchObject({
        kind: "recovered",
        recovered_task_compile_count: 1,
      });
      await controlPlane.waitForIdle();

      expect(scratchpadCalls).toBe(1);
      expect(taskCompileCalls).toBe(1);
      expect(readPendingTaskCompileSubmission(store.db)).toBeNull();
      expect(readActiveTaskCompileContext(store.db)).toBeNull();
      expect(readWorklistProjection(store.db).modules[0]?.tasks[0]?.title).toBe(
        "Resume accepted submission",
      );
      expect(
        readControlPlaneIntentByDedupeKey(store.db, `task_compile_start:${workflowRef}`)?.state,
      ).toBe("completed");
    });
  });

  it("records Run needs-human as a pending task-bound clarification", async () => {
    await withTempStore(async (store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "phase_8", name: "Phase 8" }],
          tasks: [
            {
              module_temp_key: "phase_8",
              title: "Pick implementation mode",
              summary: "The task needs a human product choice.",
              contract: {
                goal: "Implement the chosen mode.",
                scope: ["src/mode.ts"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }
      const controlPlane = createControlPlane(
        store,
        {
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
        },
        {
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask(input) {
                expect(input.task.id).toBe(taskId);
                return Promise.resolve({
                  result_kind: "needs_human",
                  summary: "Need a mode decision before editing.",
                  clarification_request_payload: {
                    title: "Choose mode",
                    summary: "The Run needs a human mode decision.",
                    request: "Should this task implement mode A or mode B?",
                  },
                  changed_paths: [],
                });
              },
            },
          },
        },
      );

      const started = controlPlane.runSchedulerNow({});
      expect(started.disposition).toMatchObject({
        kind: "scheduled",
        task_id: taskId,
      });

      await controlPlane.waitForIdle();

      const activeClarification = readActiveClarificationProjection(store.db);
      expect(activeClarification).toMatchObject({
        state: "active",
        thread: {
          owner: { kind: "task", task_id: taskId },
        },
        round: {
          request_payload: {
            summary: "The Run needs a human mode decision.",
            request: "Should this task implement mode A or mode B?",
          },
        },
      });
      if (activeClarification.state !== "active") {
        throw new Error("expected active clarification");
      }
      expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
        id: taskId,
        status: "pending",
        active_clarification_thread_ref: activeClarification.thread.id,
      });
      expect(readTaskDetailProjection(store.db, taskId)?.detail.result).toMatchObject({
        result_kind: "needs_human",
        clarification_thread_ref: activeClarification.thread.id,
        summary: "Need a mode decision before editing.",
        changed_paths: [],
      });
      expect(
        readClarificationRoundMessagesWindow(
          store.db,
          activeClarification.round.id as ClarificationRoundRef,
        )?.items,
      ).toMatchObject([
        {
          message_kind: "clarification_request",
          body: "Should this task implement mode A or mode B?",
        },
      ]);
      expect(controlPlane.getExecutionStatus()).toMatchObject({
        status: "pending",
        summary: "The Run needs a human mode decision.",
        blocked_by: {
          kind: "clarification",
          thread_id: activeClarification.thread.id,
          round_id: activeClarification.round.id,
        },
        last_conclusion: {
          kind: "needs_human",
          task_id: taskId,
        },
      });
      expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
        kind: "blocked_by_clarification",
        thread_id: activeClarification.thread.id,
        round_id: activeClarification.round.id,
      });
    });
  });

  it.each(["human", "development_operator"] as const)(
    "smoke: task-bound follow-up from %s completes continuation Run",
    async (answerKind) => {
      await withTempStore(async (store) => {
        const applied = applyTaskCompileProposal(store.db, {
          workflow_ref: createWorkflowInvocationRef(),
          proposal: {
            modules: [{ temp_key: "phase_8", name: "Phase 8" }],
            tasks: [
              {
                module_temp_key: "phase_8",
                title: "Continue after answer",
                summary: "The task needs a human answer before continuing.",
                contract: {
                  goal: "Continue once the user answers.",
                  scope: ["src/mode.ts"],
                },
              },
            ],
          },
          now: () => new Date("2026-05-18T03:50:00.000Z"),
        });
        const taskId = applied.changed_task_ids[0];
        if (taskId === undefined) {
          throw new Error("expected task id");
        }

        const followUpInputs: FollowUpCheckWorkflowInput[] = [];
        const runInputs: RunPipelineInput[] = [];
        let resolveContinuationStarted: (() => void) | undefined;
        const continuationStarted = new Promise<void>((resolve) => {
          resolveContinuationStarted = resolve;
        });
        let resolveContinuation: ((result: RunPipelineResult) => void) | undefined;
        const continuationResult = new Promise<RunPipelineResult>((resolve) => {
          resolveContinuation = resolve;
        });
        const runner: ProcedureWorkflowRunner = {
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          runFollowUpCheck(input: FollowUpCheckWorkflowInput) {
            followUpInputs.push(input);
            return Promise.resolve({
              decision: "resume" as const,
              summary: "The answer resolves the blocker.",
            });
          },
        };
        const controlPlane = createControlPlane(store, runner, {
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask(input) {
                runInputs.push(input);
                if (input.dispatch_context.trigger === "continuation") {
                  resolveContinuationStarted?.();
                  return continuationResult;
                }

                return Promise.resolve({
                  result_kind: "needs_human",
                  summary: "Need a user answer before continuing.",
                  clarification_request_payload: {
                    title: "Choose mode",
                    summary: "The Run needs a mode decision.",
                    request: "Should this task implement mode A or mode B?",
                  },
                  changed_paths: ["src/mode.ts"],
                });
              },
            },
          },
        });

        expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
          kind: "scheduled",
          task_id: taskId,
        });
        await controlPlane.waitForIdle();

        const active = readActiveClarificationProjection(store.db);
        if (active.state !== "active") {
          throw new Error("expected active clarification");
        }
        const roundId = active.round.id as ClarificationRoundRef;
        expect(active.thread.owner).toEqual({ kind: "task", task_id: taskId });
        expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
          id: taskId,
          status: "pending",
          active_clarification_thread_ref: active.thread.id,
        });

        expect(
          controlPlane.sendClarificationRoundMessage(
            roundId,
            { body: "Use mode A." },
            {
              account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
              display_name: "Ada",
              ...(answerKind === "development_operator" ? { kind: answerKind } : {}),
            },
          ).disposition,
        ).toMatchObject({ kind: "created" });
        expect(
          controlPlane.submitClarificationRound(roundId, {}, createIdempotencyKey()).disposition,
        ).toEqual({
          kind: "accepted",
        });
        await continuationStarted;

        expect(followUpInputs).toHaveLength(1);
        expect(followUpInputs[0]).toMatchObject({
          task_id: taskId,
          clarification_thread_ref: active.thread.id,
          clarification_round_ref: roundId,
          run_lineage: { attempt: 1, kind: "initial" },
        });
        expect(followUpInputs[0]?.round_messages.map((message) => message.body)).toEqual([
          "Should this task implement mode A or mode B?",
          "Use mode A.",
        ]);
        expect(runInputs).toHaveLength(2);
        expect(runInputs[1]).toMatchObject({
          task: { id: taskId },
          dispatch_context: {
            trigger: "continuation",
            current_task_id: taskId,
            ordered_task_refs: [taskId],
          },
          run_lineage: {
            kind: "continuation",
            attempt: 2,
            parent_activity_ref: runInputs[0]?.activity_ref,
            root_activity_ref: runInputs[0]?.activity_ref,
          },
        });
        expect(runInputs[1]?.continuation_context).toMatchObject({
          previous_run: {
            summary: "Need a user answer before continuing.",
            clarification_request_payload: {
              title: "Choose mode",
              request: "Should this task implement mode A or mode B?",
            },
          },
          clarification: {
            messages_truncated: false,
            resolved_rounds: [
              {
                request_payload: {
                  title: "Choose mode",
                  request: "Should this task implement mode A or mode B?",
                },
                answer_messages: [
                  {
                    author: {
                      kind: answerKind === "development_operator" ? "system" : "human",
                      display_name: "Ada",
                    },
                    role: answerKind === "development_operator" ? "operator" : "human",
                    text: "Use mode A.",
                  },
                ],
              },
            ],
          },
          follow_up_check: {
            decision: "resume",
            summary: "The answer resolves the blocker.",
          },
        });
        expect(
          runInputs[1]?.continuation_context?.clarification.resolved_rounds[0]?.answer_messages.map(
            (message) => message.text,
          ),
        ).toEqual(["Use mode A."]);
        expect(readClarificationRoundProjection(store.db, roundId)).toMatchObject({
          status: "sealed",
          successor_status: "materialized",
          successor_ref: {
            kind: "run",
            activity_ref: runInputs[1]?.activity_ref,
          },
        });
        expect(readActiveClarificationProjection(store.db)).toEqual({ state: "none" });
        expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
          id: taskId,
          status: "running",
          current_activity_ref: runInputs[1]?.activity_ref,
        });

        resolveContinuation?.({
          result_kind: "finished",
          outcome: "completed",
          summary: "Continuation succeeded.",
          checks: "passed",
          docs: "checked_no_change",
          changed_paths: ["src/mode.ts"],
          promotion: {
            status: "promoted",
            summary: "Promoted continuation.",
            commit_oid: "abcdef1234567890",
          },
        });
        await controlPlane.waitForIdle();

        const finishedTask = readWorklistProjection(store.db).modules[0]?.tasks[0];
        expect(finishedTask).toMatchObject({
          id: taskId,
          status: "done",
        });
        expect(finishedTask?.latest_run_result_id?.startsWith("run_result_")).toBe(true);
        expect(readTaskDetailProjection(store.db, taskId)?.detail.result).toMatchObject({
          result_kind: "finished",
          outcome: "completed",
          summary: "Continuation succeeded.",
          changed_paths: ["src/mode.ts"],
        });
        expect(readTaskRunResultsPage(store.db, taskId)?.items).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              result_kind: "needs_human",
              run_lineage: { attempt: 1, kind: "initial" },
            }),
            expect.objectContaining({
              result_kind: "finished",
              run_lineage: {
                attempt: 2,
                kind: "continuation",
                parent_activity_ref: runInputs[0]?.activity_ref,
                root_activity_ref: runInputs[0]?.activity_ref,
              },
            }),
          ]),
        );
      });
    },
  );

  it("opens the next task-bound clarification round after follow_up_check needs_more_input", async () => {
    await withTempStore(async (store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "phase_8", name: "Phase 8" }],
          tasks: [
            {
              module_temp_key: "phase_8",
              title: "Ask for more input",
              summary: "The task needs another human answer.",
              contract: {
                goal: "Continue once enough input is available.",
                scope: ["src/blocked.ts"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }

      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runFollowUpCheck() {
          return Promise.resolve({
            decision: "needs_more_input" as const,
            summary: "More detail is needed.",
            clarification_request_payload: {
              title: "More detail needed",
              summary: "The answer did not resolve the blocker.",
              request: "Which file should own this behavior?",
            },
          });
        },
      };
      const controlPlane = createControlPlane(store, runner, {
        runPipelineResolution: {
          kind: "ready",
          runner: {
            runTask() {
              return Promise.resolve({
                result_kind: "needs_human",
                summary: "Need a decision before editing.",
                clarification_request_payload: {
                  title: "Choose owner",
                  summary: "The Run needs an ownership decision.",
                  request: "Should the behavior live in module A or module B?",
                },
              });
            },
          },
        },
      });

      expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
        kind: "scheduled",
        task_id: taskId,
      });
      await controlPlane.waitForIdle();

      const firstActive = readActiveClarificationProjection(store.db);
      if (firstActive.state !== "active") {
        throw new Error("expected first active clarification");
      }
      const firstRoundId = firstActive.round.id as ClarificationRoundRef;
      controlPlane.sendClarificationRoundMessage(
        firstRoundId,
        { body: "Use module A." },
        { account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV", display_name: "Ada" },
      );
      expect(
        controlPlane.submitClarificationRound(firstRoundId, {}, createIdempotencyKey()).disposition,
      ).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      const secondActive = readActiveClarificationProjection(store.db);
      expect(secondActive).toMatchObject({
        state: "active",
        thread: { id: firstActive.thread.id },
        round: {
          round_index: 2,
          request_payload: {
            title: "More detail needed",
            request: "Which file should own this behavior?",
          },
        },
      });
      if (secondActive.state !== "active") {
        throw new Error("expected second active clarification");
      }
      expect(readClarificationRoundProjection(store.db, firstRoundId)).toMatchObject({
        successor_status: "materialized",
        successor_ref: {
          kind: "next_round",
          clarification_round_ref: secondActive.round.id,
        },
      });
      expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
        id: taskId,
        status: "pending",
        active_clarification_thread_ref: firstActive.thread.id,
      });
    });
  });

  it("closes task-bound clarification as requires_retasking and fails the task", async () => {
    await withTempStore(async (store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "phase_8", name: "Phase 8" }],
          tasks: [
            {
              module_temp_key: "phase_8",
              title: "Keep task contract stable",
              summary: "The task should fail when the answer changes scope.",
              contract: {
                goal: "Implement the original goal.",
                scope: ["src/original.ts"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }

      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runFollowUpCheck() {
          return Promise.resolve({
            decision: "requires_retasking" as const,
            summary: "The answer changes the task scope.",
          });
        },
      };
      const controlPlane = createControlPlane(store, runner, {
        runPipelineResolution: {
          kind: "ready",
          runner: {
            runTask() {
              return Promise.resolve({
                result_kind: "needs_human",
                summary: "Need scope confirmation.",
                clarification_request_payload: {
                  title: "Confirm scope",
                  summary: "The Run needs scope confirmation.",
                  request: "Should the task keep the original scope?",
                },
                changed_paths: ["src/original.ts"],
              });
            },
          },
        },
      });

      expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
        kind: "scheduled",
        task_id: taskId,
      });
      await controlPlane.waitForIdle();

      const active = readActiveClarificationProjection(store.db);
      if (active.state !== "active") {
        throw new Error("expected active clarification");
      }
      const roundId = active.round.id as ClarificationRoundRef;
      controlPlane.sendClarificationRoundMessage(
        roundId,
        { body: "Actually, change the task to a different scope." },
        { account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV", display_name: "Ada" },
      );
      expect(
        controlPlane.submitClarificationRound(roundId, {}, createIdempotencyKey()).disposition,
      ).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      expect(readActiveClarificationProjection(store.db)).toEqual({ state: "none" });
      expect(readClarificationRoundProjection(store.db, roundId)).toMatchObject({
        successor_status: "materialized",
        successor_ref: { kind: "chain_closed" },
      });
      expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
        id: taskId,
        status: "failed",
      });
      expect(readTaskDetailProjection(store.db, taskId)?.detail.result).toMatchObject({
        result_kind: "failed",
        outcome: "failed",
        error_code: "retasking_required",
        retryable: false,
        changed_paths: ["src/original.ts"],
      });
      expect(
        readMainChatMessageWindow(store.db).items.some((message) =>
          message.body.includes("Retasking required: Keep task contract stable."),
        ),
      ).toBe(true);
    });
  });

  it("does not run follow_up_check when the latest Run is not needs_human", async () => {
    await withTempStore(async (store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "phase_8", name: "Phase 8" }],
          tasks: [
            {
              module_temp_key: "phase_8",
              title: "Reject stale failed follow-up",
              summary: "The task should not resume from a failed latest Run.",
              contract: {
                goal: "Only continue from a needs-human Run.",
                scope: ["src/follow-up.ts"],
              },
            },
          ],
        },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const taskId = applied.changed_task_ids[0];
      if (taskId === undefined) {
        throw new Error("expected task id");
      }

      const activityRef = createActivityRef();
      markTaskRunStarted(store.db, {
        task_id: taskId,
        activity_ref: activityRef,
        now: () => new Date("2026-05-18T03:51:00.000Z"),
      });
      const needsHuman = recordRunNeedsHumanResult(store.db, {
        activity_ref: activityRef,
        task_id: taskId,
        run_lineage: { attempt: 1, kind: "initial" },
        result: {
          result_kind: "needs_human",
          summary: "Need a user answer.",
          clarification_request_payload: {
            title: "Need input",
            summary: "The Run needs input.",
            request: "Which behavior should be used?",
          },
        },
        now: () => new Date("2026-05-18T03:52:00.000Z"),
      });
      const staleFailedActivityRef = createActivityRef();
      store.db
        .prepare(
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
          createRunResultId(),
          staleFailedActivityRef,
          taskId,
          createEventRef(),
          JSON.stringify({
            attempt: 2,
            kind: "retry",
            parent_activity_ref: activityRef,
            root_activity_ref: activityRef,
          }),
          "failed",
          JSON.stringify({
            result_kind: "failed",
            summary: "A stale failed result should not be resumable.",
            error_code: "implementation_failed",
            retryable: true,
          }),
          "2026-05-18T03:53:00.000Z",
        );

      const runInputs: RunPipelineInput[] = [];
      let followUpCalled = false;
      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runFollowUpCheck() {
          followUpCalled = true;
          return Promise.reject(new Error("not expected"));
        },
      };
      const controlPlane = createControlPlane(store, runner, {
        runPipelineResolution: {
          kind: "ready",
          runner: {
            runTask(input) {
              runInputs.push(input);
              return Promise.resolve({
                result_kind: "finished",
                outcome: "completed",
                summary: "Unexpected run.",
                checks: "passed",
                docs: "checked_no_change",
                promotion: {
                  status: "promoted",
                  summary: "Unexpected promotion.",
                  commit_oid: "abcdef1234567890",
                },
              });
            },
          },
        },
      });

      const roundId = needsHuman.round.id as ClarificationRoundRef;
      controlPlane.sendClarificationRoundMessage(
        roundId,
        { body: "Use the original behavior." },
        { account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV", display_name: "Ada" },
      );
      expect(
        controlPlane.submitClarificationRound(roundId, {}, createIdempotencyKey()).disposition,
      ).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      expect(followUpCalled).toBe(false);
      expect(runInputs).toHaveLength(0);
      expect(readClarificationRoundProjection(store.db, roundId)).toMatchObject({
        successor_status: "materialized",
        successor_ref: { kind: "chain_closed" },
      });
      expect(readActiveClarificationProjection(store.db)).toEqual({ state: "none" });
      expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
        id: taskId,
        status: "failed",
      });
      expect(readTaskDetailProjection(store.db, taskId)?.detail.result).toMatchObject({
        result_kind: "failed",
        outcome: "failed",
        error_code: "retasking_required",
        retryable: false,
      });
    });
  });

  it("does not generate Project Brief after a promoted Run changes optional docs", async () => {
    await withGitWorkspace(async (workspaceRoot) => {
      writeFileSync(
        join(workspaceRoot, "product.md"),
        "# Product\n\nOld product context.\n",
        "utf8",
      );
      commitAll(workspaceRoot, "Initial product docs");

      await withTempStore(async (store) => {
        const applied = applyTaskCompileProposal(store.db, {
          workflow_ref: createWorkflowInvocationRef(),
          proposal: {
            modules: [{ temp_key: "docs", name: "Docs" }],
            tasks: [
              {
                module_temp_key: "docs",
                title: "Update product docs",
                summary: "Refresh the product context.",
                contract: {
                  goal: "Update product docs",
                  scope: ["product.md"],
                },
              },
            ],
          },
          now: () => new Date("2026-05-18T03:50:00.000Z"),
        });
        const observedBriefInputs: ProjectBriefRefreshWorkflowInput[] = [];
        const runner: ProcedureWorkflowRunner = {
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          runProjectBriefRefresh(input: ProjectBriefRefreshWorkflowInput): Promise<{
            product_summary: string;
            tech_summary: string;
            structure_summary: string;
            principles_summary: string;
          }> {
            observedBriefInputs.push(input);
            return Promise.resolve({
              product_summary: "New product context.",
              tech_summary: "",
              structure_summary: "",
              principles_summary: "",
            });
          },
          runContextSync(): Promise<ContextSyncWorkflowOutput> {
            return Promise.resolve({
              summary: "Docs already synced.",
              updates: [],
            });
          },
        };
        const controlPlane = createControlPlane(store, runner, {
          projectContext: { workspaceRoot, projectName: "Docs Fixture" },
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask(): Promise<RunPipelineResult> {
                writeFileSync(
                  join(workspaceRoot, "product.md"),
                  "# Product\n\nNew product context.\n",
                  "utf8",
                );
                commitAll(workspaceRoot, "Update product docs");
                return Promise.resolve({
                  result_kind: "finished",
                  outcome: "completed",
                  summary: "Run succeeded.",
                  checks: "passed",
                  docs: "updated",
                  changed_paths: ["product.md"],
                  promotion: {
                    status: "promoted",
                    summary: "Promoted.",
                    commit_oid: git(workspaceRoot, ["rev-parse", "HEAD"]),
                  },
                });
              },
            },
          },
        });

        expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
          kind: "scheduled",
          task_id: applied.changed_task_ids[0],
        });
        await controlPlane.waitForIdle();

        expect(observedBriefInputs).toHaveLength(0);
        expect(
          readProjectBriefProjection(store.db, readProjectBriefSourceDocuments({ workspaceRoot })),
        ).toMatchObject({ state: "missing" });
      });
    });
  }, 60_000);

  it.each(["none", "product", "development", "binary", "directory"])(
    "compiles with %s project notes without document generation",
    async (scenario) => {
      await withGitWorkspace(async (workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "src"));
        writeFileSync(join(workspaceRoot, "src", "main.ts"), "export {}\n", "utf8");
        if (scenario === "product" || scenario === "development") {
          writeFileSync(
            join(workspaceRoot, `${scenario}.md`),
            "# Earlier note\nVerify this old Python prototype description against code.\n",
          );
        } else if (scenario === "binary") {
          writeFileSync(join(workspaceRoot, "product.md"), Buffer.from([0, 1, 2, 3]));
        } else if (scenario === "directory") {
          mkdirSync(join(workspaceRoot, "product.md"));
          writeFileSync(join(workspaceRoot, "product.md", "note.txt"), "Not a Markdown file");
        }
        commitAll(workspaceRoot, "Initial app");
        const beforeHead = git(workspaceRoot, ["rev-parse", "HEAD"]);
        const beforePaths = git(workspaceRoot, ["ls-files"]);

        await withTempStore(async (store) => {
          const unexpectedDocumentWork = vi.fn(() =>
            Promise.reject(new Error("Document work must not run")),
          );
          upsertScratchpadProjection(store.db, {
            topic: "Recipe Planner MVP",
            background_summary: "Families need meal planning from pantry ingredients.",
            current_consensus: ["Track ingredients", "Create shopping lists"],
            open_questions: [],
            task_changes: ["Build the first MVP slice"],
            now: () => new Date("2026-05-18T03:50:00.000Z"),
          });
          const runner: ProcedureWorkflowRunner = {
            runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
              return Promise.reject(new Error("not expected"));
            },
            runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
              return Promise.resolve({
                decision: "ready",
                proposal: {
                  modules: [{ temp_key: "mvp", name: "MVP" }],
                  tasks: [
                    {
                      module_temp_key: "mvp",
                      title: "Build first MVP slice",
                      summary: "Create the first usable workflow.",
                      contract: {
                        goal: "Build first MVP slice",
                        scope: ["MVP"],
                      },
                    },
                  ],
                },
              });
            },
            runProjectBriefRefresh: unexpectedDocumentWork,
            runContextSync: unexpectedDocumentWork,
          };
          const controlPlane = createControlPlane(store, runner, {
            projectContext: {
              workspaceRoot,
              projectName: "Recipe Planner",
            },
          });

          const start = controlPlane.startTaskCompile({});
          expect(start.disposition).toEqual({ kind: "accepted" });
          await controlPlane.waitForIdle();

          expect(git(workspaceRoot, ["rev-parse", "HEAD"])).toBe(beforeHead);
          expect(git(workspaceRoot, ["ls-files"])).toBe(beforePaths);
          expect(git(workspaceRoot, ["status", "--porcelain"])).toBe("");
          expect(unexpectedDocumentWork).not.toHaveBeenCalled();
          expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
            title: "Build first MVP slice",
          });
          const mainChatBodies = readMainChatMessageWindow(store.db).items.map(
            (message) => message.body,
          );
          expect(mainChatBodies).not.toContain("Worklist updated with 1 new task(s).");
          expect(mainChatBodies.some((body) => body.includes("Project context initialized"))).toBe(
            false,
          );
        });
      });
    },
    60_000,
  );

  it.each(["missing", "stale", "unreadable"])(
    "refreshes Scratchpad with %s notes then directly compiles",
    async (scenario) => {
      await withGitWorkspace(async (workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "src"));
        writeFileSync(join(workspaceRoot, "src", "main.ts"), "export {}\n", "utf8");
        if (scenario !== "missing")
          writeFileSync(join(workspaceRoot, "product.md"), "# Old product\n");
        commitAll(workspaceRoot, "Initial app");

        await withTempStore(async (store) => {
          if (scenario !== "missing") {
            upsertProjectBriefProjection(store.db, {
              product_summary: "Old context",
              tech_summary: "",
              structure_summary: "",
              principles_summary: "",
              source_docs: readProjectBriefSourceDocuments({ workspaceRoot }),
            });
            if (scenario === "stale") {
              writeFileSync(join(workspaceRoot, "product.md"), "# Changed product\n");
            } else {
              rmSync(join(workspaceRoot, "product.md"));
              mkdirSync(join(workspaceRoot, "product.md"));
              writeFileSync(join(workspaceRoot, "product.md", "note.txt"), "Not a document");
            }
            commitAll(workspaceRoot, "Change source after cached summary");
          }
          const beforeHead = git(workspaceRoot, ["rev-parse", "HEAD"]);
          createMainChatMessage(store.db, {
            body: "Let's bootstrap a recipe planner and then create the first task.",
            author: { kind: "human", display_name: "Ada" },
            now: () => new Date("2026-05-18T03:59:00.000Z"),
          });
          const callOrder: string[] = [];
          const unexpectedDocumentWork = vi.fn(() =>
            Promise.reject(new Error("Document work must not run")),
          );
          const observedSourceMessageBodies: string[] = [];
          const runner: ProcedureWorkflowRunner = {
            runScratchpadRefresh(input): Promise<ScratchpadRefreshWorkflowOutput> {
              callOrder.push("scratchpad_refresh");
              expect(input.project_brief).toBeUndefined();
              observedSourceMessageBodies.push(...input.messages.map((message) => message.text));
              return Promise.resolve({
                decision: "ready",
                scratchpad_snapshot: {
                  topic: "Recipe Planner MVP",
                  background_summary: "The team wants a recipe planner baseline.",
                  current_consensus: ["Create the first task directly"],
                  open_questions: [],
                  task_changes: ["Compile initial implementation task"],
                },
              });
            },
            runProjectBriefRefresh: unexpectedDocumentWork,
            runContextSync: unexpectedDocumentWork,
            runTaskCompile(input): Promise<TaskCompileWorkflowOutput> {
              callOrder.push("task_compile");
              expect(input.scratchpad.topic).toBe("Recipe Planner MVP");
              return Promise.resolve({
                decision: "ready",
                proposal: {
                  modules: [{ temp_key: "mvp", name: "MVP" }],
                  tasks: [
                    {
                      module_temp_key: "mvp",
                      title: "Compile initial implementation task",
                      summary: "Create the first task directly.",
                      contract: {
                        goal: "Compile initial implementation task",
                        scope: ["Worklist"],
                      },
                    },
                  ],
                },
              });
            },
          };
          const controlPlane = createControlPlane(store, runner, {
            projectContext: {
              workspaceRoot,
              projectName: "Recipe Planner",
            },
          });

          const start = controlPlane.startTaskCompile({});
          expect(start.disposition).toEqual({ kind: "accepted" });
          await controlPlane.waitForIdle();

          expect(callOrder).toEqual(["scratchpad_refresh", "task_compile"]);
          expect(observedSourceMessageBodies).toEqual([
            "Let's bootstrap a recipe planner and then create the first task.",
          ]);
          expect(unexpectedDocumentWork).not.toHaveBeenCalled();
          expect(git(workspaceRoot, ["rev-parse", "HEAD"])).toBe(beforeHead);
          expect(git(workspaceRoot, ["status", "--porcelain"])).toBe("");
          expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
            title: "Compile initial implementation task",
          });
          expect(readScratchpadProjection(store.db)).toMatchObject({
            state: "submitted",
            receipts: [{ topic: "Recipe Planner MVP" }],
          });
        });
      });
    },
    60_000,
  );

  it("skips project docs initialization when the baseline context files already exist", async () => {
    await withGitWorkspace(async (workspaceRoot) => {
      writeFileSync(join(workspaceRoot, "product.md"), "# Product\n\nExisting\n", "utf8");
      writeFileSync(join(workspaceRoot, "tech.md"), "# Tech\n\nExisting\n", "utf8");
      writeFileSync(join(workspaceRoot, "structure.md"), "# Structure\n\nExisting\n", "utf8");
      writeFileSync(
        join(workspaceRoot, "architecture-principles.md"),
        "# Architecture Principles\n\nExisting\n",
        "utf8",
      );
      commitAll(workspaceRoot, "Existing docs");
      const headBefore = git(workspaceRoot, ["rev-parse", "HEAD"]);

      await withTempStore(async (store) => {
        upsertScratchpadProjection(store.db, {
          topic: "Existing Project",
          background_summary: "Ready for taskization.",
          current_consensus: ["Add a task"],
          open_questions: [],
          task_changes: ["Compile tasks"],
          now: () => new Date("2026-05-18T03:50:00.000Z"),
        });
        const runner: ProcedureWorkflowRunner = {
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.resolve({
              decision: "ready",
              proposal: {
                modules: [{ temp_key: "work", name: "Work" }],
                tasks: [
                  {
                    module_temp_key: "work",
                    title: "Add task",
                    summary: "Add a task.",
                    contract: {
                      goal: "Add task",
                      scope: ["Worklist"],
                    },
                  },
                ],
              },
            });
          },
        };
        const controlPlane = createControlPlane(store, runner, {
          projectContext: {
            workspaceRoot,
            projectName: "Existing Project",
          },
        });

        expect(controlPlane.startTaskCompile({}).disposition).toEqual({ kind: "accepted" });
        await controlPlane.waitForIdle();

        expect(git(workspaceRoot, ["rev-parse", "HEAD"])).toBe(headBefore);
        expect(readFileSync(join(workspaceRoot, "product.md"), "utf8")).toContain("Existing");
        expect(readWorklistProjection(store.db).modules[0]?.tasks[0]?.title).toBe("Add task");
      });
    });
  }, 20_000);

  it("opens workflow-bound clarification and materializes the successor after submit", async () => {
    await withTempStore(async (store) => {
      upsertScratchpadProjection(store.db, {
        topic: "Procedure Core",
        background_summary: "Ready, but needs priority.",
        current_consensus: [],
        open_questions: ["Which task first?"],
        task_changes: [],
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const taskCompileOutputs: TaskCompileWorkflowOutput[] = [
        {
          decision: "needs_human",
          clarification_request_payload: {
            title: "Priority needed",
            summary: "Task compile needs a first module decision.",
            request: "Which module should be compiled first?",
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
                summary: "Produce a stable Scratchpad.",
                contract: {
                  goal: "Refresh Scratchpad",
                  scope: ["scratchpad_refresh"],
                },
              },
            ],
          },
        },
      ];
      const runner: ProcedureWorkflowRunner = {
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
      const controlPlane = createControlPlane(store, runner);

      const start = controlPlane.startTaskCompile({});
      expect(start.disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      const active = readActiveClarificationProjection(store.db);
      expect(active).toMatchObject({
        state: "active",
        round: {
          request_payload: {
            title: "Priority needed",
          },
        },
      });
      if (active.state !== "active") {
        throw new Error("expected active clarification");
      }

      const roundId = active.round.id as ClarificationRoundRef;
      const message = controlPlane.sendClarificationRoundMessage(
        roundId,
        { body: "Start with Procedure Core." },
        { account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV", display_name: "Ada" },
      );
      expect(message.disposition).toMatchObject({
        kind: "created",
      });

      const submitted = controlPlane.submitClarificationRound(roundId, {}, createIdempotencyKey());
      expect(submitted.disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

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
          (message) => message.body === "Worklist updated with 1 new task(s).",
        ),
      ).toBe(false);
      expect(
        readMainChatMessageWindow(store.db).items.find(
          (message) => message.refs?.worklist_compile !== undefined,
        ),
      ).toBeUndefined();
      expect(controlPlane.startScratchpadRefresh().disposition).toEqual({
        kind: "no_source_messages",
      });
    });
  });

  it("closes workflow-bound clarification when continuation compile fails", async () => {
    await withTempStore(async (store) => {
      upsertScratchpadProjection(store.db, {
        topic: "Procedure Core",
        background_summary: "Ready, but needs priority.",
        current_consensus: [],
        open_questions: ["Which task first?"],
        task_changes: [],
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      let taskCompileCallCount = 0;
      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
          return Promise.reject(new Error("not expected"));
        },
        runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
          taskCompileCallCount += 1;
          if (taskCompileCallCount === 1) {
            return Promise.resolve({
              decision: "needs_human",
              clarification_request_payload: {
                title: "Priority needed",
                summary: "Task compile needs a first module decision.",
                request: "Which module should be compiled first?",
              },
            });
          }

          return Promise.reject(createProcedureFailure());
        },
      };
      const logs: Array<{ fields: Record<string, unknown>; message: string }> = [];
      const controlPlane = createControlPlane(store, runner, {
        logger: {
          info(fields, message) {
            logs.push({ fields, message });
          },
        },
      });

      expect(controlPlane.startTaskCompile({}).disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      const active = readActiveClarificationProjection(store.db);
      if (active.state !== "active") {
        throw new Error("expected active clarification");
      }
      if (active.thread.owner.kind !== "task_compile") {
        throw new Error("expected task_compile clarification");
      }
      const workflowRef = active.thread.owner.workflow_ref;
      const roundId = active.round.id as ClarificationRoundRef;
      expect(
        readTaskCompileRequestStatus(store.db, controlPlane.getExecutionStatus(), workflowRef),
      ).toMatchObject({ status: "waiting_input", round_id: roundId });
      controlPlane.sendClarificationRoundMessage(
        roundId,
        { body: "Start with Procedure Core." },
        { account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV", display_name: "Ada" },
      );
      expect(
        controlPlane.submitClarificationRound(roundId, {}, createIdempotencyKey()).disposition,
      ).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      expect(readActiveClarificationProjection(store.db)).toEqual({ state: "none" });
      expect(readClarificationRoundProjection(store.db, roundId)).toMatchObject({
        status: "sealed",
        successor_status: "materialized",
        successor_ref: { kind: "chain_closed" },
      });
      expect(
        readMainChatMessageWindow(store.db).items.some((message) =>
          message.body.includes("Procedure failed: Continue Worklist Compile"),
        ),
      ).toBe(true);
      expect(controlPlane.getExecutionStatus()).toMatchObject({
        status: "idle",
        last_conclusion: {
          kind: "failed",
          workflow_ref: workflowRef,
        },
      });
      expect(readActiveTaskCompileContext(store.db)).toBeNull();
      expect(readScratchpadSourceState(store.db).dirty_since).toBeUndefined();
      expect(
        readTaskCompileRequestStatus(store.db, controlPlane.getExecutionStatus(), workflowRef),
      ).toMatchObject({ status: "failed" });
      const errorLog = logs.find(
        (entry) =>
          entry.message === "Procedure execution error" &&
          entry.fields.workflow_ref === workflowRef,
      );
      expect(errorLog?.fields).toMatchObject({
        workflow_kind: "task_compile",
        error_name: "CodexAppServerReadOnlyProcedureError",
        error_code: "turn_failed",
        error_details: {
          turn_status: "failed",
          turn_error_code: "rate_limit_exceeded",
          turn_error_http_status: 429,
        },
      });
      expect(errorLog?.fields).not.toHaveProperty("error_message");
      expect(errorLog?.fields).not.toHaveProperty("error_details.stderr_excerpt");
    });
  });

  it("continues task_compile clarification when submit still needs human input", async () => {
    await withTempStore(async (store) => {
      upsertScratchpadProjection(store.db, {
        topic: "Procedure Core",
        background_summary: "Ready, but needs two decisions.",
        current_consensus: [],
        open_questions: ["Which task first?", "What acceptance criteria?"],
        task_changes: [],
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const taskCompileOutputs: TaskCompileWorkflowOutput[] = [
        {
          decision: "needs_human",
          clarification_request_payload: {
            title: "Priority needed",
            summary: "Task compile needs a first module decision.",
            request: "Which module should be compiled first?",
          },
        },
        {
          decision: "needs_human",
          clarification_request_payload: {
            title: "Acceptance needed",
            summary: "Task compile needs acceptance criteria.",
            request: "What must be true before this task is done?",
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
                summary: "Produce a stable Scratchpad.",
                contract: {
                  goal: "Refresh Scratchpad",
                  scope: ["scratchpad_refresh"],
                },
              },
            ],
          },
        },
      ];
      const runner: ProcedureWorkflowRunner = {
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
      const controlPlane = createControlPlane(store, runner);

      expect(controlPlane.startTaskCompile({}).disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      const firstActive = readActiveClarificationProjection(store.db);
      if (firstActive.state !== "active") {
        throw new Error("expected first active clarification");
      }
      const firstRoundId = firstActive.round.id as ClarificationRoundRef;
      controlPlane.sendClarificationRoundMessage(
        firstRoundId,
        { body: "Start with Procedure Core." },
        { account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV", display_name: "Ada" },
      );
      expect(
        controlPlane.submitClarificationRound(firstRoundId, {}, createIdempotencyKey()).disposition,
      ).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      const secondActive = readActiveClarificationProjection(store.db);
      expect(secondActive).toMatchObject({
        state: "active",
        thread: { id: firstActive.thread.id },
        round: {
          round_index: 2,
          request_payload: {
            title: "Acceptance needed",
          },
        },
      });
      const firstRound = readClarificationRoundProjection(store.db, firstRoundId);
      expect(firstRound).toMatchObject({
        successor_status: "materialized",
        successor_ref: {
          kind: "next_round",
        },
      });
      if (secondActive.state !== "active") {
        throw new Error("expected second active clarification");
      }
      const secondRoundId = secondActive.round.id as ClarificationRoundRef;
      controlPlane.sendClarificationRoundMessage(
        secondRoundId,
        { body: "Acceptance is a wired refresh command." },
        { account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV", display_name: "Ada" },
      );
      expect(
        controlPlane.submitClarificationRound(secondRoundId, {}, createIdempotencyKey())
          .disposition,
      ).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();

      expect(readActiveClarificationProjection(store.db)).toEqual({ state: "none" });
      expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
        title: "Refresh Scratchpad",
      });
      expect(readScratchpadProjection(store.db)).toMatchObject({
        state: "submitted",
        receipts: [{ topic: "Procedure Core" }],
      });
      expect(
        readClarificationRoundMessagesWindow(store.db, secondRoundId)?.items.some(
          (item) => item.body === "Worklist updated with 1 new task(s).",
        ),
      ).toBe(false);
    });
  });

  it("keeps A withdrawal isolated from a newer B Scratchpad and preserves B clarification history", async () => {
    await withTempStore(async (store) => {
      const sourceA = createMainChatMessage(store.db, {
        body: "先做 A 项目：重置 Codex 统计。",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const observedScratchpadInputs: ScratchpadRefreshWorkflowInput[] = [];
      const observedTaskCompileInputs: Parameters<ProcedureWorkflowRunner["runTaskCompile"]>[0][] =
        [];
      let scratchpadCall = 0;
      let taskCompileCall = 0;
      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh(input): Promise<ScratchpadRefreshWorkflowOutput> {
          observedScratchpadInputs.push(input);
          scratchpadCall += 1;
          if (scratchpadCall === 1) {
            return Promise.resolve({
              decision: "ready",
              scratchpad_snapshot: {
                topic: "A 项目",
                background_summary: "团队准备重置 Codex 统计。",
                current_consensus: ["先处理 A"],
                open_questions: [],
                task_changes: ["实现 A"],
              },
            });
          }
          if (scratchpadCall === 2) {
            return Promise.resolve({
              decision: "ready",
              scratchpad_snapshot: {
                topic: "B 项目",
                background_summary: "团队已在主群聊转向海克斯排行。",
                current_consensus: ["改做 B"],
                open_questions: ["需要确认版本与指标"],
                task_changes: ["实现 B"],
              },
            });
          }
          if (scratchpadCall === 3) {
            return Promise.reject(new Error("scratchpad refresh timed out"));
          }
          return Promise.resolve({
            decision: "ready",
            scratchpad_snapshot: {
              topic: "后续闲聊",
              background_summary: "B 已提交，主群聊继续讨论其他内容。",
              current_consensus: [],
              open_questions: [],
              task_changes: [],
            },
          });
        },
        runTaskCompile(input): Promise<TaskCompileWorkflowOutput> {
          observedTaskCompileInputs.push(input);
          taskCompileCall += 1;
          if (taskCompileCall === 1) {
            expect(input.scratchpad.topic).toBe("A 项目");
            return Promise.resolve({
              decision: "needs_human",
              clarification_request_payload: {
                title: "确认 A 范围",
                summary: "需要确认 A 的范围。",
                request: "A 项目是否继续？",
              },
            });
          }
          if (taskCompileCall === 2) {
            expect(input.scratchpad.topic).toBe("A 项目");
            expect(input.clarification_rounds).toEqual([
              {
                request_payload: {
                  title: "确认 A 范围",
                  summary: "需要确认 A 的范围。",
                  request: "A 项目是否继续？",
                },
                answer_messages: [
                  { role: "human", author_display_name: "Ada", text: "不做了，改做 B。" },
                ],
              },
            ]);
            return Promise.resolve({
              decision: "ready",
              proposal: { modules: [], tasks: [] },
            });
          }
          if (taskCompileCall === 3) {
            expect(input.scratchpad.topic).toBe("B 项目");
            return Promise.resolve({
              decision: "needs_human",
              clarification_request_payload: {
                title: "确认 B 数据范围",
                summary: "需要确认服务器和版本。",
                request: "使用哪个服务器和版本？",
              },
            });
          }
          if (taskCompileCall === 4) {
            expect(input.scratchpad.topic).toBe("B 项目");
            expect(input.clarification_rounds).toHaveLength(1);
            return Promise.resolve({
              decision: "needs_human",
              clarification_request_payload: {
                title: "确认 B 指标",
                summary: "还需要确认排行指标和符文范围。",
                request: "排行使用哪些指标，是否包含符文？",
              },
            });
          }

          expect(input.scratchpad.topic).toBe("B 项目");
          expect(input.clarification_rounds).toHaveLength(2);
          expect(input.clarification_rounds?.map((round) => round.answer_messages)).toEqual([
            [
              {
                role: "human",
                author_display_name: "Ada",
                text: "国服，使用最新版本。",
              },
            ],
            [
              {
                role: "human",
                author_display_name: "Ada",
                text: "按胜率和登场率排行，并包含符文范围。",
              },
            ],
          ]);
          return Promise.resolve({
            decision: "ready",
            proposal: {
              modules: [{ temp_key: "hex_rank", name: "海克斯排行" }],
              tasks: [
                {
                  module_temp_key: "hex_rank",
                  title: "实现国服海克斯排行",
                  summary: "按最新版本的胜率和登场率展示排行与符文。",
                  contract: {
                    goal: "实现国服海克斯排行",
                    scope: ["最新版本", "胜率与登场率", "符文范围"],
                  },
                },
              ],
            },
          });
        },
      };
      const controlPlane = createControlPlane(store, runner);

      expect(controlPlane.startTaskCompile({}).disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();
      const activeA = readActiveClarificationProjection(store.db);
      if (activeA.state !== "active" || activeA.thread.owner.kind !== "task_compile") {
        throw new Error("expected active A clarification");
      }
      const workflowA = activeA.thread.owner.workflow_ref;
      expect(
        readActiveTaskCompileContext(store.db, workflowA as WorkflowInvocationRef)
          ?.scratchpad_snapshot.topic,
      ).toBe("A 项目");

      const sourceB = createMainChatMessage(store.db, {
        body: "A 不做了，主群聊改成做 B：海克斯排行。",
        author: { kind: "human", display_name: "Lin" },
        now: () => new Date("2026-05-18T04:01:00.000Z"),
      });
      expect(controlPlane.startScratchpadRefresh().disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();
      expect(observedScratchpadInputs[1]).toMatchObject({
        active_task_compile: { topic: "A 项目" },
        messages: [
          {
            role: "human",
            author_display_name: "Lin",
            text: "A 不做了，主群聊改成做 B：海克斯排行。",
          },
        ],
      });

      const roundA = activeA.round.id as ClarificationRoundRef;
      controlPlane.sendClarificationRoundMessage(
        roundA,
        { body: "不做了，改做 B。" },
        { account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV", display_name: "Ada" },
      );
      expect(
        controlPlane.submitClarificationRound(roundA, {}, createIdempotencyKey()).disposition,
      ).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();
      expect(readWorklistProjection(store.db).modules).toEqual([]);
      expect(readScratchpadProjection(store.db)).toMatchObject({
        state: "ready",
        topic: "B 项目",
        receipts: [{ workflow_ref: workflowA, topic: "A 项目" }],
      });
      expect(
        readScratchpadReceiptSourceRefs(store.db, workflowA).map((ref) => ref.message_id),
      ).toEqual([sourceA.id]);

      expect(controlPlane.startTaskCompile({}).disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();
      const firstB = readActiveClarificationProjection(store.db);
      if (firstB.state !== "active" || firstB.thread.owner.kind !== "task_compile") {
        throw new Error("expected first B clarification");
      }
      const workflowB = firstB.thread.owner.workflow_ref;
      controlPlane.sendClarificationRoundMessage(
        firstB.round.id as ClarificationRoundRef,
        { body: "国服，使用最新版本。" },
        { account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV", display_name: "Ada" },
      );
      controlPlane.submitClarificationRound(
        firstB.round.id as ClarificationRoundRef,
        {},
        createIdempotencyKey(),
      );
      await controlPlane.waitForIdle();

      const secondB = readActiveClarificationProjection(store.db);
      if (secondB.state !== "active") {
        throw new Error("expected second B clarification");
      }
      createMainChatMessage(store.db, {
        body: "顺便聊一下聊天框输入状态。",
        author: { kind: "human", display_name: "Lin" },
        now: () => new Date("2026-05-18T04:02:00.000Z"),
      });
      expect(controlPlane.startScratchpadRefresh().disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();
      expect(readScratchpadSourceState(store.db).dirty_since).toBeDefined();
      expect(controlPlane.startScratchpadRefresh().disposition).toEqual({ kind: "accepted" });
      await controlPlane.waitForIdle();
      expect(readScratchpadProjection(store.db).topic).toBe("后续闲聊");

      controlPlane.sendClarificationRoundMessage(
        secondB.round.id as ClarificationRoundRef,
        { body: "按胜率和登场率排行，并包含符文范围。" },
        { account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV", display_name: "Ada" },
      );
      controlPlane.submitClarificationRound(
        secondB.round.id as ClarificationRoundRef,
        {},
        createIdempotencyKey(),
      );
      await controlPlane.waitForIdle();

      expect(readActiveClarificationProjection(store.db)).toEqual({ state: "none" });
      expect(readActiveTaskCompileContext(store.db)).toBeNull();
      expect(readWorklistProjection(store.db).modules[0]?.tasks[0]?.title).toBe(
        "实现国服海克斯排行",
      );
      expect(readScratchpadProjection(store.db)).toMatchObject({
        state: "ready",
        topic: "后续闲聊",
        receipts: [
          { workflow_ref: workflowB, topic: "B 项目" },
          { workflow_ref: workflowA, topic: "A 项目" },
        ],
      });
      expect(
        readScratchpadReceiptSourceRefs(store.db, workflowB).map((ref) => ref.message_id),
      ).toEqual([sourceB.id]);
      expect(observedTaskCompileInputs).toHaveLength(5);
    });
  });

  it("commits explicit legacy-note maintenance even when optional Brief refresh fails", async () => {
    await withGitWorkspace(async (workspaceRoot) => {
      writeFileSync(join(workspaceRoot, "tech.md"), "# Tech\n\nOld stack\n", "utf8");
      writeFileSync(join(workspaceRoot, "package.json"), '{"dependencies":{}}\n', "utf8");
      commitAll(workspaceRoot, "Initial docs");

      await withTempStore(async (store) => {
        const observedInputs: ContextSyncWorkflowInput[] = [];
        const briefRefresh = vi.fn(() => Promise.reject(new Error("summary provider unavailable")));
        const runner: ProcedureWorkflowRunner = {
          runProjectBriefRefresh: briefRefresh,
          runScratchpadRefresh(): Promise<ScratchpadRefreshWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          runTaskCompile(): Promise<TaskCompileWorkflowOutput> {
            return Promise.reject(new Error("not expected"));
          },
          runContextSync(input: ContextSyncWorkflowInput): Promise<ContextSyncWorkflowOutput> {
            observedInputs.push(input);
            return Promise.resolve({
              summary: "tech.md should reflect the committed package metadata.",
              updates: [
                {
                  path: "tech.md",
                  content: "# Tech\n\n## Development Tools\n\n- npm-compatible package metadata\n",
                },
              ],
            });
          },
        };
        const events = new WorkspaceEventBus({
          now: () => new Date("2026-05-18T04:00:00.000Z"),
        });
        const liveFrames: string[] = [];
        const unsubscribe = events.subscribe((frame) => {
          liveFrames.push(frame);
        });
        const controlPlane = createControlPlane(store, runner, {
          projectContext: { workspaceRoot, projectName: "Docs Fixture" },
          events,
        });

        try {
          const start = controlPlane.startContextSyncAnalysis();
          expect(start.disposition).toEqual({ kind: "accepted" });
          if (start.result === undefined || !("workflow_ref" in start.result)) {
            throw new Error("expected accepted result");
          }
          await controlPlane.waitForIdle();

          expect(observedInputs).toHaveLength(1);
          expect(briefRefresh).toHaveBeenCalledOnce();
          expect(git(workspaceRoot, ["status", "--porcelain"])).toBe("");
          expect(observedInputs[0]).toMatchObject({
            workflow_ref: start.result.workflow_ref,
            activity_ref: start.result.activity_ref,
            trigger: { kind: "manual" },
          });
          expect(readFileSync(join(workspaceRoot, "tech.md"), "utf8")).toContain(
            "npm-compatible package metadata",
          );
          expect(git(workspaceRoot, ["log", "-1", "--format=%B"])).toContain("Sync project docs");
          expect(readProjectTimelineEventItems(store.db)).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                kind: "procedure",
                title: "Docs sync completed",
                summary: "tech.md should reflect the committed package metadata.",
                status: "completed",
                workflow_ref: start.result.workflow_ref,
                activity_ref: start.result.activity_ref,
                meta: ["updated paths: 1"],
              }),
            ]),
          );
          expect(liveFrames.join("\n")).toContain('"kind":"project_timeline"');
          expect(readMainChatMessageWindow(store.db).items).toEqual([]);
          expect(controlPlane.getExecutionStatus()).toMatchObject({
            status: "idle",
            last_conclusion: {
              kind: "completed",
              summary: "tech.md should reflect the committed package metadata.",
            },
          });
        } finally {
          unsubscribe();
        }
      });
    });
  }, 20_000);

  it("drains an active Procedure without scheduling the compiled task during shutdown", async () => {
    await withTempStore(async (store) => {
      upsertScratchpadProjection(store.db, {
        topic: "Shutdown",
        background_summary: "Compile one task before shutdown.",
        current_consensus: ["The task contract is ready."],
        open_questions: [],
        task_changes: ["Add the shutdown task."],
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const compile = deferred<TaskCompileWorkflowOutput>();
      let runCalls = 0;
      const controlPlane = createControlPlane(
        store,
        {
          runScratchpadRefresh: () => Promise.reject(new Error("not expected")),
          runTaskCompile: () => compile.promise,
        },
        {
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask: () => {
                runCalls += 1;
                return Promise.resolve({
                  result_kind: "finished",
                  outcome: "completed",
                  summary: "not expected",
                  checks: "passed",
                  docs: "checked_no_change",
                });
              },
            },
          },
        },
      );

      expect(controlPlane.startTaskCompile({}).disposition).toEqual({ kind: "accepted" });
      const shutdown = controlPlane.dispose();
      compile.resolve({
        decision: "ready",
        proposal: {
          modules: [{ temp_key: "shutdown", name: "Shutdown" }],
          tasks: [
            {
              module_temp_key: "shutdown",
              title: "Keep task queued",
              summary: "Do not start this task during Host drain.",
              contract: { goal: "Keep task queued", scope: ["shutdown"] },
            },
          ],
        },
      });
      await shutdown;

      expect(runCalls).toBe(0);
      expect(readWorklistProjection(store.db).modules[0]?.tasks[0]).toMatchObject({
        title: "Keep task queued",
        status: "todo",
      });
    });
  });

  it("drains an active Run without starting completion Context Sync during shutdown", async () => {
    await withTempStore(async (store) => {
      const applied = applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "shutdown", name: "Shutdown" }],
          tasks: [
            {
              module_temp_key: "shutdown",
              title: "Finish active Run",
              summary: "Settle the active Run before closing SQLite.",
              contract: { goal: "Finish active Run", scope: ["shutdown"] },
            },
          ],
        },
        now: () => new Date("2026-05-18T03:50:00.000Z"),
      });
      const run = deferred<RunPipelineResult>();
      let contextSyncCalls = 0;
      const controlPlane = createControlPlane(
        store,
        {
          runScratchpadRefresh: () => Promise.reject(new Error("not expected")),
          runTaskCompile: () => Promise.reject(new Error("not expected")),
          runContextSync: () => {
            contextSyncCalls += 1;
            return Promise.resolve({ summary: "not expected", updates: [] });
          },
        },
        {
          runPipelineResolution: {
            kind: "ready",
            runner: { runTask: () => run.promise },
          },
        },
      );

      expect(controlPlane.runSchedulerNow({}).disposition).toMatchObject({
        kind: "scheduled",
        task_id: applied.changed_task_ids[0],
      });
      const shutdown = controlPlane.dispose();
      run.resolve({
        result_kind: "finished",
        outcome: "completed",
        summary: "Run settled during shutdown.",
        checks: "passed",
        docs: "checked_no_change",
      });
      await shutdown;

      expect(contextSyncCalls).toBe(0);
      expect(readWorklistProjection(store.db).modules[0]?.tasks[0]?.status).toBe("done");
    });
  });
});

function lifecycleCommand(
  action: "sync",
  version: number,
  state: "active" | "disabled" = "active",
) {
  return {
    protocol_version: 1 as const,
    operation_ref: createIdempotencyKey(),
    binding_ref: "binding_lifecycle",
    action,
    lifecycle_version: version,
    connection_state: state,
    valid_until: "2027-01-01T00:00:00.000Z",
  };
}
describe("Feishu execution lifecycle integration", () => {
  it("lets an active Run settle, preserves queued tasks through restart without starting remaining work", async () => {
    await withTempStore(async (store) => {
      applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "m", name: "Module" }],
          tasks: ["First", "Second"].map((title) => ({
            module_temp_key: "m",
            title,
            summary: title,
            contract: { goal: title, scope: ["src"] },
          })),
        },
      });
      const first = deferred<RunPipelineResult>();
      const calls: string[] = [];
      const runner: ProcedureWorkflowRunner = {
        runScratchpadRefresh: () => Promise.reject(new Error("unexpected")),
        runTaskCompile: () => Promise.reject(new Error("unexpected")),
      };
      const finished: RunPipelineResult = {
        result_kind: "finished",
        outcome: "completed",
        summary: "Completed",
        checks: "passed",
        docs: "checked_no_change",
      };
      const create = () =>
        createControlPlane(store, runner, {
          projectSurface: "feishu",
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask: (input) => {
                calls.push(input.task.title);
                return calls.length === 1 ? first.promise : Promise.resolve(finished);
              },
            },
          },
        });
      let cp = create();
      try {
        cp.handleCollaborationLifecycle(lifecycleCommand("sync", 1));
        expect(cp.runSchedulerNow().disposition.kind).toBe("scheduled");
        await vi.waitFor(() => expect(calls).toEqual(["First"]));
        cp.handleCollaborationLifecycle(lifecycleCommand("sync", 2, "disabled"));
        first.resolve(finished);
        await cp.waitForIdle();
        expect(readWorklistProjection(store.db).modules[0]?.tasks.map((t) => t.status)).toEqual([
          "done",
          "todo",
        ]);
        await cp.dispose();
        cp = create();
        expect(cp.runSchedulerNow().disposition.kind).toBe("nothing_to_run");
        cp.handleCollaborationLifecycle(lifecycleCommand("sync", 2, "disabled"));
        await cp.waitForIdle();
        expect(calls).toEqual(["First"]);
        expect(cp.handleCollaborationLifecycle(lifecycleCommand("sync", 3)).kind).toBe("stale");
        expect(calls).toEqual(["First"]);
      } finally {
        first.resolve(finished);
        await cp.dispose();
      }
    });
  });
  it("retains an accepted compile result during disconnect without starting the new Run", async () => {
    await withTempStore(async (store) => {
      upsertScratchpadProjection(store.db, {
        topic: "Compile",
        background_summary: "One task",
        current_consensus: ["Ready"],
        open_questions: [],
        task_changes: ["Add task"],
      });
      const compile = deferred<TaskCompileWorkflowOutput>();
      let calls = 0;
      const cp = createControlPlane(
        store,
        {
          runScratchpadRefresh: () => Promise.reject(new Error("unexpected")),
          runTaskCompile: () => compile.promise,
        },
        {
          projectSurface: "feishu",
          runPipelineResolution: {
            kind: "ready",
            runner: {
              runTask: () => {
                calls++;
                return Promise.resolve({
                  result_kind: "finished",
                  outcome: "completed",
                  summary: "Done",
                  checks: "passed",
                  docs: "checked_no_change",
                });
              },
            },
          },
        },
      );
      try {
        cp.handleCollaborationLifecycle(lifecycleCommand("sync", 1));
        expect(cp.startTaskCompile({}).disposition.kind).toBe("accepted");
        cp.handleCollaborationLifecycle(lifecycleCommand("sync", 2, "disabled"));
        compile.resolve({
          decision: "ready",
          proposal: {
            modules: [{ temp_key: "m", name: "Module" }],
            tasks: [
              {
                module_temp_key: "m",
                title: "Queued",
                summary: "Queued",
                contract: { goal: "Queued", scope: ["src"] },
              },
            ],
          },
        });
        await cp.waitForIdle();
        expect(calls).toBe(0);
        expect(readWorklistProjection(store.db).modules[0]?.tasks[0]?.status).toBe("todo");
        expect(calls).toBe(0);
        expect(cp.handleCollaborationLifecycle(lifecycleCommand("sync", 3)).kind).toBe("stale");
        expect(calls).toBe(0);
      } finally {
        await cp.dispose();
      }
    });
  });
  it("persists a successful follow-up check across disconnection and restart without paying for it again", async () => {
    await withTempStore(async (store) => {
      applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "m", name: "Module" }],
          tasks: [
            {
              module_temp_key: "m",
              title: "Task",
              summary: "Task",
              contract: { goal: "Task", scope: ["src"] },
            },
          ],
        },
      });
      const check = deferred<FollowUpCheckWorkflowOutput>();
      let checks = 0,
        runs = 0;
      const create = () =>
        createControlPlane(
          store,
          {
            runScratchpadRefresh: () => Promise.reject(new Error("unexpected")),
            runTaskCompile: () => Promise.reject(new Error("unexpected")),
            runFollowUpCheck: () => {
              checks++;
              return check.promise;
            },
          },
          {
            projectSurface: "feishu",
            runPipelineResolution: {
              kind: "ready",
              runner: {
                runTask: () => {
                  runs++;
                  return Promise.resolve(
                    runs === 1
                      ? {
                          result_kind: "needs_human",
                          summary: "Choose",
                          clarification_request_payload: {
                            title: "Choose",
                            summary: "Choose",
                            request: "Which mode?",
                          },
                        }
                      : {
                          result_kind: "finished",
                          outcome: "completed",
                          summary: "Done",
                          checks: "passed",
                          docs: "checked_no_change",
                        },
                  );
                },
              },
            },
          },
        );
      let cp = create();
      try {
        cp.handleCollaborationLifecycle(lifecycleCommand("sync", 1));
        cp.runSchedulerNow();
        await cp.waitForIdle();
        const active = readActiveClarificationProjection(store.db);
        if (active.state !== "active") throw new Error("expected clarification");
        const round = active.round.id as ClarificationRoundRef;
        cp.sendClarificationRoundMessage(
          round,
          { body: "Use mode A" },
          { account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV", display_name: "Ada" },
        );
        cp.submitClarificationRound(round, {}, createIdempotencyKey());
        await vi.waitFor(() => expect(checks).toBe(1));
        cp.handleCollaborationLifecycle(lifecycleCommand("sync", 4, "disabled"));
        check.resolve({ decision: "resume", summary: "Use mode A" });
        await cp.waitForIdle();
        expect(runs).toBe(1);
        expect(
          store.db.prepare("SELECT summary FROM collaboration_paused_followups").get(),
        ).toEqual({ summary: "Use mode A" });
        await cp.dispose();
        cp = create();
        cp.handleCollaborationLifecycle(lifecycleCommand("sync", 4, "disabled"));
        expect(cp.handleCollaborationLifecycle(lifecycleCommand("sync", 5)).kind).toBe("stale");
        await cp.waitForIdle();
        expect(runs).toBe(1);
        expect(checks).toBe(1);
        expect(
          store.db.prepare("SELECT summary FROM collaboration_paused_followups").get(),
        ).toEqual({ summary: "Use mode A" });
      } finally {
        check.resolve({ decision: "resume", summary: "Done" });
        await cp.dispose();
      }
    });
  });
});
