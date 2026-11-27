import type {
  ExecutionRuntimeSnapshot,
  MessageProjection,
  RunResultProjection,
  TaskDetailProjection,
  WorklistProjection,
} from "@tutti/shared/schemas/api";
import type { RecentReferenceContext } from "../reference-context-types.js";
import type {
  CommunicationLanguageContext,
  LanguageAwareOutput,
} from "../../communication-language/index.js";

type LanguageAwareInput = { communication_language?: CommunicationLanguageContext };
import type {
  PromptSourceMessage,
  TaskCompileClarificationContext,
} from "../task-source-context-types.js";
import type {
  ClarificationRequestPayload,
  TaskContractProjection,
} from "@tutti/shared/schemas/api";
import type {
  ActivityRef,
  ClarificationRoundRef,
  ClarificationThreadRef,
  MessageId,
  TaskId,
  TaskModuleId,
  WorkflowInvocationRef,
} from "@tutti/shared/ids";
import type { RunLineage } from "@tutti/shared/domain";
import type {
  ProjectBriefSnapshot,
  ProjectBriefSourceDocument,
} from "../../project-brief/index.js";

export type ScratchpadRefreshWorkflowInput = LanguageAwareInput & {
  project_brief?: ProjectBriefSnapshot;
  worklist: ScratchpadRefreshWorklistInput;
  active_task_compile?: ScratchpadWorkflowSnapshot;
  messages: ScratchpadRefreshSourceMessageInput[];
};

export type ScratchpadWorkflowSnapshot = {
  topic: string;
  background_summary: string;
  current_consensus: string[];
  open_questions: string[];
  task_changes: string[];
};

export type ScratchpadRefreshWorklistInput = {
  modules: Array<{
    name: string;
    tasks: Array<{
      title: string;
      summary?: string;
      status: WorklistProjection["modules"][number]["tasks"][number]["status"];
    }>;
  }>;
};

export type ScratchpadRefreshSourceMessageInput = PromptSourceMessage;

export type ScratchpadRefreshWorkflowContext = {
  workflow_ref: WorkflowInvocationRef;
  activity_ref: ActivityRef;
};

export type ProcedureWorkflowRunContext = {
  workflow_ref: WorkflowInvocationRef;
  activity_ref: ActivityRef;
  reportProgress?: (progress: {
    summary?: string;
    phase?: string;
    runtime?: ExecutionRuntimeSnapshot;
  }) => void;
};

export type ScratchpadRefreshWorkflowOutput = LanguageAwareOutput &
  (
    | {
        decision: "ready";
        scratchpad_snapshot: {
          topic: string;
          background_summary: string;
          current_consensus: string[];
          open_questions: string[];
          task_changes: string[];
        };
      }
    | {
        decision: "needs_human";
        request_payload: {
          summary: string;
          request: string;
        };
      }
  );

export type TaskCompileProposal = {
  modules: TaskCompileProposalModule[];
  tasks: TaskCompileProposalTask[];
};

export type TaskCompileProposalModule = {
  temp_key: string;
  name: string;
};

export type TaskCompileProposalTask = {
  module_temp_key?: string;
  existing_module_key?: TaskModuleId;
  title: string;
  summary: string;
  contract: TaskContractProjection;
};

export type TaskCompileWorkflowInput = LanguageAwareInput & {
  workflow_ref: WorkflowInvocationRef;
  scratchpad: ScratchpadWorkflowSnapshot;
  source_messages: PromptSourceMessage[];
  worklist: WorklistProjection;
  recent_references?: RecentReferenceContext[];
  clarification_rounds?: TaskCompileClarificationContext[];
};

export type TaskCompileWorkflowOutput = LanguageAwareOutput &
  (
    | {
        decision: "ready";
        proposal: TaskCompileProposal;
      }
    | {
        decision: "needs_human";
        clarification_request_payload: ClarificationRequestPayload;
      }
  );

export type TaskCompilePromptInput = {
  scratchpad: {
    topic: string;
    background_summary: string;
    current_consensus: string[];
    open_questions: string[];
    task_changes: string[];
  };
  source_messages: PromptSourceMessage[];
  worklist: {
    modules: Array<{
      id: TaskModuleId;
      name: string;
      summary?: string;
      archived: boolean;
      tasks: Array<{
        title: string;
        summary: string;
        status: WorklistProjection["modules"][number]["tasks"][number]["status"];
      }>;
    }>;
  };
  recent_references?: RecentReferenceContext[];
  clarification_rounds?: Array<{
    request: {
      title?: string;
      summary: string;
      request: string;
    };
    answer_messages: TaskCompilePromptClarificationMessage[];
  }>;
};

export type TaskCompilePromptClarificationMessage = PromptSourceMessage;

