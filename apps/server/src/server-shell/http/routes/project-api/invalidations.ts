import type { ClarificationRoundRef, TaskId } from "@tutti/shared/ids";
import type { QueryInvalidationHint, RunSchedulerNowDisposition } from "@tutti/shared/schemas/api";

export function worklistSubmitInvalidates(): QueryInvalidationHint[] {
  return [
    { kind: "worklist" },
    { kind: "scratchpad" },
    { kind: "execution_status" },
    { kind: "messages", scope: "main_chat" },
    { kind: "clarification" },
    { kind: "viewer" },
    { kind: "workspace" },
    { kind: "read_state" },
    { kind: "bootstrap" },
  ];
}

export function schedulerRunNowInvalidates(
  disposition: RunSchedulerNowDisposition,
): QueryInvalidationHint[] {
  const base: QueryInvalidationHint[] = [
    { kind: "worklist" },
    { kind: "execution_status" },
    { kind: "read_state" },
    { kind: "bootstrap" },
  ];
  if (disposition.kind !== "scheduled") {
    return base;
  }

  return [
    ...base,
    { kind: "task", task_id: disposition.task_id },
    { kind: "task_detail", task_id: disposition.task_id },
    { kind: "task_run_results", task_id: disposition.task_id },
  ];
}

export function taskRetryInvalidates(taskId: TaskId): QueryInvalidationHint[] {
  return [
    { kind: "worklist" },
    { kind: "task", task_id: taskId },
    { kind: "task_detail", task_id: taskId },
    { kind: "task_run_results", task_id: taskId },
    { kind: "execution_status" },
    { kind: "messages", scope: "main_chat" },
    { kind: "project_timeline" },
    { kind: "read_state" },
    { kind: "bootstrap" },
  ];
}

export function clarificationRoundInvalidates(
  roundId: ClarificationRoundRef,
): QueryInvalidationHint[] {
  return [
    { kind: "clarification", round_id: roundId },
    { kind: "messages", scope: "clarification_round", round_id: roundId },
    { kind: "messages", scope: "main_chat" },
    { kind: "execution_status" },
    { kind: "read_state" },
    { kind: "bootstrap" },
  ];
}

export function approvalInvalidates(): QueryInvalidationHint[] {
  return [{ kind: "approval" }, { kind: "execution_status" }, { kind: "bootstrap" }];
}

export function readStateInvalidates(): QueryInvalidationHint[] {
  return [{ kind: "read_state" }, { kind: "bootstrap" }];
}

export function projectMetadataInvalidates(): QueryInvalidationHint[] {
  return [{ kind: "workspace" }, { kind: "bootstrap" }];
}

export function providerConfigInvalidates(): QueryInvalidationHint[] {
  return [{ kind: "provider_config" }, { kind: "workspace" }, { kind: "bootstrap" }];
}

export function projectDisplayNameInvalidates(): QueryInvalidationHint[] {
  return projectMetadataInvalidates();
}
