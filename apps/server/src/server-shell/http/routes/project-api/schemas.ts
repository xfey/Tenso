import type {
  ApprovalRequestId,
  ClarificationRoundRef,
  ClarificationThreadRef,
  RecoverySummaryId,
  TaskId,
} from "@tutti/shared/ids";
import {
  ApprovalRequestIdSchema,
  ClarificationRoundRefSchema,
  ClarificationThreadRefSchema,
  IdempotencyKeySchema,
  IsoDateTimeStringSchema,
  ProjectIdSchema,
  RelayAccountRefSchema,
  RelayClientSessionIdSchema,
  RelayPlatformSessionRefSchema,
  RelayProjectRefSchema,
  RecoverySummaryIdSchema,
  TaskIdSchema,
} from "@tutti/shared/schemas/domain";
import {
  ActiveClarificationProjectionSchema,
  ActiveApprovalProjectionSchema,
  ExecutionStatusProjectionSchema,
  MessageWindowSchema,
  ProjectTimelineResponseSchema,
  ReadStateSummaryProjectionSchema,
  ScratchpadProjectionSchema,
  WorklistProjectionSchema,
  ProviderConfigProjectionSchema,
} from "@tutti/shared/schemas/api";
import { ACCOUNT_AVATAR_COLORS } from "@tutti/shared/domain";

import { HOST_MAINLINE_BRANCH } from "./constants.js";

export const AccountAvatarProjectionSchema = {
  oneOf: [
    {
      type: "object",
      required: ["kind", "initials", "color"],
      additionalProperties: false,
      properties: {
        kind: { type: "string", enum: ["initials"] },
        initials: { type: "string", minLength: 1 },
        color: { type: "string", enum: ACCOUNT_AVATAR_COLORS },
      },
    },
    {
      type: "object",
      required: ["kind", "image_url", "initials", "color"],
      additionalProperties: false,
      properties: {
        kind: { type: "string", enum: ["image"] },
        image_url: { type: "string", minLength: 1 },
        initials: { type: "string", minLength: 1 },
        color: { type: "string", enum: ACCOUNT_AVATAR_COLORS },
      },
    },
  ],
} as const;

// Keep Fastify serialization and OpenAPI on the shared provider contract.
export { ProviderConfigProjectionSchema } from "@tutti/shared/schemas/api";

const ProviderUsageBreakdownProjectionSchema = {
  type: "object",
  required: [
    "input_tokens",
    "cached_input_tokens",
    "output_tokens",
    "reasoning_output_tokens",
    "total_tokens",
    "event_count",
  ],
  additionalProperties: false,
  properties: {
    input_tokens: { type: "integer", minimum: 0 },
    cached_input_tokens: { type: "integer", minimum: 0 },
    output_tokens: { type: "integer", minimum: 0 },
    reasoning_output_tokens: { type: "integer", minimum: 0 },
    total_tokens: { type: "integer", minimum: 0 },
    event_count: { type: "integer", minimum: 0 },
  },
} as const;

const ProviderUsageSourceSummaryProjectionSchema = {
  type: "object",
  required: [
    "source",
    "label",
    "category",
    "input_tokens",
    "cached_input_tokens",
    "output_tokens",
    "reasoning_output_tokens",
    "total_tokens",
    "event_count",
  ],
  additionalProperties: false,
  properties: {
    source: { type: "string", minLength: 1 },
    label: { type: "string", minLength: 1 },
    category: {
      type: "string",
      enum: ["implementation", "planning", "context", "qna", "other"],
    },
    input_tokens: { type: "integer", minimum: 0 },
    cached_input_tokens: { type: "integer", minimum: 0 },
    output_tokens: { type: "integer", minimum: 0 },
    reasoning_output_tokens: { type: "integer", minimum: 0 },
    total_tokens: { type: "integer", minimum: 0 },
    event_count: { type: "integer", minimum: 0 },
  },
} as const;

const ProviderUsageModelSummaryProjectionSchema = {
  type: "object",
  required: [
    "model",
    "input_tokens",
    "cached_input_tokens",
    "output_tokens",
    "reasoning_output_tokens",
    "total_tokens",
    "event_count",
  ],
  additionalProperties: false,
  properties: {
    model: { type: "string", minLength: 1 },
    input_tokens: { type: "integer", minimum: 0 },
    cached_input_tokens: { type: "integer", minimum: 0 },
    output_tokens: { type: "integer", minimum: 0 },
    reasoning_output_tokens: { type: "integer", minimum: 0 },
    total_tokens: { type: "integer", minimum: 0 },
    event_count: { type: "integer", minimum: 0 },
  },
} as const;

