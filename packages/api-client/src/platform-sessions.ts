import type {
  ApprovalRequestId,
  ClarificationRoundRef,
  RelayProjectRef,
  TaskId,
} from "@tutti/shared/ids";
import {
  isFeishuConnectionProjection,
  isFeishuConnectionBootstrap,
  type FeishuConnectionProjection,
  type FeishuConnectionBootstrap,
  type FeishuConnectionSubmitBody,
} from "@tutti/shared/schemas/api";
import {
  FEISHU_DIAGNOSTIC_ID_HEADER,
  FEISHU_WEB_RELEASE_HEADER,
  isFeishuRequestDiagnostics,
  type FeishuRequestDiagnostics,
} from "@tutti/shared/utils";
import type {
  ExternalReferenceList,
  ChatRequestStatus,
  CurrentWorklistSubmission,
  WorklistSubmissionQuery,
  ReferenceAuthorization,
  ExternalReferenceDescriptor,
  FeishuBrowserHandoffResponse,
  ActiveApprovalProjection,
  ActiveClarificationProjection,
  DecideApprovalPayload,
  DecideApprovalResponse,
  ExecutionStatusProjection,
  FeishuPlatformSessionBootstrapResponse,
  FeishuPlatformSessionProjection,
  FeishuDocumentAuthorizationBootstrapResponse,
  FeishuDocumentAuthorizationProfile,
  FeishuDocumentAuthorizationProjection,
  FeishuDocumentSource,
  FeishuDocumentSources,
  GetArtifactsResponse,
  GetCompletedResultResponse,
  CompletedResultFileQuery,
  CompletedResultDownloadStatus,
  GetClarificationRoundMessagesResponse,
  GetReferenceFilesResponse,
  GetSkillsResponse,
  GetSkillResponse,
  ProjectTimelineResponse,
  GetTaskRunResultsResponse,
  GetViewerAssetRequest,
  GetViewerFileResponse,
  IssueArtifactPreviewSessionPayload,
  IssueArtifactPreviewSessionResponse,
  RetryTaskPayload,
  RetryTaskResponse,
  RefreshReferenceSummariesResponse,
  ScratchpadProjection,
  SendClarificationRoundMessagePayload,
  SendClarificationRoundMessageResponse,
  SubmitClarificationRoundPayload,
  SubmitClarificationRoundResponse,
  SubmitWorklistPayload,
  SubmitWorklistResponse,
  TaskDetailProjection,
  WorklistProjection,
} from "@tutti/shared/schemas/api";

import { createCommandEnvelope, type CreateCommandEnvelopeOptions } from "./commands.js";
import { TuttiApiError } from "./errors.js";
import { parseChatRequestStatus, parseWorklistSubmission } from "./request-status.js";
import {
  connectWorkspaceEvents,
  workspaceEventsUrl,
  type ConnectWorkspaceEventsOptions,
  type WorkspaceEventsConnection,
} from "./events.js";
import { requestJson, type ApiClientTransport, type RequestJsonOptions } from "./http.js";
import type { TuttiApiClientOptions } from "./relay.js";
import type { HostBootstrapResponse } from "./types.js";
import {
  appendQueryParams,
  feishuHostProjectApiPath,
  feishuPlatformSessionApiPath,
  joinApiUrl,
} from "./url.js";

type PlatformSessionRequestOptions = {
  signal?: AbortSignal;
  diagnostics?: FeishuRequestDiagnostics;
};

/** Group navigation/authentication, not a Host or Standalone session client. */
export function createFeishuConnectionClient(options: TuttiApiClientOptions) {
  async function request(
    action: "resolve" | "bootstrap" | "connect",
    body: unknown,
    input: PlatformSessionRequestOptions = {},
  ) {
    const result = await requestFeishuJson<unknown>(
      transport(options),
      `/api/v1/platform-sessions/feishu/connections/${action}`,
      {
        method: "POST",
        body,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        ...diagnosticRequestOptions(input.diagnostics),
      },
    );
    if (
      !(action === "bootstrap"
        ? isFeishuConnectionBootstrap(result)
        : isFeishuConnectionProjection(result))
    )
      throw new TuttiApiError({
        message: "Unexpected connection response",
        code: "response_parse_error",
        statusCode: 200,
        retryable: true,
        details: { reason_code: "invalid_connection_response" },
      });
    return result;
  }
  return {
    resolve: async (entryRef: string, input?: PlatformSessionRequestOptions) =>
      (await request("resolve", { entry_ref: entryRef }, input)) as FeishuConnectionProjection,
    bootstrap: async (entryRef: string, input?: PlatformSessionRequestOptions) =>
      (await request("bootstrap", { entry_ref: entryRef }, input)) as FeishuConnectionBootstrap,
    connect: async (body: FeishuConnectionSubmitBody, input?: PlatformSessionRequestOptions) =>
      (await request("connect", body, input)) as FeishuConnectionProjection,
  };
}

