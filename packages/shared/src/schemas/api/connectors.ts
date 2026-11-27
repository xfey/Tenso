import { Type, type Static } from "@sinclair/typebox";
import {
  commandEnvelopeSchema,
  commandResponseSchema,
  InterruptedCommandDispositionSchema,
} from "./primitives.js";

export const OfficialConnectorIdSchema = Type.Union([
  Type.Literal("openai_docs"),
  Type.Literal("cloudflare_docs"),
]);
export const GetConnectorsResponseSchema = Type.Object(
  {
    revision: Type.String({ pattern: "^[a-f0-9]{64}$" }),
    can_manage: Type.Boolean(),
    items: Type.Array(
      Type.Object(
        {
          id: OfficialConnectorIdSchema,
          name: Type.String(),
          publisher: Type.String(),
          description: Type.String(),
          website: Type.String(),
          enabled: Type.Boolean(),
        },
        { additionalProperties: false },
      ),
      { maxItems: 16 },
    ),
  },
  { additionalProperties: false },
);
export const SetConnectorPayloadSchema = Type.Object(
  {
    id: OfficialConnectorIdSchema,
    enabled: Type.Boolean(),
    expected_revision: Type.String({ pattern: "^[a-f0-9]{64}$" }),
  },
  { additionalProperties: false },
);
export const SetConnectorBodySchema = commandEnvelopeSchema(SetConnectorPayloadSchema);
export const SetConnectorDispositionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("updated") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("state_changed") }, { additionalProperties: false }),
  InterruptedCommandDispositionSchema,
]);
export const SetConnectorResponseSchema = commandResponseSchema(SetConnectorDispositionSchema);
export type OfficialConnectorId = Static<typeof OfficialConnectorIdSchema>;
export type GetConnectorsResponse = Static<typeof GetConnectorsResponseSchema>;
export type SetConnectorPayload = Static<typeof SetConnectorPayloadSchema>;
export type SetConnectorDisposition = Static<typeof SetConnectorDispositionSchema>;
export type SetConnectorResponse = { command_id: string; disposition: SetConnectorDisposition };
