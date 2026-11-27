import type { ActivityRef, ClarificationRoundRef, RunResultId } from "@tutti/shared/ids";
import type { CommandRecoveryResolver, CommandRecoveryResolution } from "../store/index.js";
import {
  readClarificationRoundProjection,
  readRecoverableScheduledRun,
  readRunResultProjectionByActivityRef,
  readMaterializedTaskRetry,
} from "../collaboration-state/index.js";

const SUBMIT_CLARIFICATION_ROUND_COMMANDS = new Set([
  "clarification.round.submit",
  "submit_clarification_round",
]);

const MATERIALIZE_CLARIFICATION_SUCCESSOR_COMMANDS = new Set([
  "clarification.successor.materialize",
  "materialize_clarification_successor",
  "recovery_replay_clarification_successor",
]);

const RECORD_RUN_RESULT_COMMANDS = new Set(["run.result.record", "record_run_result"]);

const RUN_SCHEDULER_NOW_COMMANDS = new Set(["scheduler.run_now", "runSchedulerNow"]);
const RETRY_TASK_COMMANDS = new Set(["task.retry"]);

function completed(disposition: unknown): CommandRecoveryResolution {
  return {
    status: "completed",
    disposition,
  };
}

export const resolveControlPlaneCommandRecovery: CommandRecoveryResolver = (db, record) => {
  if (SUBMIT_CLARIFICATION_ROUND_COMMANDS.has(record.command_name)) {
    if (record.target_ref === null) {
      return null;
    }

    const round = readClarificationRoundProjection(db, record.target_ref as ClarificationRoundRef);
    if (round === null || round.status !== "sealed") {
      return null;
    }

    return completed({
      kind: "already_submitted",
      successor_status: round.successor_status,
      ...(round.successor_ref === undefined ? {} : { successor_ref: round.successor_ref }),
    });
  }

  if (MATERIALIZE_CLARIFICATION_SUCCESSOR_COMMANDS.has(record.command_name)) {
    if (record.target_ref === null) {
      return null;
    }

    const round = readClarificationRoundProjection(db, record.target_ref as ClarificationRoundRef);
    if (round === null || round.successor_status !== "materialized") {
      return null;
    }

    return completed({
      kind: "already_materialized",
      ...(round.successor_ref === undefined ? {} : { successor_ref: round.successor_ref }),
    });
  }

  if (RECORD_RUN_RESULT_COMMANDS.has(record.command_name)) {
    if (record.target_ref === null) {
      return null;
    }

    const runResult = readRunResultProjectionByActivityRef(db, record.target_ref as ActivityRef);
    if (runResult === null) {
      return null;
    }

    return completed({
      kind: "recorded",
      run_result_id: runResult.id,
      task_id: runResult.task_id,
      result_kind: runResult.result_kind,
    });
  }

  if (RUN_SCHEDULER_NOW_COMMANDS.has(record.command_name)) {
    if (record.target_ref !== null && record.target_ref !== "worklist") {
      return null;
    }

    const scheduled = readRecoverableScheduledRun(db);
    if (scheduled === null) {
      return null;
    }

    return completed({
      kind: "scheduled",
      task_id: scheduled.task.id,
      activity_ref: scheduled.activity_ref,
      queued_task_ids: scheduled.queued_task_ids,
    });
  }

  if (RETRY_TASK_COMMANDS.has(record.command_name)) {
    if (record.target_ref === null) {
      return null;
    }
    const retry = readMaterializedTaskRetry(db, record.target_ref as RunResultId);
    return retry === null ? null : completed(retry);
  }

  return null;
};
