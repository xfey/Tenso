import { RuntimeFailureSchema } from "./operation-status.js";

import { Type } from "@sinclair/typebox";
import {
  ExternalReferenceDescriptorSchema,
  ExternalReferenceRefSchema,
} from "./external-references.js";

import {
  ActivityRefSchema,
  ClarificationRoundRefSchema,
  ClarificationThreadRefSchema,
  CursorSchema,
  IsoDateTimeStringSchema,
  MessageIdSchema,
  RunResultIdSchema,
  TaskIdSchema,
  WorkflowInvocationRefSchema,
} from "../domain/index.js";
import { ACCOUNT_AVATAR_COLORS } from "../../domain/index.js";

import {
  InterruptedCommandDispositionSchema,
  NonEmptyStringSchema,
  commandEnvelopeSchema,
  commandResponseWithResultSchema,
  timelineWindowSchema,
} from "./primitives.js";
import { WorklistCompiledTaskSummarySchema } from "./work-items.js";
import { ArtifactFeedbackCommandSchema, ArtifactFeedbackRefSchema } from "./artifact-feedback.js";

export const AccountAvatarColorSchema = Type.Union(
  ACCOUNT_AVATAR_COLORS.map((color) => Type.Literal(color)),
);

export const AccountAvatarProjectionSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal("initials"),
      initials: Type.String({ minLength: 1 }),
      color: AccountAvatarColorSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("image"),
      image_url: Type.String({ minLength: 1 }),
      initials: Type.String({ minLength: 1 }),
      color: AccountAvatarColorSchema,
    },
    { additionalProperties: false },
  ),
]);

export const MessageScopeSchema = Type.Union([
  Type.Object({ kind: Type.Literal("main_chat") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("clarification_round"),
      clarification_round_ref: ClarificationRoundRefSchema,
    },
    { additionalProperties: false },
  ),
]);

export const MessageAuthorSchema = Type.Object(
  {
    kind: Type.Union([Type.Literal("human"), Type.Literal("system"), Type.Literal("agent")]),
    ref: Type.Optional(NonEmptyStringSchema),
    display_name: Type.Optional(NonEmptyStringSchema),
    avatar: Type.Optional(AccountAvatarProjectionSchema),
  },
  { additionalProperties: false },
);

export const MessageKindSchema = Type.Union([
  Type.Literal("user_text"),
  Type.Literal("agent_text"),
  Type.Literal("system_notice"),
  Type.Literal("clarification_request"),
  Type.Literal("clarification_card"),
]);

export const ReferenceFileCategorySchema = Type.Union([
  Type.Literal("file"),
  Type.Literal("image"),
]);