export type FeishuTaskRunResultsQuery = {
  limit?: number;
};

export type FeishuViewerFileQuery = {
  path: string;
};

export type FeishuViewerAssetQuery = Omit<GetViewerAssetRequest, "variant"> & {
  variant: "thumbnail" | "preview";
};

export type FeishuProjectReadClient = {
  getSkills: (request?: PlatformSessionRequestOptions) => Promise<GetSkillsResponse>;
  getSkill: (
    skillName: string,
    request?: PlatformSessionRequestOptions,
  ) => Promise<GetSkillResponse>;
  getProjectTimeline: (request?: PlatformSessionRequestOptions) => Promise<ProjectTimelineResponse>;
  eventsUrl: (options?: { after?: string }) => string;
  connectEvents: (
    options?: Omit<ConnectWorkspaceEventsOptions, "url">,
  ) => WorkspaceEventsConnection;
  getBootstrap: (request?: PlatformSessionRequestOptions) => Promise<HostBootstrapResponse>;
  getScratchpad: (request?: PlatformSessionRequestOptions) => Promise<ScratchpadProjection>;
  getWorklist: (request?: PlatformSessionRequestOptions) => Promise<WorklistProjection>;
  getExecutionStatus: (
    request?: PlatformSessionRequestOptions,
  ) => Promise<ExecutionStatusProjection>;
  getArtifacts: (request?: PlatformSessionRequestOptions) => Promise<GetArtifactsResponse>;
  getCompletedResult: (
    resultId?: string,
    request?: PlatformSessionRequestOptions & { cursor?: string },
  ) => Promise<GetCompletedResultResponse>;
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
  renewArtifactPreviewLease: (request?: PlatformSessionRequestOptions) => Promise<void>;
  getReferenceFiles: (
    request?: PlatformSessionRequestOptions,
  ) => Promise<GetReferenceFilesResponse>;
  getViewerFile: (
    query: FeishuViewerFileQuery,
    request?: PlatformSessionRequestOptions,
  ) => Promise<GetViewerFileResponse>;
  viewerAssetUrl: (query: FeishuViewerAssetQuery) => string;
  getTaskDetail: (
    taskId: TaskId,
    request?: PlatformSessionRequestOptions,
  ) => Promise<TaskDetailProjection>;
  getTaskRunResults: (
    taskId: TaskId,
    query?: FeishuTaskRunResultsQuery,
    request?: PlatformSessionRequestOptions,
  ) => Promise<GetTaskRunResultsResponse>;
};

