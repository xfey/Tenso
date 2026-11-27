import {
  createIdempotencyKey,
  type HostConnectionRef,
  type IdempotencyKey,
  type ProjectId,
  type RelayProjectRef,
  type RelayUploadRef,
} from "@tutti/shared/ids";
import type { ProjectSurfaceProfile } from "@tutti/shared/domain";
import type { RelayUploadPurpose, Sha256Digest } from "@tutti/shared/schemas/api";
import {
  isPlatformOutboundHandoffResponse,
  isHostDelegationProjection,
  isManagedProjectBootstrap,
  type HostDelegationProjection,
  type ManagedProjectBootstrap,
  type FeishuSetupProjection,
  type PlatformOutboundHandoffResponse,
  type PlatformOutboundIntent,
} from "@tutti/shared/schemas/internal";

export type RelayHostControlFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

export type RelayProjectProjection = {
  relay_project_ref: RelayProjectRef;
  display_name: string;
  host_status: "online" | "offline" | "unknown";
  surface_profile?: ProjectSurfaceProfile;
};

export type HostConnectionProjection = {
  host_connection_ref: HostConnectionRef;
  relay_project_ref: RelayProjectRef;
  status: "registered" | "online" | "replaced";
  heartbeat_interval_ms: number;
  tunnel_url: string;
  connected_at: string;
};

export type JoinTokenProjection = {
  join_url?: string;
  expires_at: string;
  reusable: true;
  state: "active" | "expired" | "revoked";
  visibility: "visible_once" | "not_recoverable";
};

export type RegisterRelayHostConnectionPayload = {
  managed_bootstrap?: ManagedProjectBootstrap;
  project_identity: {
    source: "git_config";
    project_id: ProjectId;
  };
  host_auth: {
    kind: "host_registration_secret_v1";
    secret: string;
  };
  display_name: string;
  surface_profile?: ProjectSurfaceProfile;
  host: {
    server_version: string;
    host_project_api_base_path: "/api/v1";
    capabilities: {
      sse: boolean;
      provider_config_query: boolean;
      browser_secret_write: false;
      repo_viewer: boolean;
      integration_source_ingestion_v1?: boolean;
      integration_development_bot_v1?: boolean;
      integration_clarification_v1?: boolean;
      collaboration_lifecycle_v1?: boolean;
      feishu_supporting_reads_v1?: boolean;
      request_status_v1?: boolean;
      integration_external_references_v1?: boolean;
      integration_attachment_ingestion_v1?: boolean;
      integration_managed_reference_ingestion_v1?: boolean;
      integration_outbound_v1?: boolean;
      integration_approval_decision_v1?: boolean;
    };
  };
  join_token?: {
    mode: "reuse_active" | "rotate";
    ttl_seconds?: number;
  };
  owner_bootstrap?: {
    kind: "local_console_account_handoff_v1";
    account_handoff_token: string;
  };
};

export type RegisterRelayHostConnectionResult = {
  managed_authority?: HostDelegationProjection;
  relay_project: RelayProjectProjection;
  host_connection: HostConnectionProjection;
  join_token?: JoinTokenProjection;
  feishu_setup?: FeishuSetupProjection;
  host_connection_token: string;
};

export type RegisterRelayHostConnectionResponse = {
  command_id: IdempotencyKey;
  disposition: { kind: "registered" } | { kind: "interrupted"; retry_with_new_command_id: true };
  result?: RegisterRelayHostConnectionResult;
};

export type RefreshRelayJoinTokenPayload = {
  project_identity: {
    source: "git_config";
    project_id: ProjectId;
  };
  host_auth: {
    kind: "host_registration_secret_v1";
    secret: string;
  };
  relay_project_ref: RelayProjectRef;
  host_connection_ref: HostConnectionRef;
  join_token?: {
    mode: "reuse_active" | "rotate";
    ttl_seconds?: number;
  };
};

export type RefreshRelayJoinTokenResponse = {
  join_token: JoinTokenProjection;
};