export const ProviderUsageProjectionSchema = {
  type: "object",
  required: ["total_tokens", "totals", "by_source", "by_model", "recent_windows"],
  additionalProperties: false,
  properties: {
    total_tokens: { type: "integer", minimum: 0 },
    totals: ProviderUsageBreakdownProjectionSchema,
    by_source: {
      type: "array",
      items: ProviderUsageSourceSummaryProjectionSchema,
    },
    by_model: {
      type: "array",
      items: ProviderUsageModelSummaryProjectionSchema,
    },
    recent_windows: {
      type: "object",
      required: ["today", "last_7_days", "last_30_days"],
      additionalProperties: false,
      properties: {
        today: ProviderUsageBreakdownProjectionSchema,
        last_7_days: ProviderUsageBreakdownProjectionSchema,
        last_30_days: ProviderUsageBreakdownProjectionSchema,
      },
    },
  },
} as const;

export { ProjectTimelineResponseSchema };

export const SessionResponseSchema = {
  type: "object",
  required: ["account", "membership", "client_session"],
  additionalProperties: false,
  properties: {
    account: {
      type: "object",
      required: ["account_ref", "display_name", "avatar"],
      additionalProperties: false,
      properties: {
        account_ref: RelayAccountRefSchema,
        display_name: { type: "string", minLength: 1 },
        avatar: AccountAvatarProjectionSchema,
      },
    },
    membership: {
      type: "object",
      required: ["label", "joined_at"],
      additionalProperties: false,
      properties: {
        label: { type: "string", enum: ["owner", "member"] },
        relay_project_ref: RelayProjectRefSchema,
        joined_at: IsoDateTimeStringSchema,
      },
    },
    client_session: {
      type: "object",
      required: ["client_session_id", "transport", "connected_at"],
      additionalProperties: false,
      properties: {
        client_session_id: {
          oneOf: [RelayClientSessionIdSchema, RelayPlatformSessionRefSchema],
        },
        transport: {
          type: "string",
          enum: ["relay_tunnel", "feishu_platform_session"],
        },
        connected_at: IsoDateTimeStringSchema,
      },
    },
  },
} as const;

export const WorkspaceResponseSchema = {
  type: "object",
  required: ["project", "server", "repo", "relay", "provider", "capabilities"],
  additionalProperties: false,
  properties: {
    project: {
      type: "object",
      required: ["project_id", "display_name", "identity_source"],
      additionalProperties: false,
      properties: {
        project_id: ProjectIdSchema,
        display_name: { type: "string", minLength: 1 },
        description: { type: "string", maxLength: 160 },
        identity_source: { type: "string", enum: ["git_config"] },
      },
    },
    server: {
      type: "object",
      required: ["version", "started_at", "mode"],
      additionalProperties: false,
      properties: {
        version: { type: "string" },
        started_at: IsoDateTimeStringSchema,
        mode: { type: "string", enum: ["development", "production"] },
      },
    },
    repo: {
      type: "object",
      required: ["mainline_branch", "mainline_timeline", "mainline_clean"],
      additionalProperties: false,
      properties: {
        mainline_branch: { type: "string", enum: [HOST_MAINLINE_BRANCH] },
        mainline_head: {
          type: "object",
          required: ["oid", "short_oid"],
          additionalProperties: false,
          properties: {
            oid: { type: "string", minLength: 1 },
            short_oid: { type: "string", minLength: 1 },
          },
        },
        mainline_timeline: {
          type: "object",
          required: ["entries"],
          additionalProperties: false,
          properties: {
            entries: {
              type: "array",
              items: {
                type: "object",
                required: ["oid", "committed_at"],
                additionalProperties: false,
                properties: {
                  oid: { type: "string", minLength: 1 },
                  committed_at: IsoDateTimeStringSchema,
                },
              },
            },
          },
        },
        mainline_clean: { type: "boolean" },
      },
    },
    relay: {
      type: "object",
      required: ["status", "relay_url", "join_token_reusable"],
      additionalProperties: false,
      properties: {
        status: { type: "string", enum: ["connected", "reconnecting", "unavailable"] },
        relay_url: { type: "string", minLength: 1 },
        join_url: { type: "string", minLength: 1 },
        join_url_visibility: { type: "string", enum: ["visible_once", "not_recoverable"] },
        join_token_expires_at: IsoDateTimeStringSchema,
        join_token_reusable: { type: "boolean" },
      },
    },
    provider: {
      type: "object",
      required: ["status"],
      additionalProperties: false,
      properties: {
        status: { type: "string", enum: ["not_configured", "configured", "managed", "invalid"] },
        provider: { type: "string", enum: ["openai"] },
      },
    },
    capabilities: {
      type: "object",
      required: [
        "sse",
        "relay_join",
        "repo_viewer",
        "provider_config_query",
        "provider_model_update",
        "browser_secret_write",
        "task_auto_scheduler",
        "task_run_now_scheduler",
        "clarification",
        "artifact_feedback",
      ],
      additionalProperties: false,
      properties: {
        sse: { type: "boolean" },
        relay_join: { type: "boolean" },
        repo_viewer: { type: "boolean" },
        provider_config_query: { type: "boolean" },
        provider_model_update: { type: "boolean" },
        browser_secret_write: { type: "boolean", enum: [false] },
        task_auto_scheduler: { type: "boolean" },
        task_run_now_scheduler: { type: "boolean" },
        clarification: { type: "boolean" },
        artifact_feedback: { type: "boolean" },
        completed_results_v1: { type: "boolean" },
        request_status_v1: { type: "boolean" },
        official_connectors_v1: { type: "boolean" },
        skill_management_v1: { type: "boolean" },
      },
    },
  },
} as const;

