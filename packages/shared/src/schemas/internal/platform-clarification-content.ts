import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { ClarificationRoundRefSchema, IsoDateTimeStringSchema } from "../domain/index.js";

/** Immutable request plus a monotonic Host projection, never Integration-owned round truth. */
export const PlatformClarificationContentSchema = Type.Object(
  {
    kind: Type.Literal("clarification"),
    round_id: ClarificationRoundRefSchema,
    version: Type.Integer({ minimum: 0 }),
    answer_revision: Type.Integer({ minimum: 0 }),
    closed_reason: Type.Optional(
      Type.Union([
        Type.Literal("resolved"),
        Type.Literal("contract_changed"),
        Type.Literal("cancelled"),
      ]),
    ),
    state: Type.Union([
      Type.Literal("writable"),
      Type.Literal("submitted"),
      Type.Literal("continued"),
      Type.Literal("closed"),
    ]),
    title: Type.String({ minLength: 1, maxLength: 512 }),
    request: Type.String({ minLength: 1, maxLength: 4_000 }),
    opened_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);
export type PlatformClarificationContent = Static<typeof PlatformClarificationContentSchema>;
