import type { Static } from "@sinclair/typebox";

import type {
  ArtifactElementAnchorSchema,
  ArtifactElementKindSchema,
  ArtifactElementTargetSchema,
  ArtifactFeedbackAnnotationSchema,
  ArtifactFeedbackCommandSchema,
  ArtifactFeedbackRefSchema,
  ArtifactSemanticContextSchema,
  ArtifactSemanticSnapshotSchema,
  ArtifactSemanticStateSchema,
} from "./artifact-feedback.js";

import type { IdempotencyKeySchema, IsoDateTimeStringSchema } from "../domain/index.js";
import type {
  ApiErrorCodeSchema,
  ApiErrorResponseSchema,
  CommandDispositionBaseSchema,
  CursorPageRequestSchema,
  InterruptedCommandDispositionSchema,
  QueryInvalidationHintSchema,
  RelayInvalidationHintSchema,
  RelaySseEventTypeSchema,
  SseReplayWindowPolicySchema,
  WorkspaceSseEventTypeSchema,
} from "./primitives.js";
import type {
  GetProviderModelsResponseSchema,
  ProviderConfigInvalidReasonCodeSchema,
  ProviderConfigProjectionSchema,
  ProviderModelDiscoveryUnavailableReasonSchema,
  ProviderModelNameSchema,
  ProviderModelValidationFailureReasonSchema,
  ProviderUnavailableReasonCodeSchema,
  ProjectProviderUnavailableReasonSchema,
  UpdateProviderDefaultModelDispositionSchema,
  UpdateProviderDefaultModelPayloadSchema,
} from "./provider-config.js";
import type {
  ProviderUsageBreakdownProjectionSchema,
  ProviderUsageCategorySchema,
  ProviderUsageModelSummaryProjectionSchema,
  ProviderUsageProjectionSchema,
  ProviderUsageSourceSummaryProjectionSchema,
} from "./provider-usage.js";
import type {
  ProjectTimelineItemKindSchema,
  ProjectTimelineItemSchema,
  ProjectTimelineItemStatusSchema,
  ProjectTimelineResponseSchema,
  ProjectTimelineTaskUpdateStateSchema,
  ProjectTimelineClarificationTraceSchema,
  ProjectTimelineTraceCardSchema,
  ProjectTimelineTraceLinkSchema,
} from "./project-timeline.js";
import type {
  PresignedUploadPutSchema,
  RelayUploadProjectionSchema,
  RelayUploadPurposeSchema,
  Sha256DigestSchema,
  StagedUploadReferenceSchema,
  StartRelayUploadDispositionSchema,
  StartRelayUploadPayloadSchema,
  StartRelayUploadResultSchema,
} from "./uploads.js";
import type {
  MarkReadDispositionSchema,
  MarkReadPayloadSchema,
  MarkReadResultSchema,
  ReadStateScopeProjectionSchema,
  ReadStateScopeSchema,
  ReadStateSummaryProjectionSchema,
} from "./read-state.js";
import type {
  GetMessagesRequestSchema,
  MessageCreatedEventPayloadSchema,
  MessageProjectionSchema,
  MessageReferenceFileRefSchema,
  ReferenceFileCategorySchema,
  SendMainChatMessageCreatedDispositionSchema,
  SendMainChatMessageArtifactChangedDispositionSchema,
  SendMainChatMessageArtifactUnavailableDispositionSchema,
  SendMainChatMessageDispositionSchema,
  SendMainChatMessagePayloadSchema,
  SendMainChatMessageResultSchema,
  ArtifactPreviewRefSchema,
  TaskResultRefSchema,
  WorklistCompileRefSchema,
  WorklistFeedbackGeneratedFileSchema,
  WorklistFeedbackItemSchema,
  WorklistFeedbackRefSchema,
} from "./messages.js";
import type {
  CheckSkipReasonCodeSchema,
  ExternalSideEffectSummaryProjectionSchema,
  GetRecoverySummariesRequestSchema,
  GetRecoverySummaryResponseSchema,
  RecoverySummaryProjectionSchema,
  RunResultProjectionSchema,
  ScratchpadProjectionSchema,
  ScratchpadReceiptProjectionSchema,
  TaskContractProjectionSchema,
  TaskDetailProjectionSchema,
  TaskDetailResultProjectionSchema,
  TaskModuleProjectionSchema,
  TaskProjectionSchema,
  TaskStatusSchema,
  WorklistCompiledTaskSummarySchema,
  WorklistProjectionSchema,
} from "./work-items.js";
import type {
  ActiveApprovalProjectionSchema,
  ApprovalCommandProjectionSchema,
  ApprovalDecisionKindSchema,
  ApprovalDecisionOptionProjectionSchema,
  ApprovalFileChangeProjectionSchema,
  ApprovalPermissionsProjectionSchema,
  ApprovalRequestKindSchema,
  ApprovalRequestProjectionSchema,
  ApprovalResolutionOutcomeSchema,
  ApprovalResolutionProjectionSchema,
  DecideApprovalDispositionSchema,
  DecideApprovalPayloadSchema,
  DecideApprovalResultSchema,
} from "./approvals.js";
import type {
  ActiveClarificationProjectionSchema,
  ClarificationChangedEventPayloadSchema,
  ClarificationOwnerProjectionSchema,
  ClarificationRequestPayloadSchema,
  ClarificationRoundProjectionSchema,
  ClarificationRoundSummaryProjectionSchema,
  ClarificationSuccessorRefSchema,
  ClarificationThreadProjectionSchema,
  ContextRefSchema,
  GetClarificationRoundMessagesRequestSchema,
  GetClarificationRoundResponseSchema,
  GetClarificationThreadResponseSchema,
  HumanInteractionPayloadSchema,
  HumanRequestPayloadSchema,
  SendClarificationRoundMessageDispositionSchema,
  SendClarificationRoundMessagePayloadSchema,
  SendClarificationRoundMessageResultSchema,
  SubmitClarificationRoundDispositionSchema,
  SubmitClarificationRoundPayloadSchema,
  SubmitClarificationRoundResultSchema,
} from "./clarifications.js";
import type {
  GetProjectDocRequestSchema,
  GetProjectDocResponseSchema,
  GetProjectDocsResponseSchema,
  GetReferenceFilesRequestSchema,
  GetReferenceFilesResponseSchema,
  GetViewerAssetRequestSchema,
  GetViewerFileRequestSchema,
  GetViewerFileResponseSchema,
  GetViewerTreeRequestSchema,
  GetViewerTreeResponseSchema,
  ProjectDocKeySchema,
  ProjectDocParamsSchema,
  ProjectDocSummaryProjectionSchema,
  ReferenceDirectoryProjectionSchema,
  ReferenceFileProjectionSchema,
  ReferenceSummaryProjectionSchema,
  ReferenceTextReadBlockedReasonSchema,
  RefreshReferenceSummariesDispositionSchema,
  RefreshReferenceSummariesPayloadSchema,
  RefreshReferenceSummariesResultSchema,
  UploadReferenceFileDispositionSchema,
  UploadReferenceFilePayloadSchema,
  UploadReferenceFileResultSchema,
  ViewerAssetVariantSchema,
  ViewerFileContentProjectionSchema,
  ViewerFileProjectionSchema,
  ViewerPathSchema,
  ViewerRepoSnapshotSchema,
  ViewerTreeEntryProjectionSchema,
  ViewerTreeTextReadBlockedReasonSchema,
  ViewerUnreadableReasonSchema,
} from "./viewer-reference.js";
import type {
  ArtifactKindSchema,
  ArtifactManifestSchema,
  ArtifactPreviewProjectionSchema,
  ArtifactPreviewStatusSchema,
  ArtifactProjectionSchema,
  ArtifactServerManifestSchema,
  ArtifactStaticManifestSchema,
  ArtifactSummaryProjectionSchema,
  GetArtifactsResponseSchema,
  IssueArtifactPreviewSessionDispositionSchema,
  IssueArtifactPreviewSessionPayloadSchema,
  IssueArtifactPreviewSessionResultSchema,
} from "./artifacts.js";
import type {
  DeleteSkillDispositionSchema,
  DeleteSkillPayloadSchema,
  GetSkillParamsSchema,
  GetSkillResponseSchema,
  GetSkillsResponseSchema,
  ImportSkillZipDispositionSchema,
  ImportSkillZipPayloadSchema,
  ImportSkillZipResultSchema,
  SkillDetailProjectionSchema,
  SkillNameSchema,
  SkillProjectionSchema,
} from "./skills.js";
import type {
  ActivityEventProjectionSchema,
  ActivityEventSsePayloadSchema,
  ApprovalChangedEventPayloadSchema,
  ActivityProjectionSchema,
  ConnectionReadyEventPayloadSchema,
  ExecutionActivitySummarySchema,
  ExecutionRuntimeActionSchema,
  ExecutionRuntimeSnapshotSchema,
  ExecutionRuntimeTokenUsageSchema,
  ExecutionStatusChangedEventPayloadSchema,
  ExecutionStatusKindSchema,
  ExecutionStatusProjectionSchema,
  ProcedureLaneSchema,
  ProviderConfigChangedEventPayloadSchema,
  QueryInvalidateEventPayloadSchema,
  ScratchpadUpdatedEventPayloadSchema,
  TaskDetailUpdatedEventPayloadSchema,
  TaskUpdatedEventPayloadSchema,
  WorklistChangedEventPayloadSchema,
  WorkspaceRecoveredEventPayloadSchema,
} from "./runtime-events.js";
import type {
  ContextSyncDispositionSchema,
  ContextSyncPayloadSchema,
  ContextSyncResultSchema,
  InitializeProjectDocsDispositionSchema,
  InitializeProjectDocsPayloadSchema,
  InitializeProjectDocsResultSchema,
  RefreshScratchpadDispositionSchema,
  RefreshScratchpadResultSchema,
  RunSchedulerNowDispositionSchema,
  RunSchedulerNowPayloadSchema,
  RetryTaskDispositionSchema,
  RetryTaskPayloadSchema,
  SubmitWorklistDispositionSchema,
  SubmitWorklistPayloadSchema,
  SubmitWorklistResultSchema,
  UpdateProjectDescriptionDispositionSchema,
  UpdateProjectDescriptionPayloadSchema,
  UpdateProjectDescriptionResultSchema,
  UpdateProjectDisplayNameDispositionSchema,
  UpdateProjectDisplayNamePayloadSchema,
  UpdateProjectDisplayNameResultSchema,
} from "./workspace-commands.js";