export const MessageReferenceFileRefSchema = Type.Object(
  {
    path: Type.String({ minLength: 1 }),
    name: NonEmptyStringSchema,
    source: Type.Union([Type.Literal("human_upload"), Type.Literal("tutti_output")]),
    category: ReferenceFileCategorySchema,
    blob_oid: Type.Optional(NonEmptyStringSchema),
    media_type: Type.Optional(NonEmptyStringSchema),
    size_bytes: Type.Integer({ minimum: 0 }),
    text_read: Type.Object(
      {
        can_read: Type.Boolean(),
        blocked_reason: Type.Optional(
          Type.Union([
            Type.Literal("binary"),
            Type.Literal("too_large"),
            Type.Literal("unsupported_encoding"),
            Type.Literal("restricted_path"),
            Type.Literal("secret_like"),
            Type.Literal("unknown"),
          ]),
        ),
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

export const WorklistFeedbackItemSchema = Type.Object(
  {
    task_id: TaskIdSchema,
    title: NonEmptyStringSchema,
    status: Type.Union([Type.Literal("done"), Type.Literal("failed")]),
    summary: Type.String(),
    module_name: Type.Optional(NonEmptyStringSchema),
    latest_run_result_id: Type.Optional(RunResultIdSchema),
  },
  { additionalProperties: false },
);

export const WorklistFeedbackGeneratedFileSchema = Type.Object(
  {
    path: Type.String({ minLength: 1 }),
    name: NonEmptyStringSchema,
    group: Type.Optional(NonEmptyStringSchema),
    size_bytes: Type.Integer({ minimum: 0 }),
    media_type: Type.Optional(NonEmptyStringSchema),
  },
  { additionalProperties: false },
);

export const WorklistFeedbackRefSchema = Type.Object(
  {
    kind: Type.Literal("worklist_terminal"),
    status: Type.Union([Type.Literal("completed"), Type.Literal("failed")]),
    reason: Type.Union([Type.Literal("all_tasks_done"), Type.Literal("run_failed")]),
    title: NonEmptyStringSchema,
    feedback_key: NonEmptyStringSchema,
    counters: Type.Object(
      {
        completed: Type.Integer({ minimum: 0 }),
        failed: Type.Integer({ minimum: 0 }),
        remaining: Type.Integer({ minimum: 0 }),
      },
      { additionalProperties: false },
    ),
    items: Type.Array(WorklistFeedbackItemSchema),
    final_note: Type.Optional(Type.String()),
    generated_files: Type.Optional(Type.Array(WorklistFeedbackGeneratedFileSchema)),
    primary_task_id: Type.Optional(TaskIdSchema),
  },
  { additionalProperties: false },
);

export const TaskResultRefSchema = Type.Object(
  {
    kind: Type.Literal("task_result"),
    status: Type.Union([Type.Literal("completed"), Type.Literal("failed")]),
    title: NonEmptyStringSchema,
    task_id: TaskIdSchema,
    task_title: NonEmptyStringSchema,
    result_key: NonEmptyStringSchema,
    summary: Type.String(),
    module_name: Type.Optional(NonEmptyStringSchema),
    latest_run_result_id: Type.Optional(RunResultIdSchema),
    activity_ref: Type.Optional(ActivityRefSchema),
    final_note: Type.Optional(Type.String()),
    generated_files: Type.Optional(Type.Array(WorklistFeedbackGeneratedFileSchema)),
    failure: Type.Optional(RuntimeFailureSchema),
    error_code: Type.Optional(NonEmptyStringSchema),
    retry_action: Type.Optional(Type.Union([Type.Literal("retryable"), Type.Literal("retried")])),
  },
  { additionalProperties: false },
);

export const WorklistCompileRefSchema = Type.Object(
  {
    kind: Type.Literal("worklist_compile"),
    workflow_ref: WorkflowInvocationRefSchema,
    title: NonEmptyStringSchema,
    task_count: Type.Integer({ minimum: 0 }),
    tasks: Type.Array(WorklistCompiledTaskSummarySchema),
  },
  { additionalProperties: false },
);

export const ArtifactPreviewRefSchema = Type.Object(
  {
    kind: Type.Literal("artifact_preview"),
    title: NonEmptyStringSchema,
    status: Type.Union([Type.Literal("available"), Type.Literal("updated")]),
    task_id: Type.Optional(TaskIdSchema),
    run_result_id: Type.Optional(RunResultIdSchema),
  },
  { additionalProperties: false },
);

export const MessageReplyContextSchema = Type.Union([
  Type.Object(
    {
      status: Type.Literal("resolved"),
      message_id: MessageIdSchema,
      role: Type.Union([
        Type.Literal("human"),
        Type.Literal("tutti"),
        Type.Literal("operator"),
        Type.Literal("system"),
      ]),
      text: Type.String({ maxLength: 2_000 }),
      truncated: Type.Boolean(),
      external_reference_sources: Type.Array(ExternalReferenceRefSchema, {
        maxItems: 16,
        uniqueItems: true,
      }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      status: Type.Literal("unavailable"),
      reason_code: Type.Literal("parent_not_observed_in_binding"),
    },
    { additionalProperties: false },
  ),
]);

export const MessageRefsSchema = Type.Object(
  {
    reply_context: Type.Optional(MessageReplyContextSchema),
    development_operator: Type.Optional(Type.Literal(true)),
    external_reference_reads: Type.Optional(
      Type.Array(ExternalReferenceRefSchema, { minItems: 1, maxItems: 16, uniqueItems: true }),
    ),
    external_references: Type.Optional(
      Type.Array(ExternalReferenceDescriptorSchema, { minItems: 1, maxItems: 16 }),
    ),
    task_id: Type.Optional(TaskIdSchema),
    activity_ref: Type.Optional(ActivityRefSchema),
    workflow_ref: Type.Optional(WorkflowInvocationRefSchema),
    clarification_thread_ref: Type.Optional(ClarificationThreadRefSchema),
    clarification_round_ref: Type.Optional(ClarificationRoundRefSchema),
    scratchpad_source: Type.Optional(
      Type.Union([Type.Literal("include"), Type.Literal("exclude")]),
    ),
    reference_file: Type.Optional(MessageReferenceFileRefSchema),
    worklist_compile: Type.Optional(WorklistCompileRefSchema),
    worklist_feedback: Type.Optional(WorklistFeedbackRefSchema),
    task_result: Type.Optional(TaskResultRefSchema),
    artifact_preview: Type.Optional(ArtifactPreviewRefSchema),
    artifact_feedback: Type.Optional(ArtifactFeedbackRefSchema),
  },
  { additionalProperties: false },
);

export const MessageProjectionSchema = Type.Object(
  {
    id: MessageIdSchema,
    scope: MessageScopeSchema,
    author: MessageAuthorSchema,
    message_kind: MessageKindSchema,
    body: Type.String(),
    refs: Type.Optional(MessageRefsSchema),
    clarification_card: Type.Optional(
      Type.Object(
        {
          thread_id: ClarificationThreadRefSchema,
          round_id: ClarificationRoundRefSchema,
          title: Type.Optional(NonEmptyStringSchema),
          summary: NonEmptyStringSchema,
          status: Type.Union([Type.Literal("writable"), Type.Literal("sealed")]),
          is_current_round: Type.Boolean(),
        },
        { additionalProperties: false },
      ),
    ),
    created_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);

export const MessageWindowSchema = timelineWindowSchema(MessageProjectionSchema);

export const SendMainChatMessagePayloadSchema = Type.Union([
  Type.Object(
    {
      body: Type.String({ minLength: 1, maxLength: 100_000 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      artifact_feedback: ArtifactFeedbackCommandSchema,
    },
    { additionalProperties: false },
  ),
]);

export const SendMainChatMessageCreatedDispositionSchema = Type.Object(
  {
    kind: Type.Literal("created"),
    message_id: Type.Optional(MessageIdSchema),
  },
  { additionalProperties: false },
);

export const SendMainChatMessageArtifactChangedDispositionSchema = Type.Object(
  { kind: Type.Literal("artifact_changed") },
  { additionalProperties: false },
);

export const SendMainChatMessageArtifactUnavailableDispositionSchema = Type.Object(
  { kind: Type.Literal("artifact_unavailable") },
  { additionalProperties: false },
);

export const SendMainChatMessageDispositionSchema = Type.Union([
  SendMainChatMessageCreatedDispositionSchema,
  SendMainChatMessageArtifactChangedDispositionSchema,
  SendMainChatMessageArtifactUnavailableDispositionSchema,
  InterruptedCommandDispositionSchema,
]);

export const SendMainChatMessageResultSchema = Type.Object(
  {
    message: MessageProjectionSchema,
  },
  { additionalProperties: false },
);

export const GetMessagesRequestSchema = Type.Object(
  {
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 100 })),
    anchor: Type.Optional(Type.Union([Type.Literal("latest"), Type.Literal("start")])),
    before: Type.Optional(CursorSchema),
    after: Type.Optional(CursorSchema),
    around: Type.Optional(MessageIdSchema),
  },
  { additionalProperties: false },
);

export const SendMainChatMessageBodySchema = commandEnvelopeSchema(
  SendMainChatMessagePayloadSchema,
);

export const SendMainChatMessageResponseSchema = commandResponseWithResultSchema(
  SendMainChatMessageDispositionSchema,
  SendMainChatMessageResultSchema,
);

export const MessageCreatedEventPayloadSchema = Type.Object(
  {
    message: MessageProjectionSchema,
  },
  { additionalProperties: false },
);
