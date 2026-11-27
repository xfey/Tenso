import { Type } from "@sinclair/typebox";

import {
  ActivityRefSchema,
  ClarificationRoundRefSchema,
  ClarificationThreadRefSchema,
  IsoDateTimeStringSchema,
  TaskIdSchema,
  RunResultIdSchema,
  WorkflowInvocationRefSchema,
} from "../domain/index.js";

import { ProviderUnavailableReasonCodeSchema } from "./provider-config.js";
import {
  InterruptedCommandDispositionSchema,
  NonEmptyStringSchema,
  commandEnvelopeSchema,
  commandResponseSchema,
  commandResponseWithResultSchema,
} from "./primitives.js";
import { ProjectDocSummaryProjectionSchema, ViewerPathSchema } from "./viewer-reference.js";
import { ScratchpadProjectionSchema } from "./work-items.js";

export const RefreshScratchpadDispositionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("accepted") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("already_running"),
      activity_ref: ActivityRefSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object({ kind: Type.Literal("provider_not_configured") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("provider_unavailable"),
      reason: ProviderUnavailableReasonCodeSchema,
      retryable: Type.Boolean(),
    },
    { additionalProperties: false },
  ),
  Type.Object({ kind: Type.Literal("no_source_messages") }, { additionalProperties: false }),
  InterruptedCommandDispositionSchema,
]);

export const RefreshScratchpadResultSchema = Type.Object(
  {
    activity_ref: Type.Optional(ActivityRefSchema),
    workflow_ref: Type.Optional(WorkflowInvocationRefSchema),
    scratchpad: Type.Optional(ScratchpadProjectionSchema),
  },
  { additionalProperties: false },
);

export const SubmitWorklistPayloadSchema = Type.Object(
  {
    expected_scratchpad_updated_at: Type.Optional(IsoDateTimeStringSchema),
  },
  { additionalProperties: false },
);

export const SubmitWorklistDispositionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("accepted") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("already_running"),
      activity_ref: ActivityRefSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object({ kind: Type.Literal("scratchpad_empty") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("stale_scratchpad"),
      current_scratchpad: ScratchpadProjectionSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object({ kind: Type.Literal("provider_not_configured") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("provider_unavailable"),
      reason: ProviderUnavailableReasonCodeSchema,
      retryable: Type.Boolean(),
    },
    { additionalProperties: false },
  ),
  InterruptedCommandDispositionSchema,
]);

export const SubmitWorklistResultSchema = Type.Object(
  {
    submission_ref: Type.Optional(WorkflowInvocationRefSchema),
    activity_ref: Type.Optional(ActivityRefSchema),
    workflow_ref: Type.Optional(WorkflowInvocationRefSchema),
  },
  { additionalProperties: false },
);

export const SubmitWorklistBodySchema = commandEnvelopeSchema(SubmitWorklistPayloadSchema);

export const SubmitWorklistResponseSchema = commandResponseWithResultSchema(
  SubmitWorklistDispositionSchema,
  SubmitWorklistResultSchema,
);

export const RunSchedulerNowPayloadSchema = Type.Object(
  {
    scope: Type.Optional(
      Type.Object({ kind: Type.Literal("worklist") }, { additionalProperties: false }),
    ),
  },
  { additionalProperties: false },
);

export const RunSchedulerNowDispositionSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal("scheduled"),
      task_id: TaskIdSchema,
      activity_ref: ActivityRefSchema,
      queued_task_ids: Type.Array(TaskIdSchema),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("already_running"),
      activity_ref: ActivityRefSchema,
      activity_kind: Type.Union([Type.Literal("run"), Type.Literal("procedure")]),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("blocked_by_clarification"),
      thread_id: ClarificationThreadRefSchema,
      round_id: ClarificationRoundRefSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object({ kind: Type.Literal("nothing_to_run") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("mainline_not_clean") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("provider_not_configured") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("provider_unavailable"),
      reason: ProviderUnavailableReasonCodeSchema,
      retryable: Type.Boolean(),
    },
    { additionalProperties: false },
  ),
  InterruptedCommandDispositionSchema,
]);

export const RunSchedulerNowBodySchema = commandEnvelopeSchema(RunSchedulerNowPayloadSchema);

export const RunSchedulerNowResponseSchema = commandResponseSchema(
  RunSchedulerNowDispositionSchema,
);

export const RetryTaskPayloadSchema = Type.Object(
  {
    expected_latest_run_result_id: RunResultIdSchema,
  },
  { additionalProperties: false },
);

