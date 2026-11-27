import type { RelayProjectRef } from "@tutti/shared/ids";
import type {
  GetConnectorsResponse,
  SetConnectorPayload,
  SetConnectorResponse,
  ActiveClarificationProjection,
  ChatRequestStatus,
  CurrentWorklistSubmission,
  WorklistSubmissionQuery,
  ActiveApprovalProjection,
  CursorPageRequest,
  DecideApprovalPayload,
  DecideApprovalResponse,
  DeleteSkillPayload,
  DeleteSkillResponse,
  ExecutionStatusProjection,
  GetArtifactsResponse,
  GetCompletedResultResponse,
  CompletedResultFileQuery,
  CompletedResultDownloadStatus,
  GetClarificationRoundMessagesRequest,
  GetClarificationRoundMessagesResponse,
  GetClarificationRoundResponse,
  GetClarificationThreadResponse,
  GetSkillResponse,
  GetSkillsResponse,
  GetMessagesRequest,
  GetProjectDocRequest,
  GetProjectDocResponse,
  GetProjectDocsResponse,
  GetProviderModelsResponse,
  ProjectTimelineResponse,
  GetReferenceFilesRequest,
  GetReferenceFilesResponse,
  GetRecoverySummariesRequest,
  GetRecoverySummariesResponse,
  GetRecoverySummaryResponse,
  GetViewerAssetRequest,
  GetTaskRunResultsResponse,
  GetViewerFileRequest,
  GetViewerFileResponse,
  GetViewerTreeRequest,
  GetViewerTreeResponse,
  InitializeProjectDocsPayload,
  InitializeProjectDocsResponse,
  ImportSkillZipPayload,
  ImportSkillZipResponse,
  MarkReadPayload,
  MarkReadResponse,
  MessageWindow,
  ProjectDocKey,
  ProviderConfigProjection,
  ProviderUsageProjection,
  ReadStateSummaryProjection,
  RefreshReferenceSummariesPayload,
  RefreshReferenceSummariesResponse,
  RunSchedulerNowPayload,
  RunSchedulerNowResponse,
  RetryTaskPayload,
  RetryTaskResponse,
  ScratchpadProjection,
  SendClarificationRoundMessagePayload,
  SendClarificationRoundMessageResponse,
  SendMainChatMessagePayload,
  SendMainChatMessageResponse,
  SubmitClarificationRoundPayload,
  SubmitClarificationRoundResponse,
  SubmitWorklistPayload,
  SubmitWorklistResponse,
  TaskDetailProjection,
  TaskProjection,
  UploadReferenceFilePayload,
  UploadReferenceFileResponse,
  UpdateProjectDescriptionPayload,
  UpdateProjectDescriptionResponse,
  UpdateProjectDisplayNamePayload,
  UpdateProjectDisplayNameResponse,
  UpdateProviderDefaultModelPayload,
  UpdateProviderDefaultModelResponse,
  ContextSyncPayload,
  ContextSyncResponse,
  WorklistProjection,
} from "@tutti/shared/schemas/api";

import { createCommandEnvelope, type CreateCommandEnvelopeOptions } from "./commands.js";
import {
  connectWorkspaceEvents,
  workspaceEventsUrl,
  type ConnectWorkspaceEventsOptions,
  type WorkspaceEventsConnection,
} from "./events.js";
import { requestJson, type ApiClientTransport } from "./http.js";
import { parseChatRequestStatus, parseWorklistSubmission } from "./request-status.js";
import type { TuttiApiClientOptions } from "./relay.js";
import type { HostBootstrapResponse, HostSessionResponse, HostWorkspaceResponse } from "./types.js";
import {
  appendQueryParams,
  hostProjectApiPath,
  hostProjectApiUrl,
  joinApiUrl,
  type QueryParams,
} from "./url.js";

export type HostProjectApiClientOptions = ApiClientTransport;

export type RelayHostProjectApiClientOptions = TuttiApiClientOptions & {
  relayProjectRef: RelayProjectRef;
};

