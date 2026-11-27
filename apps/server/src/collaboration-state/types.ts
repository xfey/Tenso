import type { ProviderFailureCode } from "../providers/failure-classification.js";
import type { RunLineage } from "@tutti/shared/domain";
import type { AccountAvatarProjection } from "@tutti/shared/domain";
import type {
  ActivityRef,
  ClarificationRoundRef,
  MessageId,
  TaskId,
  TaskModuleId,
  WorkflowInvocationRef,
} from "@tutti/shared/ids";
import type {
  ClarificationRequestPayload,
  ClarificationRoundProjection,
  ClarificationSuccessorRef,
  ClarificationThreadProjection,
  MessageProjection,
  ReadStateScope,
  ReadStateSummaryProjection,
  RecoverySummaryProjection,
  RunResultProjection,
  TaskContractProjection,
  TaskDetailProjection,
  TaskDetailResultProjection,
  TaskProjection,
  WorklistProjection,
} from "@tutti/shared/schemas/api";

export type MessageAuthorInput = {
  kind: "human" | "system" | "agent";
  ref?: string;
  display_name?: string;
  avatar?: AccountAvatarProjection;
};

export type RecordReadNotificationEventInput = {
  scope: ReadStateScope;
  source_kind: string;
  source_ref: string;
  actor?: {
    kind: MessageAuthorInput["kind"];
    ref?: string;
  };
  occurred_at: string;
  created_at?: string;
};

export type ReadReadStateSummaryInput = {
  account_ref: string;
  session_created_at: string;
  now?: () => Date;
};

export type MarkReadStateScopeInput = ReadReadStateSummaryInput & {
  scope: ReadStateScope;
  up_to_event_cursor?: number;
};

export type MarkReadStateScopeResult = {
  read_state: ReadStateSummaryProjection;
};

export type CreateMainChatMessageInput = {
  body: string;
  author: MessageAuthorInput;
  refs?: MessageProjection["refs"];
  now?: () => Date;
};

export type CreateMainChatSystemMessageInput = {
  body: string;
  refs?: MessageProjection["refs"];
  now?: () => Date;
};

export type CreateMainChatAgentMessageInput = {
  body: string;
  refs?: MessageProjection["refs"];
  now?: () => Date;
};

export type ScratchpadSnapshotInput = {
  topic: string;
  background_summary: string;
  current_consensus: string[];
  open_questions: string[];
  task_changes: string[];
  source_refs?: ScratchpadSourceRefInput[];
  updated_by_activity_ref?: ActivityRef;
  now?: () => Date;
};

export type ScratchpadContentSnapshot = {
  topic: string;
  background_summary: string;
  current_consensus: string[];
  open_questions: string[];
  task_changes: string[];
};

export type ScratchpadSourceRefInput = {
  message_id: MessageId;
  source_scope: "main_chat";
  created_at: string;
};

export type TaskCompileContextRecord = {
  workflow_ref: WorkflowInvocationRef;
  captured_by_activity_ref: ActivityRef;
  submitted_at: string;
  scratchpad_snapshot: ScratchpadContentSnapshot;
  scratchpad_updated_at: string;
  source_window: {
    after?: {
      created_at: string;
      message_id: MessageId;
    };
    through?: {
      created_at: string;
      message_id: MessageId;
    };
  };
  sources: Array<{
    message_id: MessageId;
    created_at: string;
  }>;
};

export type TaskCompileSubmissionRecord = {
  workflow_ref: WorkflowInvocationRef;
  accepted_activity_ref: ActivityRef;
  requested_at: string;
  source_window: TaskCompileContextRecord["source_window"];
};

export type RecordTaskCompileSubmissionInput = {
  workflow_ref: WorkflowInvocationRef;
  accepted_activity_ref: ActivityRef;
  source_window: TaskCompileSubmissionRecord["source_window"];
  now?: () => Date;
};

export type CaptureTaskCompileContextInput = {
  workflow_ref: WorkflowInvocationRef;
  captured_by_activity_ref: ActivityRef;
  now?: () => Date;
};