export type CursorPageRequest = Static<typeof CursorPageRequestSchema>;
export type CursorPage<TItem> = {
  items: TItem[];
  page: {
    next_cursor?: string;
    has_more: boolean;
    limit: number;
  };
};
export type TimelineWindow<TItem> = {
  items: TItem[];
  window: {
    older_cursor?: string;
    newer_cursor?: string;
    has_older: boolean;
    has_newer: boolean;
    limit: number;
  };
};
export type CommandEnvelope<TPayload> = {
  command_id: Static<typeof IdempotencyKeySchema>;
  issued_at: Static<typeof IsoDateTimeStringSchema>;
  payload: TPayload;
};
export type CommandResponse<TDisposition, TResult = undefined> = {
  command_id: Static<typeof IdempotencyKeySchema>;
  disposition: TDisposition;
  result?: TResult;
  invalidates?: QueryInvalidationHint[];
};
export type QueryInvalidationHint = Static<typeof QueryInvalidationHintSchema>;
export type RelayInvalidationHint = Static<typeof RelayInvalidationHintSchema>;
export type CommandDispositionBase = Static<typeof CommandDispositionBaseSchema>;
export type ApiErrorCode = Static<typeof ApiErrorCodeSchema>;
export type ApiErrorResponse = Static<typeof ApiErrorResponseSchema>;
export type WorkspaceSseEventType = Static<typeof WorkspaceSseEventTypeSchema>;
export type RelaySseEventType = Static<typeof RelaySseEventTypeSchema>;
export type SseReplayWindowPolicy = Static<typeof SseReplayWindowPolicySchema>;
export type ProviderConfigInvalidReasonCode = Static<typeof ProviderConfigInvalidReasonCodeSchema>;
export type ProviderModelName = Static<typeof ProviderModelNameSchema>;
export type ProviderModelValidationFailureReason = Static<
  typeof ProviderModelValidationFailureReasonSchema
