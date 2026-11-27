import type { ActivityRef, WorkflowInvocationRef } from "@tutti/shared/ids";
import { createWorkflowInvocationRef } from "@tutti/shared/ids";
import { projectLanguageContext, logLanguageContext } from "./communication-language.js";
import type {
  ContextSyncDisposition,
  ContextSyncResult,
  QueryInvalidationHint,
  QueryInvalidateEventPayload,
} from "@tutti/shared/schemas/api";

import type { ProcedureEngine, ProcedureEngineState } from "../procedure-engine/index.js";
import { recordProjectTimelineEvent } from "../project-timeline/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import type { HostProjectStore } from "../store/index.js";
import { syncProjectDocs, type SyncProjectDocsResult } from "../workspace-ops/index.js";
import type {
  ControlPlaneCommandResult,
  ControlPlaneLogger,
  Phase5ControlPlaneOptions,
} from "./types.js";
import type {
  ContextSyncWorkflowInput,
  ContextSyncWorkflowOutput,
  ContextSyncWorkflowTrigger,
  ProcedureWorkflowRunner,
  ProcedureWorkflowRunnerResolver,
} from "./workflows/index.js";
import { logProcedureExecutionError } from "./procedure-logging.js";
import {
  projectBriefShouldRefreshForUpdatedPaths,
  refreshProjectBriefProjection,
} from "./project-brief-refresh.js";

