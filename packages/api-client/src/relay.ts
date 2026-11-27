import type { FeishuConnection } from "@tutti/shared/schemas/api";
import type { RelayDesktopEntryContinuationRef, RelayProjectRef } from "@tutti/shared/ids";
import type {
  ProjectInvitations,
  ProjectInvitationChange,
  ProjectInvitationDisposition,
  ProjectAccess,
  ProjectAccessChange,
  ProjectAccessChangeDisposition,
  CommandResponse,
  CreateDesktopEntryContinuationResponse,
  GetDesktopEntryContinuationResponse,
  IssueArtifactPreviewSessionResponse,
  RegisterLocalConsoleAccountHandoffResponse,
  StartRelayUploadPayload,
  StartRelayUploadResponse,
} from "@tutti/shared/schemas/api";

import { createCommandEnvelope, type CreateCommandEnvelopeOptions } from "./commands.js";
import {
  connectRelayEvents,
  relayEventsUrl,
  type ConnectRelayEventsOptions,
  type RelayEventsConnection,
} from "./events.js";
import {
  requestJson,
  type ApiClientTransport,
  type TuttiApiFetch,
  type TuttiApiHeadersInit,
  type TuttiApiRequestCredentials,
} from "./http.js";
import type {
  AcceptJoinResponse,
  CompleteAccountProfilePayload,
  CompleteAccountProfileResponse,
  EmailLoginStartPayload,
  EmailLoginStartResponse,
  EmailLoginVerifyPayload,
  EmailLoginVerifyResponse,
  GetMeResponse,
  JoinEntryProjection,
  LogoutResponse,
  OpenProjectResponse,
  ProjectPresenceResponse,
  RecentProjectsResponse,
} from "./types.js";
import { workspacePath } from "./url.js";

export type TuttiApiClientOptions = {
  relayBaseUrl: string;
  fetch?: TuttiApiFetch;
  credentials?: TuttiApiRequestCredentials;
  headers?: TuttiApiHeadersInit;
};

export type RelayApiClientOptions = ApiClientTransport;