export type FeishuProjectClient = FeishuProjectReadClient & {
  getWorklistSubmission: (
    query?: WorklistSubmissionQuery,
    request?: PlatformSessionRequestOptions,
  ) => Promise<CurrentWorklistSubmission>;
  getChatRequestStatus: (
    messageId: string,
    request?: PlatformSessionRequestOptions,
  ) => Promise<ChatRequestStatus>;
  retryReferenceSummary: (
    path: string,
    commandOptions?: CreateCommandEnvelopeOptions,
    request?: PlatformSessionRequestOptions,
  ) => Promise<RefreshReferenceSummariesResponse>;
  issueArtifactPreviewSession: (
    payload?: IssueArtifactPreviewSessionPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
    request?: PlatformSessionRequestOptions,
  ) => Promise<IssueArtifactPreviewSessionResponse>;
  getActiveClarification: (
    request?: PlatformSessionRequestOptions,
  ) => Promise<ActiveClarificationProjection>;
  getClarificationRoundMessages: (
    roundId: ClarificationRoundRef,
    request?: PlatformSessionRequestOptions,
  ) => Promise<GetClarificationRoundMessagesResponse>;
  sendClarificationRoundMessage: (
    roundId: ClarificationRoundRef,
    payload: SendClarificationRoundMessagePayload,
    commandOptions?: CreateCommandEnvelopeOptions,
    request?: PlatformSessionRequestOptions,
  ) => Promise<SendClarificationRoundMessageResponse>;
  submitClarificationRound: (
    roundId: ClarificationRoundRef,
    payload?: SubmitClarificationRoundPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
    request?: PlatformSessionRequestOptions,
  ) => Promise<SubmitClarificationRoundResponse>;
  getActiveApproval: (request?: PlatformSessionRequestOptions) => Promise<ActiveApprovalProjection>;
  decideApproval: (
    approvalId: ApprovalRequestId,
    payload: DecideApprovalPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
    request?: PlatformSessionRequestOptions,
  ) => Promise<DecideApprovalResponse>;
  submitWorklist: (
    payload?: SubmitWorklistPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
    request?: PlatformSessionRequestOptions,
  ) => Promise<SubmitWorklistResponse>;
  retryTask: (
    taskId: TaskId,
    payload: RetryTaskPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
    request?: PlatformSessionRequestOptions,
  ) => Promise<RetryTaskResponse>;
};

function transport(options: TuttiApiClientOptions) {
  return {
    baseUrl: options.relayBaseUrl,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.credentials === undefined ? {} : { credentials: options.credentials }),
    ...(options.headers === undefined ? {} : { headers: options.headers }),
  };
}

export function createFeishuExternalReferencesClient(
  options: TuttiApiClientOptions,
  relayProjectRef: RelayProjectRef,
) {
  const request = <T>(body: unknown, input: PlatformSessionRequestOptions = {}) =>
    requestFeishuJson<T>(
      transport(options),
      feishuPlatformSessionApiPath(relayProjectRef, "/external-references"),
      {
        ...(body === undefined ? {} : { method: "POST", body }),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        ...diagnosticRequestOptions(input.diagnostics),
      },
    );
  return {
    authorization: (authorizationRef: string, input?: PlatformSessionRequestOptions) =>
      request<ReferenceAuthorization>({ authorization_ref: authorizationRef }, input),
    list: (input?: PlatformSessionRequestOptions) =>
      request<ExternalReferenceList>(undefined, input),
    register: (documentUrl: string, input?: PlatformSessionRequestOptions) =>
      request<ExternalReferenceDescriptor>({ document_url: documentUrl }, input),
    confirm: (submissionRef: string, input?: PlatformSessionRequestOptions) =>
      request<ExternalReferenceDescriptor>({ submission_ref: submissionRef }, input),
  };
}

/** Integration control projection, deliberately separate from the Host project client. */
export function createFeishuDocumentsClient(
  options: TuttiApiClientOptions,
  relayProjectRef: RelayProjectRef,
) {
  const request = <T>(path: string, body: unknown, input: PlatformSessionRequestOptions = {}) =>
    requestFeishuJson<T>(
      transport(options),
      feishuPlatformSessionApiPath(relayProjectRef, `/documents${path}`),
      {
        ...(body === undefined ? {} : { method: "POST", body }),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        ...diagnosticRequestOptions(input.diagnostics),
      },
    );
  return {
    list: (input?: PlatformSessionRequestOptions) =>
      request<FeishuDocumentSources>("", undefined, input),
    connect: (documentUrl: string, input?: PlatformSessionRequestOptions) =>
      request<FeishuDocumentSource>("", { document_url: documentUrl }, input),
    refresh: (
      sourceRef: string,
      expectedUpdatedAt: string,
      input?: PlatformSessionRequestOptions,
    ) =>
      request<FeishuDocumentSource>(
        `/${encodeURIComponent(sourceRef)}/refresh`,
        { expected_updated_at: expectedUpdatedAt },
        input,
      ),
  };
}

