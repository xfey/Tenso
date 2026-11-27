import type {
  ActiveClarificationProjection,
  ActiveApprovalProjection,
  ActivityEventSsePayload,
  ApprovalChangedEventPayload,
  ConnectionReadyEventPayload,
  ExecutionStatusChangedEventPayload,
  ExecutionStatusProjection,
  MessageCreatedEventPayload,
  MessageWindow,
  ProviderConfigChangedEventPayload,
  ProviderConfigProjection,
  QueryInvalidateEventPayload,
  QueryInvalidationHint,
  ReadStateSummaryProjection,
  RelayInvalidationHint,
  RelaySseEventType,
  ScratchpadProjection,
  ScratchpadUpdatedEventPayload,
  TaskDetailUpdatedEventPayload,
  TaskUpdatedEventPayload,
  WorklistChangedEventPayload,
  WorklistProjection,
  WorkspaceRecoveredEventPayload,
  WorkspaceSseEventType,
} from "@tutti/shared/schemas/api";
import type {
  ProjectId,
  RelayAuthChallengeRef,
  RelayAccountRef,
  RelayAccountSessionRef,
  RelayClientSessionId,
  RelayMembershipRef,
  RelayPlatformSessionRef,
  RelayProjectRef,
} from "@tutti/shared/ids";
import type { AccountAvatarProjection, IsoDateTimeString } from "@tutti/shared/domain";

export type { AccountAvatarColor, AccountAvatarProjection } from "@tutti/shared/domain";
export type {
  ActivityEventSsePayload,
  ActiveClarificationProjection,
  ActiveApprovalProjection,
  ArtifactProjection,
  ApprovalChangedEventPayload,
  ClarificationChangedEventPayload,
  ConnectionReadyEventPayload,
  ContextSyncResponse,
  DecideApprovalPayload,
  DecideApprovalResponse,
  DeleteSkillResponse,
  ExecutionActivitySummary,
  ExecutionRuntimeAction,
  ExecutionRuntimeSnapshot,
  ExecutionRuntimeTokenUsage,
  ExecutionStatusChangedEventPayload,
  ExecutionStatusProjection,
  GetClarificationRoundMessagesResponse,
  GetClarificationRoundResponse,
  GetClarificationThreadResponse,
  GetArtifactsResponse,
  IssueArtifactPreviewSessionResponse,
  GetProjectDocResponse,
  GetProjectDocsResponse,
  GetReferenceFilesResponse,
  GetRecoverySummariesResponse,
  GetRecoverySummaryResponse,
  GetSkillResponse,
  GetSkillsResponse,
  GetTaskRunResultsResponse,
  GetViewerAssetRequest,
  GetViewerFileResponse,
  GetViewerTreeResponse,
  InitializeProjectDocsResponse,
  ImportSkillZipResponse,
  MessageCreatedEventPayload,
  MessageProjection,
  MessageWindow,
  ProjectDocKey,
  ProjectTimelineItem,
  ProjectTimelineTaskUpdateState,
  ProjectTimelineClarificationTrace,
  ProjectTimelineTraceCard,
  ProjectTimelineTraceLink,
  ProjectTimelineResponse,
  ProviderConfigChangedEventPayload,
  ProviderConfigProjection,
  ProviderUsageBreakdownProjection,
  ProviderUsageCategory,
  ProviderUsageModelSummaryProjection,
  ProviderUsageProjection,
  ProviderUsageSourceSummaryProjection,
  QueryInvalidateEventPayload,
  QueryInvalidationHint,
  ReadStateScope,
  ReadStateSummaryProjection,
  RelayInvalidationHint,
  RelayUploadProjection,
  RelayUploadPurpose,
  ReferenceFileProjection,
  ReferenceSummaryProjection,
  SkillDetailProjection,
  SkillProjection,
  ScratchpadProjection,
  ScratchpadReceiptProjection,
  ScratchpadUpdatedEventPayload,
  RefreshReferenceSummariesResponse,
  RunSchedulerNowResponse,
  RetryTaskPayload,
  RetryTaskResponse,
  SendClarificationRoundMessageResponse,
  Sha256Digest,
  StartRelayUploadResponse,
  SubmitClarificationRoundResponse,
  SubmitWorklistResponse,
  TaskDetailProjection,
  TaskDetailUpdatedEventPayload,
  TaskProjection,
  TaskResultRef,
  TaskUpdatedEventPayload,
  UpdateProjectDescriptionPayload,
  UpdateProjectDescriptionResponse,
  UpdateProjectDisplayNamePayload,
  UpdateProjectDisplayNameResponse,
  UploadReferenceFileResponse,
  ViewerFileContentProjection,
  WorklistFeedbackItem,
  WorklistFeedbackRef,
  WorklistChangedEventPayload,
  WorklistProjection,
  WorkspaceRecoveredEventPayload,
  RelaySseEventType,
  WorkspaceSseEventType,
} from "@tutti/shared/schemas/api";

