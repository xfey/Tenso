import type { ActivityRef, WorkflowInvocationRef } from "@tutti/shared/ids";
import { createWorkflowInvocationRef } from "@tutti/shared/ids";
import { projectLanguageContext, logLanguageContext } from "./communication-language.js";
import type { CommunicationLanguageContext } from "../communication-language/index.js";
import type {
  QueryInvalidationHint,
  QueryInvalidateEventPayload,
  RefreshReferenceSummariesDisposition,
  RefreshReferenceSummariesResult,
} from "@tutti/shared/schemas/api";

import type { ProcedureEngine, ProcedureEngineState } from "../procedure-engine/index.js";
import type { ProcedureProgressUpdate } from "../procedure-engine/index.js";
import { recordProjectTimelineEvent } from "../project-timeline/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import { withHostStoreTransaction, type HostProjectStore } from "../store/index.js";
import {
  WorkspaceOpsError,
  readReferenceSummaryTargets,
  updateReferenceSummaries,
  type ReferenceSummaryRecord,
  type ReferenceSummaryTarget,
  type UpdateReferenceSummariesResult,
} from "../workspace-ops/index.js";
import type {
  ControlPlaneCommandResult,
  ControlPlaneLogger,
  Phase5ControlPlaneOptions,
} from "./types.js";
import type {
  ProcedureWorkflowRunner,
  ProcedureWorkflowRunnerResolver,
  ReferenceFileSummaryWorkflowOutput,
} from "./workflows/index.js";
import { logProcedureExecutionError, procedureExecutionErrorFields } from "./procedure-logging.js";
import {
  enqueueControlPlaneIntent,
  readControlPlaneIntentByDedupeKey,
  settlePendingControlPlaneIntent,
} from "./dispatch-intents.js";
import type { IntentRuntimeTerminal } from "./intent-dispatcher.js";

const REFERENCE_SUMMARY_CONCURRENCY = 1;
const REFERENCE_SUMMARY_MAX_ATTEMPTS = 2;

function publishReferenceSummaryTimelineChanged(input: {
  events: WorkspaceEventBus;
  message: string;
  invalidates?: QueryInvalidationHint[];
}): void {
  input.events.publish<QueryInvalidateEventPayload>({
    event_type: "query.invalidate",
    payload: {
      reason: "bulk_state_change",
      message: input.message,
    },
    invalidates: input.invalidates ?? [{ kind: "project_timeline" }],
  });
}

function readTargets(options: {
  projectContext: Phase5ControlPlaneOptions["projectContext"];
  paths?: string[];
  now: () => Date;
}): ReferenceSummaryTarget[] {
  if (options.projectContext === undefined) {
    return [];
  }
  try {
    return readReferenceSummaryTargets({
      workspaceRoot: options.projectContext.workspaceRoot,
      ...(options.paths === undefined ? {} : { paths: options.paths }),
      now: options.now,
    });
  } catch (error) {
    if (error instanceof WorkspaceOpsError && error.code === "not_found") {
      return [];
    }

    throw error;
  }
}

function summaryRecordFromOutput(options: {
  target: ReferenceSummaryTarget;
  output: ReferenceFileSummaryWorkflowOutput;
  generatedAt: string;
}): ReferenceSummaryRecord {
  if (options.output.decision === "summarized") {
    return {
      path: options.target.path,
      status: "available",
      generated_at: options.generatedAt,
      source_blob_oid: options.target.blob_oid,
      summary: options.output.summary,
      read_paths: options.output.read_paths,
    };
  }

  return {
    path: options.target.path,
    status: "unavailable",
    generated_at: options.generatedAt,
    source_blob_oid: options.target.blob_oid,
    ...(options.output.summary.trim() === "" ? {} : { summary: options.output.summary }),
    unavailable_reason: options.output.unavailable_reason,
    read_paths: options.output.read_paths,
  };
}

function logNotStarted(input: {
  logger?: ControlPlaneLogger | undefined;
  disposition: string;
  requestedPathCount: number;
  targetCount?: number;
  reason?: string;
  retryable?: boolean;
  activityRef?: ActivityRef;
}): void {
  input.logger?.info(
    {
      disposition: input.disposition,
      requested_path_count: input.requestedPathCount,
      ...(input.targetCount === undefined ? {} : { target_count: input.targetCount }),
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      ...(input.retryable === undefined ? {} : { retryable: input.retryable }),
      ...(input.activityRef === undefined ? {} : { activity_ref: input.activityRef }),
    },
    "Reference summary refresh not started",
  );
}

