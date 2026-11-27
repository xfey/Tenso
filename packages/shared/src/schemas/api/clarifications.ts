import { Type } from "@sinclair/typebox";

import {
  ActivityRefSchema,
  ClarificationRoundRefSchema,
  ClarificationThreadRefSchema,
  CursorSchema,
  IsoDateTimeStringSchema,
  MessageIdSchema,
  RecoverySummaryIdSchema,
  TaskIdSchema,
  TaskModuleIdSchema,
  WorkflowInvocationRefSchema,
} from "../domain/index.js";

import { MessageProjectionSchema } from "./messages.js";
import {
  InterruptedCommandDispositionSchema,
  NonEmptyStringSchema,
  commandEnvelopeSchema,
  commandResponseWithResultSchema,
} from "./primitives.js";

export const ContextRefSchema = Type.Union([
  Type.Object(
    {
      ref_kind: Type.Literal("project_doc"),
      path: NonEmptyStringSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ref_kind: Type.Literal("directory_readme"),
      path: NonEmptyStringSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ref_kind: Type.Literal("task_detail"),
      task_id: TaskIdSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ref_kind: Type.Literal("worklist"),
      module_id: Type.Optional(TaskModuleIdSchema),
      task_id: Type.Optional(TaskIdSchema),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ref_kind: Type.Literal("scratchpad"),
      id: Type.Literal("current"),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ref_kind: Type.Literal("clarification_round"),
      clarification_round_ref: ClarificationRoundRefSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ref_kind: Type.Literal("chat_messages"),
      message_refs: Type.Array(MessageIdSchema),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ref_kind: Type.Literal("repo_paths"),
      paths: Type.Array(NonEmptyStringSchema),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ref_kind: Type.Literal("recovery_summary"),
      recovery_summary_id: RecoverySummaryIdSchema,
    },
    { additionalProperties: false },
  ),
]);

export const HumanInteractionPayloadSchema = Type.Object(
  {
    kind: Type.Literal("freeform"),
    purpose: Type.Union([Type.Literal("clarify_requirement"), Type.Literal("confirm_risk")]),
    prompt: Type.Object(
      {
        title: Type.Optional(NonEmptyStringSchema),
        summary: NonEmptyStringSchema,
        request: NonEmptyStringSchema,
      },
      { additionalProperties: false },
    ),
    subject: Type.Optional(
      Type.Object(
        {
          kind: Type.Union([
            Type.Literal("task"),
            Type.Literal("deployment_target"),
            Type.Literal("project_context"),
          ]),
          ref: Type.Optional(NonEmptyStringSchema),
          summary: NonEmptyStringSchema,
        },
        { additionalProperties: false },
      ),
    ),
    expires_when: Type.Optional(
      Type.Union([Type.Literal("current_run_only"), Type.Literal("until_task_contract_changes")]),
    ),
  },
  { additionalProperties: false },
);

export const HumanRequestPayloadSchema = Type.Object(
  {
    summary: NonEmptyStringSchema,
    request: NonEmptyStringSchema,
    interaction: Type.Optional(HumanInteractionPayloadSchema),
  },
  { additionalProperties: false },
);

export const ClarificationRequestPayloadSchema = Type.Object(
  {
    summary: NonEmptyStringSchema,
    request: NonEmptyStringSchema,
    interaction: Type.Optional(HumanInteractionPayloadSchema),
    title: Type.Optional(NonEmptyStringSchema),
    related_refs: Type.Optional(Type.Array(ContextRefSchema)),
  },
  { additionalProperties: false },
);

export const ClarificationOwnerProjectionSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal("task_compile"),
      workflow_ref: WorkflowInvocationRefSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("task"),
      task_id: TaskIdSchema,
    },
    { additionalProperties: false },
  ),
]);

export const ClarificationThreadProjectionSchema = Type.Object(
  {
    id: ClarificationThreadRefSchema,
    owner: ClarificationOwnerProjectionSchema,
    status: Type.Union([Type.Literal("active"), Type.Literal("closed")]),
    current_round_id: Type.Optional(ClarificationRoundRefSchema),
    created_from_activity_ref: Type.Optional(ActivityRefSchema),
    closed_reason: Type.Optional(
      Type.Union([
        Type.Literal("resolved"),
        Type.Literal("contract_changed"),
        Type.Literal("cancelled"),
      ]),
    ),
    created_at: IsoDateTimeStringSchema,
    updated_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);

export const ClarificationSuccessorRefSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal("next_round"),
      clarification_round_ref: ClarificationRoundRefSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("run"),
      activity_ref: ActivityRefSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object({ kind: Type.Literal("chain_closed") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("proposal_applied"),
      workflow_ref: WorkflowInvocationRefSchema,
    },
    { additionalProperties: false },
  ),
]);

