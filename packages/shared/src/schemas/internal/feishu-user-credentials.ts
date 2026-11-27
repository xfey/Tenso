import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";

import { IsoDateTimeStringSchema } from "../domain/index.js";

export const FEISHU_USER_CREDENTIAL_HANDOFF_PATH = "/internal/v1/feishu-user-credentials";

const SecretValueSchema = Type.String({
  minLength: 1,
  maxLength: 4_096,
  pattern: "^[^\\u0000-\\u001f\\u007f]+$",
});

export const FeishuUserCredentialRefSchema = Type.String({
  minLength: 36,
  maxLength: 36,
  pattern: "^feishu_user_[a-f0-9]{24}$",
});

export const FeishuUserCredentialHandoffSchema = Type.Object(
  {
    version: Type.Literal(1),
    installation_ref: Type.String({ minLength: 1, maxLength: 512 }),
    external_subject_ref: Type.String({
      minLength: 9,
      maxLength: 508,
      pattern: "^open_id:[A-Za-z0-9_-]{1,500}$",
    }),
    access_token: SecretValueSchema,
    refresh_token: SecretValueSchema,
    access_expires_at: IsoDateTimeStringSchema,
    refresh_expires_at: Type.Optional(IsoDateTimeStringSchema),
    scopes: Type.Array(Type.String({ minLength: 1, maxLength: 256 }), {
      minItems: 1,
      maxItems: 32,
      uniqueItems: true,
    }),
    authorized_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);

export const FeishuUserCredentialHandoffResponseSchema = Type.Object(
  {
    credential_ref: FeishuUserCredentialRefSchema,
    updated_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);

export type FeishuUserCredentialRef = Static<typeof FeishuUserCredentialRefSchema>;
export type FeishuUserCredentialHandoff = Static<typeof FeishuUserCredentialHandoffSchema>;
export type FeishuUserCredentialHandoffResponse = Static<
  typeof FeishuUserCredentialHandoffResponseSchema
>;