export type RelayApiClient = {
  getMe: () => Promise<GetMeResponse>;
  createDesktopEntryContinuation: (
    options?: DesktopEntryContinuationRequestOptions,
  ) => Promise<CreateDesktopEntryContinuationResponse>;
  getDesktopEntryContinuation: (
    continuationRef: RelayDesktopEntryContinuationRef,
    options?: DesktopEntryContinuationRequestOptions,
  ) => Promise<GetDesktopEntryContinuationResponse>;
  registerLocalConsoleAccountHandoff: (
    handoffToken: string,
    setupAccess?: boolean,
  ) => Promise<RegisterLocalConsoleAccountHandoffResponse>;
  startEmailLogin: (
    payload: EmailLoginStartPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<EmailLoginStartResponse>;
  verifyEmailLogin: (
    payload: EmailLoginVerifyPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<EmailLoginVerifyResponse>;
  completeAccountProfile: (
    payload: CompleteAccountProfilePayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<CompleteAccountProfileResponse>;
  logout: (commandOptions?: CreateCommandEnvelopeOptions) => Promise<LogoutResponse>;
  getJoinEntry: (joinToken: string) => Promise<JoinEntryProjection>;
  acceptJoin: (
    joinToken: string,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<AcceptJoinResponse>;
  getRecentProjects: (query?: { limit?: number }) => Promise<RecentProjectsResponse>;
  openProject: (
    relayProjectRef: RelayProjectRef,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<OpenProjectResponse>;
  getFeishuConnection: (
    project: RelayProjectRef,
    platform?: boolean,
    signal?: AbortSignal,
  ) => Promise<FeishuConnection>;
  getProjectInvitations: (
    project: RelayProjectRef,
    signal?: AbortSignal,
  ) => Promise<ProjectInvitations>;
  changeProjectInvitation: (
    project: RelayProjectRef,
    payload: ProjectInvitationChange,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<CommandResponse<ProjectInvitationDisposition>>;
  getProjectAccess: (project: RelayProjectRef, signal?: AbortSignal) => Promise<ProjectAccess>;
  changeProjectAccess: (
    project: RelayProjectRef,
    payload: ProjectAccessChange,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<CommandResponse<ProjectAccessChangeDisposition>>;
  getProjectPresence: (relayProjectRef: RelayProjectRef) => Promise<ProjectPresenceResponse>;
  issueArtifactPreviewSession: (
    relayProjectRef: RelayProjectRef,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<IssueArtifactPreviewSessionResponse>;
  startUpload: (
    payload: StartRelayUploadPayload,
    commandOptions?: CreateCommandEnvelopeOptions,
  ) => Promise<StartRelayUploadResponse>;
  eventsUrl: (options?: { after?: string }) => string;
  connectEvents: (options?: Omit<ConnectRelayEventsOptions, "url">) => RelayEventsConnection;
  workspacePath: (relayProjectRef: RelayProjectRef) => string;
};

export type DesktopEntryContinuationRequestOptions = {
  signal?: AbortSignal;
};

function relayTransport(options: TuttiApiClientOptions): ApiClientTransport {
  return {
    baseUrl: options.relayBaseUrl,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.credentials === undefined ? {} : { credentials: options.credentials }),
    ...(options.headers === undefined ? {} : { headers: options.headers }),
  };
}

export function createRelayApiClient(options: RelayApiClientOptions): RelayApiClient {
  const eventsBaseUrl = `${options.baseUrl.replace(/\/+$/u, "")}/api/v1/events`;

  return {
    getFeishuConnection: (project, platform = false, signal) =>
      requestJson<FeishuConnection>(
        options,
        `${platform ? "/api/v1/platform-sessions/feishu/projects" : "/api/v1/projects"}/${encodeURIComponent(project)}/connection`,
        signal ? { signal } : {},
      ),
    getProjectInvitations: (project, signal) =>
      requestJson<ProjectInvitations>(options, `/api/v1/projects/${project}/invitations`, {
        ...(signal ? { signal } : {}),
      }),
    changeProjectInvitation: (project, payload, commandOptions) =>
      requestJson<CommandResponse<ProjectInvitationDisposition>>(
        options,
        `/api/v1/projects/${project}/invitations`,
        { method: "POST", body: createCommandEnvelope(payload, commandOptions) },
      ),
    getProjectAccess: (project, signal) =>
      requestJson<ProjectAccess>(
        options,
        `/api/v1/projects/${encodeURIComponent(project)}/access`,
        signal ? { signal } : {},
      ),
    changeProjectAccess: (project, payload, commandOptions) =>
      requestJson<CommandResponse<ProjectAccessChangeDisposition>>(
        options,
        `/api/v1/projects/${encodeURIComponent(project)}/access`,
        { method: "POST", body: createCommandEnvelope(payload, commandOptions) },
      ),
    getMe: () => requestJson<GetMeResponse>(options, "/api/v1/me"),
    createDesktopEntryContinuation: (requestOptions) =>
      requestJson<CreateDesktopEntryContinuationResponse>(
        options,
        "/api/v1/desktop-entry-continuations",
        {
          method: "POST",
          ...(requestOptions?.signal === undefined ? {} : { signal: requestOptions.signal }),
        },
      ),
    getDesktopEntryContinuation: (continuationRef, requestOptions) =>
      requestJson<GetDesktopEntryContinuationResponse>(
        options,
        `/api/v1/desktop-entry-continuations/${encodeURIComponent(continuationRef)}`,
        requestOptions?.signal === undefined ? {} : { signal: requestOptions.signal },
      ),
    registerLocalConsoleAccountHandoff: (handoffToken, setupAccess) =>
      requestJson<RegisterLocalConsoleAccountHandoffResponse>(
        options,
        "/api/v1/local-console/account-handoffs",
        {
          method: "POST",
          body: { handoff_token: handoffToken, ...(setupAccess ? { setup_access: true } : {}) },
        },
      ),
    startEmailLogin: (payload, commandOptions) =>
      requestJson<EmailLoginStartResponse>(options, "/api/v1/auth/email/start", {
        method: "POST",
        body: createCommandEnvelope({ email: payload.email }, commandOptions),
      }),
    verifyEmailLogin: (payload, commandOptions) =>
      requestJson<EmailLoginVerifyResponse>(options, "/api/v1/auth/email/verify", {
        method: "POST",
        body: createCommandEnvelope(payload, commandOptions),
      }),
    completeAccountProfile: (payload, commandOptions) =>
      requestJson<CompleteAccountProfileResponse>(options, "/api/v1/me/profile", {
        method: "POST",
        body: createCommandEnvelope(payload, commandOptions),
      }),
    logout: (commandOptions) =>
      requestJson<LogoutResponse>(options, "/api/v1/auth/logout", {
        method: "POST",
        body: createCommandEnvelope({}, commandOptions),
      }),
    getJoinEntry: (joinToken) =>
      requestJson<JoinEntryProjection>(options, `/join/${encodeURIComponent(joinToken)}`, {
        query: { format: "json" },
      }),
    acceptJoin: (joinToken, commandOptions) =>
      requestJson<AcceptJoinResponse>(
        options,
        `/api/v1/join/${encodeURIComponent(joinToken)}/accept`,
        {
          method: "POST",
          body: createCommandEnvelope({}, commandOptions),
        },
      ),
    getRecentProjects: (query) =>
      requestJson<RecentProjectsResponse>(options, "/api/v1/projects/recent", {
        ...(query === undefined ? {} : { query }),
      }),
    openProject: (relayProjectRef, commandOptions) =>
      requestJson<OpenProjectResponse>(
        options,
        `/api/v1/projects/${encodeURIComponent(relayProjectRef)}/open`,
        {
          method: "POST",
          body: createCommandEnvelope({}, commandOptions),
        },
      ),
    getProjectPresence: (relayProjectRef) =>
      requestJson<ProjectPresenceResponse>(
        options,
        `/api/v1/projects/${encodeURIComponent(relayProjectRef)}/presence`,
      ),
    issueArtifactPreviewSession: (relayProjectRef, commandOptions) =>
      requestJson<IssueArtifactPreviewSessionResponse>(
        options,
        `/api/v1/projects/${encodeURIComponent(relayProjectRef)}/artifacts/preview-session`,
        {
          method: "POST",
          body: createCommandEnvelope({}, commandOptions),
        },
      ),
    startUpload: (payload, commandOptions) =>
      requestJson<StartRelayUploadResponse>(
        options,
        `/api/v1/projects/${encodeURIComponent(payload.relay_project_ref)}/uploads/start`,
        {
          method: "POST",
          body: createCommandEnvelope(payload, commandOptions),
        },
      ),
    eventsUrl: (eventOptions) => relayEventsUrl(eventsBaseUrl, eventOptions?.after),
    connectEvents: (eventOptions = {}) =>
      connectRelayEvents({
        ...eventOptions,
        url: eventsBaseUrl,
      }),
    workspacePath,
  };
}

export function createRelayApiClientFromRelay(options: TuttiApiClientOptions): RelayApiClient {
  return createRelayApiClient(relayTransport(options));
}

export function getMe(options: TuttiApiClientOptions): Promise<GetMeResponse> {
  return createRelayApiClientFromRelay(options).getMe();
}

export function createDesktopEntryContinuation(
  options: TuttiApiClientOptions,
  requestOptions?: DesktopEntryContinuationRequestOptions,
): Promise<CreateDesktopEntryContinuationResponse> {
  return createRelayApiClientFromRelay(options).createDesktopEntryContinuation(requestOptions);
}

export function getDesktopEntryContinuation(
  options: TuttiApiClientOptions,
  continuationRef: RelayDesktopEntryContinuationRef,
  requestOptions?: DesktopEntryContinuationRequestOptions,
): Promise<GetDesktopEntryContinuationResponse> {
  return createRelayApiClientFromRelay(options).getDesktopEntryContinuation(
    continuationRef,
    requestOptions,
  );
}

export function registerLocalConsoleAccountHandoff(
  options: TuttiApiClientOptions,
  handoffToken: string,
  setupAccess?: boolean,
): Promise<RegisterLocalConsoleAccountHandoffResponse> {
  return createRelayApiClientFromRelay(options).registerLocalConsoleAccountHandoff(
    handoffToken,
    setupAccess,
  );
}

export function startEmailLogin(
  options: TuttiApiClientOptions,
  payload: EmailLoginStartPayload,
  commandOptions?: CreateCommandEnvelopeOptions,
): Promise<EmailLoginStartResponse> {
  return createRelayApiClientFromRelay(options).startEmailLogin(payload, commandOptions);
}

export function verifyEmailLogin(
  options: TuttiApiClientOptions,
  payload: EmailLoginVerifyPayload,
  commandOptions?: CreateCommandEnvelopeOptions,
): Promise<EmailLoginVerifyResponse> {
  return createRelayApiClientFromRelay(options).verifyEmailLogin(payload, commandOptions);
}

export function completeAccountProfile(
  options: TuttiApiClientOptions,
  payload: CompleteAccountProfilePayload,
  commandOptions?: CreateCommandEnvelopeOptions,
): Promise<CompleteAccountProfileResponse> {
  return createRelayApiClientFromRelay(options).completeAccountProfile(payload, commandOptions);
}

export function logout(
  options: TuttiApiClientOptions,
  commandOptions?: CreateCommandEnvelopeOptions,
): Promise<LogoutResponse> {
  return createRelayApiClientFromRelay(options).logout(commandOptions);
}

export function getJoinEntry(
  options: TuttiApiClientOptions,
  joinToken: string,
): Promise<JoinEntryProjection> {
  return createRelayApiClientFromRelay(options).getJoinEntry(joinToken);
}

export function acceptJoin(
  options: TuttiApiClientOptions,
  joinToken: string,
  commandOptions?: CreateCommandEnvelopeOptions,
): Promise<AcceptJoinResponse> {
  return createRelayApiClientFromRelay(options).acceptJoin(joinToken, commandOptions);
}

export function getRecentProjects(
  options: TuttiApiClientOptions,
  query?: { limit?: number },
): Promise<RecentProjectsResponse> {
  return createRelayApiClientFromRelay(options).getRecentProjects(query);
}

export function openProject(
  options: TuttiApiClientOptions,
  relayProjectRef: RelayProjectRef,
  commandOptions?: CreateCommandEnvelopeOptions,
): Promise<OpenProjectResponse> {
  return createRelayApiClientFromRelay(options).openProject(relayProjectRef, commandOptions);
}

export function getProjectPresence(
  options: TuttiApiClientOptions,
  relayProjectRef: RelayProjectRef,
): Promise<ProjectPresenceResponse> {
  return createRelayApiClientFromRelay(options).getProjectPresence(relayProjectRef);
}

export function issueArtifactPreviewSession(
  options: TuttiApiClientOptions,
  relayProjectRef: RelayProjectRef,
  commandOptions?: CreateCommandEnvelopeOptions,
): Promise<IssueArtifactPreviewSessionResponse> {
  return createRelayApiClientFromRelay(options).issueArtifactPreviewSession(
    relayProjectRef,
    commandOptions,
  );
}

export function startUpload(
  options: TuttiApiClientOptions,
  payload: StartRelayUploadPayload,
  commandOptions?: CreateCommandEnvelopeOptions,
): Promise<StartRelayUploadResponse> {
  return createRelayApiClientFromRelay(options).startUpload(payload, commandOptions);
}
