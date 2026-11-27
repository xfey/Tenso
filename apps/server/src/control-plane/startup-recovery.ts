import type { ActivityRef, ClarificationRoundRef, TaskId } from "@tutti/shared/ids";
import type {
  ExecutionStatusChangedEventPayload,
  ExecutionStatusProjection,
  TaskDetailUpdatedEventPayload,
  TaskUpdatedEventPayload,
  WorklistChangedEventPayload,
  WorkspaceRecoveredEventPayload,
} from "@tutti/shared/schemas/api";

import {
  deleteStaleClarificationSubmitReplayHints,
  readActiveClarificationProjection,
  readActiveTaskCompileContext,
  readPendingTaskCompileSubmission,
  readStaleRunningTaskIdentities,
  readSealedClarificationRoundsWithoutSuccessor,
  readRunResultProjectionByActivityRef,
  recoverStaleRunningTasksAsFailed,
  recordRunResult,
  recordRecoverySummary,
  recoverStaleScratchpadRefresh,
  type RecoverStaleRunningTasksResult,
  type SealedClarificationRoundWithoutSuccessor,
} from "../collaboration-state/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import { docsStatusForChangedPaths } from "../run-pipeline/result-projections.js";
import {
  recoverInProgressCommandIdempotencyRecords,
  type HostProjectStore,
} from "../store/index.js";
import { recoverAcceptedCheckpoint } from "../workspace-ops/index.js";

import { resolveControlPlaneCommandRecovery } from "./command-recovery.js";
import { recoverFailedTaskCompileAdmissions } from "./task-compile-recovery.js";
import { recoverFailedFollowUps } from "./follow-up-recovery.js";
import { formatStartupRecoverySummary } from "./formatters.js";
import {
  enqueueControlPlaneIntent,
  listActiveControlPlaneIntentClaims,
  listNonTerminalControlPlaneIntentsByKind,
  requeueOrphanedControlPlaneIntentClaim,
} from "./dispatch-intents.js";
import { settleRunDispatchIntentAfterRecovery } from "./run-dispatch-intents.js";
import {
  EXECUTION_STATUS_INVALIDATES,
  STARTUP_RECOVERY_INVALIDATES,
  taskRunResultInvalidates,
} from "./invalidations.js";
import type { StartupRecoveryOptions, StartupRecoveryResult } from "./types.js";

type LastRecoveryConclusion = NonNullable<ExecutionStatusProjection["last_conclusion"]>;

export type StartupRecoveryEnqueueSealedRound = (
  sealed: SealedClarificationRoundWithoutSuccessor,
  roundId: ClarificationRoundRef,
) => boolean;

