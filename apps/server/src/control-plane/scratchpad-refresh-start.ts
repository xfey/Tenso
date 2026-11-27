import {
  createWorkflowInvocationRef,
  type ActivityRef,
  type ControlPlaneIntentId,
  type MessageId,
} from "@tutti/shared/ids";
import type {
  RefreshScratchpadDisposition,
  RefreshScratchpadResult,
  ProcedureLane,
} from "@tutti/shared/schemas/api";

import {
  readActiveTaskCompileContext,
  readMainChatMessagesForScratchpadCycle,
  readScratchpadSourceState,
  readWorklistProjection,
  markScratchpadRefreshFailed,
  markScratchpadRefreshStarted,
} from "../collaboration-state/index.js";
import {
  projectLanguageContext,
  messageLanguageEvidence,
  logLanguageContext,
} from "./communication-language.js";
import type { ScratchpadSourceCursorUpdate } from "../collaboration-state/scratchpad-source-state.js";
import type {
  ScratchpadSourceRefInput,
  TaskCompileSubmissionRecord,
} from "../collaboration-state/types.js";
import type { ProcedureEngine, ProcedureEngineState } from "../procedure-engine/index.js";
import {
  readProjectBriefProjection,
  readProjectBriefSourceDocuments,
  type ProjectBriefSnapshot,
} from "../project-brief/index.js";
import type { HostProjectStore } from "../store/index.js";
import { withHostStoreTransaction } from "../store/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import type { ControlPlaneCommandResult, ControlPlaneLogger } from "./types.js";
import { failProcedure, logProcedureExecutionError } from "./procedure-logging.js";
import {
  enqueueControlPlaneIntent,
  readControlPlaneIntentByDedupeKey,
  settlePendingControlPlaneIntent,
} from "./dispatch-intents.js";
import type { IntentRuntimeTerminal } from "./intent-dispatcher.js";
import { applyScratchpadRefreshOutput } from "./scratchpad-refresh.js";
import {
  compactScratchpadSourceMessages,
  compactScratchpadWorklist,
  filterScratchpadSourceMessages,
} from "./scratchpad-source-messages.js";
import type {
  ProcedureWorkflowRunner,
  ProcedureWorkflowRunnerResolver,
  ScratchpadRefreshWorkflowInput,
} from "./workflows/index.js";

const SCRATCHPAD_REFRESH_FAILURE_BACKOFF_MS = 60_000;

type ScratchpadProjectContext = {
  workspaceRoot: string;
};

export type ScratchpadSourceBatch = {
  workflow_input: Parameters<ProcedureWorkflowRunner["runScratchpadRefresh"]>[0];
  cursor_update: ScratchpadSourceCursorUpdate;
  source_refs: ScratchpadSourceRefInput[];
  source_message_count: number;
};

function readScratchpadProjectBrief(input: {
  store: HostProjectStore;
  projectContext?: ScratchpadProjectContext | undefined;
  now?: () => Date;
}): ProjectBriefSnapshot | undefined {
  if (input.projectContext === undefined) {
    return undefined;
  }

  try {
    // Most projects have no Brief now that document maintenance is opt-in.
    // Avoid repository reads solely to validate a cache that does not exist.
    if (readProjectBriefProjection(input.store.db).state === "missing") {
      return undefined;
    }
    const sources = readProjectBriefSourceDocuments({
      workspaceRoot: input.projectContext.workspaceRoot,
      ...(input.now === undefined ? {} : { now: input.now }),
    });
    const projection = readProjectBriefProjection(input.store.db, sources);
    if (projection.state !== "ready") {
      return undefined;
    }

    return {
      product_summary: projection.product_summary,
      tech_summary: projection.tech_summary,
      structure_summary: projection.structure_summary,
      principles_summary: projection.principles_summary,
    };
  } catch {
    return undefined;
  }
}

function fitScratchpadRefreshWorkflowInput(input: {
  projectBrief?: ProjectBriefSnapshot;
  activeTaskCompile?: ScratchpadRefreshWorkflowInput["active_task_compile"];
  worklist: ReturnType<typeof readWorklistProjection>;
  sourceMessages: ReturnType<typeof filterScratchpadSourceMessages>;
  language: NonNullable<ScratchpadRefreshWorkflowInput["communication_language"]>;
}): ScratchpadRefreshWorkflowInput {
  const base = {
    communication_language: input.language,
    ...(input.projectBrief === undefined ? {} : { project_brief: input.projectBrief }),
    ...(input.activeTaskCompile === undefined
      ? {}
      : { active_task_compile: input.activeTaskCompile }),
  };
  return {
    ...base,
    worklist: compactScratchpadWorklist(input.worklist),
    messages: compactScratchpadSourceMessages(input.sourceMessages),
  };
}