export type TaskCompileStructuredOutput = {
  result:
    | {
        proposal: TaskCompileStructuredProposal;
      }
    | {
        clarification_request_payload: ClarificationRequestPayload;
      };
};

export type TaskCompileStructuredProposal = {
  modules: TaskCompileProposalModule[];
  tasks: TaskCompileStructuredProposalTask[];
};

export type TaskCompileStructuredProposalTask = {
  module_ref:
    | {
        kind: "new";
        key: string;
      }
    | {
        kind: "existing";
        key: TaskModuleId;
      };
  title: string;
  goal: string;
  scope: string[];
};

export type ContextSyncDocumentUpdate = {
  path: string;
  content: string;
};

export type ContextSyncWorkflowTrigger = { kind: "manual" };

export type ContextSyncWorkflowInput = LanguageAwareInput & {
  workflow_ref: WorkflowInvocationRef;
  activity_ref: ActivityRef;
  trigger: ContextSyncWorkflowTrigger;
};

export type ContextSyncWorkflowOutput = {
  summary: string;
  updates: ContextSyncDocumentUpdate[];
};

export type ProjectBriefRefreshWorkflowInput = LanguageAwareInput & {
  docs: ProjectBriefSourceDocument[];
};

export type ProjectBriefRefreshWorkflowOutput = ProjectBriefSnapshot;

export type ReferenceFileSummaryWorkflowInput = LanguageAwareInput & {
  workflow_ref: WorkflowInvocationRef;
  activity_ref: ActivityRef;
  file: {
    path: string;
    name: string;
    category: "file" | "image";
    size_bytes: number;
    blob_oid: string;
    media_type?: string;
  };
};

export type ReferenceFileSummaryWorkflowOutput =
  | {
      decision: "summarized";
      summary: string;
      unavailable_reason: "";
      read_paths: string[];
    }
  | {
      decision: "unavailable";
      summary: string;
      unavailable_reason: string;
      read_paths: string[];
    };

export type ReferenceFileSummaryStructuredOutput = {
  result:
    | {
        summarized: {
          summary: string;
        };
      }
    | {
        unavailable: {
          reason: string;
        };
      };
};

export type FollowUpCheckWorkflowInput = LanguageAwareInput & {
  workflow_ref: WorkflowInvocationRef;
  task_id: TaskId;
  task_detail: TaskDetailProjection;
  clarification_thread_ref: ClarificationThreadRef;
  clarification_round_ref: ClarificationRoundRef;
  clarification_request_payload: ClarificationRequestPayload;
  submitted_message_refs: MessageId[];
  round_messages: MessageProjection[];
  latest_run_result: RunResultProjection;
  run_lineage: RunLineage;
};

export type FollowUpCheckWorkflowOutput = LanguageAwareOutput &
  (
    | {
        decision: "resume";
        summary: string;
      }
    | {
        decision: "needs_more_input";
        summary: string;
        clarification_request_payload: ClarificationRequestPayload;
      }
    | {
        decision: "requires_retasking";
        summary: string;
      }
  );

export type FollowUpCheckStructuredOutput = {
  result:
    | {
        resume: {
          summary: string;
        };
      }
    | {
        needs_more_input: ClarificationRequestPayload;
      }
    | {
        requires_retasking: {
          summary: string;
        };
      };
};

export type ProcedureWorkflowRunner = {
  runScratchpadRefresh: (
    input: ScratchpadRefreshWorkflowInput,
    context: ScratchpadRefreshWorkflowContext,
  ) => Promise<ScratchpadRefreshWorkflowOutput>;
  runTaskCompile: (
    input: TaskCompileWorkflowInput,
    context?: ProcedureWorkflowRunContext,
  ) => Promise<TaskCompileWorkflowOutput>;
  runContextSync?: (
    input: ContextSyncWorkflowInput,
    context?: ProcedureWorkflowRunContext,
  ) => Promise<ContextSyncWorkflowOutput>;
  runReferenceFileSummary?: (
    input: ReferenceFileSummaryWorkflowInput,
    context?: ProcedureWorkflowRunContext,
  ) => Promise<ReferenceFileSummaryWorkflowOutput>;
  runProjectBriefRefresh?: (
    input: ProjectBriefRefreshWorkflowInput,
    context?: ProcedureWorkflowRunContext,
  ) => Promise<ProjectBriefRefreshWorkflowOutput>;
  runFollowUpCheck?: (
    input: FollowUpCheckWorkflowInput,
    context?: ProcedureWorkflowRunContext,
  ) => Promise<FollowUpCheckWorkflowOutput>;
};

export type ProcedureWorkflowRunnerResolution =
  | {
      kind: "ready";
      runner: ProcedureWorkflowRunner;
    }
  | {
      kind: "not_configured";
    }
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

export type ProcedureWorkflowRunnerResolver = () => ProcedureWorkflowRunnerResolution;
