import type {
  ActiveApprovalProjection,
  ExecutionActivitySummary,
  ExecutionStatusProjection,
} from "@tutti/shared/schemas/api";

import { readActiveClarificationProjection } from "../collaboration-state/index.js";
import type { ProcedureEngine } from "../procedure-engine/index.js";
import type { RunEngine } from "../run-engine/index.js";
import type { HostProjectStore } from "../store/index.js";

export function readControlPlaneExecutionStatus(options: {
  procedureEngine: ProcedureEngine;
  runEngine: RunEngine;
  store: HostProjectStore;
  lastRecoveryConclusion: NonNullable<ExecutionStatusProjection["last_conclusion"]> | null;
  readActiveApproval?: () => ActiveApprovalProjection;
  now: () => Date;
}): ExecutionStatusProjection {
  const activeStatus = options.procedureEngine.getExecutionStatus();
  const activeRunStatus = options.runEngine.getExecutionStatus();
  const activeActivities = collectActiveActivities(activeRunStatus, activeStatus);
  const activeRunActivity = activeRunStatus.active_activity;
  const activeForegroundProcedure = activeActivities.find((activity) => {
    return (
      activity.activity_kind === "procedure" && (activity.lane ?? "foreground") === "foreground"
    );
  });
  const activeBackgroundProcedure = activeActivities.find((activity) => {
    return (
      activity.activity_kind === "procedure" && (activity.lane ?? "foreground") !== "foreground"
    );
  });
  const activeProcedureActivity = activeForegroundProcedure ?? activeBackgroundProcedure;
  const activeApproval = options.readActiveApproval?.();
  if (activeApproval?.state === "pending") {
    const status: ExecutionStatusProjection = {
      status: "pending",
      summary: `Waiting for approval: ${activeApproval.request.summary}`,
      blocked_by: {
        kind: "approval",
        approval_id: activeApproval.request.approval_id,
      },
      updated_at: options.now().toISOString(),
    };
    if (activeRunStatus.active_task !== undefined) {
      status.active_task = activeRunStatus.active_task;
    }
    if (activeRunActivity !== undefined) {
      status.active_activity = activeRunActivity;
    } else if (activeProcedureActivity !== undefined) {
      status.active_activity = activeProcedureActivity;
    }
    const runtime = activeRunStatus.runtime ?? activeStatus.runtime;
    if (runtime !== undefined) {
      status.runtime = runtime;
    }
    appendActiveActivities(status, activeActivities);
    const lastConclusion = activeRunStatus.last_conclusion ?? activeStatus.last_conclusion;
    if (lastConclusion !== undefined) {
      status.last_conclusion = lastConclusion;
    }

    return status;
  }

  if (activeRunStatus.status !== "idle") {
    const status: ExecutionStatusProjection = {
      ...activeRunStatus,
    };
    appendActiveActivities(status, activeActivities);
    if (activeStatus.last_conclusion !== undefined && status.last_conclusion === undefined) {
      status.last_conclusion = activeStatus.last_conclusion;
    }

    return status;
  }

  if (activeForegroundProcedure !== undefined) {
    const status: ExecutionStatusProjection = {
      ...activeStatus,
      active_activity: activeForegroundProcedure,
    };
    appendActiveActivities(status, activeActivities);

    return status;
  }

  const activeClarification = readActiveClarificationProjection(options.store.db);
  if (activeClarification.state === "active") {
    const status: ExecutionStatusProjection = {
      status: "pending",
      summary: activeClarification.round.request_payload.summary,
      blocked_by: {
        kind: "clarification",
        thread_id: activeClarification.thread.id,
        round_id: activeClarification.round.id,
      },
      updated_at: options.now().toISOString(),
    };
    appendActiveActivities(status, activeActivities);
    const lastConclusion = activeRunStatus.last_conclusion ?? activeStatus.last_conclusion;
    if (lastConclusion !== undefined) {
      status.last_conclusion = lastConclusion;
    }

    return status;
  }

  if (activeBackgroundProcedure !== undefined) {
    const status: ExecutionStatusProjection = {
      ...activeStatus,
      active_activity: activeBackgroundProcedure,
    };
    appendActiveActivities(status, activeActivities);

    return status;
  }

  if (activeRunStatus.last_conclusion !== undefined) {
    return activeRunStatus;
  }

  if (activeStatus.last_conclusion !== undefined) {
    return activeStatus;
  }

  if (options.lastRecoveryConclusion !== null) {
    return {
      status: "idle",
      summary: "Idle",
      last_conclusion: options.lastRecoveryConclusion,
      updated_at: options.now().toISOString(),
    };
  }

  return activeStatus;
}

function collectActiveActivities(
  runStatus: ExecutionStatusProjection,
  procedureStatus: ExecutionStatusProjection,
): ExecutionActivitySummary[] {
  const activities: ExecutionActivitySummary[] = [];
  if (runStatus.active_activity !== undefined) {
    activities.push(runStatus.active_activity);
  }

  const procedureActivities =
    procedureStatus.active_activities ??
    (procedureStatus.active_activity === undefined ? [] : [procedureStatus.active_activity]);
  activities.push(...procedureActivities);

  return activities;
}

function appendActiveActivities(
  status: ExecutionStatusProjection,
  activities: ExecutionActivitySummary[],
): void {
  if (activities.length === 0) {
    return;
  }

  status.active_activities = activities;
}