export type CompleteTaskCompileContextInput = {
  workflow_ref: WorkflowInvocationRef;
  activity_ref: ActivityRef;
  now?: () => Date;
};

export type RollbackTaskCompileContextInput = {
  failure_code?: ProviderFailureCode | undefined;
  workflow_ref: WorkflowInvocationRef;
  now?: () => Date;
};

export type TaskCompileProposalInput = {
  workflow_ref: WorkflowInvocationRef;
  proposal: {
    modules: TaskCompileProposalModuleInput[];
    tasks: TaskCompileProposalTaskInput[];
  };
  now?: () => Date;
};

export type TaskCompileProposalModuleInput = {
  temp_key: string;
  name: string;
};

export type TaskCompileProposalTaskInput = {
  module_temp_key?: string;
  existing_module_key?: TaskModuleId;
  title: string;
  summary: string;
  contract: TaskContractProjection;
};

export type ApplyTaskCompileProposalResult = {
  worklist: WorklistProjection;
  changed_module_ids: TaskModuleId[];
  changed_task_ids: TaskId[];
};

export type NextRunnableTaskResult =
  | {
      kind: "found";
      task: TaskProjection;
      queued_task_ids: TaskId[];
    }
  | {
      kind: "none";
    };

export type MarkTaskRunStartedInput = {
  task_id: TaskId;
  activity_ref: ActivityRef;
  now?: () => Date;
};

export type MarkTaskRunStartedResult =
  | {
      kind: "started";
      task: TaskProjection;
    }
  | {
      kind: "not_found";
    }
  | {
      kind: "not_runnable";
      task: TaskProjection;
    };

export type RunResultPromotionProjection = NonNullable<TaskDetailResultProjection["promotion"]>;

export type RecordRunResultInput = {
  activity_ref: ActivityRef;
  task_id: TaskId;
  run_lineage: RunLineage;
  result:
    | {
        failure?: TaskDetailResultProjection["failure"];
        result_kind: "finished";
        outcome: "completed" | "failed";
        summary: string;
        checks: "passed" | "failed" | "skipped";
        docs: "updated" | "checked_no_change" | "not_checked" | "sync_deferred";
        user_note_candidate?: string;
        skip_reason_code?: TaskDetailResultProjection["skip_reason_code"];
        skip_reason_summary?: string;
        external_side_effects?: TaskDetailResultProjection["external_side_effects"];
        changed_paths?: string[];
        promotion?: RunResultPromotionProjection;
      }
    | {
        failure?: TaskDetailResultProjection["failure"];
        result_kind: "failed";
        summary: string;
        error_code: string;
        retryable: boolean;
        changed_paths?: string[];
        promotion?: RunResultPromotionProjection;
      };
  now?: () => Date;
};

export type RecordRunResultResult = {
  run_result: RunResultProjection;
  task: TaskProjection;
  task_detail: TaskDetailProjection;
};

export type RecordRunNeedsHumanResultInput = {
  activity_ref: ActivityRef;
  task_id: TaskId;
  run_lineage: RunLineage;
  result: {
    result_kind: "needs_human";
    summary: string;
    clarification_request_payload: ClarificationRequestPayload;
    changed_paths?: string[];
  };
  now?: () => Date;
};

export type RecordRunNeedsHumanResultResult = {
  run_result: RunResultProjection;
  task: TaskProjection;
  task_detail: TaskDetailProjection;
  thread: ClarificationThreadProjection;
  round: ClarificationRoundProjection;
  card_message: MessageProjection;
  opening_message: MessageProjection;
};

export type RecoverStaleRunningTasksResult = {
  recovered_runs: Array<{
    activity_ref: ActivityRef;
    run_result: RunResultProjection;
    task: TaskProjection;
    task_detail: TaskDetailProjection;
  }>;
};

export type StaleRunningTaskIdentity = {
  task_id: TaskId;
  activity_ref: ActivityRef;
  run_lineage: RunLineage;
};

export type RecordRecoverySummaryInput = {
  summary: string;
  affected_activities: ActivityRef[];
  now?: () => Date;
};

