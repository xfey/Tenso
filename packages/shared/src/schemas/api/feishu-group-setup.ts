import { Type, type Static } from "@sinclair/typebox";
export const FeishuGroupSetupSchema = Type.Object(
  {
    status: Type.Union([
      Type.Literal("authorization_required"),
      Type.Literal("ready"),
      Type.Literal("creating"),
      Type.Literal("connecting"),
      Type.Literal("connected"),
      Type.Literal("failed"),
    ]),
    project_name: Type.String(),
    display_name: Type.Optional(Type.String()),
    group_url: Type.Optional(Type.String()),
    error_code: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);
export const FeishuGroupSetupStartSchema = Type.Object(
  {
    setup: FeishuGroupSetupSchema,
    launch_url: Type.String(),
  },
  { additionalProperties: false },
);
export const FeishuGroupSetupTokenSchema = Type.String({ pattern: "^[A-Za-z0-9_-]{43}$" });
export const FeishuGroupSetupRequestSchema = Type.Object(
  {
    token: FeishuGroupSetupTokenSchema,
    state: Type.Optional(FeishuGroupSetupTokenSchema),
    authorization_code: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
  },
  { additionalProperties: false },
);
export type FeishuGroupSetup = Static<typeof FeishuGroupSetupSchema>;
export type FeishuGroupSetupStart = Static<typeof FeishuGroupSetupStartSchema>;
export type FeishuGroupSetupRequest = Static<typeof FeishuGroupSetupRequestSchema>;