export function readControlPlaneScratchpadSourceBatch(
  store: HostProjectStore,
  options: {
    projectContext?: ScratchpadProjectContext | undefined;
    sourceWindow?: TaskCompileSubmissionRecord["source_window"];
    now?: () => Date;
  } = {},
): ScratchpadSourceBatch {
  const sourceState = readScratchpadSourceState(store.db);
  const mainChatMessages = readMainChatMessagesForScratchpadCycle(
    store.db,
    options.sourceWindow?.after ?? sourceState.cycle_start_cursor,
  ).filter((message) => {
    const through = options.sourceWindow?.through;
    if (through === undefined) {
      return true;
    }
    const timeOrder = message.created_at.localeCompare(through.created_at);
    return timeOrder < 0 || (timeOrder === 0 && message.id <= through.message_id);
  });
  const sourceMessages = filterScratchpadSourceMessages(mainChatMessages);
  const latestSource = sourceMessages.at(-1);
  const unrefreshedSourceCount = sourceMessages.filter((message) => {
    const refreshedThrough = sourceState.refreshed_through_cursor;
    if (refreshedThrough === undefined) {
      return true;
    }
    const timeOrder = message.created_at.localeCompare(refreshedThrough.created_at);
    return timeOrder > 0 || (timeOrder === 0 && message.id > refreshedThrough.message_id);
  }).length;
  const activeContext = readActiveTaskCompileContext(store.db);
  const projectBrief = readScratchpadProjectBrief({
    store,
    ...(options.projectContext === undefined ? {} : { projectContext: options.projectContext }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const workflowInput = fitScratchpadRefreshWorkflowInput({
    ...(projectBrief === undefined ? {} : { projectBrief }),
    ...(activeContext === null ? {} : { activeTaskCompile: activeContext.scratchpad_snapshot }),
    worklist: readWorklistProjection(store.db),
    sourceMessages,
    language: projectLanguageContext(
      store.db,
      "scratchpad",
      sourceMessages.map(messageLanguageEvidence),
    ),
  });

  return {
    workflow_input: workflowInput,
    cursor_update:
      latestSource === undefined
        ? {}
        : {
            refreshed_through_cursor: {
              created_at: latestSource.created_at,
              message_id: latestSource.id as MessageId,
            },
          },
    source_refs: sourceMessages.map(
      (message): ScratchpadSourceRefInput => ({
        message_id: message.id as MessageId,
        source_scope: "main_chat",
        created_at: message.created_at,
      }),
    ),
    source_message_count: unrefreshedSourceCount,
  };
}

export async function runControlPlaneScratchpadRefreshProcedure(options: {
  runner: ProcedureWorkflowRunner;
  workflowRef: ReturnType<typeof createWorkflowInvocationRef>;
  activityRef: ActivityRef;
  store: HostProjectStore;
  events: WorkspaceEventBus;
  sourceBatch: ScratchpadSourceBatch;
  lane: ProcedureLane;
  logger?: ControlPlaneLogger | undefined;
  recordRecoveryIntent?: boolean;
  recoveryIntentId?: ControlPlaneIntentId;
  now: () => Date;
}) {
  withHostStoreTransaction(options.store.db, (tx) => {
    let intentId = options.recoveryIntentId;
    if (options.recordRecoveryIntent !== false) {
      intentId = enqueueControlPlaneIntent(tx, {
        kind: "scratchpad_refresh",
        ownerKind: "scratchpad",
        ownerRef: options.activityRef,
        dedupeKey: `scratchpad_refresh:${options.activityRef}`,
        lane: options.lane,
        priority: options.lane === "scratchpad_background" ? 80 : 40,
        now: options.now,
      }).intent.intent_id;
    }
    markScratchpadRefreshStarted(tx, {
      activityRef: options.activityRef,
      ...(intentId === undefined ? {} : { intentId }),
      now: options.now,
    });
  });

  try {
    const language = options.sourceBatch.workflow_input.communication_language;
    if (language !== undefined)
      logLanguageContext(options.logger, language, {
        workflow_ref: options.workflowRef,
        activity_ref: options.activityRef,
      });
    const output = await options.runner.runScratchpadRefresh(options.sourceBatch.workflow_input, {
      workflow_ref: options.workflowRef,
      activity_ref: options.activityRef,
    });

    if (language !== undefined)
      logLanguageContext(
        options.logger,
        language,
        { workflow_ref: options.workflowRef, activity_ref: options.activityRef },
        output.communication_language,
      );
    return applyScratchpadRefreshOutput({
      store: options.store,
      events: options.events,
      output,
      workflowRef: options.workflowRef,
      activityRef: options.activityRef,
      cursorUpdate: options.sourceBatch.cursor_update,
      sourceRefs: options.sourceBatch.source_refs,
      now: options.now,
      ...(language === undefined ? {} : { languageContext: language }),
    });
  } catch (error) {
    failProcedure({
      logger: options.logger,
      store: options.store,
      workflowKind: "scratchpad_refresh",
      workflowRef: options.workflowRef,
      activityRef: options.activityRef,
      error,
      cleanup: () =>
        markScratchpadRefreshFailed(options.store.db, {
          backoffUntil: new Date(
            options.now().getTime() + SCRATCHPAD_REFRESH_FAILURE_BACKOFF_MS,
          ).toISOString(),
          now: options.now,
        }),
    });
  }
}

export function readActiveScratchpadRefreshActivityRef(options: {
  engine: ProcedureEngine;
  store: HostProjectStore;
}): ActivityRef | undefined {
  const inFlight = readScratchpadSourceState(options.store.db).in_flight?.activity_ref;
  if (inFlight !== undefined) {
    return inFlight;
  }

  return options.engine.getActiveProcedures().find((activity) => {
    return activity.workflow_kind === "scratchpad_refresh";
  })?.activity_ref as ActivityRef | undefined;
}

export function startControlPlaneScratchpadRefresh(options: {
  engine: ProcedureEngine;
  store: HostProjectStore;
  events: WorkspaceEventBus;
  resolveWorkflowRunner: ProcedureWorkflowRunnerResolver;
  projectContext?: ScratchpadProjectContext | undefined;
  lane?: ProcedureLane;
  logger?: ControlPlaneLogger | undefined;
  now: () => Date;
  publishProcedureTransition: (state: ProcedureEngineState) => void;
  recordRecoveryIntent?: boolean;
  recoveryIntentId?: ControlPlaneIntentId;
  onTerminal?: (result?: IntentRuntimeTerminal) => void;
}): ControlPlaneCommandResult<RefreshScratchpadDisposition, RefreshScratchpadResult> {
  const activeScratchpadRefresh = readActiveScratchpadRefreshActivityRef(options);
  if (activeScratchpadRefresh !== undefined) {
    return {
      disposition: {
        kind: "already_running",
        activity_ref: activeScratchpadRefresh,
      },
    };
  }

  const runnerResolution = options.resolveWorkflowRunner();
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

  const sourceBatch = readControlPlaneScratchpadSourceBatch(options.store, {
    projectContext: options.projectContext,
    now: options.now,
  });
  if (sourceBatch.source_message_count === 0) {
    return { disposition: { kind: "no_source_messages" } };
  }

  const workflowRef = createWorkflowInvocationRef();
  const start = options.engine.startProcedure({
    workflow_ref: workflowRef,
    workflow_kind: "scratchpad_refresh",
    lane: options.lane ?? "foreground",
    title: "Refresh Scratchpad",
    summary: "Refreshing Scratchpad from main chat.",
    now: options.now,
    onTransition: (state) => {
      try {
        if (state.transition_kind === "terminal" && options.recordRecoveryIntent !== false) {
          const intent = readControlPlaneIntentByDedupeKey(
            options.store.db,
            `scratchpad_refresh:${state.activity.activity_ref}`,
          );
          if (intent?.state === "pending") {
            settlePendingControlPlaneIntent(options.store.db, {
              intentId: intent.intent_id,
              state: state.activity.status === "failed" ? "failed" : "completed",
              ...(state.activity.status === "failed"
                ? { errorCode: "scratchpad_refresh_failed" }
                : {}),
              now: options.now,
            });
          }
        }
        options.publishProcedureTransition(state);
      } finally {
        if (state.transition_kind === "terminal") {
          options.onTerminal?.(
            state.activity.status === "failed"
              ? { state: "failed", errorCode: "scratchpad_refresh_failed" }
              : undefined,
          );
        }
      }
    },
    onError: ({ context, error }) =>
      logProcedureExecutionError({
        store: options.store,
        logger: options.logger,
        workflowKind: "scratchpad_refresh",
        workflowRef,
        activityRef: context.activity_ref,
        error,
      }),
    execute: async (context) =>
      runControlPlaneScratchpadRefreshProcedure({
        logger: options.logger,
        runner: runnerResolution.runner,
        workflowRef,
        activityRef: context.activity_ref,
        store: options.store,
        events: options.events,
        sourceBatch,
        lane: options.lane ?? "foreground",
        ...(options.recordRecoveryIntent === undefined
          ? {}
          : { recordRecoveryIntent: options.recordRecoveryIntent }),
        ...(options.recoveryIntentId === undefined
          ? {}
          : { recoveryIntentId: options.recoveryIntentId }),
        now: options.now,
      }),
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