export type RecordRecoverySummaryResult = {
  recovery_summary: RecoverySummaryProjection;
};

export type RecoverableScheduledRun = {
  task: TaskProjection;
  activity_ref: ActivityRef;
  queued_task_ids: TaskId[];
};

export type OpenTaskCompileClarificationRoundInput = {
  workflow_ref: WorkflowInvocationRef;
  activity_ref?: ActivityRef;
  request_payload: ClarificationRequestPayload;
  now?: () => Date;
};

export type OpenTaskCompileClarificationRoundResult = {
  thread: ClarificationThreadProjection;
  round: ClarificationRoundProjection;
  card_message: MessageProjection;
  opening_message: MessageProjection;
};

export type OpenNextTaskCompileClarificationRoundInput = {
  continue_from_round_id: ClarificationRoundRef;
  workflow_ref: WorkflowInvocationRef;
  activity_ref?: ActivityRef;
  request_payload: ClarificationRequestPayload;
  now?: () => Date;
};

export type OpenNextTaskCompileClarificationRoundResult =
  OpenTaskCompileClarificationRoundResult & {
    previous_round: ClarificationRoundProjection;
  };

export type OpenNextTaskBoundClarificationRoundInput = {
  continue_from_round_id: ClarificationRoundRef;
  request_payload: ClarificationRequestPayload;
  now?: () => Date;
};

export type OpenNextTaskBoundClarificationRoundResult = {
  thread: ClarificationThreadProjection;
  previous_round: ClarificationRoundProjection;
  round: ClarificationRoundProjection;
  task: TaskProjection;
  card_message: MessageProjection;
  opening_message: MessageProjection;
};

export type CreateClarificationRoundMessageInput = {
  round_id: ClarificationRoundRef;
  body: string;
  author: MessageAuthorInput;
  refs?: MessageProjection["refs"];
  now?: () => Date;
};

export type CreateClarificationRoundAgentMessageInput = {
  round_id: ClarificationRoundRef;
  body: string;
  refs?: MessageProjection["refs"];
  now?: () => Date;
};

export type SubmitClarificationRoundInput = {
  round_id: ClarificationRoundRef;
  accepted_command_id?: string;
  now?: () => Date;
};

export type MaterializeClarificationSuccessorInput = {
  round_id: ClarificationRoundRef;
  successor_ref: ClarificationSuccessorRef;
  close_thread?: boolean;
  closed_reason?: "resolved" | "contract_changed" | "cancelled";
  now?: () => Date;
};

export type MaterializeTaskBoundRunSuccessorInput = {
  round_id: ClarificationRoundRef;
  activity_ref: ActivityRef;
  now?: () => Date;
};

export type MaterializeTaskBoundRunSuccessorResult =
  | {
      kind: "materialized";
      thread: ClarificationThreadProjection;
      round: ClarificationRoundProjection;
      task: TaskProjection;
    }
  | {
      kind: "already_materialized";
      thread: ClarificationThreadProjection;
      round: ClarificationRoundProjection;
      task: TaskProjection | null;
    };

export type CloseTaskBoundClarificationRetaskingRequiredInput = {
  round_id: ClarificationRoundRef;
  summary: string;
  now?: () => Date;
};

export type CloseTaskBoundClarificationRetaskingRequiredResult =
  | {
      kind: "closed";
      thread: ClarificationThreadProjection;
      round: ClarificationRoundProjection;
      task: TaskProjection;
      task_detail: TaskDetailProjection;
      message: MessageProjection;
    }
  | {
      kind: "already_materialized";
      thread: ClarificationThreadProjection;
      round: ClarificationRoundProjection;
      task: TaskProjection | null;
      task_detail: TaskDetailProjection | null;
    };

export type SealedClarificationRoundWithoutSuccessor = {
  thread: ClarificationThreadProjection;
  round: ClarificationRoundProjection;
};

export type ReadMessageWindowOptions = {
  limit?: number;
  anchor?: "latest" | "start";
  before?: string;
  after?: string;
  around?: string;
};

export type CursorPageOptions = {
  cursor?: string;
  limit?: number;
};