>;
export type ProjectProviderUnavailableReason = Static<
  typeof ProjectProviderUnavailableReasonSchema
>;
export type ProviderModelDiscoveryUnavailableReason = Static<
  typeof ProviderModelDiscoveryUnavailableReasonSchema
>;
export type GetProviderModelsResponse = Static<typeof GetProviderModelsResponseSchema>;
export type UpdateProviderDefaultModelPayload = Static<
  typeof UpdateProviderDefaultModelPayloadSchema
>;
export type UpdateProviderDefaultModelDisposition = Static<
  typeof UpdateProviderDefaultModelDispositionSchema
>;
export type UpdateProviderDefaultModelResponse =
  CommandResponse<UpdateProviderDefaultModelDisposition>;
export type ProviderUnavailableReasonCode = Static<typeof ProviderUnavailableReasonCodeSchema>;
export type ProviderConfigProjection = Static<typeof ProviderConfigProjectionSchema>;
export type ProviderUsageBreakdownProjection = Static<
  typeof ProviderUsageBreakdownProjectionSchema
>;
export type ProviderUsageCategory = Static<typeof ProviderUsageCategorySchema>;
export type ProviderUsageSourceSummaryProjection = Static<
  typeof ProviderUsageSourceSummaryProjectionSchema
>;
export type ProviderUsageModelSummaryProjection = Static<
  typeof ProviderUsageModelSummaryProjectionSchema
