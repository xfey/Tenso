import { Type, type Static } from "@sinclair/typebox";
import { RelayProjectRefSchema, IsoDateTimeStringSchema } from "../domain/index.js";
const amount = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
export const CreditHistoryQuerySchema = Type.Object(
  {
    from: IsoDateTimeStringSchema,
    to: IsoDateTimeStringSchema,
    snapshot: Type.Optional(IsoDateTimeStringSchema),
    project_ref: Type.Optional(RelayProjectRefSchema),
    offset: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  { additionalProperties: false },
);
export const CreditHistorySchema = Type.Object(
  {
    from: IsoDateTimeStringSchema,
    to: IsoDateTimeStringSchema,
    as_of: IsoDateTimeStringSchema,
    total_microcredits: amount,
    request_count: amount,
    projects: Type.Array(
      Type.Object(
        {
          project_ref: Type.Union([RelayProjectRefSchema, Type.Null()]),
          project_name: Type.Optional(Type.String()),
          microcredits: amount,
          request_count: amount,
        },
        { additionalProperties: false },
      ),
    ),
    entries: Type.Array(
      Type.Object(
        {
          entry_ref: Type.String(),
          occurred_at: IsoDateTimeStringSchema,
          project_ref: Type.Union([RelayProjectRefSchema, Type.Null()]),
          model: Type.String(),
          microcredits: amount,
          input_tokens: Type.Optional(amount),
          output_tokens: Type.Optional(amount),
        },
        { additionalProperties: false },
      ),
      { maxItems: 50 },
    ),
    next_offset: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
  },
  { additionalProperties: false },
);
export type CreditHistoryQuery = Static<typeof CreditHistoryQuerySchema>;
export type CreditHistory = Static<typeof CreditHistorySchema>;
