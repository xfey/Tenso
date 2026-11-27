import type { ClarificationRoundRef, TaskId } from "@tutti/shared/ids";
import type { QueryInvalidationHint, TaskDetailResultProjection } from "@tutti/shared/schemas/api";

const REFERENCE_DIRECTORY_PATH = "docs/reference";

export const EXECUTION_STATUS_INVALIDATES: QueryInvalidationHint[] = [
  { kind: "execution_status" },
  { kind: "bootstrap" },
];

export const STARTUP_RECOVERY_INVALIDATES: QueryInvalidationHint[] = [
  { kind: "recovery_summaries" },
  { kind: "worklist" },
  { kind: "clarification" },
  { kind: "execution_status" },
  { kind: "bootstrap" },
];

export function mainChatInvalidates(): QueryInvalidationHint[] {
  return [{ kind: "messages", scope: "main_chat" }, { kind: "read_state" }, { kind: "bootstrap" }];
}

export function scratchpadRefreshInvalidates(): QueryInvalidationHint[] {
  return [{ kind: "scratchpad" }, { kind: "execution_status" }, { kind: "bootstrap" }];
}

export function taskCompileInvalidates(): QueryInvalidationHint[] {
  return [
    { kind: "worklist" },
    { kind: "scratchpad" },
    { kind: "execution_status" },
    { kind: "bootstrap" },
  ];
}

export function projectContextBootstrapInvalidates(): QueryInvalidationHint[] {
  return [
    { kind: "execution_status" },
    { kind: "viewer" },
    { kind: "workspace" },
    { kind: "bootstrap" },
  ];
}

export function clarificationInvalidates(
  roundId: ClarificationRoundRef,
  threadId?: string,
): QueryInvalidationHint[] {
  return [
    {
      kind: "clarification",
      ...(threadId === undefined ? {} : { thread_id: threadId }),
      round_id: roundId,
    },
    { kind: "messages", scope: "clarification_round", round_id: roundId },
    { kind: "messages", scope: "main_chat" },
    { kind: "execution_status" },
    { kind: "read_state" },
    { kind: "bootstrap" },
  ];
}

export function taskRunInvalidates(taskId: TaskId): QueryInvalidationHint[] {
  return [
    { kind: "worklist" },
    { kind: "task", task_id: taskId },
    { kind: "task_detail", task_id: taskId },
    { kind: "task_run_results", task_id: taskId },
    { kind: "project_timeline" },
    { kind: "execution_status" },
    { kind: "read_state" },
    { kind: "bootstrap" },
  ];
}

function pathTouchesReferenceFiles(path: string): boolean {
  return path === REFERENCE_DIRECTORY_PATH || path.startsWith(`${REFERENCE_DIRECTORY_PATH}/`);
}

function hasArtifactRelevantPromotedChange(paths: readonly string[]): boolean {
  // The active artifact root can only be resolved from committed repo state.
  // At this event-publishing layer, conservatively refresh Artifacts for any
  // promoted repo change.
  return paths.length > 0;
}

export function taskRunResultInvalidates(
  taskId: TaskId,
  result: TaskDetailResultProjection | undefined,
): QueryInvalidationHint[] {
  const invalidates = taskRunInvalidates(taskId);
  if (
    result?.promotion?.status !== "promoted" ||
    result.changed_paths === undefined ||
    result.changed_paths.length === 0
  ) {
    return invalidates;
  }

  if (result.changed_paths.some(pathTouchesReferenceFiles)) {
    invalidates.push({ kind: "viewer", path: REFERENCE_DIRECTORY_PATH });
  }
  if (hasArtifactRelevantPromotedChange(result.changed_paths)) {
    invalidates.push({ kind: "artifacts" });
  }

  return invalidates;
}

export function procedureFailureInvalidates(): QueryInvalidationHint[] {
  return [
    { kind: "messages", scope: "main_chat" },
    { kind: "read_state" },
    ...EXECUTION_STATUS_INVALIDATES,
  ];
}