export type ArchiveRelayProjectResponse = {
  command_id: IdempotencyKey;
  disposition:
    | { kind: "archived" }
    | { kind: "already_archived" }
    | { kind: "interrupted"; retry_with_new_command_id: true };
};

export type RelayProjectMembershipState = "empty" | "established";

export type ReadRelayProjectMembershipStateResponse = {
  membership_state: RelayProjectMembershipState;
};

export type RelayUploadProjection = {
  upload_id: RelayUploadRef;
  relay_project_ref: RelayProjectRef;
  purpose: RelayUploadPurpose;
  file_name: string;
  size_bytes: number;
  sha256: Sha256Digest;
  media_type?: string;
  expires_at: string;
};

export type RelayUploadSignedRequest = {
  method: "GET" | "DELETE";
  url: string;
};

export type ResolveRelayUploadResponse = {
  upload: RelayUploadProjection;
  get: RelayUploadSignedRequest & { method: "GET" };
  delete: RelayUploadSignedRequest & { method: "DELETE" };
};

export type CompleteRelayUploadResponse = {
  upload: RelayUploadProjection;
};

export type DeliverRelayPlatformOutboundOptions = {
  relayUrl: string;
  projectId: ProjectId;
  relayProjectRef: RelayProjectRef;
  hostConnectionRef: HostConnectionRef;
  hostRegistrationSecret: string;
  intent: PlatformOutboundIntent;
  fetch?: RelayHostControlFetch;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type RegisterRelayHostConnectionOptions = {
  managedBootstrap?: ManagedProjectBootstrap;
  relayUrl: string;
  projectId: ProjectId;
  hostRegistrationSecret: string;
  displayName: string;
  serverVersion: string;
  surfaceProfile?: ProjectSurfaceProfile;
  commandId?: IdempotencyKey;
  issuedAt?: Date;
  joinToken?: {
    mode: "reuse_active" | "rotate";
    ttlSeconds?: number;
  };
  accountHandoffToken?: string;
  capabilities?: Partial<RegisterRelayHostConnectionPayload["host"]["capabilities"]>;
  fetch?: RelayHostControlFetch;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type RefreshRelayJoinTokenOptions = {
  relayUrl: string;
  projectId: ProjectId;
  relayProjectRef: RelayProjectRef;
  hostConnectionRef: HostConnectionRef;
  hostRegistrationSecret: string;
  joinToken?: {
    mode: "reuse_active" | "rotate";
    ttlSeconds?: number;
  };
  fetch?: RelayHostControlFetch;
  timeoutMs?: number;
};

export type ArchiveRelayProjectOptions = {
  relayUrl: string;
  projectId: ProjectId;
  relayProjectRef: RelayProjectRef;
  hostRegistrationSecret: string;
  commandId?: IdempotencyKey;
  issuedAt?: Date;
  fetch?: RelayHostControlFetch;
  timeoutMs?: number;
};

export type ReadRelayProjectMembershipStateOptions = {
  relayUrl: string;
  projectId: ProjectId;
  relayProjectRef: RelayProjectRef;
  hostConnectionRef: HostConnectionRef;
  hostRegistrationSecret: string;
  fetch?: RelayHostControlFetch;
  timeoutMs?: number;
};

export type ResolveRelayUploadOptions = {
  relayUrl: string;
  projectId: ProjectId;
  relayProjectRef: RelayProjectRef;
  hostConnectionRef: HostConnectionRef;
  hostRegistrationSecret: string;
  uploadId: RelayUploadRef;
  fetch?: RelayHostControlFetch;
  timeoutMs?: number;
};

export type CompleteRelayUploadOptions = ResolveRelayUploadOptions & {
  status: "completed" | "aborted";
};

export type RelayHostControlClientErrorCode = "relay_unavailable" | "relay_registration_failed";

export class RelayHostControlClientError extends Error {
  constructor(
    public readonly code: RelayHostControlClientErrorCode,
    message: string,
    public readonly retryable: boolean,
    public readonly statusCode?: number,
    public readonly relayErrorCode?: string,
  ) {
    super(message);
    this.name = "RelayHostControlClientError";
  }
}

const DEFAULT_TIMEOUT_MS = 30_000;

function registrationUrl(relayUrl: string): URL {
  return new URL("/host-control/v1/host-connections", relayUrl);
}

function joinTokenUrl(relayUrl: string): URL {
  return new URL("/host-control/v1/join-token", relayUrl);
}

function archiveProjectUrl(relayUrl: string): URL {
  return new URL("/host-control/v1/projects/archive", relayUrl);
}

function projectMembershipStateUrl(relayUrl: string): URL {
  return new URL("/host-control/v1/projects/membership-state", relayUrl);
}

function uploadResolveUrl(relayUrl: string): URL {
  return new URL("/host-control/v1/uploads/resolve", relayUrl);
}

function uploadCompleteUrl(relayUrl: string): URL {
  return new URL("/host-control/v1/uploads/complete", relayUrl);
}

function platformOutboundUrl(relayUrl: string): URL {
  return new URL("/host-control/v1/platform-outbound", relayUrl);
}

function createRegisterPayload(
  options: RegisterRelayHostConnectionOptions,
): RegisterRelayHostConnectionPayload {
  const capabilities = options.capabilities ?? {};
  const payload: RegisterRelayHostConnectionPayload = {
    project_identity: {
      source: "git_config",
      project_id: options.projectId,
    },
    host_auth: {
      kind: "host_registration_secret_v1",
      secret: options.hostRegistrationSecret,
    },
    display_name: options.displayName,
    host: {
      server_version: options.serverVersion,
      host_project_api_base_path: "/api/v1",
      capabilities: {
        sse: capabilities.sse ?? true,
        provider_config_query: capabilities.provider_config_query ?? true,
        browser_secret_write: false,
        repo_viewer: capabilities.repo_viewer ?? false,
        integration_source_ingestion_v1: capabilities.integration_source_ingestion_v1 ?? false,
        ...(capabilities.integration_development_bot_v1 === true
          ? { integration_development_bot_v1: true }
          : {}),
        integration_external_references_v1:
          capabilities.integration_external_references_v1 ?? false,
        integration_attachment_ingestion_v1:
          capabilities.integration_attachment_ingestion_v1 ?? false,
        integration_managed_reference_ingestion_v1:
          capabilities.integration_managed_reference_ingestion_v1 ?? false,
        integration_outbound_v1: capabilities.integration_outbound_v1 ?? false,
        integration_approval_decision_v1: capabilities.integration_approval_decision_v1 ?? false,
        ...(capabilities.integration_clarification_v1 === true
          ? { integration_clarification_v1: true }
          : {}),
        ...(capabilities.collaboration_lifecycle_v1 === true
          ? { collaboration_lifecycle_v1: true }
          : {}),
        ...(capabilities.feishu_supporting_reads_v1 === true
          ? { feishu_supporting_reads_v1: true }
          : {}),
        ...(capabilities.request_status_v1 === true ? { request_status_v1: true } : {}),
      },
    },
  };

  if (options.surfaceProfile !== undefined) {
    payload.surface_profile = options.surfaceProfile;
  }

  if (options.joinToken !== undefined) {
    payload.join_token = {
      mode: options.joinToken.mode,
      ...(options.joinToken.ttlSeconds === undefined
        ? {}
        : { ttl_seconds: options.joinToken.ttlSeconds }),
    };
  }

  if (options.accountHandoffToken !== undefined) {
    payload.owner_bootstrap = {
      kind: "local_console_account_handoff_v1",
      account_handoff_token: options.accountHandoffToken,
    };
  }

  if (options.managedBootstrap !== undefined) {
    if (
      options.accountHandoffToken !== undefined ||
      !isManagedProjectBootstrap(options.managedBootstrap)
    )
      throw new RelayHostControlClientError(
        "relay_registration_failed",
        "Managed Host authority input is invalid",
        false,
      );
    payload.managed_bootstrap = options.managedBootstrap;
  }

  return payload;
}

function createRefreshJoinTokenPayload(
  options: RefreshRelayJoinTokenOptions,
): RefreshRelayJoinTokenPayload {
  const payload: RefreshRelayJoinTokenPayload = {
    project_identity: {
      source: "git_config",
      project_id: options.projectId,
    },
    host_auth: {
      kind: "host_registration_secret_v1",
      secret: options.hostRegistrationSecret,
    },
    relay_project_ref: options.relayProjectRef,
    host_connection_ref: options.hostConnectionRef,
  };

  if (options.joinToken !== undefined) {
    payload.join_token = {
      mode: options.joinToken.mode,
      ...(options.joinToken.ttlSeconds === undefined
        ? {}
        : { ttl_seconds: options.joinToken.ttlSeconds }),
    };
  }

  return payload;
}

function createArchiveRelayProjectPayload(options: ArchiveRelayProjectOptions) {
  return {
    project_identity: {
      source: "git_config" as const,
      project_id: options.projectId,
    },
    relay_project_ref: options.relayProjectRef,
    host_auth: {
      kind: "host_registration_secret_v1" as const,
      secret: options.hostRegistrationSecret,
    },
  };
}

function createReadRelayProjectMembershipStatePayload(
  options: ReadRelayProjectMembershipStateOptions,
) {
  return {
    project_identity: {
      source: "git_config" as const,
      project_id: options.projectId,
    },
    host_auth: {
      kind: "host_registration_secret_v1" as const,
      secret: options.hostRegistrationSecret,
    },
    relay_project_ref: options.relayProjectRef,
    host_connection_ref: options.hostConnectionRef,
  };
}

function createResolveRelayUploadPayload(
  options: ResolveRelayUploadOptions,
): Record<string, unknown> {
  return {
    project_identity: {
      source: "git_config",
      project_id: options.projectId,
    },
    host_auth: {
      kind: "host_registration_secret_v1",
      secret: options.hostRegistrationSecret,
    },
    relay_project_ref: options.relayProjectRef,
    host_connection_ref: options.hostConnectionRef,
    upload_id: options.uploadId,
  };
}

function createCompleteRelayUploadPayload(
  options: CompleteRelayUploadOptions,
): Record<string, unknown> {
  return {
    ...createResolveRelayUploadPayload(options),
    status: options.status,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function relayErrorCodeFromBody(value: unknown): string | undefined {
  if (!isRecord(value) || !isRecord(value.error)) {
    return undefined;
  }

  return stringField(value.error, "code");
}

async function fetchWithTimeout(
  fetchImpl: RelayHostControlFetch,
  url: URL,
  init: Omit<RequestInit, "signal">,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const timeout = AbortSignal.timeout(timeoutMs);
  return await fetchImpl(url, {
    ...init,
    signal: externalSignal === undefined ? timeout : AbortSignal.any([timeout, externalSignal]),
  });
}

function assertRegistrationResponse(value: unknown): RegisterRelayHostConnectionResponse {
  if (!isRecord(value) || !isRecord(value.disposition)) {
    throw new RelayHostControlClientError(
      "relay_registration_failed",
      "Relay host registration response is invalid",
      false,
    );
  }

  const dispositionKind = stringField(value.disposition, "kind");
  if (
    isRecord(value.result) &&
    value.result.managed_authority !== undefined &&
    !isHostDelegationProjection(value.result.managed_authority)
  )
    throw new RelayHostControlClientError(
      "relay_registration_failed",
      "Managed Host authority response is invalid",
      false,
    );
  if (dispositionKind !== "registered" && dispositionKind !== "interrupted") {
    throw new RelayHostControlClientError(
      "relay_registration_failed",
      "Relay host registration disposition is invalid",
      false,
    );
  }

  return value as RegisterRelayHostConnectionResponse;
}

function assertRefreshJoinTokenResponse(value: unknown): RefreshRelayJoinTokenResponse {
  if (!isRecord(value) || !isRecord(value.join_token)) {
    throw new RelayHostControlClientError(
      "relay_registration_failed",
      "Relay join token refresh response is invalid",
      false,
    );
  }

  return value as RefreshRelayJoinTokenResponse;
}

function assertArchiveRelayProjectResponse(value: unknown): ArchiveRelayProjectResponse {
  if (
    !isRecord(value) ||
    stringField(value, "command_id") === undefined ||
    !isRecord(value.disposition)
  ) {
    throw new RelayHostControlClientError(
      "relay_registration_failed",
      "Relay project archive response is invalid",
      false,
    );
  }
  const kind = stringField(value.disposition, "kind");
  if (kind !== "archived" && kind !== "already_archived" && kind !== "interrupted") {
    throw new RelayHostControlClientError(
      "relay_registration_failed",
      "Relay project archive disposition is invalid",
      false,
    );
  }
  if (kind === "interrupted" && value.disposition.retry_with_new_command_id !== true) {
    throw new RelayHostControlClientError(
      "relay_registration_failed",
      "Relay project archive disposition is invalid",
      false,
    );
  }

  return value as ArchiveRelayProjectResponse;
}

function assertReadRelayProjectMembershipStateResponse(
  value: unknown,
): ReadRelayProjectMembershipStateResponse {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 1 ||
    (value.membership_state !== "empty" && value.membership_state !== "established")
  ) {
    throw new RelayHostControlClientError(
      "relay_registration_failed",
      "Relay project membership state response is invalid",
      false,
    );
  }

  return value as ReadRelayProjectMembershipStateResponse;
}

function assertResolveRelayUploadResponse(value: unknown): ResolveRelayUploadResponse {
  if (!isRecord(value) || !isRecord(value.upload) || !isRecord(value.get)) {
    throw new RelayHostControlClientError(
      "relay_registration_failed",
      "Relay upload resolve response is invalid",
      false,
    );
  }

  return value as ResolveRelayUploadResponse;
}

function assertCompleteRelayUploadResponse(value: unknown): CompleteRelayUploadResponse {
  if (!isRecord(value) || !isRecord(value.upload)) {
    throw new RelayHostControlClientError(
      "relay_registration_failed",
      "Relay upload complete response is invalid",
      false,
    );
  }

  return value as CompleteRelayUploadResponse;
}

export async function registerRelayHostConnection(
  options: RegisterRelayHostConnectionOptions,
): Promise<RegisterRelayHostConnectionResponse> {
  const fetchImpl = options.fetch ?? fetch;
  const commandId = options.commandId ?? createIdempotencyKey();
  const issuedAt = options.issuedAt ?? new Date();
  const payload = createRegisterPayload(options);
  const response = await (async () => {
    try {
      return await fetchWithTimeout(
        fetchImpl,
        registrationUrl(options.relayUrl),
        {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            command_id: commandId,
            issued_at: issuedAt.toISOString(),
            payload,
          }),
        },
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        options.signal,
      );
    } catch {
      throw new RelayHostControlClientError(
        "relay_unavailable",
        `Cannot reach Relay at ${options.relayUrl}`,
        true,
      );
    }
  })();

  if (!response.ok) {
    let relayErrorCode: string | undefined;
    try {
      relayErrorCode = relayErrorCodeFromBody(await response.json());
    } catch {
      relayErrorCode = undefined;
    }

    throw new RelayHostControlClientError(
      response.status >= 500 ? "relay_unavailable" : "relay_registration_failed",
      `Relay host registration failed with HTTP ${response.status}`,
      response.status >= 500 || response.status === 429,
      response.status,
      relayErrorCode,
    );
  }

  let value: unknown;
  try {
    value = await response.json();
  } catch {
    throw new RelayHostControlClientError(
      "relay_unavailable",
      "Relay registration response was interrupted",
      true,
    );
  }
  const result = assertRegistrationResponse(value);
  if (
    options.managedBootstrap !== undefined &&
    result.result !== undefined &&
    result.result.managed_authority === undefined
  )
    throw new RelayHostControlClientError(
      "relay_registration_failed",
      "Relay does not support managed Host authority",
      false,
    );
  if (
    options.managedBootstrap !== undefined &&
    result.result?.managed_authority !== undefined &&
    (result.result.managed_authority.installation_ref !==
      options.managedBootstrap.installation_ref ||
      result.result.managed_authority.relay_project_ref !==
        result.result.relay_project?.relay_project_ref)
  )
    throw new RelayHostControlClientError(
      "relay_registration_failed",
      "Managed Host authority response does not match registration",
      false,
    );
  return result;
}

export async function refreshRelayJoinToken(
  options: RefreshRelayJoinTokenOptions,
): Promise<RefreshRelayJoinTokenResponse> {
  const fetchImpl = options.fetch ?? fetch;
  const response = await (async () => {
    try {
      return await fetchWithTimeout(
        fetchImpl,
        joinTokenUrl(options.relayUrl),
        {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify(createRefreshJoinTokenPayload(options)),
        },
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      );
    } catch {
      throw new RelayHostControlClientError(
        "relay_unavailable",
        `Cannot reach Relay at ${options.relayUrl}`,
        true,
      );
    }
  })();

  if (!response.ok) {
    let relayErrorCode: string | undefined;
    try {
      relayErrorCode = relayErrorCodeFromBody(await response.json());
    } catch {
      relayErrorCode = undefined;
    }

    throw new RelayHostControlClientError(
      response.status >= 500 ? "relay_unavailable" : "relay_registration_failed",
      `Relay join token refresh failed with HTTP ${response.status}`,
      response.status >= 500 || response.status === 429,
      response.status,
      relayErrorCode,
    );
  }

  return assertRefreshJoinTokenResponse(await response.json());
}

export async function archiveRelayProject(
  options: ArchiveRelayProjectOptions,
): Promise<ArchiveRelayProjectResponse> {
  const fetchImpl = options.fetch ?? fetch;
  const commandId = options.commandId ?? createIdempotencyKey();
  const issuedAt = options.issuedAt ?? new Date();
  let response: Response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      archiveProjectUrl(options.relayUrl),
      {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          command_id: commandId,
          issued_at: issuedAt.toISOString(),
          payload: createArchiveRelayProjectPayload(options),
        }),
      },
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
  } catch {
    throw new RelayHostControlClientError(
      "relay_unavailable",
      `Cannot reach Relay at ${options.relayUrl}`,
      true,
    );
  }

  if (!response.ok) {
    let relayErrorCode: string | undefined;
    try {
      relayErrorCode = relayErrorCodeFromBody(await response.json());
    } catch {
      relayErrorCode = undefined;
    }
    throw new RelayHostControlClientError(
      response.status >= 500 ? "relay_unavailable" : "relay_registration_failed",
      `Relay project archive failed with HTTP ${response.status}`,
      response.status >= 500 || response.status === 429,
      response.status,
      relayErrorCode,
    );
  }

  return assertArchiveRelayProjectResponse(await response.json());
}