export function runControlPlaneStartupRecovery(input: {
  store: HostProjectStore;
  events: WorkspaceEventBus;
  options?: StartupRecoveryOptions;
  now: () => Date;
  getExecutionStatus: () => ExecutionStatusProjection;
  setLastRecoveryConclusion: (conclusion: LastRecoveryConclusion) => void;
  enqueueSealedRound: StartupRecoveryEnqueueSealedRound;
}): StartupRecoveryResult {
  const options = input.options ?? {};
  for (const intent of listActiveControlPlaneIntentClaims(input.store.db)) {
    if (intent.kind === "run_dispatch" || intent.claim_token === undefined) {
      continue;
    }
    requeueOrphanedControlPlaneIntentClaim(input.store.db, {
      intentId: intent.intent_id,
      expectedClaimToken: intent.claim_token,
      errorCode: "host_restarted",
      now: input.now,
    });
  }
  const staleReplayHintCount = deleteStaleClarificationSubmitReplayHints(input.store.db);
  const recoveredScratchpadRefreshCount = recoverStaleScratchpadRefresh(input.store.db, {
    now: input.now,
  })
    ? 1
    : 0;
  const checkpointRecoveredRuns: RecoverStaleRunningTasksResult["recovered_runs"] = [];
  const checkpointConflictRuns: RecoverStaleRunningTasksResult["recovered_runs"] = [];
  if (options.workspaceRoot !== undefined) {
    for (const staleRun of readStaleRunningTaskIdentities(input.store.db)) {
      let checkpoint: ReturnType<typeof recoverAcceptedCheckpoint>;
      try {
        checkpoint = recoverAcceptedCheckpoint({
          workspaceRoot: options.workspaceRoot,
          taskId: staleRun.task_id,
          activityRef: staleRun.activity_ref,
        });
      } catch {
        const recorded = recordRunResult(input.store.db, {
          activity_ref: staleRun.activity_ref,
          task_id: staleRun.task_id,
          run_lineage: staleRun.run_lineage,
          result: {
            result_kind: "failed",
            summary: "Run checkpoint evidence conflicted with Git truth during startup recovery.",
            error_code: "accepted_checkpoint_recovery_conflict",
            retryable: false,
            promotion: {
              status: "not_promoted",
              reason_code: "accepted_checkpoint_recovery_conflict",
              summary: "Accepted checkpoint could not be proven without moving Git truth.",
            },
          },
          now: input.now,
        });
        checkpointConflictRuns.push({
          activity_ref: staleRun.activity_ref,
          ...recorded,
        });
        continue;
      }
      if (checkpoint.kind === "not_found") {
        continue;
      }

      const recorded = recordRunResult(input.store.db, {
        activity_ref: staleRun.activity_ref,
        task_id: staleRun.task_id,
        run_lineage: staleRun.run_lineage,
        result: {
          result_kind: "finished",
          outcome: "completed",
          summary: "Run accepted checkpoint was restored after host restart.",
          checks: "passed",
          docs: docsStatusForChangedPaths(checkpoint.changed_paths),
          changed_paths: checkpoint.changed_paths,
          promotion: {
            status: "promoted",
            commit_oid: checkpoint.commit_oid,
            summary: "Accepted checkpoint recovered from durable Git evidence.",
          },
        },
        now: input.now,
      });
      checkpointRecoveredRuns.push({
        activity_ref: staleRun.activity_ref,
        ...recorded,
      });
    }
  }
  const interrupted = recoverStaleRunningTasksAsFailed(input.store.db, { now: input.now });
  const recoveredRuns = [
    ...checkpointRecoveredRuns,
    ...checkpointConflictRuns,
    ...interrupted.recovered_runs,
  ];
  for (const intent of listNonTerminalControlPlaneIntentsByKind(input.store.db, "run_dispatch")) {
    const activityRef = intent.owner_ref as ActivityRef;
    if (readRunResultProjectionByActivityRef(input.store.db, activityRef) !== null) {
      settleRunDispatchIntentAfterRecovery(input.store.db, {
        activityRef,
        errorCode: "run_startup_reconciled",
        now: input.now,
      });
    }
  }
  const commandRecovery = options.recoverInProgressCommands
    ? recoverInProgressCommandIdempotencyRecords(input.store.db, {
        resolve: resolveControlPlaneCommandRecovery,
        now: input.now,
      })
    : null;
  const recoveredFollowUpCount = recoverFailedFollowUps(input);
  const sealedRounds = readSealedClarificationRoundsWithoutSuccessor(input.store.db);
  const replayedRoundIds: ClarificationRoundRef[] = [];

  for (const sealed of sealedRounds) {
    if (sealed.thread.status !== "active") {
      continue;
    }

    const roundId = sealed.round.id as ClarificationRoundRef;
    if (input.enqueueSealedRound(sealed, roundId)) {
      replayedRoundIds.push(roundId);
    }
  }

  recoverFailedTaskCompileAdmissions(input.store.db, input.now);
  const activeTaskCompileContext = readActiveTaskCompileContext(input.store.db);
  const activeClarification = readActiveClarificationProjection(input.store.db);
  const taskCompileWaitingForHuman =
    activeTaskCompileContext !== null &&
    activeClarification.state === "active" &&
    activeClarification.thread.owner.kind === "task_compile" &&
    activeClarification.thread.owner.workflow_ref === activeTaskCompileContext.workflow_ref;
  let recoveredTaskCompileCount = 0;
  const pendingTaskCompileSubmission = readPendingTaskCompileSubmission(input.store.db);
  if (activeTaskCompileContext === null && pendingTaskCompileSubmission !== null) {
    const ensured = enqueueControlPlaneIntent(input.store.db, {
      kind: "task_compile_start",
      ownerKind: "task_compile",
      ownerRef: pendingTaskCompileSubmission.workflow_ref,
      dedupeKey: `task_compile_start:${pendingTaskCompileSubmission.workflow_ref}`,
      lane: "foreground",
      priority: 30,
      now: input.now,
    }).intent;
    if (ensured.state === "pending" || ensured.state === "claimed" || ensured.state === "running") {
      recoveredTaskCompileCount = 1;
    }
  }
  if (activeTaskCompileContext !== null && !taskCompileWaitingForHuman) {
    const ensured = enqueueControlPlaneIntent(input.store.db, {
      kind: "task_compile_start",
      ownerKind: "task_compile",
      ownerRef: activeTaskCompileContext.workflow_ref,
      dedupeKey: `task_compile_start:${activeTaskCompileContext.workflow_ref}`,
      lane: "foreground",
      priority: 30,
      now: input.now,
    }).intent;
    if (ensured.state === "pending" || ensured.state === "claimed" || ensured.state === "running") {
      recoveredTaskCompileCount = 1;
    }
  }

  const interruptedCommandCount =
    (options.interruptedCommandCount ?? 0) + (commandRecovery?.interrupted_count ?? 0);
  const affectedActivities = recoveredRuns.map((recoveredRun) => recoveredRun.activity_ref);
  const shouldRecord =
    affectedActivities.length > 0 ||
    replayedRoundIds.length > 0 ||
    interruptedCommandCount > 0 ||
    staleReplayHintCount > 0 ||
    recoveredTaskCompileCount > 0 ||
    recoveredScratchpadRefreshCount > 0 ||
    recoveredFollowUpCount > 0;
  if (!shouldRecord) {
    return { kind: "noop" };
  }

  const summary = formatStartupRecoverySummary({
    interruptedRunCount: checkpointConflictRuns.length + interrupted.recovered_runs.length,
    acceptedCheckpointRunCount: checkpointRecoveredRuns.length,
    replayedRoundCount: replayedRoundIds.length,
    interruptedCommandCount,
    staleReplayHintCount,
    recoveredTaskCompileCount,
    recoveredScratchpadRefreshCount,
  });
  const recorded = recordRecoverySummary(input.store.db, {
    summary,
    affected_activities: affectedActivities,
    now: input.now,
  });
  input.setLastRecoveryConclusion({
    kind: "recovered",
    summary,
    ...(affectedActivities[0] === undefined ? {} : { activity_ref: affectedActivities[0] }),
    occurred_at: recorded.recovery_summary.created_at,
  });

  for (const recoveredRun of recoveredRuns) {
    const taskId = recoveredRun.task.id as TaskId;
    const invalidates = taskRunResultInvalidates(taskId, recoveredRun.task_detail.detail.result);
    input.events.publish<WorklistChangedEventPayload>({
      event_type: "worklist.changed",
      payload: {
        reason: "task_result_recorded",
        activity_ref: recoveredRun.activity_ref,
        changed_task_ids: [taskId],
      },
      invalidates,
    });
    input.events.publish<TaskUpdatedEventPayload>({
      event_type: "task.updated",
      payload: { task: recoveredRun.task },
      invalidates,
    });
    input.events.publish<TaskDetailUpdatedEventPayload>({
      event_type: "task_detail.updated",
      payload: {
        task_id: taskId,
        task: recoveredRun.task,
        detail: recoveredRun.task_detail,
        latest_run_result_id: recoveredRun.run_result.id,
      },
      invalidates,
    });
  }

  input.events.publish<WorkspaceRecoveredEventPayload>({
    event_type: "workspace.recovered",
    payload: {
      recovery_summary_id: recorded.recovery_summary.recovery_summary_id,
      summary: recorded.recovery_summary.summary,
      affected_activities: recorded.recovery_summary.affected_activities,
      ...(replayedRoundIds.length === 0 ? {} : { replayed_round_ids: replayedRoundIds }),
    },
    invalidates: STARTUP_RECOVERY_INVALIDATES,
  });
  input.events.publish<ExecutionStatusChangedEventPayload>({
    event_type: "execution_status.changed",
    payload: {
      execution_status: input.getExecutionStatus(),
    },
    invalidates: EXECUTION_STATUS_INVALIDATES,
  });

  return {
    kind: "recovered",
    recovery_summary: recorded.recovery_summary,
    recovered_run_count: recoveredRuns.length,
    accepted_checkpoint_run_count: checkpointRecoveredRuns.length,
    replayed_round_ids: replayedRoundIds,
    interrupted_command_count: interruptedCommandCount,
    stale_replay_hint_count: staleReplayHintCount,
    recovered_task_compile_count: recoveredTaskCompileCount,
    recovered_scratchpad_refresh_count: recoveredScratchpadRefreshCount,
  };
}
