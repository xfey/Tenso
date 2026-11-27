import { RuntimeFailureSchema } from "./operation-status.js";

import { Type } from "@sinclair/typebox";

import {
  ActivityRefSchema,
  ClarificationRoundRefSchema,
  ClarificationThreadRefSchema,
  IsoDateTimeStringSchema,
  RecoverySummaryIdSchema,
  RunResultIdSchema,
  TaskIdSchema,
  TaskModuleIdSchema,
  WorkflowInvocationRefSchema,
} from "../domain/index.js";

import { CursorPageRequestSchema, NonEmptyStringSchema, cursorPageSchema } from "./primitives.js";

export const RunLineageSchema = Type.Object(
  {
    attempt: Type.Integer({ minimum: 1 }),
    kind: Type.Union([
      Type.Literal("initial"),
      Type.Literal("continuation"),
      Type.Literal("retry"),
    ]),
    parent_activity_ref: Type.Optional(ActivityRefSchema),
    root_activity_ref: Type.Optional(ActivityRefSchema),
  },
  { additionalProperties: false },
);

export const ResultAnchorSchema = Type.Union([
  Type.Object(
    { kind: Type.Literal("task"), task_id: TaskIdSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    { kind: Type.Literal("workflow"), workflow_ref: WorkflowInvocationRefSchema },
    { additionalProperties: false },
  ),
  Type.Object({ kind: Type.Literal("project") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("clarification_round"),
      clarification_round_ref: ClarificationRoundRefSchema,
    },
    { additionalProperties: false },
  ),
]);

export const TaskStatusSchema = Type.Union([
  Type.Literal("todo"),
  Type.Literal("running"),
  Type.Literal("pending"),
  Type.Literal("done"),
  Type.Literal("failed"),
]);

export const WorklistCompiledTaskSummarySchema = Type.Object(
  {
    task_id: TaskIdSchema,
    title: NonEmptyStringSchema,
    summary: Type.String(),
    status: TaskStatusSchema,
    module_id: TaskModuleIdSchema,
    module_name: NonEmptyStringSchema,
  },
  { additionalProperties: false },
);

export const ScratchpadReceiptProjectionSchema = Type.Object(
  {
    workflow_ref: WorkflowInvocationRefSchema,
    activity_ref: ActivityRefSchema,
    topic: Type.String(),
    background_summary: Type.String(),
    current_consensus: Type.Array(Type.String()),
    open_questions: Type.Array(Type.String()),
    task_changes: Type.Array(Type.String()),
    submitted_at: IsoDateTimeStringSchema,
    compiled_tasks: Type.Optional(Type.Array(WorklistCompiledTaskSummarySchema)),
  },
  { additionalProperties: false },
);

export const ScratchpadProjectionSchema = Type.Object(
  {
    id: Type.Literal("current"),
    state: Type.Union([Type.Literal("empty"), Type.Literal("ready"), Type.Literal("submitted")]),
    topic: Type.String(),
    background_summary: Type.String(),
    current_consensus: Type.Array(Type.String()),
    open_questions: Type.Array(Type.String()),
    task_changes: Type.Array(Type.String()),
    updated_by_activity_ref: Type.Optional(ActivityRefSchema),
    updated_at: Type.Optional(IsoDateTimeStringSchema),
    submitted_by_activity_ref: Type.Optional(ActivityRefSchema),
    submitted_by_workflow_ref: Type.Optional(WorkflowInvocationRefSchema),
    submitted_at: Type.Optional(IsoDateTimeStringSchema),
    receipts: Type.Array(ScratchpadReceiptProjectionSchema),
  },
  { additionalProperties: false },
);

export const TaskModuleProjectionSchema = Type.Object(
  {
    id: TaskModuleIdSchema,
    name: NonEmptyStringSchema,
    summary: Type.Optional(Type.String()),
    order: Type.Integer(),
    archived: Type.Boolean(),
    created_at: IsoDateTimeStringSchema,
    updated_at: Type.Optional(IsoDateTimeStringSchema),
  },
  { additionalProperties: false },
);

export const TaskProjectionSchema = Type.Object(
  {
    id: TaskIdSchema,
    module_id: TaskModuleIdSchema,
    title: NonEmptyStringSchema,
    summary: Type.String(),
    status: TaskStatusSchema,
    order: Type.Integer(),
    current_activity_ref: Type.Optional(ActivityRefSchema),
    active_clarification_thread_ref: Type.Optional(ClarificationThreadRefSchema),
    latest_run_result_id: Type.Optional(RunResultIdSchema),
    created_from_workflow_ref: WorkflowInvocationRefSchema,
    created_at: IsoDateTimeStringSchema,
    updated_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);

export const WorklistProjectionSchema = Type.Object(
  {
    modules: Type.Array(
      Type.Object(
        {
          module: TaskModuleProjectionSchema,
          tasks: Type.Array(TaskProjectionSchema),
        },
        { additionalProperties: false },
      ),
    ),
    updated_at: Type.Optional(IsoDateTimeStringSchema),
  },
  { additionalProperties: false },
);

export const TaskContractProjectionSchema = Type.Object(
  {
    goal: Type.String(),
    scope: Type.Array(Type.String()),
  },
  { additionalProperties: false },
);

export const CheckSkipReasonCodeSchema = Type.Union([
  Type.Literal("no_validation_command_found"),
  Type.Literal("project_has_no_test_setup"),
  Type.Literal("validation_not_applicable"),
  Type.Literal("command_prerequisite_missing"),
  Type.Literal("command_requires_external_service"),
  Type.Literal("command_requires_secret"),
  Type.Literal("command_requires_interactive_input"),
  Type.Literal("command_too_expensive_for_mvp"),
  Type.Literal("unsafe_command_blocked"),
  Type.Literal("known_failing_baseline"),
]);

export const ExternalSideEffectSummaryProjectionSchema = Type.Object(
  {
    status: Type.Union([
      Type.Literal("succeeded"),
      Type.Literal("failed"),
      Type.Literal("unknown"),
    ]),
    target: Type.Optional(NonEmptyStringSchema),
    redacted_summary: Type.String(),
    started_at: Type.Optional(IsoDateTimeStringSchema),
    finished_at: Type.Optional(IsoDateTimeStringSchema),
  },
  { additionalProperties: false },
);

export const TaskDetailResultProjectionSchema = Type.Object(
  {
    latest_run_result_id: Type.Optional(RunResultIdSchema),
    result_kind: Type.Optional(
      Type.Union([Type.Literal("needs_human"), Type.Literal("finished"), Type.Literal("failed")]),
    ),
    run_lineage: Type.Optional(RunLineageSchema),
    clarification_thread_ref: Type.Optional(ClarificationThreadRefSchema),
    outcome: Type.Optional(Type.Union([Type.Literal("completed"), Type.Literal("failed")])),
    summary: Type.Optional(Type.String()),
    checks: Type.Optional(
      Type.Union([Type.Literal("passed"), Type.Literal("failed"), Type.Literal("skipped")]),
    ),
    docs: Type.Optional(
      Type.Union([
        Type.Literal("updated"),
        Type.Literal("checked_no_change"),
        Type.Literal("not_checked"),
        Type.Literal("sync_deferred"),
      ]),
    ),
    skip_reason_code: Type.Optional(CheckSkipReasonCodeSchema),
    skip_reason_summary: Type.Optional(Type.String()),
    external_side_effects: Type.Optional(Type.Array(ExternalSideEffectSummaryProjectionSchema)),
    changed_paths: Type.Optional(Type.Array(Type.String())),
    user_note_candidate: Type.Optional(Type.String()),
    promotion: Type.Optional(
      Type.Object(
        {
          status: Type.Union([
            Type.Literal("promoted"),
            Type.Literal("not_promoted"),
            Type.Literal("not_attempted"),
          ]),
          summary: Type.Optional(Type.String()),
          reason_code: Type.Optional(NonEmptyStringSchema),
          commit_oid: Type.Optional(NonEmptyStringSchema),
        },
        { additionalProperties: false },
      ),
    ),
    failure: Type.Optional(RuntimeFailureSchema),
    error_code: Type.Optional(NonEmptyStringSchema),
    retryable: Type.Optional(Type.Boolean()),
    retry_action: Type.Optional(Type.Union([Type.Literal("retryable"), Type.Literal("retried")])),
    updated_at: Type.Optional(IsoDateTimeStringSchema),
  },
  { additionalProperties: false },
);

export const TaskDetailProjectionSchema = Type.Object(
  {
    task: TaskProjectionSchema,
    detail: Type.Object(
      {
        task_id: TaskIdSchema,
        contract: TaskContractProjectionSchema,
        result: TaskDetailResultProjectionSchema,
        frozen_contract_since_activity_ref: Type.Optional(ActivityRefSchema),
        updated_at: IsoDateTimeStringSchema,
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

export const RunResultProjectionSchema = Type.Union([
  Type.Object(
    {
      id: RunResultIdSchema,
      activity_ref: ActivityRefSchema,
      task_id: TaskIdSchema,
      run_lineage: RunLineageSchema,
      result_kind: Type.Literal("needs_human"),
      summary: Type.String(),
      clarification_thread_ref: ClarificationThreadRefSchema,
      created_at: IsoDateTimeStringSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      id: RunResultIdSchema,
      activity_ref: ActivityRefSchema,
      task_id: TaskIdSchema,
      run_lineage: RunLineageSchema,
      result_kind: Type.Literal("finished"),
      failure: Type.Optional(RuntimeFailureSchema),
      outcome: Type.Union([Type.Literal("completed"), Type.Literal("failed")]),
      summary: Type.String(),
      user_note_candidate: Type.Optional(Type.String()),
      checks: Type.Union([Type.Literal("passed"), Type.Literal("failed"), Type.Literal("skipped")]),
      docs: Type.Union([
        Type.Literal("updated"),
        Type.Literal("checked_no_change"),
        Type.Literal("not_checked"),
        Type.Literal("sync_deferred"),
      ]),
      skip_reason_code: Type.Optional(CheckSkipReasonCodeSchema),
      skip_reason_summary: Type.Optional(Type.String()),
      external_side_effects: Type.Optional(Type.Array(ExternalSideEffectSummaryProjectionSchema)),
      retry_action: Type.Optional(Type.Union([Type.Literal("retryable"), Type.Literal("retried")])),
      created_at: IsoDateTimeStringSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      id: RunResultIdSchema,
      activity_ref: ActivityRefSchema,
      task_id: TaskIdSchema,
      run_lineage: RunLineageSchema,
      result_kind: Type.Literal("failed"),
      summary: Type.String(),
      failure: Type.Optional(RuntimeFailureSchema),
      error_code: NonEmptyStringSchema,
      retryable: Type.Boolean(),
      retry_action: Type.Optional(Type.Union([Type.Literal("retryable"), Type.Literal("retried")])),
      created_at: IsoDateTimeStringSchema,
    },
    { additionalProperties: false },
  ),
]);

export const TaskRunResultsPageSchema = cursorPageSchema(RunResultProjectionSchema);

export const RecoverySummaryProjectionSchema = Type.Object(
  {
    recovery_summary_id: RecoverySummaryIdSchema,
    summary: Type.String({ minLength: 1 }),
    affected_activities: Type.Array(ActivityRefSchema),
    affected_activity_count: Type.Integer({ minimum: 0 }),
    created_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);

export const GetRecoverySummariesRequestSchema = CursorPageRequestSchema;

export const GetRecoverySummariesResponseSchema = cursorPageSchema(RecoverySummaryProjectionSchema);

export const GetRecoverySummaryResponseSchema = Type.Object(
  {
    recovery_summary: RecoverySummaryProjectionSchema,
  },
  { additionalProperties: false },
);