export type HostRepoProjection = {
  mainline_branch: "tutti/mainline";
  mainline_head?: {
    oid: string;
    short_oid: string;
  };
  mainline_timeline: {
    entries: Array<{
      oid: string;
      committed_at: IsoDateTimeString;
    }>;
  };
  mainline_clean: boolean;
};

export type HostWorkspaceResponse = {
  project: {
    project_id: ProjectId;
    display_name: string;
    description?: string;
    identity_source: "git_config";
  };
  server: {
    version: string;
    started_at: IsoDateTimeString;
    mode: "development" | "production";
  };
  repo: HostRepoProjection;
  relay: {
    status: "connected" | "reconnecting" | "unavailable";
    relay_url: string;
    join_url?: string;
    join_url_visibility?: "visible_once" | "not_recoverable";
    join_token_expires_at?: IsoDateTimeString;
    join_token_reusable: boolean;
  };
  provider: {
    status: ProviderConfigProjection["status"];
    provider?: "openai";
  };
  capabilities: {
    sse: boolean;
    relay_join: boolean;
    repo_viewer: boolean;
    provider_config_query: boolean;
    provider_model_update: boolean;
    browser_secret_write: false;
    task_auto_scheduler: boolean;
    task_run_now_scheduler: boolean;
    clarification: boolean;
    artifact_feedback?: boolean;
    completed_results_v1?: boolean;
    request_status_v1?: boolean;
    official_connectors_v1?: boolean;
    skill_management_v1?: boolean;
  };
};

export type HostSessionResponse = {
  account: {
    account_ref: RelayAccountRef;
    display_name: string;
    avatar: AccountAvatarProjection;
  };
  membership: {
    label: "owner" | "member";
    relay_project_ref?: RelayProjectRef;
    joined_at: IsoDateTimeString;
  };
  client_session: {
    client_session_id: RelayClientSessionId | RelayPlatformSessionRef;
    transport: "relay_tunnel" | "feishu_platform_session";
    connected_at: IsoDateTimeString;
  };
};

export type HostBootstrapSnapshots = {
  main_chat?: MessageWindow;
  scratchpad?: ScratchpadProjection;
  worklist?: WorklistProjection;
  active_approval?: ActiveApprovalProjection;
  active_clarification?: ActiveClarificationProjection;
  execution_status?: ExecutionStatusProjection;
  read_state?: ReadStateSummaryProjection;
} & Record<string, unknown>;

export type HostBootstrapResponse = {
  generated_at: IsoDateTimeString;
  event_cursor: string;
  workspace: HostWorkspaceResponse;
  session: HostSessionResponse;
  provider_config: ProviderConfigProjection;
  snapshots: HostBootstrapSnapshots;
};

export type RelayAccountProjection = {
  account_ref: RelayAccountRef;
  email: string;
  display_name: string;
  profile_complete: boolean;
  avatar: AccountAvatarProjection;
};

export type RelayAccountSessionProjection = {
  account_session_ref: RelayAccountSessionRef;
  account_ref: RelayAccountRef;
  created_at: IsoDateTimeString;
  expires_at?: IsoDateTimeString;
  transport: "http_only_cookie";
};

export type RelayProjectProjection = {
  relay_project_ref: RelayProjectRef;
  display_name: string;
  host_status: "online" | "offline" | "unknown";
};

export type RelayMembershipProjection = {
  membership_ref: RelayMembershipRef;
  relay_project_ref: RelayProjectRef;
  label: "owner" | "member";
  joined_at: IsoDateTimeString;
};

export type RelayClientSessionProjection = {
  client_session_id: RelayClientSessionId;
  relay_project_ref: RelayProjectRef;
  account_ref: RelayAccountRef;
  created_at: IsoDateTimeString;
  expires_at?: IsoDateTimeString;
};

export type RelayPresenceMemberProjection = {
  account_ref: RelayAccountRef;
  display_name: string;
  avatar: AccountAvatarProjection;
  client_session_id?: RelayClientSessionId;
  last_seen_at: IsoDateTimeString;
};

export type RelayProjectMemberProjection = {
  account_ref: RelayAccountRef;
  display_name: string;
  avatar: AccountAvatarProjection;
  membership_ref: RelayMembershipRef;
  label: "owner" | "member";
  joined_at: IsoDateTimeString;
  online: boolean;
};

export type RelayPresenceSummaryProjection = {
  online_count: number;
  sample_members: RelayPresenceMemberProjection[];
  members: RelayProjectMemberProjection[];
  observed_at: IsoDateTimeString;
};

export type RecentProjectProjection = {
  relay_project: RelayProjectProjection;
  membership: RelayMembershipProjection;
  last_opened_at?: IsoDateTimeString;
  presence: RelayPresenceSummaryProjection;
};

export type GetMeResponse = {
  account: RelayAccountProjection;
  account_session: RelayAccountSessionProjection;
};

export type EmailLoginStartPayload = {
  email: string;
};

