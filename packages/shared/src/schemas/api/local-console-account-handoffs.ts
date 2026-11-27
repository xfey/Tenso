import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";

import { IsoDateTimeStringSchema } from "../domain/index.js";

export const LOCAL_CONSOLE_ACCOUNT_HANDOFF_TOKEN_MIN_LENGTH = 32;
export const LOCAL_CONSOLE_ACCOUNT_HANDOFF_TOKEN_MAX_LENGTH = 128;

export const RegisterLocalConsoleAccountHandoffBodySchema = Type.Object(
  {
    setup_access: Type.Optional(Type.Literal(true)),
    handoff_token: Type.String({
      minLength: LOCAL_CONSOLE_ACCOUNT_HANDOFF_TOKEN_MIN_LENGTH,
      maxLength: LOCAL_CONSOLE_ACCOUNT_HANDOFF_TOKEN_MAX_LENGTH,
      pattern: "^[A-Za-z0-9_-]+$",
    }),
  },
  { additionalProperties: false },
);

export const RegisterLocalConsoleAccountHandoffResponseSchema = Type.Object(
  {
    expires_at: IsoDateTimeStringSchema,
    visibility: Type.Literal("hash_only"),
  },
  { additionalProperties: false },
);

export type RegisterLocalConsoleAccountHandoffBody = Static<
  typeof RegisterLocalConsoleAccountHandoffBodySchema
>;
export type RegisterLocalConsoleAccountHandoffResponse = Static<
  typeof RegisterLocalConsoleAccountHandoffResponseSchema
>;
