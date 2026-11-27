import type { ActivityRef, WorkflowInvocationRef } from "@tutti/shared/ids";

import {
  readProjectBriefProjection,
  readProjectBriefSourceDocuments,
  upsertProjectBriefProjection,
  type ProjectBriefProjection,
  type ProjectBriefSnapshot,
} from "../project-brief/index.js";
import type { HostProjectStore } from "../store/index.js";
import { projectDocKeyForPath } from "../project-docs/context.js";

import type { ControlPlaneLogger, Phase5ControlPlaneOptions } from "./types.js";
import { projectLanguageContext, logLanguageContext } from "./communication-language.js";
import type {
  ProcedureWorkflowRunner,
  ProcedureWorkflowRunnerResolver,
} from "./workflows/index.js";

export type ProjectBriefRefreshReason = "context_sync";

export type RefreshProjectBriefProjectionResult =
  | {
      kind: "refreshed";
      brief: Extract<ProjectBriefProjection, { state: "ready" | "stale" }>;
    }
  | {
      kind: "skipped";
      reason:
        | "project_context_unavailable"
        | "provider_unavailable"
        | "runner_unavailable"
        | "already_fresh"
        | "source_not_ready";
    }
  | {
      kind: "failed";
      reason: "source_unavailable" | "projection_unavailable" | "provider_failed";
    };

export function projectBriefShouldRefreshForUpdatedPaths(paths: readonly string[]): boolean {
  return paths.some((path) => projectDocKeyForPath(path) !== undefined);
}

function resolveProjectBriefRunner(input: {
  runner?: ProcedureWorkflowRunner;
  resolveWorkflowRunner?: ProcedureWorkflowRunnerResolver;
}): ProcedureWorkflowRunner | undefined {
  if (input.runner !== undefined) {
    return input.runner;
  }

  const resolution = input.resolveWorkflowRunner?.();
  if (resolution === undefined || resolution.kind !== "ready") {
    return undefined;
  }

  return resolution.runner;
}

export async function refreshProjectBriefProjection(input: {
  store: HostProjectStore;
  projectContext: Phase5ControlPlaneOptions["projectContext"] | undefined;
  reason: ProjectBriefRefreshReason;
  runner?: ProcedureWorkflowRunner;
  resolveWorkflowRunner?: ProcedureWorkflowRunnerResolver;
  workflowRef?: WorkflowInvocationRef;
  activityRef?: ActivityRef;
  logger?: ControlPlaneLogger | undefined;
  now: () => Date;
}): Promise<RefreshProjectBriefProjectionResult> {
  if (input.projectContext === undefined) {
    return { kind: "skipped", reason: "project_context_unavailable" };
  }

  const runner = resolveProjectBriefRunner(input);
  if (runner === undefined) {
    return { kind: "skipped", reason: "provider_unavailable" };
  }
  if (runner.runProjectBriefRefresh === undefined) {
    return { kind: "skipped", reason: "runner_unavailable" };
  }

  let sourceDocs: ReturnType<typeof readProjectBriefSourceDocuments>;
  try {
    sourceDocs = readProjectBriefSourceDocuments({
      workspaceRoot: input.projectContext.workspaceRoot,
      now: input.now,
    });
  } catch (error) {
    input.logger?.info(
      {
        reason: input.reason,
        error: error instanceof Error ? error.name : "UnknownError",
      },
      "Project brief source read failed",
    );
    return { kind: "failed", reason: "source_unavailable" };
  }
  let currentBrief: ProjectBriefProjection;
  try {
    currentBrief = readProjectBriefProjection(input.store.db, sourceDocs);
  } catch (error) {
    input.logger?.info(
      {
        reason: input.reason,
        error: error instanceof Error ? error.name : "UnknownError",
      },
      "Project brief projection read failed",
    );
    return { kind: "failed", reason: "projection_unavailable" };
  }
  if (currentBrief.state === "ready") {
    return { kind: "skipped", reason: "already_fresh" };
  }
  if (!sourceDocs.some((source) => source.status === "available")) {
    return { kind: "skipped", reason: "source_not_ready" };
  }

  let output: ProjectBriefSnapshot;
  try {
    const language = projectLanguageContext(input.store.db, "summary");
    logLanguageContext(input.logger, language, {
      ...(input.workflowRef === undefined ? {} : { workflow_ref: input.workflowRef }),
      ...(input.activityRef === undefined ? {} : { activity_ref: input.activityRef }),
    });
    output = await runner.runProjectBriefRefresh(
      {
        docs: sourceDocs,
        communication_language: language,
      },
      input.workflowRef === undefined || input.activityRef === undefined
        ? undefined
        : {
            workflow_ref: input.workflowRef,
            activity_ref: input.activityRef,
          },
    );
  } catch (error) {
    input.logger?.info(
      {
        reason: input.reason,
        error: error instanceof Error ? error.name : "UnknownError",
        ...(input.workflowRef === undefined ? {} : { workflow_ref: input.workflowRef }),
        ...(input.activityRef === undefined ? {} : { activity_ref: input.activityRef }),
      },
      "Project brief refresh failed",
    );
    return { kind: "failed", reason: "provider_failed" };
  }

  try {
    const brief = upsertProjectBriefProjection(input.store.db, {
      ...output,
      source_docs: sourceDocs,
      ...(input.activityRef === undefined ? {} : { updated_by_activity_ref: input.activityRef }),
      ...(input.workflowRef === undefined ? {} : { updated_by_workflow_ref: input.workflowRef }),
      now: input.now,
    });
    if (brief.state === "missing") {
      return { kind: "failed", reason: "provider_failed" };
    }

    input.logger?.info(
      {
        reason: input.reason,
        source_doc_count: sourceDocs.length,
        ...(input.workflowRef === undefined ? {} : { workflow_ref: input.workflowRef }),
        ...(input.activityRef === undefined ? {} : { activity_ref: input.activityRef }),
      },
      "Project brief refreshed",
    );

    return { kind: "refreshed", brief };
  } catch (error) {
    input.logger?.info(
      {
        reason: input.reason,
        error: error instanceof Error ? error.name : "UnknownError",
        ...(input.workflowRef === undefined ? {} : { workflow_ref: input.workflowRef }),
        ...(input.activityRef === undefined ? {} : { activity_ref: input.activityRef }),
      },
      "Project brief projection write failed",
    );
    return { kind: "failed", reason: "projection_unavailable" };
  }
}