>;
export type ProviderUsageProjection = Static<typeof ProviderUsageProjectionSchema>;
export type ProjectTimelineItemKind = Static<typeof ProjectTimelineItemKindSchema>;
export type ProjectTimelineItemStatus = Static<typeof ProjectTimelineItemStatusSchema>;
export type ProjectTimelineTaskUpdateState = Static<typeof ProjectTimelineTaskUpdateStateSchema>;
export type ProjectTimelineClarificationTrace = Static<
  typeof ProjectTimelineClarificationTraceSchema
>;
export type ProjectTimelineTraceCard = Static<typeof ProjectTimelineTraceCardSchema>;
export type ProjectTimelineTraceLink = Static<typeof ProjectTimelineTraceLinkSchema>;
export type ProjectTimelineItem = Static<typeof ProjectTimelineItemSchema>;
export type ProjectTimelineResponse = Static<typeof ProjectTimelineResponseSchema>;
export type ApprovalRequestKind = Static<typeof ApprovalRequestKindSchema>;
export type ApprovalDecisionKind = Static<typeof ApprovalDecisionKindSchema>;
export type ApprovalDecisionOptionProjection = Static<
  typeof ApprovalDecisionOptionProjectionSchema
>;
export type ApprovalCommandProjection = Static<typeof ApprovalCommandProjectionSchema>;
export type ApprovalFileChangeProjection = Static<typeof ApprovalFileChangeProjectionSchema>;
export type ApprovalPermissionsProjection = Static<typeof ApprovalPermissionsProjectionSchema>;
export type ApprovalRequestProjection = Static<typeof ApprovalRequestProjectionSchema>;
export type ApprovalResolutionOutcome = Static<typeof ApprovalResolutionOutcomeSchema>;
export type ApprovalResolutionProjection = Static<typeof ApprovalResolutionProjectionSchema>;
export type ActiveApprovalProjection = Static<typeof ActiveApprovalProjectionSchema>;
export type DecideApprovalPayload = Static<typeof DecideApprovalPayloadSchema>;
export type DecideApprovalDisposition = Static<typeof DecideApprovalDispositionSchema>;
export type DecideApprovalResult = Static<typeof DecideApprovalResultSchema>;
export type DecideApprovalResponse = CommandResponse<
  DecideApprovalDisposition,
  DecideApprovalResult
>;
export type RelayUploadPurpose = Static<typeof RelayUploadPurposeSchema>;
export type Sha256Digest = Static<typeof Sha256DigestSchema>;
export type StagedUploadReference = Static<typeof StagedUploadReferenceSchema>;
export type RelayUploadProjection = Static<typeof RelayUploadProjectionSchema>;
export type PresignedUploadPut = Static<typeof PresignedUploadPutSchema>;
export type StartRelayUploadPayload = Static<typeof StartRelayUploadPayloadSchema>;
export type StartRelayUploadDisposition = Static<typeof StartRelayUploadDispositionSchema>;
export type StartRelayUploadResult = Static<typeof StartRelayUploadResultSchema>;
export type StartRelayUploadResponse = CommandResponse<
  StartRelayUploadDisposition,
  StartRelayUploadResult
