import { ulid } from "ulid";

export const ULID_BODY_PATTERN = "[0-7][0-9A-HJKMNP-TV-Z]{25}";

const ULID_BODY_REGEX = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

export const ID_PREFIXES = {
  paymentOrder: "payment_",
  project: "prj_",
  message: "msg_",
  taskModule: "mod_",
  task: "task_",
  runResult: "run_result_",
  recoverySummary: "recovery_",
  activity: "act_",
  event: "evt_",
  workflowInvocation: "wf_",
  clarificationThread: "clar_thread_",
  clarificationRound: "clar_round_",
  clarificationInteractionResponse: "clar_response_",
  approvalRequest: "approval_",
  idempotency: "idem_",
  relayProject: "relay_project_",
  relayAccount: "relay_account_",
  relayMembership: "relay_member_",
  relayAccountSession: "relay_account_session_",
  relayClientSession: "relay_client_session_",
  relayPlatformSessionBootstrap: "relay_platform_bootstrap_",
  relayPlatformSession: "relay_platform_session_",
  relayUpload: "relay_upload_",
  relayAuthChallenge: "relay_auth_challenge_",
  relayDesktopEntryContinuation: "relay_desktop_entry_continuation_",
  hostConnection: "host_connection_",
  joinToken: "join_token_",
  notice: "notice_",
  controlPlaneIntent: "intent_",
  managedCredential: "managed_credential_",
  managedSession: "managed_session_",
  managedDevice: "managed_device_",
  managedCreation: "managed_creation_",
  hostInstallation: "host_installation_",
  hostDelegation: "host_delegation_",
  projectModelGrant: "project_model_grant_",
} as const;

export type IdPrefix = (typeof ID_PREFIXES)[keyof typeof ID_PREFIXES];
export type PrefixedId<TPrefix extends string> = `${TPrefix}${string}`;

export type ProjectId = PrefixedId<typeof ID_PREFIXES.project>;
export type MessageId = PrefixedId<typeof ID_PREFIXES.message>;
export type TaskModuleId = PrefixedId<typeof ID_PREFIXES.taskModule>;
export type TaskId = PrefixedId<typeof ID_PREFIXES.task>;
export type RunResultId = PrefixedId<typeof ID_PREFIXES.runResult>;
export type RecoverySummaryId = PrefixedId<typeof ID_PREFIXES.recoverySummary>;
export type ActivityRef = PrefixedId<typeof ID_PREFIXES.activity>;
export type EventRef = PrefixedId<typeof ID_PREFIXES.event>;
export type WorkflowInvocationRef = PrefixedId<typeof ID_PREFIXES.workflowInvocation>;
export type ClarificationThreadRef = PrefixedId<typeof ID_PREFIXES.clarificationThread>;
export type ClarificationRoundRef = PrefixedId<typeof ID_PREFIXES.clarificationRound>;
export type ClarificationInteractionResponseId = PrefixedId<
  typeof ID_PREFIXES.clarificationInteractionResponse
>;
export type ApprovalRequestId = PrefixedId<typeof ID_PREFIXES.approvalRequest>;
export type IdempotencyKey = PrefixedId<typeof ID_PREFIXES.idempotency>;
export type RelayProjectRef = PrefixedId<typeof ID_PREFIXES.relayProject>;
export type RelayAccountRef = PrefixedId<typeof ID_PREFIXES.relayAccount>;
export type RelayMembershipRef = PrefixedId<typeof ID_PREFIXES.relayMembership>;
export type RelayAccountSessionRef = PrefixedId<typeof ID_PREFIXES.relayAccountSession>;
export type RelayClientSessionId = PrefixedId<typeof ID_PREFIXES.relayClientSession>;
export type RelayPlatformSessionBootstrapRef = PrefixedId<
  typeof ID_PREFIXES.relayPlatformSessionBootstrap
>;
export type RelayPlatformSessionRef = PrefixedId<typeof ID_PREFIXES.relayPlatformSession>;
export type RelayUploadRef = PrefixedId<typeof ID_PREFIXES.relayUpload>;
export type RelayAuthChallengeRef = PrefixedId<typeof ID_PREFIXES.relayAuthChallenge>;
export type RelayDesktopEntryContinuationRef = PrefixedId<
  typeof ID_PREFIXES.relayDesktopEntryContinuation
>;
export type HostConnectionRef = PrefixedId<typeof ID_PREFIXES.hostConnection>;
export type JoinTokenRef = PrefixedId<typeof ID_PREFIXES.joinToken>;
export type NoticeId = PrefixedId<typeof ID_PREFIXES.notice>;
export type ControlPlaneIntentId = PrefixedId<typeof ID_PREFIXES.controlPlaneIntent>;

export function createPrefixedId<const TPrefix extends IdPrefix>(
  prefix: TPrefix,
): PrefixedId<TPrefix> {
  return `${prefix}${ulid()}`;
}

export function isUlidBody(value: string): boolean {
  return ULID_BODY_REGEX.test(value);
}

