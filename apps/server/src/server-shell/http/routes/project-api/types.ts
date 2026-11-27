import type { ReadOnlyChatAssistantHandle } from "../../../../chat-assistant/index.js";
import type { Phase5ControlPlane } from "../../../../control-plane/index.js";
import type { ApprovalRequestManager } from "../../../../approvals/index.js";
import type {
  ArtifactPreviewManager,
  ArtifactPreviewManagerOptions,
} from "../../../../artifacts/index.js";
import type { HostProjectStore } from "../../../../store/index.js";
import type { ProjectId, RelayProjectRef } from "@tutti/shared/ids";
import type { AccountAvatarProjection } from "@tutti/shared/domain";

import type { TrustedRelaySessionMetadataStore } from "../../../session/relay-session-context.js";
import type { WorkspaceEventBus } from "../../workspace-events.js";
import type { HOST_MAINLINE_BRANCH } from "./constants.js";
import type {
  GetProviderModelsResponse,
  ProviderUsageProjection,
  RelayUploadProjection,
  UpdateProviderDefaultModelDisposition,
  UpdateProviderDefaultModelPayload,
} from "@tutti/shared/schemas/api";
import type { ProjectSurfaceProfile } from "@tutti/shared/domain";
import type { ResultDownloadResolver } from "../../../../artifacts/result-downloads.js";

export type ResolvedStagedUpload = {
  upload: RelayUploadProjection;
  get: { method: "GET"; url: string };
  delete: { method: "DELETE"; url: string };
  complete: (status: "completed" | "aborted") => Promise<void>;
};

export type HostProviderConfigProjection =
  | { status: "managed"; funding_kind: "trial" }
  | {
      status: "not_configured";
    }
  | {
      status: "configured";
      provider: "openai";
      auth_kind: "api_key";
      redacted_key: string;
      default_model: string;
      validated_at: string;
    }
  | {
      status: "invalid";
      provider?: "openai";
      auth_kind?: "api_key";
      redacted_key?: string;
      default_model?: string;
      validated_at?: string;
      invalid_reason_code?:
        | "provider_auth_invalid"
        | "provider_quota_or_billing_required"
        | "provider_rate_limited"
        | "provider_model_unavailable"
        | "provider_network_error"
        | "provider_request_rejected"
        | "unknown";
    };

export type HostWorkspaceRelayState = {
  status: "connected" | "reconnecting" | "unavailable";
  relay_url: string;
  relay_project_ref?: RelayProjectRef;
  join_url?: string;
  join_url_visibility?: "visible_once" | "not_recoverable";
  join_token_expires_at?: string;
  join_token_reusable: boolean;
};

export type HostRepoProjection = {
  mainline_branch: typeof HOST_MAINLINE_BRANCH;
  mainline_head?: {
    oid: string;
    short_oid: string;
  };
  mainline_timeline: {
    entries: Array<{
      oid: string;
      committed_at: string;
    }>;
  };
  mainline_clean: boolean;
};

export type HostProjectApiCapabilities = {
  completed_results_v1?: boolean;
  request_status_v1?: boolean;
  official_connectors_v1?: boolean;
  skill_management_v1?: boolean;
  sse: boolean;
  relay_join: boolean;
  repo_viewer: boolean;
  provider_config_query: boolean;
  provider_model_update: boolean;
  browser_secret_write: false;
  task_auto_scheduler: boolean;
  task_run_now_scheduler: boolean;
  clarification: boolean;
  artifact_feedback: boolean;
};

export type HostProviderModelService = {
  discover: () => Promise<GetProviderModelsResponse>;
  update: (payload: UpdateProviderDefaultModelPayload) => Promise<{
    disposition: UpdateProviderDefaultModelDisposition;
    provider_config?: HostProviderConfigProjection;
  }>;
};

export type HostProjectApiRouteOptions = {
  surfaceProfile?: ProjectSurfaceProfile;
  artifactPreview?: Omit<ArtifactPreviewManagerOptions, "onStatusChange">;
  artifactPreviewManager?: ArtifactPreviewManager;
  project: {
    project_id: ProjectId;
    display_name: string;
    description?: string;
    identity_source: "git_config";
  };
  server: {
    version: string;
    started_at: string;
    mode: "development" | "production";
  };
  relay: {
    getState: () => HostWorkspaceRelayState;
    refreshJoinUrl?: () => Promise<HostWorkspaceRelayState>;
  };
  trustedMetadataStore: TrustedRelaySessionMetadataStore;
  store?: HostProjectStore;
  events?: WorkspaceEventBus;
  controlPlane?: Phase5ControlPlane;
  approvalManager?: ApprovalRequestManager;
  chatAssistant?: ReadOnlyChatAssistantHandle;
  tuttiHome?: string;
  getProviderConfig?: () => HostProviderConfigProjection;
  providerModel?: HostProviderModelService;
  getProviderUsage?: () => ProviderUsageProjection;
  capabilities?: Partial<Omit<HostProjectApiCapabilities, "browser_secret_write">>;
  getRepo?: () => HostRepoProjection;
  updateProjectDisplayName?: (displayName: string) => void;
  updateProjectDescription?: (description: string) => void;
  resolveStagedUpload?: (
    uploadId: RelayUploadProjection["upload_id"],
  ) => Promise<ResolvedStagedUpload>;
  resolveResultDownload?: ResultDownloadResolver;
  workspaceOps?: {
    workspaceRoot: string;
    viewerAssetCacheRoot: string;
  };
  getCurrentEventCursor?: () => string;
  now?: () => Date;
};

export type HostSessionProjection = {
  account: {
    account_ref: string;
    display_name: string;
    avatar: AccountAvatarProjection;
  };
  membership: {
    label: "owner" | "member";
    relay_project_ref?: string;
    joined_at: string;
  };
  client_session: {
    client_session_id: string;
    transport: "relay_tunnel" | "feishu_platform_session";
    connected_at: string;
  };
};

export type HostWorkspaceProjection = {
  project: HostProjectApiRouteOptions["project"];
  server: HostProjectApiRouteOptions["server"];
  repo: HostRepoProjection;
  relay: Omit<HostWorkspaceRelayState, "relay_project_ref">;
  provider: {
    status: HostProviderConfigProjection["status"];
    provider?: "openai";
  };
  capabilities: HostProjectApiCapabilities;
};