async function runReferenceSummaryRefresh(options: {
  store: HostProjectStore;
  runner: ProcedureWorkflowRunner;
  workflowRef: WorkflowInvocationRef;
  activityRef: ActivityRef;
  targets: ReferenceSummaryTarget[];
  projectContext: NonNullable<Phase5ControlPlaneOptions["projectContext"]>;
  events: WorkspaceEventBus;
  logger?: ControlPlaneLogger | undefined;
  reportProgress?: (progress: ProcedureProgressUpdate) => void;
  onTargetsPersisted?: (targets: ReferenceSummaryTarget[]) => void;
  now: () => Date;
}) {
  let targets = options.targets;
  const processedTargets = new Set<string>();
  let targetCount = 0;
  let updatedCount = 0;
  let failedCount = 0;
  let adapterUnavailableCount = 0;
  let lastCommitOid: string | undefined;

  while (targets.length !== 0) {
    const batch = targets.filter(
      (target) => !processedTargets.has(`${target.path}\u0000${target.blob_oid}`),
    );
    if (batch.length === 0) {
      break;
    }
    for (const target of batch) {
      processedTargets.add(`${target.path}\u0000${target.blob_oid}`);
    }
    targetCount += batch.length;
    options.reportProgress?.({
      phase: "reference_summary_batch",
      summary: `Summarizing ${batch.length} reference file${batch.length === 1 ? "" : "s"}.`,
    });

    let completedInBatch = 0;
    const batchResults = await mapWithConcurrency(
      batch,
      REFERENCE_SUMMARY_CONCURRENCY,
      async (target) => {
        const result = await summarizeReferenceTarget({
          communicationLanguage: projectLanguageContext(options.store.db, "summary"),
          target,
          runner: options.runner,
          workflowRef: options.workflowRef,
          activityRef: options.activityRef,
          logger: options.logger,
          now: options.now,
        });
        completedInBatch += 1;
        options.reportProgress?.({
          phase: "reference_summary_batch",
          summary: `Processed ${completedInBatch} of ${batch.length} reference files.`,
        });
        return result;
      },
    );
    const summaries = batchResults.map((entry) => entry.summary);
    failedCount += batchResults.filter((entry) => entry.failed).length;
    adapterUnavailableCount += batchResults.filter((entry) => entry.adapterUnavailable).length;

    let result: UpdateReferenceSummariesResult;
    try {
      result = updateReferenceSummaries({
        workspaceRoot: options.projectContext.workspaceRoot,
        summaries,
        now: options.now,
      });
    } catch (error) {
      recordProjectTimelineEvent(options.store.db, {
        event_kind: "reference_summary",
        status: "failed",
        summary: "Reference summary write failed.",
        activity_ref: options.activityRef,
        workflow_ref: options.workflowRef,
        meta: [
          `target count: ${targetCount}`,
          `error: ${error instanceof Error ? error.name : "UnknownError"}`,
        ],
        now: options.now,
      });
      publishReferenceSummaryTimelineChanged({
        events: options.events,
        message: "Reference summary timeline updated.",
      });
      throw error;
    }
    updatedCount += result.updated_paths.length;
    if (result.commit_oid !== undefined) {
      lastCommitOid = result.commit_oid;
    }
    options.onTargetsPersisted?.(batch);

    targets = readTargets({
      projectContext: options.projectContext,
      now: options.now,
    }).filter(
      (target) =>
        (target.summary.status === "missing" || target.summary.status === "stale") &&
        !processedTargets.has(`${target.path}\u0000${target.blob_oid}`),
    );
  }

  options.logger?.info(
    {
      workflow_ref: options.workflowRef,
      activity_ref: options.activityRef,
      target_count: targetCount,
      updated_count: updatedCount,
      failed_count: failedCount,
      adapter_unavailable_count: adapterUnavailableCount,
      ...(lastCommitOid === undefined ? {} : { commit_oid: lastCommitOid }),
    },
    "Reference summaries refreshed",
  );

  recordProjectTimelineEvent(options.store.db, {
    event_kind: "reference_summary",
    status: "completed",
    summary:
      updatedCount === 0
        ? "Reference summaries already up to date."
        : `Updated ${updatedCount} reference summaries.`,
    activity_ref: options.activityRef,
    workflow_ref: options.workflowRef,
    ...(lastCommitOid === undefined ? {} : { commit_oid: lastCommitOid }),
    meta: [
      `target count: ${targetCount}`,
      `updated paths: ${updatedCount}`,
      `failed targets: ${failedCount}`,
      `adapter unavailable: ${adapterUnavailableCount}`,
    ],
    now: options.now,
  });
  publishReferenceSummaryTimelineChanged({
    events: options.events,
    message: "Reference summary timeline updated.",
    ...(updatedCount !== 0
      ? {
          invalidates: [
            { kind: "viewer", path: "docs/reference" },
            { kind: "workspace" },
            { kind: "project_timeline" },
            { kind: "bootstrap" },
          ],
        }
      : {}),
  });

  return {
    kind: "completed" as const,
    summary:
      updatedCount === 0
        ? "Reference summaries already up to date."
        : `Updated ${updatedCount} reference summaries.`,
    result_anchor: { kind: "workflow" as const, workflow_ref: options.workflowRef },
  };
}