export const BootstrapResponseSchema = {
  type: "object",
  required: [
    "generated_at",
    "event_cursor",
    "workspace",
    "session",
    "provider_config",
    "snapshots",
  ],
  additionalProperties: false,
  properties: {
    generated_at: IsoDateTimeStringSchema,
    event_cursor: { type: "string", minLength: 1 },
    workspace: WorkspaceResponseSchema,
    session: SessionResponseSchema,
    provider_config: ProviderConfigProjectionSchema,
    snapshots: {
      type: "object",
      additionalProperties: false,
      properties: {
        main_chat: MessageWindowSchema,
        scratchpad: ScratchpadProjectionSchema,
        worklist: WorklistProjectionSchema,
        active_clarification: ActiveClarificationProjectionSchema,
        active_approval: ActiveApprovalProjectionSchema,
        execution_status: ExecutionStatusProjectionSchema,
        read_state: ReadStateSummaryProjectionSchema,
      },
    },
  },
} as const;

export const SendMainChatMessageBodySchema = {
  type: "object",
  required: ["command_id", "issued_at", "payload"],
  additionalProperties: false,
  properties: {
    command_id: IdempotencyKeySchema,
    issued_at: IsoDateTimeStringSchema,
    payload: {
      type: "object",
      required: ["body"],
      additionalProperties: false,
      properties: {
        body: { type: "string" },
      },
    },
  },
} as const;

export const GetEventsRequestSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    after: { type: "string", minLength: 1 },
  },
} as const;

export const TaskParamsSchema = {
  type: "object",
  required: ["taskId"],
  additionalProperties: false,
  properties: {
    taskId: TaskIdSchema,
  },
} as const;

export const RecoverySummaryParamsSchema = {
  type: "object",
  required: ["recoveryId"],
  additionalProperties: false,
  properties: {
    recoveryId: RecoverySummaryIdSchema,
  },
} as const;

export const ApprovalRequestParamsSchema = {
  type: "object",
  required: ["approvalId"],
  additionalProperties: false,
  properties: {
    approvalId: ApprovalRequestIdSchema,
  },
} as const;

export const ClarificationThreadParamsSchema = {
  type: "object",
  required: ["threadId"],
  additionalProperties: false,
  properties: {
    threadId: ClarificationThreadRefSchema,
  },
} as const;

export const ClarificationRoundParamsSchema = {
  type: "object",
  required: ["roundId"],
  additionalProperties: false,
  properties: {
    roundId: ClarificationRoundRefSchema,
  },
} as const;

export type GetEventsRequest = {
  after?: string;
};

export type TaskParams = {
  taskId: TaskId;
};

export type RecoverySummaryParams = {
  recoveryId: RecoverySummaryId;
};

export type ApprovalRequestParams = {
  approvalId: ApprovalRequestId;
};

export type ClarificationThreadParams = {
  threadId: ClarificationThreadRef;
};

export type ClarificationRoundParams = {
  roundId: ClarificationRoundRef;
};

export const OpenApiDocumentProjectionSchema = {
  type: "object",
  additionalProperties: true,
} as const;

export const EventStreamResponseSchema = {
  type: "string",
  description: "Server-sent event stream containing WorkspaceSseEvent JSON payloads.",
} as const;

export const BinaryAssetResponseSchema = {
  type: "string",
  contentEncoding: "base64",
  description: "Binary viewer asset bytes. The concrete media type is selected per asset.",
} as const;
