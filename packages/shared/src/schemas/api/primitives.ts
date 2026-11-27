import { Type } from "@sinclair/typebox";
import type { TSchema } from "@sinclair/typebox";

import {
  ActivityRefSchema,
  ClarificationRoundRefSchema,
  ClarificationThreadRefSchema,
  CursorSchema,
  IdempotencyKeySchema,
  IsoDateTimeStringSchema,
  RelayProjectRefSchema,
  TaskIdSchema,
} from "../domain/index.js";

export const CursorPageRequestSchema = Type.Object(
  {
    cursor: Type.Optional(CursorSchema),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 100 })),
  },
  { additionalProperties: false },
);

export function cursorPageSchema<TItem extends TSchema>(item: TItem): TSchema {
  return Type.Object(
    {
      items: Type.Array(item),
      page: Type.Object(
        {
          next_cursor: Type.Optional(CursorSchema),
          has_more: Type.Boolean(),
          limit: Type.Integer({ minimum: 1, maximum: 200 }),
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  );
}

export function timelineWindowSchema<TItem extends TSchema>(item: TItem): TSchema {
  return Type.Object(
    {
      items: Type.Array(item),
      window: Type.Object(
        {
          older_cursor: Type.Optional(CursorSchema),
          newer_cursor: Type.Optional(CursorSchema),
          has_older: Type.Boolean(),
          has_newer: Type.Boolean(),
          limit: Type.Integer({ minimum: 1, maximum: 200 }),
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  );
}

export const QueryInvalidationHintSchema = Type.Union([
  Type.Object({ kind: Type.Literal("all") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("workspace") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("session") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("bootstrap") }, { additionalProperties: false }),
  Type.Object(
    { kind: Type.Literal("messages"), scope: Type.Literal("main_chat") },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("messages"),
      scope: Type.Literal("clarification_round"),
      round_id: ClarificationRoundRefSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object({ kind: Type.Literal("scratchpad") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("worklist") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("read_state") }, { additionalProperties: false }),
  Type.Object(
    { kind: Type.Literal("task"), task_id: TaskIdSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    { kind: Type.Literal("task_detail"), task_id: TaskIdSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    { kind: Type.Literal("task_run_results"), task_id: TaskIdSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("clarification"),
      thread_id: Type.Optional(ClarificationThreadRefSchema),
      round_id: Type.Optional(ClarificationRoundRefSchema),
    },
    { additionalProperties: false },
  ),
  Type.Object({ kind: Type.Literal("execution_status") }, { additionalProperties: false }),
  Type.Object(
    { kind: Type.Literal("activity"), activity_ref: ActivityRefSchema },
    { additionalProperties: false },
  ),
  Type.Object({ kind: Type.Literal("provider_config") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("provider_usage") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("project_timeline") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("skills") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("artifacts") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("approval") }, { additionalProperties: false }),
  Type.Object(
    { kind: Type.Literal("viewer"), path: Type.Optional(Type.String({ minLength: 1 })) },
    { additionalProperties: false },
  ),
  Type.Object({ kind: Type.Literal("recovery_summaries") }, { additionalProperties: false }),
]);

export const CommandDispositionBaseSchema = Type.Object({
  kind: Type.String({ minLength: 1 }),
});

export const InterruptedCommandDispositionSchema = Type.Object(
  {
    kind: Type.Literal("interrupted"),
    retry_with_new_command_id: Type.Literal(true),
  },
  { additionalProperties: false },
);

export function commandEnvelopeSchema<TPayload extends TSchema>(payload: TPayload): TSchema {
  return Type.Object(
    {
      command_id: IdempotencyKeySchema,
      issued_at: IsoDateTimeStringSchema,
      payload,
    },
    { additionalProperties: false },
  );
}

export function commandResponseSchema<TDisposition extends TSchema>(
  disposition: TDisposition,
): TSchema {
  return Type.Object(
    {
      command_id: IdempotencyKeySchema,
      disposition,
      invalidates: Type.Optional(Type.Array(QueryInvalidationHintSchema)),
    },
    { additionalProperties: false },
  );
}

export function commandResponseWithResultSchema<
  TDisposition extends TSchema,
  TResult extends TSchema,
>(disposition: TDisposition, result: TResult): TSchema {
  return Type.Object(
    {
      command_id: IdempotencyKeySchema,
      disposition,
      result: Type.Optional(result),
      invalidates: Type.Optional(Type.Array(QueryInvalidationHintSchema)),
    },
    { additionalProperties: false },
  );
}

export const ApiErrorCodeSchema = Type.Union([
  Type.Literal("bad_request"),
  Type.Literal("unauthorized"),
  Type.Literal("forbidden"),
  Type.Literal("not_found"),
  Type.Literal("conflict"),
  Type.Literal("validation_failed"),
  Type.Literal("provider_not_configured"),
  Type.Literal("provider_auth_invalid"),
  Type.Literal("provider_quota_or_billing_required"),
  Type.Literal("provider_rate_limited"),
  Type.Literal("provider_model_unavailable"),
  Type.Literal("provider_network_error"),
  Type.Literal("provider_request_rejected"),
  Type.Literal("relay_session_invalid"),
  Type.Literal("project_membership_required"),
  Type.Literal("collaboration_paused"),
  Type.Literal("project_member_left"),
  Type.Literal("project_member_removed"),
  Type.Literal("command_replay_mismatch"),
  Type.Literal("repo_snapshot_unavailable"),
  Type.Literal("host_unavailable"),
  Type.Literal("skill_read_limit_exceeded"),
  Type.Literal("skill_state_changed"),
  Type.Literal("skill_locally_modified"),
  Type.Literal("skill_catalog_changed"),
  Type.Literal("internal_error"),
]);

export const ApiErrorResponseSchema = Type.Object(
  {
    error: Type.Object(
      {
        code: ApiErrorCodeSchema,
        message: Type.String({ minLength: 1 }),
        retryable: Type.Boolean(),
        details: Type.Optional(Type.Unknown()),
        request_id: Type.Optional(Type.String({ pattern: "^[A-Za-z0-9_-]{1,128}$" })),
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

export const WorkspaceSseEventTypeSchema = Type.Union([
  Type.Literal("connection.ready"),
  Type.Literal("message.created"),
  Type.Literal("scratchpad.updated"),
  Type.Literal("worklist.changed"),
  Type.Literal("task.updated"),
  Type.Literal("task_detail.updated"),
  Type.Literal("clarification.changed"),
  Type.Literal("approval.changed"),
  Type.Literal("activity.event"),
  Type.Literal("execution_status.changed"),
  Type.Literal("provider_config.changed"),
  Type.Literal("workspace.recovered"),
  Type.Literal("query.invalidate"),
]);

export const RelayInvalidationHintSchema = Type.Union([
  Type.Object({ kind: Type.Literal("account_notifications") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("all") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("me") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("recent_projects") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("join_entries") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("project_presence"),
      relay_project_ref: RelayProjectRefSchema,
    },
    { additionalProperties: false },
  ),
]);

export const RelaySseEventTypeSchema = Type.Union([
  Type.Literal("connection.ready"),
  Type.Literal("query.invalidate"),
]);

export function workspaceSseEventSchema<TPayload extends TSchema>(payload: TPayload): TSchema {
  return Type.Object(
    {
      event_id: Type.String({ minLength: 1 }),
      event_type: WorkspaceSseEventTypeSchema,
      occurred_at: IsoDateTimeStringSchema,
      payload,
      invalidates: Type.Optional(Type.Array(QueryInvalidationHintSchema)),
    },
    { additionalProperties: false },
  );
}

export function relaySseEventSchema<TPayload extends TSchema>(payload: TPayload): TSchema {
  return Type.Object(
    {
      event_id: Type.String({ minLength: 1 }),
      event_type: RelaySseEventTypeSchema,
      occurred_at: IsoDateTimeStringSchema,
      payload,
      invalidates: Type.Optional(Type.Array(RelayInvalidationHintSchema)),
    },
    { additionalProperties: false },
  );
}

export const SseReplayWindowPolicySchema = Type.Object(
  {
    retention_seconds: Type.Literal(300),
    max_events: Type.Literal(1000),
  },
  { additionalProperties: false },
);

export const DEFAULT_SSE_REPLAY_WINDOW_POLICY = {
  retention_seconds: 300,
  max_events: 1000,
} as const;

export const NonEmptyStringSchema = Type.String({ minLength: 1 });