async function mapWithConcurrency<TInput, TOutput>(
  items: TInput[],
  concurrency: number,
  worker: (item: TInput) => Promise<TOutput>,
): Promise<TOutput[]> {
  const results = new Array<TOutput>(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      const item = items[index];
      if (item !== undefined) {
        results[index] = await worker(item);
      }
    }
  });
  await Promise.all(workers);
  return results;
}

async function summarizeReferenceTarget(options: {
  communicationLanguage: CommunicationLanguageContext;
  target: ReferenceSummaryTarget;
  runner: ProcedureWorkflowRunner;
  workflowRef: WorkflowInvocationRef;
  activityRef: ActivityRef;
  logger?: ControlPlaneLogger | undefined;
  now: () => Date;
}): Promise<{
  summary: ReferenceSummaryRecord;
  failed: boolean;
  adapterUnavailable: boolean;
}> {
  for (let attempt = 1; attempt <= REFERENCE_SUMMARY_MAX_ATTEMPTS; attempt += 1) {
    try {
      logLanguageContext(options.logger, options.communicationLanguage, {
        workflow_ref: options.workflowRef,
        activity_ref: options.activityRef,
      });
      const output = await options.runner.runReferenceFileSummary?.({
        communication_language: options.communicationLanguage,
        workflow_ref: options.workflowRef,
        activity_ref: options.activityRef,
        file: {
          path: options.target.path,
          name: options.target.name,
          category: options.target.category,
          size_bytes: options.target.size_bytes,
          blob_oid: options.target.blob_oid,
          ...(options.target.media_type === undefined
            ? {}
            : { media_type: options.target.media_type }),
        },
      });
      if (output === undefined) {
        return {
          summary: {
            path: options.target.path,
            status: "unavailable",
            generated_at: options.now().toISOString(),
            source_blob_oid: options.target.blob_oid,
            unavailable_reason: "summary_adapter_unavailable",
          },
          failed: false,
          adapterUnavailable: true,
        };
      }

      return {
        summary: summaryRecordFromOutput({
          target: options.target,
          output,
          generatedAt: options.now().toISOString(),
        }),
        failed: false,
        adapterUnavailable: false,
      };
    } catch (error) {
      options.logger?.info(
        {
          workflow_ref: options.workflowRef,
          activity_ref: options.activityRef,
          path: options.target.path,
          attempt,
          retrying: attempt < REFERENCE_SUMMARY_MAX_ATTEMPTS,
          ...procedureExecutionErrorFields(error),
        },
        attempt < REFERENCE_SUMMARY_MAX_ATTEMPTS
          ? "Reference summary target retrying"
          : "Reference summary target failed",
      );
      if (attempt === REFERENCE_SUMMARY_MAX_ATTEMPTS) {
        return {
          summary: {
            path: options.target.path,
            status: "unavailable",
            generated_at: options.now().toISOString(),
            source_blob_oid: options.target.blob_oid,
            unavailable_reason: "summary_failed",
          },
          failed: true,
          adapterUnavailable: false,
        };
      }
    }
  }

  throw new Error("Reference summary retry loop ended unexpectedly");
}

export function startReferenceSummaryRefreshProcedure(input: {
  engine: ProcedureEngine;
  store: HostProjectStore;
  events: WorkspaceEventBus;
  paths?: string[];
  resolveWorkflowRunner: ProcedureWorkflowRunnerResolver;
  readActiveActivity: () => { activity_ref: ActivityRef } | null;
  projectContext: Phase5ControlPlaneOptions["projectContext"];
  logger?: ControlPlaneLogger | undefined;
  now: () => Date;
  onExecuteStart?: (input: {
    activityRef: ActivityRef;
    workflowRef: WorkflowInvocationRef;
  }) => void;
  onTargetsPersisted?: (targets: ReferenceSummaryTarget[]) => void;
  publishProcedureTransition: (state: ProcedureEngineState) => void;
  recordRecoveryIntent?: boolean;
  onTerminal?: (result?: IntentRuntimeTerminal) => void;
}): ControlPlaneCommandResult<
  RefreshReferenceSummariesDisposition,
  RefreshReferenceSummariesResult
