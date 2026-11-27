import type { AccountAvatarProjection, RunLineage } from "@tutti/shared/domain";
import type { RuntimeLogger } from "@tutti/shared/utils";
import type { ActivityRef, ClarificationRoundRef, TaskId, TaskModuleId } from "@tutti/shared/ids";
import type {
  ActiveApprovalProjection,
  ClarificationRequestPayload,
  ExecutionRuntimeSnapshot,
  MessageProjection,
  RecoverySummaryProjection,
  TaskDetailProjection,
  TaskProjection,
} from "@tutti/shared/schemas/api";

import type { HostProjectStore } from "../store/index.js";
import type { CommunicationLanguageContext } from "../communication-language/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import type { RecentReferenceContext } from "./reference-context-types.js";
import type {
  PromptSourceMessage,
  TaskCompileClarificationContext,
} from "./task-source-context-types.js";
import type { ProcedureWorkflowRunnerResolver } from "./workflows/index.js";

export type Phase5ControlPlaneOptions = {
  projectSurface?: "standalone" | "feishu";
  store: HostProjectStore;
  events: WorkspaceEventBus;
  resolveWorkflowRunner: ProcedureWorkflowRunnerResolver;
  resolveRunPipeline?: RunPipelineResolver;
  readMainlineStatus?: () => { mainline_clean: boolean };
  readActiveApproval?: () => ActiveApprovalProjection;
  logger?: ControlPlaneLogger;
  projectContext?: {
    workspaceRoot: string;
    projectName: string;
  };
  runLifecycle?: {
    started: () => void;
    settled: () => void;
  };
  now?: () => Date;
};

export type ControlPlaneLogger = Pick<RuntimeLogger, "info">;

export type TrustedHumanAuthor = {
  account_ref: string;
  display_name: string;
  avatar?: AccountAvatarProjection;
};

export type ControlPlaneCommandResult<TDisposition, TResult> = {
  disposition: TDisposition;
  result?: TResult;
};

export type StartupRecoveryOptions = {
  workspaceRoot?: string;
  recoverInProgressCommands?: boolean;
  interruptedCommandCount?: number;
};

export type StartupRecoveryResult =
  | {
      kind: "noop";
    }
  | {
      kind: "recovered";
      recovery_summary: RecoverySummaryProjection;
      recovered_run_count: number;
      accepted_checkpoint_run_count: number;
      replayed_round_ids: ClarificationRoundRef[];
      interrupted_command_count: number;
      stale_replay_hint_count: number;
      recovered_task_compile_count: number;
      recovered_scratchpad_refresh_count: number;
    };

export type RunDispatchTrigger =
  | "auto_idle"
  | "task_arrival"
  | "manual_run_now"
  | "continuation"
  | "recovery";

export type RunDispatchContext = {
  trigger: RunDispatchTrigger;
  queue_scope: { kind: "worklist" };
  current_task_id: TaskId;
  ordered_task_refs: TaskId[];
  current_module_id?: TaskModuleId;
};

export type RunContinuationContext = {
  previous_run: {
    summary: string;
    clarification_request_payload: ClarificationRequestPayload;
  };
  clarification: {
    resolved_rounds: Array<{
      request_payload: ClarificationRequestPayload;
      answer_messages: Array<{
        author: MessageProjection["author"];
        role?: "human" | "operator";
        text: string;
        created_at: string;
      }>;
    }>;
    messages_truncated: boolean;
  };
  follow_up_check: {
    decision: "resume";
    summary: string;
  };
};

export type RunCorrectionContext = {
  previous_provider_result:
    | {
        decision: "completed" | "completed_no_repo_changes";
        summary: string;
        user_note_candidate?: string;
      }
    | {
        decision: "needs_human";
        summary: string;
        clarification_request_payload: ClarificationRequestPayload;
      }
    | {
        decision: "failed";
        summary: string;
      };
  summary: string;
  reason_code: string;
  guidance: string;
  diagnostic: {
    source: string;
    text: string;
    truncated: boolean;
  };
  promotion_failure: {
    reason_code: string;
    summary: string;
  } | null;
};

export type RunPipelineInput = {
  communication_language?: CommunicationLanguageContext;
  activity_ref: ActivityRef;
  task: TaskProjection;
  task_detail: TaskDetailProjection;
  run_lineage: RunLineage;
  dispatch_context: RunDispatchContext;
  continuation_context?: RunContinuationContext;
  correction_context?: RunCorrectionContext;
  source_messages?: PromptSourceMessage[];
  clarification_rounds?: TaskCompileClarificationContext[];
  recent_references?: RecentReferenceContext[];
  on_stage?: (progress: RunPipelineStageProgress) => void;
};

export type RunPipelineStageProgress = {
  stage: string;
  summary: string;
  runtime?: ExecutionRuntimeSnapshot;
};

export type RunPipelineResult =
  | {
      result_kind: "needs_human";
      summary: string;
      clarification_request_payload: ClarificationRequestPayload;
      changed_paths?: string[];
    }
  | {
      failure?: TaskDetailProjection["detail"]["result"]["failure"];
      result_kind: "finished";
      outcome: "completed" | "failed";
      summary: string;
      user_note_candidate?: string;
      checks: "passed" | "failed" | "skipped";
      docs: "updated" | "checked_no_change" | "not_checked" | "sync_deferred";
      skip_reason_code?: NonNullable<TaskDetailProjection["detail"]["result"]["skip_reason_code"]>;
      skip_reason_summary?: string;
      external_side_effects?: TaskDetailProjection["detail"]["result"]["external_side_effects"];
      changed_paths?: string[];
      promotion?: NonNullable<TaskDetailProjection["detail"]["result"]["promotion"]>;
    }
  | {
      failure?: TaskDetailProjection["detail"]["result"]["failure"];
      result_kind: "failed";
      summary: string;
      error_code: string;
      retryable: boolean;
      changed_paths?: string[];
      promotion?: NonNullable<TaskDetailProjection["detail"]["result"]["promotion"]>;
    };

export type RunPipelineRunner = {
  runTask: (input: RunPipelineInput) => Promise<RunPipelineResult>;
};

export type RunPipelineResolution =
  | { kind: "ready"; runner: RunPipelineRunner }
  | { kind: "not_configured" }
  | {
      kind: "unavailable";
      reason:
        | "provider_auth_invalid"
        | "provider_quota_or_billing_required"
        | "provider_rate_limited"
        | "provider_model_unavailable"
        | "provider_network_error";
      retryable: boolean;
    };

export type RunPipelineResolver = () => RunPipelineResolution;
