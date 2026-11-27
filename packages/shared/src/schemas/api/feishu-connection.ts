import { Type, type Static } from "@sinclair/typebox";
export const FeishuConnectionSchema = Type.Object(
  {
    state: Type.Union([Type.Literal("active"), Type.Literal("disabled")]),
    version: Type.Integer({ minimum: 1 }),
    reason: Type.Union([Type.Null(), Type.Literal("bot_removed"), Type.Literal("group_dissolved")]),
  },
  { additionalProperties: false },
);
export type FeishuConnection = Static<typeof FeishuConnectionSchema>;