async function requestFeishuJson<T>(
  requestTransport: ApiClientTransport,
  path: string,
  request: RequestJsonOptions,
): Promise<T> {
  const value = await requestJson<unknown>(requestTransport, path, {
    ...request,
    requireJsonResponse: true,
  });
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TuttiApiError({
      message: "The response JSON had an unexpected type",
      statusCode: 200,
      code: "unexpected_type_error",
      retryable: true,
      details: { reason_code: "unexpected_json_type" },
    });
  }
  return value as T;
}

function requestFeishuHostProjection<T>(
  options: TuttiApiClientOptions,
  relayProjectRef: RelayProjectRef,
  path: string,
  request: PlatformSessionRequestOptions = {},
): Promise<T> {
  return requestFeishuJson<T>(transport(options), feishuHostProjectApiPath(relayProjectRef, path), {
    ...(request.signal === undefined ? {} : { signal: request.signal }),
    ...diagnosticRequestOptions(request.diagnostics),
  });
}

function requestFeishuHostCommand<T>(
  options: TuttiApiClientOptions,
  relayProjectRef: RelayProjectRef,
  path: string,
  body: unknown,
  request: PlatformSessionRequestOptions = {},
): Promise<T> {
  return requestFeishuJson<T>(transport(options), feishuHostProjectApiPath(relayProjectRef, path), {
    method: "POST",
    body,
    ...(request.signal === undefined ? {} : { signal: request.signal }),
    ...diagnosticRequestOptions(request.diagnostics),
  });
}

function requestFeishuHostNoContentCommand(
  options: TuttiApiClientOptions,
  relayProjectRef: RelayProjectRef,
  path: string,
  request: PlatformSessionRequestOptions = {},
): Promise<void> {
  return requestJson<void>(transport(options), feishuHostProjectApiPath(relayProjectRef, path), {
    method: "POST",
    ...(request.signal === undefined ? {} : { signal: request.signal }),
    ...diagnosticRequestOptions(request.diagnostics),
  });
}

function diagnosticRequestOptions(diagnostics: FeishuRequestDiagnostics | undefined): {
  headers?: Record<string, string>;
} {
  if (diagnostics === undefined) {
    return {};
  }
  if (!isFeishuRequestDiagnostics(diagnostics)) {
    throw new TypeError("Feishu request diagnostics are invalid");
  }
  return {
    headers: {
      [FEISHU_DIAGNOSTIC_ID_HEADER]: diagnostics.diagnosticId,
      [FEISHU_WEB_RELEASE_HEADER]: diagnostics.webRelease,
    },
  };
}

function withDefaultDiagnostics(
  request: PlatformSessionRequestOptions,
  diagnostics: FeishuRequestDiagnostics | undefined,
): PlatformSessionRequestOptions {
  const resolved = request.diagnostics ?? diagnostics;
  return resolved === undefined ? request : { ...request, diagnostics: resolved };
}