export const ClarificationRoundProjectionSchema = Type.Object(
  {
    id: ClarificationRoundRefSchema,
    thread_id: ClarificationThreadRefSchema,
    round_index: Type.Integer({ minimum: 1 }),
    status: Type.Union([Type.Literal("writable"), Type.Literal("sealed")]),
    request_payload: ClarificationRequestPayloadSchema,
    card_message_id: MessageIdSchema,
    opening_message_id: MessageIdSchema,
    // Append-only eligible answers. Optional for compatibility with older Hosts.
    answer_revision: Type.Optional(Type.Integer({ minimum: 0 })),
    submitted_at: Type.Optional(IsoDateTimeStringSchema),
    submitted_message_refs: Type.Optional(Type.Array(MessageIdSchema)),
    successor_status: Type.Union([Type.Literal("not_materialized"), Type.Literal("materialized")]),
    successor_ref: Type.Optional(ClarificationSuccessorRefSchema),
    capabilities: Type.Object(
      {
        send_message: Type.Boolean(),
        submit: Type.Boolean(),
      },
      { additionalProperties: false },
    ),
    created_at: IsoDateTimeStringSchema,
    updated_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);

export const ActiveClarificationProjectionSchema = Type.Union([
  Type.Object({ state: Type.Literal("none") }, { additionalProperties: false }),
  Type.Object(
    {
      state: Type.Literal("active"),
      thread: ClarificationThreadProjectionSchema,
      round: ClarificationRoundProjectionSchema,
    },
    { additionalProperties: false },
  ),
]);

export const ClarificationRoundSummaryProjectionSchema = Type.Object(
  {
    id: ClarificationRoundRefSchema,
    thread_id: ClarificationThreadRefSchema,
    round_index: Type.Integer({ minimum: 1 }),
    status: Type.Union([Type.Literal("writable"), Type.Literal("sealed")]),
    title: Type.Optional(NonEmptyStringSchema),
    summary: NonEmptyStringSchema,
    submitted_at: Type.Optional(IsoDateTimeStringSchema),
    successor_status: Type.Union([Type.Literal("not_materialized"), Type.Literal("materialized")]),
    created_at: IsoDateTimeStringSchema,
    updated_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);

export const GetClarificationThreadResponseSchema = Type.Object(
  {
    thread: ClarificationThreadProjectionSchema,
    rounds: Type.Array(ClarificationRoundSummaryProjectionSchema),
  },
  { additionalProperties: false },
);

export const GetClarificationRoundResponseSchema = Type.Object(
  {
    thread: ClarificationThreadProjectionSchema,
    round: ClarificationRoundProjectionSchema,
  },
  { additionalProperties: false },
);

export const GetClarificationRoundMessagesRequestSchema = Type.Object(
  {
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 100 })),
    anchor: Type.Optional(Type.Union([Type.Literal("start"), Type.Literal("latest")])),
    before: Type.Optional(CursorSchema),
    after: Type.Optional(CursorSchema),
  },
  { additionalProperties: false },
);

export const SendClarificationRoundMessagePayloadSchema = Type.Object(
  {
    body: Type.String({ minLength: 1, maxLength: 100_000 }),
  },
  { additionalProperties: false },
);

export const SendClarificationRoundMessageDispositionSchema = Type.Union([
  Type.Object(
    { kind: Type.Literal("created"), message_id: Type.Optional(MessageIdSchema) },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("stale_round"),
      current_round_id: Type.Optional(ClarificationRoundRefSchema),
    },
    { additionalProperties: false },
  ),
  Type.Object({ kind: Type.Literal("chain_closed") }, { additionalProperties: false }),
  InterruptedCommandDispositionSchema,
]);

export const SendClarificationRoundMessageResultSchema = Type.Object(
  {
    message: Type.Optional(MessageProjectionSchema),
  },
  { additionalProperties: false },
);

export const SendClarificationRoundMessageBodySchema = commandEnvelopeSchema(
  SendClarificationRoundMessagePayloadSchema,
);

export const SendClarificationRoundMessageResponseSchema = commandResponseWithResultSchema(
  SendClarificationRoundMessageDispositionSchema,
  SendClarificationRoundMessageResultSchema,
);

export const SubmitClarificationRoundPayloadSchema = Type.Object(
  { expected_answer_revision: Type.Optional(Type.Integer({ minimum: 0 })) },
  { additionalProperties: false },
);

export const SubmitClarificationRoundDispositionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("accepted") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("no_answers") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("answers_changed"),
      current_answer_revision: Type.Integer({ minimum: 0 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("already_submitted"),
      successor_status: Type.Union([
        Type.Literal("not_materialized"),
        Type.Literal("materialized"),
      ]),
      successor_ref: Type.Optional(ClarificationSuccessorRefSchema),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("stale_round"),
      current_round_id: Type.Optional(ClarificationRoundRefSchema),
    },
    { additionalProperties: false },
  ),
  Type.Object({ kind: Type.Literal("chain_closed") }, { additionalProperties: false }),
  InterruptedCommandDispositionSchema,
]);

export const SubmitClarificationRoundResultSchema = Type.Object(
  {
    round: Type.Optional(ClarificationRoundProjectionSchema),
    materialization: Type.Optional(
      Type.Object(
        {
          status: Type.Union([Type.Literal("queued"), Type.Literal("already_materialized")]),
          successor_ref: Type.Optional(ClarificationSuccessorRefSchema),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export const SubmitClarificationRoundBodySchema = commandEnvelopeSchema(
  SubmitClarificationRoundPayloadSchema,
);

export const SubmitClarificationRoundResponseSchema = commandResponseWithResultSchema(
  SubmitClarificationRoundDispositionSchema,
  SubmitClarificationRoundResultSchema,
);

export const ClarificationChangedEventPayloadSchema = Type.Object(
  {
    reason: Type.Union([
      Type.Literal("round_opened"),
      Type.Literal("round_message_created"),
      Type.Literal("round_submitted"),
      Type.Literal("successor_materialized"),
      Type.Literal("chain_closed"),
      Type.Literal("recovered"),
    ]),
    thread_id: ClarificationThreadRefSchema,
    round_id: Type.Optional(ClarificationRoundRefSchema),
    successor_ref: Type.Optional(ClarificationSuccessorRefSchema),
  },
  { additionalProperties: false },
);
