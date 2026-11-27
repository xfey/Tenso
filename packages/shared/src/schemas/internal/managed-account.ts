import { Type, type Static } from "@sinclair/typebox";
import { RelayAccountRefSchema, IdempotencyKeySchema } from "../domain/index.js";

// Read-only account ledger snapshot. Cannot create users, pin routes or issue keys.
export const ManagedAccountReadAuthoritySchema = Type.Object(
  {
    version: Type.Literal(1),
    audience: Type.Literal("tutti-managed-account-read"),
    issuer: Type.String({ minLength: 1, maxLength: 200 }),
    account_ref: RelayAccountRefSchema,
    nonce: IdempotencyKeySchema,
    issued_at: Type.Integer({ minimum: 0 }),
    expires_at: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export type ManagedAccountReadAuthority = Static<typeof ManagedAccountReadAuthoritySchema>;