export function createFeishuProjectReadClient(
  options: TuttiApiClientOptions,
  relayProjectRef: RelayProjectRef,
  diagnostics?: FeishuRequestDiagnostics,
): FeishuProjectReadClient {
  const eventsBaseUrl = joinApiUrl(
    options.relayBaseUrl,
    feishuHostProjectApiPath(relayProjectRef, "/events"),
  );
  return {
    eventsUrl: (eventOptions = {}) => workspaceEventsUrl(eventsBaseUrl, eventOptions.after),
    connectEvents: (eventOptions = {}) =>
      connectWorkspaceEvents({ ...eventOptions, url: eventsBaseUrl }),
    getBootstrap: (request = {}) =>
      requestFeishuHostProjection(
        options,
        relayProjectRef,
        "/bootstrap",
        withDefaultDiagnostics(request, diagnostics),
      ),
    getSkills: (request = {}) =>
      requestFeishuHostProjection(
        options,
        relayProjectRef,
        "/skills",
        withDefaultDiagnostics(request, diagnostics),
      ),
    getSkill: (skillName, request = {}) =>
      requestFeishuHostProjection(
        options,
        relayProjectRef,
        `/skills/${encodeURIComponent(skillName)}`,
        withDefaultDiagnostics(request, diagnostics),
      ),
    getProjectTimeline: (request = {}) =>
      requestFeishuHostProjection(
        options,
        relayProjectRef,
        "/project-timeline",
        withDefaultDiagnostics(request, diagnostics),
      ),
    getScratchpad: (request = {}) =>
      requestFeishuHostProjection(
        options,
        relayProjectRef,
        "/scratchpad",
        withDefaultDiagnostics(request, diagnostics),
      ),
    getWorklist: (request = {}) =>
      requestFeishuHostProjection(
        options,
        relayProjectRef,
        "/worklist",
        withDefaultDiagnostics(request, diagnostics),
      ),
    getExecutionStatus: (request = {}) =>
      requestFeishuHostProjection(
        options,
        relayProjectRef,
        "/execution-status",
        withDefaultDiagnostics(request, diagnostics),
      ),
    getCompletedResult: (resultId, request = {}) =>
      requestFeishuHostProjection(
        options,
        relayProjectRef,
        appendQueryParams("/artifacts/results", { result_id: resultId, cursor: request.cursor }),
        withDefaultDiagnostics(request, diagnostics),
      ),
    prepareCompletedResultDownload: (query, signal) =>
      requestFeishuHostCommand(
        options,
        relayProjectRef,
        "/artifacts/results/download",
        query,
        withDefaultDiagnostics(signal ? { signal } : {}, diagnostics),
      ),
    getCompletedResultDownload: (query, signal) =>
      requestFeishuHostProjection(
        options,
        relayProjectRef,
        appendQueryParams("/artifacts/results/download", query),
        withDefaultDiagnostics(signal ? { signal } : {}, diagnostics),
      ),
    completedResultDownloadUrl: (query) =>
      appendQueryParams(
        joinApiUrl(
          options.relayBaseUrl,
          feishuHostProjectApiPath(relayProjectRef, "/artifacts/results/download/file"),
        ),
        query,
      ),
    completedResultFileUrl: (query) =>
      appendQueryParams(
        joinApiUrl(
          options.relayBaseUrl,
          feishuHostProjectApiPath(relayProjectRef, "/artifacts/results/file"),
        ),
        query,
      ),
    getArtifacts: (request = {}) =>
      requestFeishuHostProjection(
        options,
        relayProjectRef,
        "/artifacts",
        withDefaultDiagnostics(request, diagnostics),
      ),
    renewArtifactPreviewLease: (request = {}) =>
      requestFeishuHostNoContentCommand(
        options,
        relayProjectRef,
        "/artifacts/preview/lease",
        withDefaultDiagnostics(request, diagnostics),
      ),
    getReferenceFiles: (request = {}) =>
      requestFeishuHostProjection(
        options,
        relayProjectRef,
        "/references/files",
        withDefaultDiagnostics(request, diagnostics),
      ),
    getViewerFile: (query, request = {}) =>
      requestFeishuHostProjection(
        options,
        relayProjectRef,
        appendQueryParams("/viewer/files", { path: query.path }),
        withDefaultDiagnostics(request, diagnostics),
      ),
    viewerAssetUrl: (query) =>
      appendQueryParams(
        joinApiUrl(
          options.relayBaseUrl,
          feishuHostProjectApiPath(relayProjectRef, "/viewer/assets"),
        ),
        query,
      ),
    getTaskDetail: (taskId, request = {}) =>
      requestFeishuHostProjection(
        options,
        relayProjectRef,
        `/tasks/${encodeURIComponent(taskId)}/detail`,
        withDefaultDiagnostics(request, diagnostics),
      ),
    getTaskRunResults: (taskId, query = {}, request = {}) => {
      if (
        query.limit !== undefined &&
        (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 10)
      ) {
        throw new RangeError("Feishu task Run result limit must be an integer from 1 to 10");
      }
      return requestFeishuHostProjection(
        options,
        relayProjectRef,
        appendQueryParams(`/tasks/${encodeURIComponent(taskId)}/run-results`, {
          limit: query.limit,
        }),
        withDefaultDiagnostics(request, diagnostics),
      );
    },
  };
}