export const RetryTaskDispositionSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal("accepted"),
      task_id: TaskIdSchema,
      activity_ref: ActivityRefSchema,
      retried_run_result_id: RunResultIdSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("already_running"),
      activity_ref: ActivityRefSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object({ kind: Type.Literal("task_not_failed") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("latest_run_result_changed"),
      latest_run_result_id: Type.Optional(RunResultIdSchema),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("retry_already_started"),
      activity_ref: ActivityRefSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object({ kind: Type.Literal("retry_requires_resolution") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("provider_not_configured") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("provider_unavailable"),
      reason: ProviderUnavailableReasonCodeSchema,
      retryable: Type.Boolean(),
    },
    { additionalProperties: false },
  ),
  InterruptedCommandDispositionSchema,
]);

export const RetryTaskBodySchema = commandEnvelopeSchema(RetryTaskPayloadSchema);

export const RetryTaskResponseSchema = commandResponseSchema(RetryTaskDispositionSchema);

export const UpdateProjectDisplayNamePayloadSchema = Type.Object(
  {
    display_name: Type.String({ minLength: 1, maxLength: 80 }),
  },
  { additionalProperties: false },
);

export const UpdateProjectDisplayNameDispositionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("updated") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("unchanged") }, { additionalProperties: false }),
  InterruptedCommandDispositionSchema,
]);

export const UpdateProjectDisplayNameResultSchema = Type.Object(
  {
    project: Type.Object(
      {
        display_name: Type.String({ minLength: 1, maxLength: 80 }),
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

export const UpdateProjectDisplayNameBodySchema = commandEnvelopeSchema(
  UpdateProjectDisplayNamePayloadSchema,
);

export const UpdateProjectDisplayNameResponseSchema = commandResponseWithResultSchema(
  UpdateProjectDisplayNameDispositionSchema,
  UpdateProjectDisplayNameResultSchema,
);

export const UpdateProjectDescriptionPayloadSchema = Type.Object(
  {
    description: Type.String({ maxLength: 160 }),
  },
  { additionalProperties: false },
);

export const UpdateProjectDescriptionDispositionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("updated") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("unchanged") }, { additionalProperties: false }),
  InterruptedCommandDispositionSchema,
]);

export const UpdateProjectDescriptionResultSchema = Type.Object(
  {
    project: Type.Object(
      {
        description: Type.String({ maxLength: 160 }),
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

export const UpdateProjectDescriptionBodySchema = commandEnvelopeSchema(
  UpdateProjectDescriptionPayloadSchema,
);

export const UpdateProjectDescriptionResponseSchema = commandResponseWithResultSchema(
  UpdateProjectDescriptionDispositionSchema,
  UpdateProjectDescriptionResultSchema,
);

export const InitializeProjectDocsPayloadSchema = Type.Object({}, { additionalProperties: false });

export const InitializeProjectDocsDispositionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("created") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("already_initialized") }, { additionalProperties: false }),
  InterruptedCommandDispositionSchema,
]);

export const ProjectDocsProcedureStartResultSchema = Type.Object(
  {
    activity_ref: ActivityRefSchema,
    workflow_ref: WorkflowInvocationRefSchema,
  },
  { additionalProperties: false },
);

export const InitializeProjectDocsResultSchema = Type.Object(
  {
    docs: Type.Array(ProjectDocSummaryProjectionSchema),
    created_paths: Type.Array(ViewerPathSchema),
    commit_oid: Type.Optional(NonEmptyStringSchema),
  },
  { additionalProperties: false },
);

export const InitializeProjectDocsBodySchema = commandEnvelopeSchema(
  InitializeProjectDocsPayloadSchema,
);

export const InitializeProjectDocsResponseSchema = commandResponseWithResultSchema(
  InitializeProjectDocsDispositionSchema,
  InitializeProjectDocsResultSchema,
);

export const ContextSyncPayloadSchema = Type.Object({}, { additionalProperties: false });

export const ContextSyncDispositionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("accepted") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("already_running"),
      activity_ref: ActivityRefSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object({ kind: Type.Literal("provider_not_configured") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("provider_unavailable"),
      reason: ProviderUnavailableReasonCodeSchema,
      retryable: Type.Boolean(),
    },
    { additionalProperties: false },
  ),
  InterruptedCommandDispositionSchema,
]);

export const ContextSyncResultSchema = ProjectDocsProcedureStartResultSchema;

export const ContextSyncBodySchema = commandEnvelopeSchema(ContextSyncPayloadSchema);

export const ContextSyncResponseSchema = commandResponseWithResultSchema(
  ContextSyncDispositionSchema,
  ContextSyncResultSchema,
);