export async function readRelayProjectMembershipState(
  options: ReadRelayProjectMembershipStateOptions,
): Promise<ReadRelayProjectMembershipStateResponse> {
  const fetchImpl = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      projectMembershipStateUrl(options.relayUrl),
      {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify(createReadRelayProjectMembershipStatePayload(options)),
      },
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
  } catch {
    throw new RelayHostControlClientError(
      "relay_unavailable",
      `Cannot reach Relay at ${options.relayUrl}`,
      true,
    );
  }

  if (!response.ok) {
    let relayErrorCode: string | undefined;
    try {
      relayErrorCode = relayErrorCodeFromBody(await response.json());
    } catch {
      relayErrorCode = undefined;
    }
    throw new RelayHostControlClientError(
      response.status >= 500 ? "relay_unavailable" : "relay_registration_failed",
      `Relay project membership state failed with HTTP ${response.status}`,
      response.status >= 500 || response.status === 429,
      response.status,
      relayErrorCode,
    );
  }

  return assertReadRelayProjectMembershipStateResponse(await response.json());
}

export async function resolveRelayUpload(
  options: ResolveRelayUploadOptions,
): Promise<ResolveRelayUploadResponse> {
  const fetchImpl = options.fetch ?? fetch;
  const response = await (async () => {
    try {
      return await fetchWithTimeout(
        fetchImpl,
        uploadResolveUrl(options.relayUrl),
        {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify(createResolveRelayUploadPayload(options)),
        },
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      );
    } catch {
      throw new RelayHostControlClientError(
        "relay_unavailable",
        `Cannot reach Relay at ${options.relayUrl}`,
        true,
      );
    }
  })();

  if (!response.ok) {
    let relayErrorCode: string | undefined;
    try {
      relayErrorCode = relayErrorCodeFromBody(await response.json());
    } catch {
      relayErrorCode = undefined;
    }

    throw new RelayHostControlClientError(
      response.status >= 500 ? "relay_unavailable" : "relay_registration_failed",
      `Relay upload resolve failed with HTTP ${response.status}`,
      response.status >= 500 || response.status === 429,
      response.status,
      relayErrorCode,
    );
  }

  return assertResolveRelayUploadResponse(await response.json());
}