export function createFeishuProjectClient(
  options: TuttiApiClientOptions,
  relayProjectRef: RelayProjectRef,
  diagnostics?: FeishuRequestDiagnostics,
): FeishuProjectClient {
  const reads = createFeishuProjectReadClient(options, relayProjectRef, diagnostics);
  const withDiagnostics = (request: PlatformSessionRequestOptions = {}) =>
    withDefaultDiagnostics(request, diagnostics);
  return {
    ...reads,
    retryReferenceSummary: (path, commandOptions, request = {}) =>
      requestFeishuHostCommand(
        options,
        relayProjectRef,
        "/references/summaries/refresh",
        createCommandEnvelope({ paths: [path] }, commandOptions),
        withDiagnostics(request),
      ),
    issueArtifactPreviewSession: (payload = {}, commandOptions, request = {}) =>
      requestFeishuJson<IssueArtifactPreviewSessionResponse>(
        transport(options),
        feishuPlatformSessionApiPath(relayProjectRef, "/artifacts/preview-session"),
        {
          method: "POST",
          body: createCommandEnvelope(payload, commandOptions),
          ...(request.signal === undefined ? {} : { signal: request.signal }),
          ...diagnosticRequestOptions(withDiagnostics(request).diagnostics),
        },
      ),
    getActiveClarification: (request = {}) =>
      requestFeishuHostProjection(
        options,
        relayProjectRef,
        "/clarifications/active",
        withDiagnostics(request),
      ),
    getClarificationRoundMessages: (roundId, request = {}) =>
      requestFeishuHostProjection(
        options,
        relayProjectRef,
        `/clarifications/rounds/${encodeURIComponent(roundId)}/messages`,
        withDiagnostics(request),
      ),
    sendClarificationRoundMessage: (roundId, payload, commandOptions, request = {}) =>
      requestFeishuHostCommand(
        options,
        relayProjectRef,
        `/clarifications/rounds/${encodeURIComponent(roundId)}/messages`,
        createCommandEnvelope(payload, commandOptions),
        withDiagnostics(request),
      ),
    submitClarificationRound: (roundId, payload = {}, commandOptions, request = {}) =>
      requestFeishuHostCommand(
        options,
        relayProjectRef,
        `/clarifications/rounds/${encodeURIComponent(roundId)}/submit`,
        createCommandEnvelope(payload, commandOptions),
        withDiagnostics(request),
      ),
    getActiveApproval: (request = {}) =>
      requestFeishuHostProjection(
        options,
        relayProjectRef,
        "/approvals/active",
        withDiagnostics(request),
      ),
    decideApproval: (approvalId, payload, commandOptions, request = {}) =>
      requestFeishuHostCommand(
        options,
        relayProjectRef,
        `/approvals/${encodeURIComponent(approvalId)}/decide`,
        createCommandEnvelope(payload, commandOptions),
        withDiagnostics(request),
      ),
    submitWorklist: (payload = {}, commandOptions, request = {}) =>
      requestFeishuHostCommand(
        options,
        relayProjectRef,
        "/worklist/submit",
        createCommandEnvelope(payload, commandOptions),
        withDiagnostics(request),
      ),
    getWorklistSubmission: async (query = {}, request = {}) =>
      parseWorklistSubmission(
        await requestFeishuHostProjection(
          options,
          relayProjectRef,
          appendQueryParams("/worklist/submission", query),
          withDiagnostics(request),
        ),
        query.workflow_ref,
      ),
    getChatRequestStatus: async (messageId, request = {}) =>
      parseChatRequestStatus(
        await requestFeishuHostProjection(
          options,
          relayProjectRef,
          `/chat-requests/${encodeURIComponent(messageId)}`,
          withDiagnostics(request),
        ),
        messageId,
      ),
    retryTask: (taskId, payload, commandOptions, request = {}) =>
      requestFeishuHostCommand(
        options,
        relayProjectRef,
        `/tasks/${encodeURIComponent(taskId)}/retry`,
        createCommandEnvelope(payload, commandOptions),
        withDiagnostics(request),
      ),
  };
}

export function bootstrapFeishuPlatformSession(
  options: TuttiApiClientOptions,
  relayProjectRef: RelayProjectRef,
  request: PlatformSessionRequestOptions = {},
): Promise<FeishuPlatformSessionBootstrapResponse> {
  return requestFeishuJson<FeishuPlatformSessionBootstrapResponse>(
    transport(options),
    "/api/v1/platform-sessions/feishu/bootstrap",
    {
      method: "POST",
      body: { relay_project_ref: relayProjectRef },
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...diagnosticRequestOptions(request.diagnostics),
    },
  );
}

