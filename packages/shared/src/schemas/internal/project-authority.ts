import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { ID_PREFIXES, ULID_BODY_PATTERN } from "../../ids/index.js";
import {
  IdempotencyKeySchema,
  ProjectIdSchema,
  RelayProjectRefSchema,
  RelayAccountRefSchema,
} from "../domain/index.js";

const id = (prefix: string) => Type.String({ pattern: `^${prefix}${ULID_BODY_PATTERN}$` });
export const ManagedCreationRefSchema = id(ID_PREFIXES.managedCreation);
export const HostInstallationRefSchema = id(ID_PREFIXES.hostInstallation);
export const HostDelegationRefSchema = id(ID_PREFIXES.hostDelegation);
export const ProjectModelGrantRefSchema = id(ID_PREFIXES.projectModelGrant);
export const AuthoritySecretSchema = Type.String({ pattern: "^[A-Za-z0-9_-]{43}$" });
export const AuthoritySecretHashSchema = Type.String({ pattern: "^sha256:[a-f0-9]{64}$" });
export const AuthorityTimestampSchema = Type.String({
  pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$",
});
export function isAuthorityTimestamp(value: string): boolean {
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}
export const PROJECT_TRIAL_POLICY = "trial-project-v1";
// Preparation creates no model credential or project truth. Native secrets never go to Web.
export const PrepareProjectAuthoritySchema = Type.Object(
  {
    request_ref: IdempotencyKeySchema,
    project_id: ProjectIdSchema,
    surface: Type.Union([Type.Literal("standalone"), Type.Literal("feishu")]),
    existing_relay_project_ref: Type.Optional(RelayProjectRefSchema),
    installation_ref: HostInstallationRefSchema,
    installation_secret_hash: AuthoritySecretHashSchema,
    handoff_token_hash: AuthoritySecretHashSchema,
    host_registration_secret_hash: AuthoritySecretHashSchema,
    trial_consent: Type.Literal(PROJECT_TRIAL_POLICY),
    expires_before: Type.Optional(AuthorityTimestampSchema),
  },
  { additionalProperties: false },
);
export type PrepareProjectAuthority = Static<typeof PrepareProjectAuthoritySchema>;

export const ConsoleProjectAuthoritySchema = Type.Object(
  {
    console_token: AuthoritySecretSchema,
    preparation: PrepareProjectAuthoritySchema,
  },
  { additionalProperties: false },
);
export type ConsoleProjectAuthority = Static<typeof ConsoleProjectAuthoritySchema>;

export const ManagedProjectBootstrapSchema = Type.Object(
  {
    kind: Type.Literal("managed_project_authority_v2"),
    creation_ref: ManagedCreationRefSchema,
    handoff_token: AuthoritySecretSchema,
    installation_ref: HostInstallationRefSchema,
    installation_secret: AuthoritySecretSchema,
  },
  { additionalProperties: false },
);
export type ManagedProjectBootstrap = Static<typeof ManagedProjectBootstrapSchema>;

export const HostDelegationStatusBodySchema = Type.Object(
  {
    delegation_ref: HostDelegationRefSchema,
    installation_ref: HostInstallationRefSchema,
    installation_secret: AuthoritySecretSchema,
    relay_project_ref: RelayProjectRefSchema,
    project_id: ProjectIdSchema,
    host_registration_secret: Type.String({ minLength: 32, maxLength: 256 }),
  },
  { additionalProperties: false },
);
export type HostDelegationStatusBody = Static<typeof HostDelegationStatusBodySchema>;

export const HostDelegationProjectionSchema = Type.Object(
  {
    delegation_ref: HostDelegationRefSchema,
    grant_ref: ProjectModelGrantRefSchema,
    relay_project_ref: RelayProjectRefSchema,
    installation_ref: HostInstallationRefSchema,
    funding_kind: Type.Literal("trial"),
    expires_at: Type.Null(),
    state: Type.Literal("active"),
    // not_enabled remains readable for pre-runtime private journals. Neither value
    // is a health/quota promise; every invocation still needs live native authority.
    model_access: Type.Union([
      Type.Literal("runtime_authority_required"),
      Type.Literal("not_enabled"),
    ]),
  },
  { additionalProperties: false },
);
export type HostDelegationProjection = Static<typeof HostDelegationProjectionSchema>;
export const ManagedCreationProjectionSchema = Type.Object(
  {
    creation_ref: ManagedCreationRefSchema,
    project_id: ProjectIdSchema,
    surface: Type.Union([Type.Literal("standalone"), Type.Literal("feishu")]),
    installation_ref: HostInstallationRefSchema,
    expires_at: AuthorityTimestampSchema,
    state: Type.Union([
      Type.Literal("prepared"),
      Type.Literal("activated"),
      Type.Literal("expired"),
      Type.Literal("revoked"),
    ]),
    relay_project_ref: Type.Optional(RelayProjectRefSchema),
  },
  { additionalProperties: false },
);
export type ManagedCreationProjection = Static<typeof ManagedCreationProjectionSchema>;
export const NativeCreationProofSchema = Type.Object(
  {
    request_ref: IdempotencyKeySchema,
    project_id: ProjectIdSchema,
    installation_ref: HostInstallationRefSchema,
    installation_secret: AuthoritySecretSchema,
    handoff_token: AuthoritySecretSchema,
    host_registration_secret: Type.String({ minLength: 32, maxLength: 256 }),
  },
  { additionalProperties: false },
);
export type NativeCreationProof = Static<typeof NativeCreationProofSchema>;
export const NativeCreationStatusSchema = Type.Object(
  {
    request_ref: IdempotencyKeySchema,
    account_ref: RelayAccountRefSchema,
    creation: ManagedCreationProjectionSchema,
    authority: Type.Optional(HostDelegationProjectionSchema),
  },
  { additionalProperties: false },
);
export type NativeCreationStatus = Static<typeof NativeCreationStatusSchema>;
export const isManagedProjectBootstrap = (value: unknown): value is ManagedProjectBootstrap =>
  Value.Check(ManagedProjectBootstrapSchema, value);
export const isHostDelegationProjection = (value: unknown): value is HostDelegationProjection =>
  Value.Check(HostDelegationProjectionSchema, value);

export const RevokeProjectAuthoritySchema = Type.Object(
  {
    command_id: IdempotencyKeySchema,
    target: Type.Union([
      Type.Object(
        { kind: Type.Literal("grant"), ref: ProjectModelGrantRefSchema },
        { additionalProperties: false },
      ),
      Type.Object(
        { kind: Type.Literal("delegation"), ref: HostDelegationRefSchema },
        { additionalProperties: false },
      ),
      Type.Object(
        { kind: Type.Literal("installation"), ref: HostInstallationRefSchema },
        { additionalProperties: false },
      ),
      Type.Object(
        { kind: Type.Literal("creation"), ref: ManagedCreationRefSchema },
        { additionalProperties: false },
      ),
    ]),
  },
  { additionalProperties: false },
);
export type RevokeProjectAuthority = Static<typeof RevokeProjectAuthoritySchema>;