>;
export type ReadStateScope = Static<typeof ReadStateScopeSchema>;
export type ReadStateScopeProjection = Static<typeof ReadStateScopeProjectionSchema>;
export type ReadStateSummaryProjection = Static<typeof ReadStateSummaryProjectionSchema>;
export type MarkReadPayload = Static<typeof MarkReadPayloadSchema>;
export type MarkReadDisposition = Static<typeof MarkReadDispositionSchema>;
export type MarkReadResult = Static<typeof MarkReadResultSchema>;
export type MarkReadResponse = CommandResponse<MarkReadDisposition, MarkReadResult>;
export type ReferenceFileCategory = Static<typeof ReferenceFileCategorySchema>;
export type ArtifactElementKind = Static<typeof ArtifactElementKindSchema>;
export type ArtifactSemanticContext = Static<typeof ArtifactSemanticContextSchema>;
export type ArtifactSemanticState = Static<typeof ArtifactSemanticStateSchema>;
export type ArtifactSemanticSnapshot = Static<typeof ArtifactSemanticSnapshotSchema>;
export type ArtifactElementAnchor = Static<typeof ArtifactElementAnchorSchema>;
export type ArtifactElementTarget = Static<typeof ArtifactElementTargetSchema>;
export type ArtifactFeedbackAnnotation = Static<typeof ArtifactFeedbackAnnotationSchema>;
export type ArtifactFeedbackCommand = Static<typeof ArtifactFeedbackCommandSchema>;
export type ArtifactFeedbackRef = Static<typeof ArtifactFeedbackRefSchema>;
export type MessageReferenceFileRef = Static<typeof MessageReferenceFileRefSchema>;
export type WorklistCompiledTaskSummary = Static<typeof WorklistCompiledTaskSummarySchema>;
export type WorklistCompileRef = Static<typeof WorklistCompileRefSchema>;
export type ArtifactPreviewRef = Static<typeof ArtifactPreviewRefSchema>;
export type TaskResultRef = Static<typeof TaskResultRefSchema>;
export type WorklistFeedbackItem = Static<typeof WorklistFeedbackItemSchema>;
export type WorklistFeedbackGeneratedFile = Static<typeof WorklistFeedbackGeneratedFileSchema>;
export type WorklistFeedbackRef = Static<typeof WorklistFeedbackRefSchema>;
export type MessageProjection = Static<typeof MessageProjectionSchema>;
export type MessageWindow = TimelineWindow<MessageProjection>;
export type SendMainChatMessagePayload = Static<typeof SendMainChatMessagePayloadSchema>;
export type ApiInterruptedCommandDisposition = Static<typeof InterruptedCommandDispositionSchema>;
export type SendMainChatMessageCreatedDisposition = Static<
  typeof SendMainChatMessageCreatedDispositionSchema
>;
export type SendMainChatMessageArtifactChangedDisposition = Static<
  typeof SendMainChatMessageArtifactChangedDispositionSchema
>;
export type SendMainChatMessageArtifactUnavailableDisposition = Static<
  typeof SendMainChatMessageArtifactUnavailableDispositionSchema
>;
export type SendMainChatMessageDisposition = Static<typeof SendMainChatMessageDispositionSchema>;
export type SendMainChatMessageResult = Static<typeof SendMainChatMessageResultSchema>;
export type GetMessagesRequest = Static<typeof GetMessagesRequestSchema>;
export type SendMainChatMessageResponse = CommandResponse<
  SendMainChatMessageDisposition,
  SendMainChatMessageResult
>;
export type MessageCreatedEventPayload = Static<typeof MessageCreatedEventPayloadSchema>;
export type ScratchpadProjection = Static<typeof ScratchpadProjectionSchema>;
export type ScratchpadReceiptProjection = Static<typeof ScratchpadReceiptProjectionSchema>;
export type TaskStatus = Static<typeof TaskStatusSchema>;
export type TaskModuleProjection = Static<typeof TaskModuleProjectionSchema>;
export type TaskProjection = Static<typeof TaskProjectionSchema>;
export type WorklistProjection = Static<typeof WorklistProjectionSchema>;
export type TaskContractProjection = Static<typeof TaskContractProjectionSchema>;
export type CheckSkipReasonCode = Static<typeof CheckSkipReasonCodeSchema>;
export type ExternalSideEffectSummaryProjection = Static<
  typeof ExternalSideEffectSummaryProjectionSchema
