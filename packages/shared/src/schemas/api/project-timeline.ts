import { Type } from "@sinclair/typebox";

import {
  ActivityRefSchema,
  IsoDateTimeStringSchema,
  MessageIdSchema,
  RunResultIdSchema,
  TaskIdSchema,
  WorkflowInvocationRefSchema,
} from "../domain/index.js";
import {
  ProviderUsageBreakdownProjectionSchema,
  ProviderUsageModelSummaryProjectionSchema,
  ProviderUsageProjectionSchema,
  ProviderUsageSourceSummaryProjectionSchema,
} from "./provider-usage.js";

export const ProjectTimelineItemKindSchema = Type.Union([
  Type.Literal("task_accepted"),
  Type.Literal("task_update"),
  Type.Literal("checkpoint"),
]);

export const ProjectTimelineItemStatusSchema = Type.Union([
  Type.Literal("completed"),
  Type.Literal("failed"),
  Type.Literal("needs_human"),
]);

export const ProjectTimelineTaskUpdateStateSchema = Type.Union([
  Type.Literal("needs_input"),
  Type.Literal("completed"),
  Type.Literal("failed"),
]);

export const ProjectTimelineTraceToneSchema = Type.Union([
  Type.Literal("neutral"),
  Type.Literal("success"),
  Type.Literal("warning"),
  Type.Literal("error"),
]);

export const ProjectTimelineTraceLinkSchema = Type.Object(
  {
    kind: Type.Union([
      Type.Literal("worklist_task"),
      Type.Literal("chat_message"),
      Type.Literal("reference_file"),
      Type.Literal("repo_path"),
    ]),
    label: Type.String({ minLength: 1 }),
    task_id: Type.Optional(TaskIdSchema),
    message_id: Type.Optional(MessageIdSchema),
    path: Type.Optional(Type.String({ minLength: 1 })),
  },
  { additionalProperties: false },
);

