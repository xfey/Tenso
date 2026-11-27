import { Type } from "@sinclair/typebox";

import { IsoDateTimeStringSchema } from "../domain/index.js";

import {
  InterruptedCommandDispositionSchema,
  commandEnvelopeSchema,
  commandResponseWithResultSchema,
} from "./primitives.js";

export const ReadStateScopeSchema = Type.Union([
  Type.Literal("chat"),
  Type.Literal("worklist"),
  Type.Literal("references"),
  Type.Literal("skills"),
]);

export const ReadStateScopeProjectionSchema = Type.Object(
  {
    scope: ReadStateScopeSchema,
    latest_event_cursor: Type.Integer({ minimum: 0 }),
    read_event_cursor: Type.Integer({ minimum: 0 }),
    has_unread: Type.Boolean(),
    updated_at: Type.Optional(IsoDateTimeStringSchema),
  },
  { additionalProperties: false },
);

export const ReadStateSummaryProjectionSchema = Type.Object(
  {
    generated_at: IsoDateTimeStringSchema,
    scopes: Type.Object(
      {
        chat: ReadStateScopeProjectionSchema,
        worklist: ReadStateScopeProjectionSchema,
        references: ReadStateScopeProjectionSchema,
        skills: ReadStateScopeProjectionSchema,
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

export const MarkReadPayloadSchema = Type.Object(
  {
    scope: ReadStateScopeSchema,
    up_to_event_cursor: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  { additionalProperties: false },
);

export const MarkReadDispositionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("marked") }, { additionalProperties: false }),
  InterruptedCommandDispositionSchema,
]);

export const MarkReadResultSchema = Type.Object(
  {
    read_state: ReadStateSummaryProjectionSchema,
  },
  { additionalProperties: false },
);

export const MarkReadBodySchema = commandEnvelopeSchema(MarkReadPayloadSchema);

export const MarkReadResponseSchema = commandResponseWithResultSchema(
  MarkReadDispositionSchema,
  MarkReadResultSchema,
);
