import { Type } from "@sinclair/typebox";

export const ProviderUsageCategorySchema = Type.Union([
  Type.Literal("implementation"),
  Type.Literal("planning"),
  Type.Literal("context"),
  Type.Literal("qna"),
  Type.Literal("other"),
]);

export const ProviderUsageBreakdownProjectionSchema = Type.Object(
  {
    input_tokens: Type.Integer({ minimum: 0 }),
    cached_input_tokens: Type.Integer({ minimum: 0 }),
    output_tokens: Type.Integer({ minimum: 0 }),
    reasoning_output_tokens: Type.Integer({ minimum: 0 }),
    total_tokens: Type.Integer({ minimum: 0 }),
    event_count: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);

export const ProviderUsageSourceSummaryProjectionSchema = Type.Object(
  {
    source: Type.String({ minLength: 1 }),
    label: Type.String({ minLength: 1 }),
    category: ProviderUsageCategorySchema,
    input_tokens: Type.Integer({ minimum: 0 }),
    cached_input_tokens: Type.Integer({ minimum: 0 }),
    output_tokens: Type.Integer({ minimum: 0 }),
    reasoning_output_tokens: Type.Integer({ minimum: 0 }),
    total_tokens: Type.Integer({ minimum: 0 }),
    event_count: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);

export const ProviderUsageModelSummaryProjectionSchema = Type.Object(
  {
    model: Type.String({ minLength: 1 }),
    input_tokens: Type.Integer({ minimum: 0 }),
    cached_input_tokens: Type.Integer({ minimum: 0 }),
    output_tokens: Type.Integer({ minimum: 0 }),
    reasoning_output_tokens: Type.Integer({ minimum: 0 }),
    total_tokens: Type.Integer({ minimum: 0 }),
    event_count: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);

export const ProviderUsageProjectionSchema = Type.Object(
  {
    total_tokens: Type.Integer({ minimum: 0 }),
    totals: ProviderUsageBreakdownProjectionSchema,
    by_source: Type.Array(ProviderUsageSourceSummaryProjectionSchema),
    by_model: Type.Array(ProviderUsageModelSummaryProjectionSchema),
    recent_windows: Type.Object(
      {
        today: ProviderUsageBreakdownProjectionSchema,
        last_7_days: ProviderUsageBreakdownProjectionSchema,
        last_30_days: ProviderUsageBreakdownProjectionSchema,
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);