> {
  const activeActivity = input.readActiveActivity();
  const requestedPathCount = input.paths?.length ?? 0;
  if (activeActivity !== null) {
    logNotStarted({
      logger: input.logger,
      disposition: "already_running",
      requestedPathCount,
      activityRef: activeActivity.activity_ref,
    });
    return {
      disposition: {
        kind: "already_running",
        activity_ref: activeActivity.activity_ref,
      },
    };
  }
  if (input.projectContext === undefined) {
    logNotStarted({
      logger: input.logger,
      disposition: "provider_unavailable",
      requestedPathCount,
      reason: "provider_model_unavailable",
      retryable: false,
    });
    return {
      disposition: {
        kind: "provider_unavailable",
        reason: "provider_model_unavailable",
        retryable: false,
      },
    };
  }

  const targets = readTargets({
    projectContext: input.projectContext,
    ...(input.paths === undefined ? {} : { paths: input.paths }),
    now: input.now,
  });
  if (targets.length === 0) {
    logNotStarted({
      logger: input.logger,
      disposition: "no_targets",
      requestedPathCount,
      targetCount: 0,
    });
    return { disposition: { kind: "no_targets" } };
  }

  const runnerResolution = input.resolveWorkflowRunner();
  if (runnerResolution.kind === "not_configured") {
    logNotStarted({
      logger: input.logger,
      disposition: "provider_not_configured",
      requestedPathCount,
      targetCount: targets.length,
    });
    return { disposition: { kind: "provider_not_configured" } };
  }
  if (runnerResolution.kind === "unavailable") {
    logNotStarted({
      logger: input.logger,
      disposition: "provider_unavailable",
      requestedPathCount,
      targetCount: targets.length,
      reason: runnerResolution.reason,
      retryable: runnerResolution.retryable,
    });
    return {
      disposition: {
        kind: "provider_unavailable",
        reason: runnerResolution.reason,
        retryable: runnerResolution.retryable,
      },
    };
  }
  const workflowRef = createWorkflowInvocationRef();
  const projectContext = input.projectContext;
  const start = input.engine.startProcedure({
    workflow_ref: workflowRef,
    workflow_kind: "reference_summary_refresh",
    lane: "foreground",
    title: "Refresh Reference Summaries",
    summary: "Summarizing reference files.",
    now: input.now,
    onTransition: (state) => {
      try {
        if (state.transition_kind === "terminal" && input.recordRecoveryIntent !== false) {
          const intent = readControlPlaneIntentByDedupeKey(
            input.store.db,
            "reference_summary_refresh:" + state.activity.activity_ref,
          );
          if (intent?.state === "pending") {
            settlePendingControlPlaneIntent(input.store.db, {
              intentId: intent.intent_id,
              state: state.activity.status === "failed" ? "failed" : "completed",
              ...(state.activity.status === "failed"
                ? { errorCode: "reference_summary_failed" }
                : {}),
              now: input.now,
            });
          }
        }
      } finally {
        try {
          // Compile-chain waiters must run even if this stage's status write failed.
          input.publishProcedureTransition(state);
        } finally {
          if (state.transition_kind === "terminal")
            input.onTerminal?.(
              state.activity.status === "failed"
                ? { state: "failed", errorCode: "reference_summary_failed" }
                : undefined,
            );
        }
      }
    },
    onError: ({ context, error }) =>
      logProcedureExecutionError({
        store: input.store,
        logger: input.logger,
        workflowKind: "reference_summary_refresh",
        workflowRef,
        activityRef: context.activity_ref,
        error,
      }),
    execute: async (context) => {
      withHostStoreTransaction(input.store.db, (tx) => {
        if (input.recordRecoveryIntent !== false) {
          enqueueControlPlaneIntent(tx, {
            kind: "reference_summary_refresh",
            ownerKind: "reference_summary",
            ownerRef: context.activity_ref,
            dedupeKey: `reference_summary_refresh:${context.activity_ref}`,
            lane: "foreground",
            priority: 50,
            now: input.now,
          });
        }
        input.onExecuteStart?.({
          activityRef: context.activity_ref,
          workflowRef,
        });
      });
      return runReferenceSummaryRefresh({
        store: input.store,
        runner: runnerResolution.runner,
        workflowRef,
        activityRef: context.activity_ref,
        targets,
        projectContext,
        events: input.events,
        logger: input.logger,
        reportProgress: context.reportProgress,
        ...(input.onTargetsPersisted === undefined
          ? {}
          : { onTargetsPersisted: input.onTargetsPersisted }),
        now: input.now,
      });
    },
  });
  if (start.kind === "already_running") {
    logNotStarted({
      logger: input.logger,
      disposition: "already_running",
      requestedPathCount,
      targetCount: targets.length,
      activityRef: start.activity_ref,
    });
    return {
      disposition: {
        kind: "already_running",
        activity_ref: start.activity_ref,
      },
    };
  }

  input.logger?.info(
    {
      workflow_ref: workflowRef,
      activity_ref: start.activity.activity_ref,
      requested_path_count: requestedPathCount,
      target_count: targets.length,
    },
    "Reference summary refresh accepted",
  );

  return {
    disposition: { kind: "accepted" },
    result: {
      activity_ref: start.activity.activity_ref,
      workflow_ref: workflowRef,
      target_count: targets.length,
    },
  };
}
