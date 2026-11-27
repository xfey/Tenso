import { Type } from "@sinclair/typebox";

import {
  ActivityRefSchema,
  ApprovalRequestIdSchema,
  IsoDateTimeStringSchema,
  TaskIdSchema,
} from "../domain/index.js";

import {
  InterruptedCommandDispositionSchema,
  NonEmptyStringSchema,
  commandEnvelopeSchema,
  commandResponseWithResultSchema,
} from "./primitives.js";

export const ApprovalRequestKindSchema = Type.Union([
  Type.Literal("command_execution"),
  Type.Literal("file_change"),
  Type.Literal("permissions"),
  Type.Literal("legacy_exec_command"),
  Type.Literal("legacy_apply_patch"),
]);

export const ApprovalDecisionKindSchema = Type.Union([
  Type.Literal("allow_once"),
  Type.Literal("allow_session"),
  Type.Literal("deny"),
  Type.Literal("cancel"),
]);

export const ApprovalDecisionToneSchema = Type.Union([
  Type.Literal("primary"),
  Type.Literal("neutral"),
  Type.Literal("danger"),
]);

export const ApprovalDecisionOptionProjectionSchema = Type.Object(
  {
    decision_id: NonEmptyStringSchema,
    kind: ApprovalDecisionKindSchema,
    label: NonEmptyStringSchema,
    tone: ApprovalDecisionToneSchema,
  },
  { additionalProperties: false },
);

export const ApprovalCommandProjectionSchema = Type.Object(
  {
    text: NonEmptyStringSchema,
    cwd_label: Type.Optional(NonEmptyStringSchema),
    actions: Type.Optional(
      Type.Array(
        Type.Object(
          {
            label: NonEmptyStringSchema,
            detail: Type.Optional(NonEmptyStringSchema),
          },
          { additionalProperties: false },
        ),
      ),
    ),
    network: Type.Optional(
      Type.Object(
        {
          host: NonEmptyStringSchema,
          protocol: NonEmptyStringSchema,
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export const ApprovalFileChangeProjectionSchema = Type.Object(
  {
    grant_root_label: Type.Optional(NonEmptyStringSchema),
    paths: Type.Optional(Type.Array(NonEmptyStringSchema)),
  },
  { additionalProperties: false },
);

export const ApprovalPermissionsProjectionSchema = Type.Object(
  {
    network: Type.Optional(
      Type.Object(
        {
          enabled: Type.Boolean(),
        },
        { additionalProperties: false },
      ),
    ),
    filesystem: Type.Optional(
      Type.Object(
        {
          read: Type.Optional(Type.Array(NonEmptyStringSchema)),
          write: Type.Optional(Type.Array(NonEmptyStringSchema)),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export const ApprovalRequestProjectionSchema = Type.Object(
  {
    approval_id: ApprovalRequestIdSchema,
    request_kind: ApprovalRequestKindSchema,
    title: NonEmptyStringSchema,
    summary: NonEmptyStringSchema,
    reason: Type.Optional(NonEmptyStringSchema),
    requested_at: IsoDateTimeStringSchema,
    expires_at: Type.Optional(IsoDateTimeStringSchema),
    task_id: Type.Optional(TaskIdSchema),
    activity_ref: Type.Optional(ActivityRefSchema),
    command: Type.Optional(ApprovalCommandProjectionSchema),
    file_change: Type.Optional(ApprovalFileChangeProjectionSchema),
    permissions: Type.Optional(ApprovalPermissionsProjectionSchema),
    decisions: Type.Array(ApprovalDecisionOptionProjectionSchema, { minItems: 1 }),
  },
  { additionalProperties: false },
);

export const ApprovalResolutionOutcomeSchema = Type.Union([
  Type.Literal("accepted"),
  Type.Literal("declined"),
  Type.Literal("cancelled"),
  Type.Literal("expired"),
]);

export const ApprovalResolutionProjectionSchema = Type.Object(
  {
    decision_id: NonEmptyStringSchema,
    label: NonEmptyStringSchema,
    outcome: ApprovalResolutionOutcomeSchema,
    decided_at: IsoDateTimeStringSchema,
    decided_by: Type.Optional(
      Type.Object(
        {
          account_ref: NonEmptyStringSchema,
          display_name: NonEmptyStringSchema,
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export const ActiveApprovalProjectionSchema = Type.Union([
  Type.Object({ state: Type.Literal("none") }, { additionalProperties: false }),
  Type.Object(
    {
      state: Type.Literal("pending"),
      request: ApprovalRequestProjectionSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      state: Type.Literal("resolved"),
      request: ApprovalRequestProjectionSchema,
      resolution: ApprovalResolutionProjectionSchema,
    },
    { additionalProperties: false },
  ),
]);

export const DecideApprovalPayloadSchema = Type.Object(
  {
    decision_id: NonEmptyStringSchema,
  },
  { additionalProperties: false },
);

export const DecideApprovalDispositionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("accepted") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("stale_approval") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("decision_unavailable") }, { additionalProperties: false }),
  InterruptedCommandDispositionSchema,
]);

export const DecideApprovalResultSchema = Type.Object(
  {
    approval: Type.Optional(ActiveApprovalProjectionSchema),
  },
  { additionalProperties: false },
);

export const DecideApprovalBodySchema = commandEnvelopeSchema(DecideApprovalPayloadSchema);
export const DecideApprovalResponseSchema = commandResponseWithResultSchema(
  DecideApprovalDispositionSchema,
  DecideApprovalResultSchema,
);