function publishContextSyncTimelineChanged(input: {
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

export function startContextSyncAnalysisProcedure(input: {
  engine: ProcedureEngine;
  store: HostProjectStore;
  events: WorkspaceEventBus;
  trigger: ContextSyncWorkflowTrigger;
  resolveWorkflowRunner: ProcedureWorkflowRunnerResolver;
  readActiveActivity: () => { activity_ref: ActivityRef } | null;
  projectContext: Phase5ControlPlaneOptions["projectContext"];
  logger?: ControlPlaneLogger | undefined;
  now: () => Date;
  publishProcedureTransition: (state: ProcedureEngineState) => void;
}): ControlPlaneCommandResult<ContextSyncDisposition, ContextSyncResult> {
  const activeActivity = input.readActiveActivity();
  if (activeActivity !== null) {
    return {
      disposition: {
        kind: "already_running",
        activity_ref: activeActivity.activity_ref,
      },
    };
  }

  const runnerResolution = input.resolveWorkflowRunner();
  if (runnerResolution.kind === "not_configured") {
    return { disposition: { kind: "provider_not_configured" } };
  }
  if (runnerResolution.kind === "unavailable") {
    return {
      disposition: {
        kind: "provider_unavailable",
        reason: runnerResolution.reason,
        retryable: runnerResolution.retryable,
      },
    };
  }
  if (runnerResolution.runner.runContextSync === undefined) {
    return {
      disposition: {
        kind: "provider_unavailable",
        reason: "provider_model_unavailable",
        retryable: false,
      },
    };
  }

  const workflowRef = createWorkflowInvocationRef();
  const start = input.engine.startProcedure({
    workflow_ref: workflowRef,
    workflow_kind: "context_sync",
    lane: "foreground",
    title: "Sync Context",
    summary: "Synchronizing repository context into project docs.",
    now: input.now,
    onTransition: input.publishProcedureTransition,
    onError: ({ context, error }) =>
      logProcedureExecutionError({
        logger: input.logger,
        workflowKind: "context_sync",
        workflowRef,
        activityRef: context.activity_ref,
        error,
      }),
    execute: async (context) => {
      const language = projectLanguageContext(input.store.db, "documents");
      logLanguageContext(input.logger, language, {
        workflow_ref: workflowRef,
        activity_ref: context.activity_ref,
      });
      const workflowInput: ContextSyncWorkflowInput = {
        communication_language: language,
        workflow_ref: workflowRef,
        activity_ref: context.activity_ref,
        trigger: input.trigger,
      };
      const output = await runnerResolution.runner.runContextSync?.(workflowInput, {
        workflow_ref: workflowRef,
        activity_ref: context.activity_ref,
        reportProgress: context.reportProgress,
      });
      if (output === undefined) {
        return {
          kind: "failed" as const,
          summary: "Context sync adapter is unavailable.",
        };
      }

      return await applyContextSyncAnalysisOutput({
        store: input.store,
        events: input.events,
        output,
        runner: runnerResolution.runner,
        workflowRef,
        activityRef: context.activity_ref,
        projectContext: input.projectContext,
        logger: input.logger,
        now: input.now,
      });
    },
  });
  if (start.kind === "already_running") {
    return {
      disposition: {
        kind: "already_running",
        activity_ref: start.activity_ref,
      },
    };
  }

  return {
    disposition: { kind: "accepted" },
    result: {
      activity_ref: start.activity.activity_ref,
      workflow_ref: workflowRef,
    },
  };
}

export async function applyContextSyncAnalysisOutput(input: {
  store: HostProjectStore;
  events: WorkspaceEventBus;
  output: ContextSyncWorkflowOutput;
  runner: ProcedureWorkflowRunner;
  workflowRef: WorkflowInvocationRef;
  activityRef: ActivityRef;
  projectContext: Phase5ControlPlaneOptions["projectContext"];
  logger: ControlPlaneLogger | undefined;
  now: () => Date;
}) {
  let syncResult: SyncProjectDocsResult | undefined;
  if (input.output.updates.length > 0) {
    if (input.projectContext === undefined) {
      recordProjectTimelineEvent(input.store.db, {
        event_kind: "context_sync",
        status: "failed",
        summary: "Project context is unavailable for context sync writes.",
        activity_ref: input.activityRef,
        workflow_ref: input.workflowRef,
        meta: ["reason: project_context_unavailable"],
        now: input.now,
      });
      publishContextSyncTimelineChanged({
        events: input.events,
        message: "Context sync timeline updated.",
      });
      return {
        kind: "failed" as const,
        summary: "Project context is unavailable for context sync writes.",
        result_anchor: { kind: "workflow" as const, workflow_ref: input.workflowRef },
      };
    }
    try {
      syncResult = syncProjectDocs({
        workspaceRoot: input.projectContext.workspaceRoot,
        updates: input.output.updates.map((update) => ({
          path: update.path,
          content: update.content,
        })),
        now: input.now,
      });
    } catch (error) {
      recordProjectTimelineEvent(input.store.db, {
        event_kind: "context_sync",
        status: "failed",
        summary: "Context sync write failed.",
        activity_ref: input.activityRef,
        workflow_ref: input.workflowRef,
        meta: [`error: ${error instanceof Error ? error.name : "UnknownError"}`],
        now: input.now,
      });
      publishContextSyncTimelineChanged({
        events: input.events,
        message: "Context sync timeline updated.",
      });
      throw error;
    }
    input.logger?.info(
      {
        workflow_ref: input.workflowRef,
        activity_ref: input.activityRef,
        updated_paths: syncResult.updated_paths,
        ...(syncResult.commit_oid === undefined ? {} : { commit_oid: syncResult.commit_oid }),
      },
      "Context sync wrote project docs",
    );
    if (projectBriefShouldRefreshForUpdatedPaths(syncResult.updated_paths)) {
      await refreshProjectBriefProjection({
        store: input.store,
        projectContext: input.projectContext,
        reason: "context_sync",
        runner: input.runner,
        workflowRef: input.workflowRef,
        activityRef: input.activityRef,
        logger: input.logger,
        now: input.now,
      });
    }
  }

  recordProjectTimelineEvent(input.store.db, {
    event_kind: "context_sync",
    status: "completed",
    summary: input.output.summary,
    activity_ref: input.activityRef,
    workflow_ref: input.workflowRef,
    ...(syncResult?.commit_oid === undefined ? {} : { commit_oid: syncResult.commit_oid }),
    meta: [`updated paths: ${syncResult?.updated_paths.length ?? 0}`],
    now: input.now,
  });
  publishContextSyncTimelineChanged({
    events: input.events,
    message: "Context sync timeline updated.",
    ...(syncResult !== undefined && syncResult.updated_paths.length !== 0
      ? {
          invalidates: [
            { kind: "viewer" },
            { kind: "workspace" },
            { kind: "project_timeline" },
            { kind: "bootstrap" },
          ],
        }
      : {}),
  });

  return {
    kind: "completed" as const,
    summary: input.output.summary,
    result_anchor: { kind: "workflow" as const, workflow_ref: input.workflowRef },
  };
}