export async function completeRelayUpload(
  options: CompleteRelayUploadOptions,
): Promise<CompleteRelayUploadResponse> {
  const fetchImpl = options.fetch ?? fetch;
  const response = await (async () => {
    try {
      return await fetchWithTimeout(
        fetchImpl,
        uploadCompleteUrl(options.relayUrl),
        {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify(createCompleteRelayUploadPayload(options)),
        },
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      );
    } catch {
      throw new RelayHostControlClientError(
        "relay_unavailable",
        `Cannot reach Relay at ${options.relayUrl}`,
        true,
      );
    }
  })();

  if (!response.ok) {
    let relayErrorCode: string | undefined;
    try {
      relayErrorCode = relayErrorCodeFromBody(await response.json());
    } catch {
      relayErrorCode = undefined;
    }

    throw new RelayHostControlClientError(
      response.status >= 500 ? "relay_unavailable" : "relay_registration_failed",
      `Relay upload complete failed with HTTP ${response.status}`,
      response.status >= 500 || response.status === 429,
      response.status,
      relayErrorCode,
    );
  }

  return assertCompleteRelayUploadResponse(await response.json());
}

export async function deliverRelayPlatformOutbound(
  options: DeliverRelayPlatformOutboundOptions,
): Promise<PlatformOutboundHandoffResponse> {
  const fetchImpl = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      platformOutboundUrl(options.relayUrl),
      {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          project_identity: { source: "git_config", project_id: options.projectId },
          host_auth: {
            kind: "host_registration_secret_v1",
            secret: options.hostRegistrationSecret,
          },
          relay_project_ref: options.relayProjectRef,
          host_connection_ref: options.hostConnectionRef,
          intent: options.intent,
        }),
      },
      options.timeoutMs ?? 15_000,
      options.signal,
    );
  } catch {
    throw new RelayHostControlClientError(
      "relay_unavailable",
      `Cannot reach Relay at ${options.relayUrl}`,
      true,
    );
  }
  if (!response.ok) {
    let relayErrorCode: string | undefined;
    try {
      relayErrorCode = relayErrorCodeFromBody(await response.json());
    } catch {
      relayErrorCode = undefined;
    }
    throw new RelayHostControlClientError(
      response.status >= 500 ? "relay_unavailable" : "relay_registration_failed",
      `Relay platform outbound handoff failed with HTTP ${response.status}`,
      response.status === 408 ||
        response.status === 429 ||
        response.status >= 500 ||
        response.status === 429,
      response.status,
      relayErrorCode,
    );
  }
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    throw new RelayHostControlClientError(
      "relay_unavailable",
      "Relay platform outbound response is invalid",
      true,
    );
  }
  if (!isPlatformOutboundHandoffResponse(value)) {
    throw new RelayHostControlClientError(
      "relay_unavailable",
      "Relay platform outbound response is invalid",
      true,
    );
  }
  return value;
}