>;
export type TaskDetailResultProjection = Static<typeof TaskDetailResultProjectionSchema>;
export type TaskDetailProjection = Static<typeof TaskDetailProjectionSchema>;
export type RunResultProjection = Static<typeof RunResultProjectionSchema>;
export type GetTaskRunResultsResponse = CursorPage<RunResultProjection>;
export type RecoverySummaryProjection = Static<typeof RecoverySummaryProjectionSchema>;
export type GetRecoverySummariesRequest = Static<typeof GetRecoverySummariesRequestSchema>;
export type GetRecoverySummariesResponse = CursorPage<RecoverySummaryProjection>;
export type GetRecoverySummaryResponse = Static<typeof GetRecoverySummaryResponseSchema>;
export type ExecutionStatusKind = Static<typeof ExecutionStatusKindSchema>;
export type ProcedureLane = Static<typeof ProcedureLaneSchema>;
export type ExecutionActivitySummary = Static<typeof ExecutionActivitySummarySchema>;
export type ExecutionRuntimeAction = Static<typeof ExecutionRuntimeActionSchema>;
export type ExecutionRuntimeTokenUsage = Static<typeof ExecutionRuntimeTokenUsageSchema>;
export type ExecutionRuntimeSnapshot = Static<typeof ExecutionRuntimeSnapshotSchema>;
export type ExecutionStatusProjection = Static<typeof ExecutionStatusProjectionSchema>;
export type ActivityProjection = Static<typeof ActivityProjectionSchema>;
export type ActivityEventProjection = Static<typeof ActivityEventProjectionSchema>;
export type ConnectionReadyEventPayload = Static<typeof ConnectionReadyEventPayloadSchema>;
export type QueryInvalidateEventPayload = Static<typeof QueryInvalidateEventPayloadSchema>;
export type ExecutionStatusChangedEventPayload = Static<
  typeof ExecutionStatusChangedEventPayloadSchema
>;
export type ApprovalChangedEventPayload = Static<typeof ApprovalChangedEventPayloadSchema>;
export type ActivityEventSsePayload = Static<typeof ActivityEventSsePayloadSchema>;
export type WorklistChangedEventPayload = Static<typeof WorklistChangedEventPayloadSchema>;
export type TaskUpdatedEventPayload = Static<typeof TaskUpdatedEventPayloadSchema>;
export type TaskDetailUpdatedEventPayload = Static<typeof TaskDetailUpdatedEventPayloadSchema>;
export type ScratchpadUpdatedEventPayload = Static<typeof ScratchpadUpdatedEventPayloadSchema>;
export type ProviderConfigChangedEventPayload = Static<
  typeof ProviderConfigChangedEventPayloadSchema
>;
export type WorkspaceRecoveredEventPayload = Static<typeof WorkspaceRecoveredEventPayloadSchema>;
export type ViewerPath = Static<typeof ViewerPathSchema>;
export type ViewerRepoSnapshot = Static<typeof ViewerRepoSnapshotSchema>;
export type ProjectDocKey = Static<typeof ProjectDocKeySchema>;
export type ViewerUnreadableReason = Static<typeof ViewerUnreadableReasonSchema>;
export type ProjectDocSummaryProjection = Static<typeof ProjectDocSummaryProjectionSchema>;
export type ViewerTreeTextReadBlockedReason = Static<typeof ViewerTreeTextReadBlockedReasonSchema>;
export type ViewerTreeEntryProjection = Static<typeof ViewerTreeEntryProjectionSchema>;
export type ViewerFileContentProjection = Static<typeof ViewerFileContentProjectionSchema>;
export type ViewerFileProjection = Static<typeof ViewerFileProjectionSchema>;
export type GetProjectDocsResponse = Static<typeof GetProjectDocsResponseSchema>;
export type ProjectDocParams = Static<typeof ProjectDocParamsSchema>;
export type GetProjectDocRequest = Static<typeof GetProjectDocRequestSchema>;
export type GetProjectDocResponse = Static<typeof GetProjectDocResponseSchema>;
export type GetViewerTreeRequest = Static<typeof GetViewerTreeRequestSchema>;
export type GetViewerTreeResponse = Static<typeof GetViewerTreeResponseSchema>;
export type GetViewerFileRequest = Static<typeof GetViewerFileRequestSchema>;
export type ViewerAssetVariant = Static<typeof ViewerAssetVariantSchema>;
export type GetViewerAssetRequest = Static<typeof GetViewerAssetRequestSchema>;
export type GetViewerFileResponse = Static<typeof GetViewerFileResponseSchema>;
export type ReferenceDirectoryProjection = Static<typeof ReferenceDirectoryProjectionSchema>;
export type ReferenceTextReadBlockedReason = Static<typeof ReferenceTextReadBlockedReasonSchema>;
export type ReferenceSummaryProjection = Static<typeof ReferenceSummaryProjectionSchema>;
export type ReferenceFileProjection = Static<typeof ReferenceFileProjectionSchema>;
export type GetReferenceFilesRequest = Static<typeof GetReferenceFilesRequestSchema>;
export type GetReferenceFilesResponse = Static<typeof GetReferenceFilesResponseSchema>;
export type UploadReferenceFilePayload = Static<typeof UploadReferenceFilePayloadSchema>;
export type UploadReferenceFileDisposition = Static<typeof UploadReferenceFileDispositionSchema>;
export type UploadReferenceFileResult = Static<typeof UploadReferenceFileResultSchema>;
export type UploadReferenceFileResponse = CommandResponse<
  UploadReferenceFileDisposition,
  UploadReferenceFileResult