export const ProjectTimelineSourceSnippetSchema = Type.Object(
  {
    message_id: MessageIdSchema,
    author: Type.String({ minLength: 1 }),
    body: Type.String(),
    created_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);

export const ProjectTimelineDecisionSummarySchema = Type.Object(
  {
    title: Type.Optional(Type.String({ minLength: 1 })),
    summary: Type.String({ minLength: 1 }),
    source: Type.Optional(
      Type.Union([
        Type.Literal("scratchpad"),
        Type.Literal("clarification"),
        Type.Literal("contract"),
      ]),
    ),
  },
  { additionalProperties: false },
);

export const ProjectTimelineClarificationTraceSchema = Type.Object(
  {
    title: Type.Optional(Type.String({ minLength: 1 })),
    summary: Type.Optional(Type.String()),
    request: Type.Optional(Type.String()),
    status: Type.Optional(Type.Union([Type.Literal("active"), Type.Literal("resolved")])),
    answer_count: Type.Optional(Type.Integer({ minimum: 0 })),
    answers: Type.Optional(Type.Array(ProjectTimelineSourceSnippetSchema)),
  },
  { additionalProperties: false },
);

export const ProjectTimelineChangeStatusSchema = Type.Union([
  Type.Literal("added"),
  Type.Literal("modified"),
  Type.Literal("deleted"),
  Type.Literal("renamed"),
  Type.Literal("unknown"),
]);

export const ProjectTimelineTraceCardSchema = Type.Object(
  {
    tone: ProjectTimelineTraceToneSchema,
    summary: Type.Optional(Type.String()),
    origin: Type.Optional(
      Type.Object(
        {
          title: Type.Optional(Type.String({ minLength: 1 })),
          summary: Type.Optional(Type.String()),
          snippets: Type.Optional(Type.Array(ProjectTimelineSourceSnippetSchema)),
          source_count: Type.Optional(Type.Integer({ minimum: 0 })),
          unavailable_reason: Type.Optional(Type.String({ minLength: 1 })),
        },
        { additionalProperties: false },
      ),
    ),
    decisions: Type.Optional(Type.Array(ProjectTimelineDecisionSummarySchema)),
    clarification: Type.Optional(ProjectTimelineClarificationTraceSchema),
    contract: Type.Optional(
      Type.Object(
        {
          goal: Type.String(),
          scope: Type.Array(Type.String()),
          truncated: Type.Optional(Type.Boolean()),
        },
        { additionalProperties: false },
      ),
    ),
    result: Type.Optional(
      Type.Object(
        {
          summary: Type.String(),
          error_code: Type.Optional(Type.String({ minLength: 1 })),
        },
        { additionalProperties: false },
      ),
    ),
    changes: Type.Optional(
      Type.Object(
        {
          items: Type.Array(
            Type.Object(
              {
                status: ProjectTimelineChangeStatusSchema,
                path: Type.String({ minLength: 1 }),
                previous_path: Type.Optional(Type.String({ minLength: 1 })),
              },
              { additionalProperties: false },
            ),
          ),
          total_count: Type.Integer({ minimum: 0 }),
          truncated: Type.Boolean(),
        },
        { additionalProperties: false },
      ),
    ),
    verification: Type.Optional(
      Type.Object(
        {
          checks: Type.Union([
            Type.Literal("passed"),
            Type.Literal("failed"),
            Type.Literal("skipped"),
          ]),
          skip_reason_code: Type.Optional(Type.String({ minLength: 1 })),
          skip_reason_summary: Type.Optional(Type.String()),
        },
        { additionalProperties: false },
      ),
    ),
    promotion: Type.Optional(
      Type.Object(
        {
          status: Type.Union([
            Type.Literal("promoted"),
            Type.Literal("not_promoted"),
            Type.Literal("not_attempted"),
          ]),
          commit_oid: Type.Optional(Type.String({ minLength: 1 })),
          commit_short_oid: Type.Optional(Type.String({ minLength: 1 })),
          summary: Type.Optional(Type.String()),
          reason_code: Type.Optional(Type.String({ minLength: 1 })),
        },
        { additionalProperties: false },
      ),
    ),
    checkpoint: Type.Optional(
      Type.Object(
        {
          counters: Type.Object(
            {
              completed: Type.Integer({ minimum: 0 }),
              failed: Type.Integer({ minimum: 0 }),
              remaining: Type.Integer({ minimum: 0 }),
            },
            { additionalProperties: false },
          ),
          items: Type.Array(
            Type.Object(
              {
                task_id: TaskIdSchema,
                title: Type.String({ minLength: 1 }),
                status: Type.Union([Type.Literal("done"), Type.Literal("failed")]),
                summary: Type.String(),
              },
              { additionalProperties: false },
            ),
          ),
          generated_files: Type.Optional(
            Type.Array(
              Type.Object(
                {
                  path: Type.String({ minLength: 1 }),
                  name: Type.String({ minLength: 1 }),
                },
                { additionalProperties: false },
              ),
            ),
          ),
          truncated: Type.Optional(Type.Boolean()),
        },
        { additionalProperties: false },
      ),
    ),
    links: Type.Array(ProjectTimelineTraceLinkSchema),
  },
  { additionalProperties: false },
);

export const ProjectTimelineItemSchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    kind: ProjectTimelineItemKindSchema,
    occurred_at: IsoDateTimeStringSchema,
    title: Type.String({ minLength: 1 }),
    summary: Type.Optional(Type.String()),
    task_id: Type.Optional(TaskIdSchema),
    task_title: Type.Optional(Type.String({ minLength: 1 })),
    activity_ref: Type.Optional(ActivityRefSchema),
    workflow_ref: Type.Optional(WorkflowInvocationRefSchema),
    run_result_id: Type.Optional(RunResultIdSchema),
    message_id: Type.Optional(MessageIdSchema),
    status: Type.Optional(ProjectTimelineItemStatusSchema),
    update_state: Type.Optional(ProjectTimelineTaskUpdateStateSchema),
    token_usage: Type.Optional(ProviderUsageBreakdownProjectionSchema),
    usage_sources: Type.Optional(Type.Array(ProviderUsageSourceSummaryProjectionSchema)),
    usage_models: Type.Optional(Type.Array(ProviderUsageModelSummaryProjectionSchema)),
    trace_card: Type.Optional(ProjectTimelineTraceCardSchema),
  },
  { additionalProperties: false },
);

export const ProjectTimelineResponseSchema = Type.Object(
  {
    generated_at: IsoDateTimeStringSchema,
    usage_overview: ProviderUsageProjectionSchema,
    items: Type.Array(ProjectTimelineItemSchema),
  },
  { additionalProperties: false },
);
