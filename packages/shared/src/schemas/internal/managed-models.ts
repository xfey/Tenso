import { Type, type Static } from "@sinclair/typebox";
import {
  RelayAccountRefSchema,
  RelayProjectRefSchema,
  IdempotencyKeySchema,
} from "../domain/index.js";

// Private capability contract. Never exported through browser OpenAPI.
export const ManagedModelAuthoritySchema = Type.Object(
  {
    version: Type.Literal(1),
    audience: Type.Literal("tutti-managed-models"),
    issuer: Type.String({ minLength: 1, maxLength: 200 }),
    account_ref: RelayAccountRefSchema,
    relay_project_ref: RelayProjectRefSchema,
    nonce: IdempotencyKeySchema,
    issued_at: Type.Integer({ minimum: 0 }),
    expires_at: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export const ManagedModelAuthorizationBodySchema = Type.Object(
  {
    relay_project_ref: RelayProjectRefSchema,
  },
  { additionalProperties: false },
);
export type ManagedModelAuthority = Static<typeof ManagedModelAuthoritySchema>;
export type ManagedModelAuthorizationBody = Static<typeof ManagedModelAuthorizationBodySchema>;