>;
export type RefreshReferenceSummariesPayload = Static<
  typeof RefreshReferenceSummariesPayloadSchema
>;
export type RefreshReferenceSummariesDisposition = Static<
  typeof RefreshReferenceSummariesDispositionSchema
>;
export type RefreshReferenceSummariesResult = Static<typeof RefreshReferenceSummariesResultSchema>;
export type RefreshReferenceSummariesResponse = CommandResponse<
  RefreshReferenceSummariesDisposition,
  RefreshReferenceSummariesResult
>;
export type SkillName = Static<typeof SkillNameSchema>;
export type SkillProjection = Static<typeof SkillProjectionSchema>;
export type SkillDetailProjection = Static<typeof SkillDetailProjectionSchema>;
export type GetSkillsResponse = Static<typeof GetSkillsResponseSchema>;
export type GetSkillParams = Static<typeof GetSkillParamsSchema>;
export type GetSkillResponse = Static<typeof GetSkillResponseSchema>;
export type ImportSkillZipPayload = Static<typeof ImportSkillZipPayloadSchema>;
export type ImportSkillZipDisposition = Static<typeof ImportSkillZipDispositionSchema>;
export type ImportSkillZipResult = Static<typeof ImportSkillZipResultSchema>;
export type ImportSkillZipResponse = CommandResponse<
  ImportSkillZipDisposition,
  ImportSkillZipResult
>;
export type DeleteSkillPayload = Static<typeof DeleteSkillPayloadSchema>;
export type DeleteSkillDisposition = Static<typeof DeleteSkillDispositionSchema>;
export type DeleteSkillResponse = CommandResponse<DeleteSkillDisposition>;
export type ArtifactKind = Static<typeof ArtifactKindSchema>;
export type ArtifactStaticManifest = Static<typeof ArtifactStaticManifestSchema>;
export type ArtifactServerManifest = Static<typeof ArtifactServerManifestSchema>;
export type ArtifactManifest = Static<typeof ArtifactManifestSchema>;
export type ArtifactPreviewStatus = Static<typeof ArtifactPreviewStatusSchema>;
export type ArtifactSummaryProjection = Static<typeof ArtifactSummaryProjectionSchema>;
export type ArtifactPreviewProjection = Static<typeof ArtifactPreviewProjectionSchema>;
export type ArtifactProjection = Static<typeof ArtifactProjectionSchema>;
export type GetArtifactsResponse = Static<typeof GetArtifactsResponseSchema>;
export type IssueArtifactPreviewSessionPayload = Static<
  typeof IssueArtifactPreviewSessionPayloadSchema
>;
export type IssueArtifactPreviewSessionDisposition = Static<
  typeof IssueArtifactPreviewSessionDispositionSchema
>;
export type IssueArtifactPreviewSessionResult = Static<
  typeof IssueArtifactPreviewSessionResultSchema
>;
export type IssueArtifactPreviewSessionResponse = CommandResponse<
  IssueArtifactPreviewSessionDisposition,
  IssueArtifactPreviewSessionResult
>;
export type RunSchedulerNowPayload = Static<typeof RunSchedulerNowPayloadSchema>;
export type RunSchedulerNowDisposition = Static<typeof RunSchedulerNowDispositionSchema>;
export type RunSchedulerNowResponse = CommandResponse<RunSchedulerNowDisposition>;
export type RetryTaskPayload = Static<typeof RetryTaskPayloadSchema>;
export type RetryTaskDisposition = Static<typeof RetryTaskDispositionSchema>;
export type RetryTaskResponse = CommandResponse<RetryTaskDisposition>;
export type UpdateProjectDisplayNamePayload = Static<typeof UpdateProjectDisplayNamePayloadSchema>;
export type UpdateProjectDisplayNameDisposition = Static<
  typeof UpdateProjectDisplayNameDispositionSchema
>;
export type UpdateProjectDisplayNameResult = Static<typeof UpdateProjectDisplayNameResultSchema>;
export type UpdateProjectDisplayNameResponse = CommandResponse<
  UpdateProjectDisplayNameDisposition,
  UpdateProjectDisplayNameResult