export type EmailLoginChallengeProjection = {
  challenge_ref: RelayAuthChallengeRef;
  email_hint: string;
  expires_at: IsoDateTimeString;
  resend_after: IsoDateTimeString;
};

export type EmailLoginStartResponse = {
  command_id: string;
  disposition: { kind: "otp_sent" } | { kind: "otp_already_pending" };
  result?: {
    challenge: EmailLoginChallengeProjection;
  };
  invalidates?: QueryInvalidationHint[];
};

export type EmailLoginVerifyPayload = {
  challenge_ref: RelayAuthChallengeRef;
  code: string;
};

export type LoginResponse = {
  command_id: string;
  disposition: { kind: "account_created" } | { kind: "logged_in" };
  result?: {
    account: RelayAccountProjection;
    account_session: RelayAccountSessionProjection;
  };
  invalidates?: QueryInvalidationHint[];
};

export type EmailLoginVerifyResponse = LoginResponse;

export type CompleteAccountProfilePayload = {
  display_name: string;
};

export type CompleteAccountProfileResponse = {
  command_id: string;
  disposition: { kind: "profile_completed" };
  result?: {
    account: RelayAccountProjection;
    account_session: RelayAccountSessionProjection;
  };
  invalidates?: QueryInvalidationHint[];
};

export type LogoutResponse = {
  command_id: string;
  disposition: { kind: "logged_out" };
  invalidates?: QueryInvalidationHint[];
};

export type JoinEntryProjection = {
  token_state: "valid" | "invalid_or_expired";
  relay_project?: RelayProjectProjection;
  account?: RelayAccountProjection;
  membership?: RelayMembershipProjection;
  next:
    | { kind: "login_required" }
    | { kind: "email_mismatch" }
    | { kind: "accept_join" }
    | { kind: "open_workspace"; relay_project_ref: RelayProjectRef }
    | { kind: "host_offline" }
    | { kind: "invalid_or_expired" };
};

export type AcceptJoinResponse = {
  command_id: string;
  disposition: { kind: "joined" } | { kind: "already_member" };
  result?: {
    relay_project: RelayProjectProjection;
    account: RelayAccountProjection;
    membership: RelayMembershipProjection;
    client_session: RelayClientSessionProjection;
  };
  invalidates?: QueryInvalidationHint[];
};

export type RecentProjectsResponse = {
  account: RelayAccountProjection;
  projects: RecentProjectProjection[];
};

export type OpenProjectResponse = {
  command_id: string;
  disposition: { kind: "opened" } | { kind: "host_offline" };
  result?: {
    relay_project: RelayProjectProjection;
    membership: RelayMembershipProjection;
    client_session?: RelayClientSessionProjection;
    open_url?: string;
    presence: RelayPresenceSummaryProjection;
  };
  invalidates?: QueryInvalidationHint[];
};

export type ProjectPresenceResponse = {
  relay_project_ref: RelayProjectRef;
  presence: RelayPresenceSummaryProjection;
};

export type WorkspaceSsePayloadByType = {
  "connection.ready": ConnectionReadyEventPayload;
  "message.created": MessageCreatedEventPayload;
  "scratchpad.updated": ScratchpadUpdatedEventPayload;
  "worklist.changed": WorklistChangedEventPayload;
  "task.updated": TaskUpdatedEventPayload;
  "task_detail.updated": TaskDetailUpdatedEventPayload;
  "clarification.changed": unknown;
  "approval.changed": ApprovalChangedEventPayload;
  "activity.event": ActivityEventSsePayload;
  "execution_status.changed": ExecutionStatusChangedEventPayload;
  "provider_config.changed": ProviderConfigChangedEventPayload;
  "workspace.recovered": WorkspaceRecoveredEventPayload;
  "query.invalidate": QueryInvalidateEventPayload;
};

export type WorkspaceSseEvent<TPayload = unknown> = {
  event_id: string;
  event_type: WorkspaceSseEventType;
  occurred_at: IsoDateTimeString;
  payload: TPayload;
  invalidates?: QueryInvalidationHint[];
};

export type WorkspaceSseEventFor<TEventType extends WorkspaceSseEventType> = WorkspaceSseEvent<
  WorkspaceSsePayloadByType[TEventType]
> & {
  event_type: TEventType;
};

export type RelaySsePayloadByType = {
  "connection.ready": ConnectionReadyEventPayload;
  "query.invalidate": RelayQueryInvalidateEventPayload;
};

export type RelayQueryInvalidateEventPayload = {
  reason: string;
  message?: string;
};

export type RelaySseEvent<TPayload = unknown> = {
  event_id: string;
  event_type: RelaySseEventType;
  occurred_at: IsoDateTimeString;
  payload: TPayload;
  invalidates?: RelayInvalidationHint[];
};

export type RelaySseEventFor<TEventType extends RelaySseEventType> = RelaySseEvent<
  RelaySsePayloadByType[TEventType]
> & {
  event_type: TEventType;
};
