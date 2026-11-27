import type {
  ClarificationRoundRef,
  ClarificationThreadRef,
  MessageId,
  RecoverySummaryId,
} from "@tutti/shared/ids";

export type MessageRow = {
  id: MessageId;
  scope_kind: "main_chat" | "clarification_round";
  clarification_round_id: string | null;
  author_kind: "human" | "system" | "agent";
  author_ref: string | null;
  author_display_name: string | null;
  author_avatar_json: string | null;
  message_kind:
    | "user_text"
    | "agent_text"
    | "system_notice"
    | "clarification_request"
    | "clarification_card";
  body: string;
  refs_json: string | null;
  created_at: string;
};

export type ScratchpadRow = {
  state: "ready" | "submitted";
  topic: string;
  background_summary: string;
  current_consensus_json: string;
  open_questions_json: string;
  task_changes_json: string;
  updated_by_activity_ref: string | null;
  updated_at: string;
  submitted_by_activity_ref: string | null;
  submitted_by_workflow_ref: string | null;
  submitted_at: string | null;
};

export type ScratchpadReceiptRow = {
  workflow_ref: string;
  activity_ref: string;
  topic: string;
  background_summary: string;
  current_consensus_json: string;
  open_questions_json: string;
  task_changes_json: string;
  submitted_at: string;
};

export type ScratchpadSourceRefRow = {
  message_id: MessageId;
  source_scope: "main_chat";
  created_at: string;
};

export type ScratchpadSourceStateRow = {
  cycle_start_cursor_created_at: string | null;
  cycle_start_cursor_message_id: string | null;
  refreshed_through_cursor_created_at: string | null;
  refreshed_through_cursor_message_id: string | null;
  dirty_since: string | null;
  in_flight_activity_ref: string | null;
  in_flight_started_at: string | null;
  in_flight_intent_id: string | null;
  last_completed_at: string | null;
  last_failed_at: string | null;
  backoff_until: string | null;
  updated_at: string;
};

export type ActiveTaskCompileContextRow = {
  workflow_ref: string;
  captured_by_activity_ref: string;
  submitted_at: string;
  topic: string;
  background_summary: string;
  current_consensus_json: string;
  open_questions_json: string;
  task_changes_json: string;
  scratchpad_updated_at: string;
  source_window_after_created_at: string | null;
  source_window_after_message_id: string | null;
  source_window_through_created_at: string | null;
  source_window_through_message_id: string | null;
};

export type ActiveTaskCompileContextSourceRow = {
  workflow_ref: string;
  message_id: MessageId;
  created_at: string;
};

export type PendingTaskCompileSubmissionRow = {
  workflow_ref: string;
  accepted_activity_ref: string;
  requested_at: string;
  source_window_after_created_at: string | null;
  source_window_after_message_id: string | null;
  source_window_through_created_at: string | null;
  source_window_through_message_id: string | null;
};

export type TaskModuleRow = {
  id: string;
  name: string;
  summary: string | null;
  sort_order: number;
  archived: number;
  created_at: string;
  updated_at: string | null;
};

export type TaskRow = {
  id: string;
  module_id: string;
  title: string;
  summary: string;
  status: "todo" | "running" | "pending" | "done" | "failed";
  sort_order: number;
  current_activity_ref: string | null;
  active_clarification_thread_id: string | null;
  latest_run_result_id: string | null;
  created_from_workflow_ref: string;
  created_at: string;
  updated_at: string;
};

export type TaskDetailRow = {
  task_id: string;
  contract_json: string;
  result_json: string;
  frozen_contract_since_activity_ref: string | null;
  updated_at: string;
};

export type RunResultRow = {
  id: string;
  activity_ref: string;
  task_id: string;
  run_lineage_json: string;
  result_kind: "needs_human" | "finished" | "failed";
  result_json: string;
  created_at: string;
};

export type RecoverySummaryRow = {
  id: RecoverySummaryId;
  affected_activities_json: string;
  summary: string;
  created_at: string;
};

export type ClarificationThreadRow = {
  id: ClarificationThreadRef;
  owner_kind: "task_compile" | "task";
  owner_workflow_ref: string | null;
  owner_task_id: string | null;
  status: "active" | "closed";
  current_round_id: string | null;
  created_from_activity_ref: string | null;
  closed_reason: "resolved" | "contract_changed" | "cancelled" | null;
  created_at: string;
  updated_at: string;
};

export type ClarificationRoundRow = {
  id: ClarificationRoundRef;
  clarification_thread_id: ClarificationThreadRef;
  round_index: number;
  status: "writable" | "sealed";
  request_payload_json: string;
  card_message_id: MessageId;
  opening_message_id: MessageId;
  submitted_at: string | null;
  submitted_message_refs_json: string | null;
  submitted_interaction_response_id: string | null;
  successor_status: "not_materialized" | "materialized";
  successor_ref_json: string | null;
  created_at: string;
  updated_at: string;
};

export type TimelineCursor = {
  created_at: string;
  id: string;
};

export type PageCursor = {
  created_at: string;
  id: string;
};

export type ReadStateScopeRow = "chat" | "worklist" | "references" | "skills";

export type ReadNotificationEventRow = {
  event_cursor: number;
  scope: ReadStateScopeRow;
  source_kind: string;
  source_ref: string;
  actor_kind: "human" | "system" | "agent" | null;
  actor_ref: string | null;
  occurred_at: string;
  created_at: string;
};

export type ReadStateCursorRow = {
  account_ref: string;
  scope: ReadStateScopeRow;
  read_event_cursor: number;
  read_at: string;
  updated_at: string;
};