>;
export type UpdateProjectDescriptionPayload = Static<typeof UpdateProjectDescriptionPayloadSchema>;
export type UpdateProjectDescriptionDisposition = Static<
  typeof UpdateProjectDescriptionDispositionSchema
>;
export type UpdateProjectDescriptionResult = Static<typeof UpdateProjectDescriptionResultSchema>;
export type UpdateProjectDescriptionResponse = CommandResponse<
  UpdateProjectDescriptionDisposition,
  UpdateProjectDescriptionResult
>;
export type InitializeProjectDocsPayload = Static<typeof InitializeProjectDocsPayloadSchema>;
export type InitializeProjectDocsDisposition = Static<
  typeof InitializeProjectDocsDispositionSchema
>;
export type InitializeProjectDocsResult = Static<typeof InitializeProjectDocsResultSchema>;
export type InitializeProjectDocsResponse = CommandResponse<
  InitializeProjectDocsDisposition,
  InitializeProjectDocsResult
>;
export type ContextSyncPayload = Static<typeof ContextSyncPayloadSchema>;
export type ContextSyncDisposition = Static<typeof ContextSyncDispositionSchema>;
export type ContextSyncResult = Static<typeof ContextSyncResultSchema>;
export type ContextSyncResponse = CommandResponse<ContextSyncDisposition, ContextSyncResult>;
export type ContextRef = Static<typeof ContextRefSchema>;
export type HumanInteractionPayload = Static<typeof HumanInteractionPayloadSchema>;
export type HumanRequestPayload = Static<typeof HumanRequestPayloadSchema>;
export type ClarificationRequestPayload = Static<typeof ClarificationRequestPayloadSchema>;
export type RefreshScratchpadDisposition = Static<typeof RefreshScratchpadDispositionSchema>;
export type RefreshScratchpadResult = Static<typeof RefreshScratchpadResultSchema>;
export type SubmitWorklistPayload = Static<typeof SubmitWorklistPayloadSchema>;
export type SubmitWorklistDisposition = Static<typeof SubmitWorklistDispositionSchema>;
export type SubmitWorklistResult = Static<typeof SubmitWorklistResultSchema>;
export type SubmitWorklistResponse = CommandResponse<
  SubmitWorklistDisposition,
  SubmitWorklistResult
>;
export type ClarificationOwnerProjection = Static<typeof ClarificationOwnerProjectionSchema>;
export type ClarificationThreadProjection = Static<typeof ClarificationThreadProjectionSchema>;
export type ClarificationSuccessorRef = Static<typeof ClarificationSuccessorRefSchema>;
export type ClarificationRoundProjection = Static<typeof ClarificationRoundProjectionSchema>;
export type ActiveClarificationProjection = Static<typeof ActiveClarificationProjectionSchema>;
export type ClarificationRoundSummaryProjection = Static<
  typeof ClarificationRoundSummaryProjectionSchema
>;
export type GetClarificationThreadResponse = Static<typeof GetClarificationThreadResponseSchema>;
export type GetClarificationRoundResponse = Static<typeof GetClarificationRoundResponseSchema>;
export type GetClarificationRoundMessagesRequest = Static<
  typeof GetClarificationRoundMessagesRequestSchema
>;
export type GetClarificationRoundMessagesResponse = MessageWindow;
export type SendClarificationRoundMessagePayload = Static<
  typeof SendClarificationRoundMessagePayloadSchema
>;
export type SendClarificationRoundMessageDisposition = Static<
  typeof SendClarificationRoundMessageDispositionSchema
>;
export type SendClarificationRoundMessageResult = Static<
  typeof SendClarificationRoundMessageResultSchema
>;
export type SendClarificationRoundMessageResponse = CommandResponse<
  SendClarificationRoundMessageDisposition,
  SendClarificationRoundMessageResult
>;
export type SubmitClarificationRoundPayload = Static<typeof SubmitClarificationRoundPayloadSchema>;
export type SubmitClarificationRoundDisposition = Static<
  typeof SubmitClarificationRoundDispositionSchema
>;
export type SubmitClarificationRoundResult = Static<typeof SubmitClarificationRoundResultSchema>;
export type SubmitClarificationRoundResponse = CommandResponse<
  SubmitClarificationRoundDisposition,
  SubmitClarificationRoundResult
>;
export type ClarificationChangedEventPayload = Static<
  typeof ClarificationChangedEventPayloadSchema
>;