export type HostProjectApiClient = {
  getSession: () => Promise<HostSessionResponse>;
  getWorkspace: () => Promise<HostWorkspaceResponse>;
  getBootstrap: () => Promise<HostBootstrapResponse>;
  getProviderConfig: () => Promise<ProviderConfigProjection>;
  getProviderModels: () => Promise<GetProviderModelsResponse>;
  updateProviderDefaultModel: (
    payload: UpdateProviderDefaultModelPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<UpdateProviderDefaultModelResponse>;
  getProviderUsage: () => Promise<ProviderUsageProjection>;
  getProjectTimeline: () => Promise<ProjectTimelineResponse>;
  updateProjectDisplayName: (
    payload: UpdateProjectDisplayNamePayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<UpdateProjectDisplayNameResponse>;
  updateProjectDescription: (
    payload: UpdateProjectDescriptionPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<UpdateProjectDescriptionResponse>;
  getReadState: (signal?: AbortSignal) => Promise<ReadStateSummaryProjection>;
  markRead: (
    payload: MarkReadPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<MarkReadResponse>;
  getMessages: (query?: GetMessagesRequest) => Promise<MessageWindow>;
  getChatRequestStatus: (messageId: string, signal?: AbortSignal) => Promise<ChatRequestStatus>;
  getWorklistSubmission: (
    query?: WorklistSubmissionQuery,
    signal?: AbortSignal,
  ) => Promise<CurrentWorklistSubmission>;
  sendMainChatMessage: (
    payload: SendMainChatMessagePayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<SendMainChatMessageResponse>;
  getScratchpad: () => Promise<ScratchpadProjection>;
  getWorklist: () => Promise<WorklistProjection>;
  submitWorklist: (
    payload?: SubmitWorklistPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<SubmitWorklistResponse>;
  getActiveApproval: () => Promise<ActiveApprovalProjection>;
  decideApproval: (
    approvalId: string,
    payload: DecideApprovalPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<DecideApprovalResponse>;
  getActiveClarification: () => Promise<ActiveClarificationProjection>;
  getClarificationThread: (threadId: string) => Promise<GetClarificationThreadResponse>;
  getClarificationRound: (roundId: string) => Promise<GetClarificationRoundResponse>;
  getClarificationRoundMessages: (
    roundId: string,
    query?: GetClarificationRoundMessagesRequest,
  ) => Promise<GetClarificationRoundMessagesResponse>;
  sendClarificationRoundMessage: (
    roundId: string,
    payload: SendClarificationRoundMessagePayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<SendClarificationRoundMessageResponse>;
  submitClarificationRound: (
    roundId: string,
    payload?: SubmitClarificationRoundPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<SubmitClarificationRoundResponse>;
  getTask: (taskId: string) => Promise<TaskProjection>;
  getTaskDetail: (taskId: string) => Promise<TaskDetailProjection>;
  getTaskRunResults: (
    taskId: string,
    query?: CursorPageRequest,
  ) => Promise<GetTaskRunResultsResponse>;
  getRecoverySummaries: (
    query?: GetRecoverySummariesRequest,
  ) => Promise<GetRecoverySummariesResponse>;
  getRecoverySummary: (recoveryId: string) => Promise<GetRecoverySummaryResponse>;
  getExecutionStatus: (signal?: AbortSignal) => Promise<ExecutionStatusProjection>;
  getArtifacts: () => Promise<GetArtifactsResponse>;
  getCompletedResult: (resultId?: string, request?: { cursor?: string }) => Promise<GetCompletedResultResponse>;
  completedResultFileUrl: (query: CompletedResultFileQuery) => string;
  prepareCompletedResultDownload: (
    query: CompletedResultFileQuery,
    signal?: AbortSignal,
  ) => Promise<CompletedResultDownloadStatus>;
  getCompletedResultDownload: (
    query: CompletedResultFileQuery,
    signal?: AbortSignal,
  ) => Promise<CompletedResultDownloadStatus>;
  completedResultDownloadUrl: (query: CompletedResultFileQuery) => string;
  renewArtifactPreviewLease: () => Promise<void>;
  runSchedulerNow: (
    payload?: RunSchedulerNowPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<RunSchedulerNowResponse>;
  retryTask: (
    taskId: string,
    payload: RetryTaskPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<RetryTaskResponse>;
  getProjectDocs: () => Promise<GetProjectDocsResponse>;
  getProjectDoc: (
    docKey: ProjectDocKey,
    query?: GetProjectDocRequest,
  ) => Promise<GetProjectDocResponse>;
  getViewerTree: (query?: GetViewerTreeRequest) => Promise<GetViewerTreeResponse>;
  getViewerFile: (query: GetViewerFileRequest) => Promise<GetViewerFileResponse>;
  viewerAssetUrl: (query: GetViewerAssetRequest) => string;
  getReferenceFiles: (query?: GetReferenceFilesRequest) => Promise<GetReferenceFilesResponse>;
  uploadReferenceFile: (
    payload: UploadReferenceFilePayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<UploadReferenceFileResponse>;
  refreshReferenceSummaries: (
    payload?: RefreshReferenceSummariesPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<RefreshReferenceSummariesResponse>;
  getConnectors: (signal?: AbortSignal) => Promise<GetConnectorsResponse>;
  setConnector: (
    payload: SetConnectorPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<SetConnectorResponse>;
  getSkills: () => Promise<GetSkillsResponse>;
  getSkill: (skillName: string) => Promise<GetSkillResponse>;
  importSkillZip: (
    payload: ImportSkillZipPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<ImportSkillZipResponse>;
  deleteSkill: (
    payload: DeleteSkillPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<DeleteSkillResponse>;
  initializeProjectDocs: (
    payload?: InitializeProjectDocsPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<InitializeProjectDocsResponse>;
  contextSync: (
    payload?: ContextSyncPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<ContextSyncResponse>;
  eventsUrl: (options?: { after?: string }) => string;
  connectEvents: (
    options?: Omit<ConnectWorkspaceEventsOptions, "url">,
  ) => WorkspaceEventsConnection;
};

function relayHostProjectTransport(options: RelayHostProjectApiClientOptions): ApiClientTransport {
  return {
    baseUrl: hostProjectApiUrl(options.relayBaseUrl, options.relayProjectRef),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.credentials === undefined ? {} : { credentials: options.credentials }),
    ...(options.headers === undefined ? {} : { headers: options.headers }),
  };
}

function queryFromRequest(
  query:
    | GetMessagesRequest
    | CursorPageRequest
    | GetClarificationRoundMessagesRequest
    | GetProjectDocRequest
    | GetViewerTreeRequest
    | GetViewerAssetRequest
    | GetViewerFileRequest
    | GetReferenceFilesRequest,
): QueryParams {
  return query;
}

export function createHostProjectApiClient(
  options: HostProjectApiClientOptions,
): HostProjectApiClient {
  const eventsBaseUrl = `${options.baseUrl.replace(/\/+$/u, "")}/events`;

  return {
    getSession: () => requestJson<HostSessionResponse>(options, "/session"),
    getWorkspace: () => requestJson<HostWorkspaceResponse>(options, "/workspace"),
    getBootstrap: () => requestJson<HostBootstrapResponse>(options, "/bootstrap"),
    getProviderConfig: () => requestJson<ProviderConfigProjection>(options, "/provider/config"),
    getProviderModels: () => requestJson<GetProviderModelsResponse>(options, "/provider/models"),
    updateProviderDefaultModel: (payload, commandOptions) =>
      requestJson<UpdateProviderDefaultModelResponse>(options, "/provider/default-model", {
        method: "POST",
        body: createCommandEnvelope(payload, commandOptions),
      }),
    getProviderUsage: () => requestJson<ProviderUsageProjection>(options, "/provider/usage"),
    getProjectTimeline: () => requestJson<ProjectTimelineResponse>(options, "/project-timeline"),
    updateProjectDisplayName: (payload, commandOptions) =>
      requestJson<UpdateProjectDisplayNameResponse>(options, "/workspace/project-display-name", {
        method: "POST",
        body: createCommandEnvelope(payload, commandOptions),
      }),
    updateProjectDescription: (payload, commandOptions) =>
      requestJson<UpdateProjectDescriptionResponse>(options, "/workspace/project-description", {
        method: "POST",
        body: createCommandEnvelope(payload, commandOptions),
      }),
    getReadState: (signal) =>
      requestJson<ReadStateSummaryProjection>(options, "/read-state", {
        ...(signal ? { signal } : {}),
      }),
    markRead: (payload, commandOptions) =>
      requestJson<MarkReadResponse>(options, "/read-state/mark-read", {
        method: "POST",
        body: createCommandEnvelope(payload, commandOptions),
      }),
    getMessages: (query) =>
      requestJson<MessageWindow>(options, "/messages", {
        ...(query === undefined ? {} : { query: queryFromRequest(query) }),
      }),
    getChatRequestStatus: async (messageId, signal) =>
      parseChatRequestStatus(
        await requestJson(options, `/chat-requests/${encodeURIComponent(messageId)}`, {
          requireJsonResponse: true,
          ...(signal === undefined ? {} : { signal }),
        }),
        messageId,
      ),
    sendMainChatMessage: (payload, commandOptions) =>
      requestJson<SendMainChatMessageResponse>(options, "/messages", {
        method: "POST",
        body: createCommandEnvelope(payload, commandOptions),
      }),
    getScratchpad: () => requestJson<ScratchpadProjection>(options, "/scratchpad"),
    getWorklist: () => requestJson<WorklistProjection>(options, "/worklist"),
    getWorklistSubmission: async (query = {}, signal) =>
      parseWorklistSubmission(
        await requestJson(options, "/worklist/submission", {
          query,
          requireJsonResponse: true,
          ...(signal === undefined ? {} : { signal }),
        }),
        query.workflow_ref,
      ),
    submitWorklist: (payload = {}, commandOptions) =>
      requestJson<SubmitWorklistResponse>(options, "/worklist/submit", {
        method: "POST",
        body: createCommandEnvelope(payload, commandOptions),
      }),
    getActiveApproval: () => requestJson<ActiveApprovalProjection>(options, "/approvals/active"),
    decideApproval: (approvalId, payload, commandOptions) =>
      requestJson<DecideApprovalResponse>(
        options,
        `/approvals/${encodeURIComponent(approvalId)}/decide`,
        {
          method: "POST",
          body: createCommandEnvelope(payload, commandOptions),
        },
      ),
    getActiveClarification: () =>
      requestJson<ActiveClarificationProjection>(options, "/clarifications/active"),
    getClarificationThread: (threadId) =>
      requestJson<GetClarificationThreadResponse>(
        options,
        `/clarifications/${encodeURIComponent(threadId)}`,
      ),
    getClarificationRound: (roundId) =>
      requestJson<GetClarificationRoundResponse>(
        options,
        `/clarifications/rounds/${encodeURIComponent(roundId)}`,
      ),
    getClarificationRoundMessages: (roundId, query) =>
      requestJson<GetClarificationRoundMessagesResponse>(
        options,
        `/clarifications/rounds/${encodeURIComponent(roundId)}/messages`,
        { ...(query === undefined ? {} : { query: queryFromRequest(query) }) },
      ),
    sendClarificationRoundMessage: (roundId, payload, commandOptions) =>
      requestJson<SendClarificationRoundMessageResponse>(
        options,
        `/clarifications/rounds/${encodeURIComponent(roundId)}/messages`,
        {
          method: "POST",
          body: createCommandEnvelope(payload, commandOptions),
        },
      ),
    submitClarificationRound: (roundId, payload = {}, commandOptions) =>
      requestJson<SubmitClarificationRoundResponse>(
        options,
        `/clarifications/rounds/${encodeURIComponent(roundId)}/submit`,
        {
          method: "POST",
          body: createCommandEnvelope(payload, commandOptions),
        },
      ),
    getTask: (taskId) =>
      requestJson<TaskProjection>(options, `/tasks/${encodeURIComponent(taskId)}`),
    getTaskDetail: (taskId) =>
      requestJson<TaskDetailProjection>(options, `/tasks/${encodeURIComponent(taskId)}/detail`),
    getTaskRunResults: (taskId, query) =>
      requestJson<GetTaskRunResultsResponse>(
        options,
        `/tasks/${encodeURIComponent(taskId)}/run-results`,
        { ...(query === undefined ? {} : { query: queryFromRequest(query) }) },
      ),
    getRecoverySummaries: (query) =>
      requestJson<GetRecoverySummariesResponse>(options, "/recovery-summaries", {
        ...(query === undefined ? {} : { query: queryFromRequest(query) }),
      }),
    getRecoverySummary: (recoveryId) =>
      requestJson<GetRecoverySummaryResponse>(
        options,
        `/recovery-summaries/${encodeURIComponent(recoveryId)}`,
      ),
    getExecutionStatus: (signal) =>
      requestJson<ExecutionStatusProjection>(options, "/execution-status", {
        ...(signal ? { signal } : {}),
      }),
    getArtifacts: () => requestJson<GetArtifactsResponse>(options, "/artifacts"),
    getCompletedResult: (resultId, request = {}) =>
      requestJson<GetCompletedResultResponse>(options, "/artifacts/results", {
        query: { ...(resultId ? { result_id: resultId } : {}), ...request },
      }),
    prepareCompletedResultDownload: (query, signal) =>
      requestJson(options, "/artifacts/results/download", {
        method: "POST",
        body: query,
        ...(signal ? { signal } : {}),
      }),
    getCompletedResultDownload: (query, signal) =>
      requestJson(options, "/artifacts/results/download", {
        query: queryFromRequest(query),
        ...(signal ? { signal } : {}),
      }),
    completedResultDownloadUrl: (query) =>
      appendQueryParams(
        joinApiUrl(options.baseUrl, "/artifacts/results/download/file"),
        queryFromRequest(query),
      ),
    completedResultFileUrl: (query) =>
      appendQueryParams(
        joinApiUrl(options.baseUrl, "/artifacts/results/file"),
        queryFromRequest(query),
      ),
    renewArtifactPreviewLease: () =>
      requestJson<void>(options, "/artifacts/preview/lease", {
        method: "POST",
      }),
    runSchedulerNow: (payload = {}, commandOptions) =>
      requestJson<RunSchedulerNowResponse>(options, "/scheduler/run-now", {
        method: "POST",
        body: createCommandEnvelope(payload, commandOptions),
      }),
    retryTask: (taskId, payload, commandOptions) =>
      requestJson<RetryTaskResponse>(options, `/tasks/${encodeURIComponent(taskId)}/retry`, {
        method: "POST",
        body: createCommandEnvelope(payload, commandOptions),
      }),
    getProjectDocs: () => requestJson<GetProjectDocsResponse>(options, "/viewer/project-docs"),
    getProjectDoc: (docKey, query) =>
      requestJson<GetProjectDocResponse>(
        options,
        `/viewer/project-docs/${encodeURIComponent(docKey)}`,
        { ...(query === undefined ? {} : { query: queryFromRequest(query) }) },
      ),
    getViewerTree: (query) =>
      requestJson<GetViewerTreeResponse>(options, "/viewer/tree", {
        ...(query === undefined ? {} : { query: queryFromRequest(query) }),
      }),
    getViewerFile: (query) =>
      requestJson<GetViewerFileResponse>(options, "/viewer/files", {
        query: queryFromRequest(query),
      }),
    viewerAssetUrl: (query) =>
      appendQueryParams(joinApiUrl(options.baseUrl, "/viewer/assets"), queryFromRequest(query)),
    getReferenceFiles: (query) =>
      requestJson<GetReferenceFilesResponse>(options, "/references/files", {
        ...(query === undefined ? {} : { query: queryFromRequest(query) }),
      }),
    uploadReferenceFile: (payload, commandOptions) =>
      requestJson<UploadReferenceFileResponse>(options, "/references/files", {
        method: "POST",
        body: createCommandEnvelope(payload, commandOptions),
      }),
    refreshReferenceSummaries: (payload = {}, commandOptions) =>
      requestJson<RefreshReferenceSummariesResponse>(options, "/references/summaries/refresh", {
        method: "POST",
        body: createCommandEnvelope(payload, commandOptions),
      }),
    getConnectors: (signal) =>
      requestJson<GetConnectorsResponse>(options, "/connectors", { ...(signal ? { signal } : {}) }),
    setConnector: (payload, commandOptions) =>
      requestJson<SetConnectorResponse>(options, "/connectors/set", {
        method: "POST",
        body: createCommandEnvelope(payload, commandOptions),
      }),
    getSkills: () => requestJson<GetSkillsResponse>(options, "/skills"),
    getSkill: (skillName) =>
      requestJson<GetSkillResponse>(options, `/skills/${encodeURIComponent(skillName)}`),
    importSkillZip: (payload, commandOptions) =>
      requestJson<ImportSkillZipResponse>(options, "/skills/import", {
        method: "POST",
        body: createCommandEnvelope(payload, commandOptions),
      }),
    deleteSkill: (payload, commandOptions) =>
      requestJson<DeleteSkillResponse>(options, "/skills/delete", {
        method: "POST",
        body: createCommandEnvelope(payload, commandOptions),
      }),
    initializeProjectDocs: (payload = {}, commandOptions) =>
      requestJson<InitializeProjectDocsResponse>(options, "/viewer/project-docs/init", {
        method: "POST",
        body: createCommandEnvelope(payload, commandOptions),
      }),
    contextSync: (payload = {}, commandOptions) =>
      requestJson<ContextSyncResponse>(options, "/viewer/project-docs/context-sync", {
        method: "POST",
        body: createCommandEnvelope(payload, commandOptions),
      }),
    eventsUrl: (eventOptions) => workspaceEventsUrl(eventsBaseUrl, eventOptions?.after),
    connectEvents: (eventOptions = {}) =>
      connectWorkspaceEvents({
        ...eventOptions,
        url: eventsBaseUrl,
      }),
  };
}

export function createHostProjectApiClientFromRelay(
  options: RelayHostProjectApiClientOptions,
): HostProjectApiClient {
  return createHostProjectApiClient(relayHostProjectTransport(options));
}

export function getHostBootstrap(
  options: TuttiApiClientOptions,
  relayProjectRef: RelayProjectRef,
): Promise<HostBootstrapResponse> {
  return createHostProjectApiClientFromRelay({ ...options, relayProjectRef }).getBootstrap();
}

export function hostEventsUrl(
  options: TuttiApiClientOptions,
  relayProjectRef: RelayProjectRef,
  after?: string,
): string {
  return workspaceEventsUrl(
    hostProjectApiUrl(options.relayBaseUrl, relayProjectRef, "/events"),
    after,
  );
}

export { hostProjectApiPath, hostProjectApiUrl };