export function exchangeFeishuPlatformSession(
  options: TuttiApiClientOptions,
  input: {
    relayProjectRef: RelayProjectRef;
    state: string;
    authorizationCode: string;
  },
  request: PlatformSessionRequestOptions = {},
): Promise<FeishuPlatformSessionProjection> {
  return requestFeishuJson<FeishuPlatformSessionProjection>(
    transport(options),
    "/api/v1/platform-sessions/feishu/exchange",
    {
      method: "POST",
      body: {
        relay_project_ref: input.relayProjectRef,
        state: input.state,
        authorization_code: input.authorizationCode,
      },
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...diagnosticRequestOptions(request.diagnostics),
    },
  );
}

export function getCurrentFeishuPlatformSession(
  options: TuttiApiClientOptions,
  relayProjectRef: RelayProjectRef,
  request: PlatformSessionRequestOptions = {},
): Promise<FeishuPlatformSessionProjection> {
  return requestFeishuJson<FeishuPlatformSessionProjection>(
    transport(options),
    feishuPlatformSessionApiPath(relayProjectRef),
    {
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...diagnosticRequestOptions(request.diagnostics),
    },
  );
}

export function bootstrapFeishuDocumentAuthorization(
  options: TuttiApiClientOptions,
  relayProjectRef: RelayProjectRef,
  request: PlatformSessionRequestOptions & { profile?: FeishuDocumentAuthorizationProfile } = {},
): Promise<FeishuDocumentAuthorizationBootstrapResponse> {
  return requestFeishuJson<FeishuDocumentAuthorizationBootstrapResponse>(
    transport(options),
    feishuPlatformSessionApiPath(relayProjectRef, "/document-authorizations/bootstrap"),
    {
      method: "POST",
      body: { profile: request.profile ?? "docx" },
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...diagnosticRequestOptions(request.diagnostics),
    },
  );
}

export function exchangeFeishuDocumentAuthorization(
  options: TuttiApiClientOptions,
  input: {
    relayProjectRef: RelayProjectRef;
    state: string;
    authorizationCode: string;
  },
  request: PlatformSessionRequestOptions = {},
): Promise<FeishuDocumentAuthorizationProjection> {
  return requestFeishuJson<FeishuDocumentAuthorizationProjection>(
    transport(options),
    feishuPlatformSessionApiPath(input.relayProjectRef, "/document-authorizations/exchange"),
    {
      method: "POST",
      body: {
        state: input.state,
        authorization_code: input.authorizationCode,
      },
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...diagnosticRequestOptions(request.diagnostics),
    },
  );
}

export function createFeishuBrowserHandoff(
  options: TuttiApiClientOptions,
  relayProjectRef: RelayProjectRef,
  request: PlatformSessionRequestOptions = {},
): Promise<FeishuBrowserHandoffResponse> {
  return requestFeishuJson<FeishuBrowserHandoffResponse>(
    transport(options),
    feishuPlatformSessionApiPath(relayProjectRef, "/browser-handoffs"),
    {
      method: "POST",
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...diagnosticRequestOptions(request.diagnostics),
    },
  );
}

export function consumeFeishuBrowserHandoff(
  options: TuttiApiClientOptions,
  input: { relayProjectRef: RelayProjectRef; handoffToken: string },
  request: PlatformSessionRequestOptions = {},
): Promise<FeishuPlatformSessionProjection> {
  return requestFeishuJson<FeishuPlatformSessionProjection>(
    transport(options),
    "/api/v1/platform-sessions/feishu/browser-handoffs/consume",
    {
      method: "POST",
      body: {
        relay_project_ref: input.relayProjectRef,
        handoff_token: input.handoffToken,
      },
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...diagnosticRequestOptions(request.diagnostics),
    },
  );
}

export function getFeishuHostBootstrap(
  options: TuttiApiClientOptions,
  relayProjectRef: RelayProjectRef,
  request: PlatformSessionRequestOptions = {},
): Promise<HostBootstrapResponse> {
  return createFeishuProjectReadClient(options, relayProjectRef).getBootstrap(request);
}