export function getPrefixedIdBody(value: string, prefix: IdPrefix): string | null {
  if (!value.startsWith(prefix)) {
    return null;
  }

  const body = value.slice(prefix.length);
  return isUlidBody(body) ? body : null;
}

export function isPrefixedId<const TPrefix extends IdPrefix>(
  value: string,
  prefix: TPrefix,
): value is PrefixedId<TPrefix> {
  return getPrefixedIdBody(value, prefix) !== null;
}

export function assertPrefixedId<const TPrefix extends IdPrefix>(
  value: string,
  prefix: TPrefix,
): asserts value is PrefixedId<TPrefix> {
  if (!isPrefixedId(value, prefix)) {
    throw new Error(`Expected ${prefix}<ULID> opaque id`);
  }
}

export function relayProjectRouteSegment(relayProjectRef: RelayProjectRef): string {
  const body = getPrefixedIdBody(relayProjectRef, ID_PREFIXES.relayProject);
  return body ?? relayProjectRef.slice(ID_PREFIXES.relayProject.length);
}

export function relayProjectRefFromRouteSegment(value: string): RelayProjectRef | null {
  if (isPrefixedId(value, ID_PREFIXES.relayProject)) {
    return value;
  }
  if (isUlidBody(value)) {
    return `${ID_PREFIXES.relayProject}${value}`;
  }

  return null;
}

export const createProjectId = (): ProjectId => createPrefixedId(ID_PREFIXES.project);
export const createPaymentOrderRef = () => createPrefixedId(ID_PREFIXES.paymentOrder);
export const createMessageId = (): MessageId => createPrefixedId(ID_PREFIXES.message);
export const createTaskModuleId = (): TaskModuleId => createPrefixedId(ID_PREFIXES.taskModule);
export const createTaskId = (): TaskId => createPrefixedId(ID_PREFIXES.task);
export const createRunResultId = (): RunResultId => createPrefixedId(ID_PREFIXES.runResult);
export const createRecoverySummaryId = (): RecoverySummaryId =>
  createPrefixedId(ID_PREFIXES.recoverySummary);
export const createActivityRef = (): ActivityRef => createPrefixedId(ID_PREFIXES.activity);
export const createEventRef = (): EventRef => createPrefixedId(ID_PREFIXES.event);
export const createWorkflowInvocationRef = (): WorkflowInvocationRef =>
  createPrefixedId(ID_PREFIXES.workflowInvocation);
export const createClarificationThreadRef = (): ClarificationThreadRef =>
  createPrefixedId(ID_PREFIXES.clarificationThread);
export const createClarificationRoundRef = (): ClarificationRoundRef =>
  createPrefixedId(ID_PREFIXES.clarificationRound);
export const createClarificationInteractionResponseId = (): ClarificationInteractionResponseId =>
  createPrefixedId(ID_PREFIXES.clarificationInteractionResponse);
export const createApprovalRequestId = (): ApprovalRequestId =>
  createPrefixedId(ID_PREFIXES.approvalRequest);
export const createIdempotencyKey = (): IdempotencyKey => createPrefixedId(ID_PREFIXES.idempotency);
export const createRelayProjectRef = (): RelayProjectRef =>
  createPrefixedId(ID_PREFIXES.relayProject);
export const createRelayAccountRef = (): RelayAccountRef =>
  createPrefixedId(ID_PREFIXES.relayAccount);
export const createRelayMembershipRef = (): RelayMembershipRef =>
  createPrefixedId(ID_PREFIXES.relayMembership);
export const createRelayAccountSessionRef = (): RelayAccountSessionRef =>
  createPrefixedId(ID_PREFIXES.relayAccountSession);
export const createRelayClientSessionId = (): RelayClientSessionId =>
  createPrefixedId(ID_PREFIXES.relayClientSession);
export const createRelayPlatformSessionBootstrapRef = (): RelayPlatformSessionBootstrapRef =>
  createPrefixedId(ID_PREFIXES.relayPlatformSessionBootstrap);
export const createRelayPlatformSessionRef = (): RelayPlatformSessionRef =>
  createPrefixedId(ID_PREFIXES.relayPlatformSession);
export const createRelayUploadRef = (): RelayUploadRef => createPrefixedId(ID_PREFIXES.relayUpload);
export const createRelayAuthChallengeRef = (): RelayAuthChallengeRef =>
  createPrefixedId(ID_PREFIXES.relayAuthChallenge);
export const createRelayDesktopEntryContinuationRef = (): RelayDesktopEntryContinuationRef =>
  createPrefixedId(ID_PREFIXES.relayDesktopEntryContinuation);
export const createHostConnectionRef = (): HostConnectionRef =>
  createPrefixedId(ID_PREFIXES.hostConnection);
export const createJoinTokenRef = (): JoinTokenRef => createPrefixedId(ID_PREFIXES.joinToken);
export const createNoticeId = (): NoticeId => createPrefixedId(ID_PREFIXES.notice);
export const createControlPlaneIntentId = (): ControlPlaneIntentId =>
  createPrefixedId(ID_PREFIXES.controlPlaneIntent);
