import { Type, type Static } from "@sinclair/typebox";
import { IdempotencyKeySchema, ProjectIdSchema, RelayAccountRefSchema } from "../domain/index.js";
import { HostInstallationRefSchema, ManagedCreationRefSchema } from "./project-authority.js";

// A fixed platform-funded connectivity probe, never a general model/key capability.
export const CreationValidationAuthoritySchema = Type.Object(
  {
    version: Type.Literal(2),
    audience: Type.Literal("tutti-creation-validation"),
    issuer: Type.String({ minLength: 1, maxLength: 200 }),
    account_ref: RelayAccountRefSchema,
    creation_ref: ManagedCreationRefSchema,
    project_id: ProjectIdSchema,
    installation_ref: HostInstallationRefSchema,
    creation_expires_at: Type.Integer({ minimum: 0 }),
    nonce: IdempotencyKeySchema,
    issued_at: Type.Integer({ minimum: 0 }),
    expires_at: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export type CreationValidationAuthority = Static<typeof CreationValidationAuthoritySchema>;

export const CreationValidationResultSchema = Type.Object(
  {
    creation_ref: ManagedCreationRefSchema,
    project_id: ProjectIdSchema,
    installation_ref: HostInstallationRefSchema,
    route_ref: Type.String({ pattern: "^[a-z0-9][a-z0-9-]{1,60}$" }),
    state: Type.Union([
      Type.Literal("started"),
      Type.Literal("succeeded"),
      Type.Literal("failed"),
      Type.Literal("unknown"),
    ]),
    reason_code: Type.Union([
      Type.Literal("validation_started"),
      Type.Literal("validation_succeeded"),
      Type.Literal("validation_route_unavailable"),
      Type.Literal("validation_http_rejected"),
      Type.Literal("validation_response_invalid"),
      Type.Literal("validation_transport_unknown"),
      Type.Literal("validation_interrupted"),
    ]),
    http_status: Type.Union([Type.Null(), Type.Integer({ minimum: 100, maximum: 599 })]),
  },
  { additionalProperties: false },
);
export type CreationValidationResult = Static<typeof CreationValidationResultSchema>;
