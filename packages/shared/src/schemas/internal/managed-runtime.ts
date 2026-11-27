import { Type, type Static } from "@sinclair/typebox";
import { ID_PREFIXES, ULID_BODY_PATTERN } from "../../ids/index.js";
import {
  RelayAccountRefSchema,
  RelayProjectRefSchema,
  IdempotencyKeySchema,
} from "../domain/index.js";
import {
  HostDelegationRefSchema,
  HostInstallationRefSchema,
  ProjectModelGrantRefSchema,
} from "./project-authority.js";

export const ManagedDelegationScopeFields = {
  account_ref: RelayAccountRefSchema,
  relay_project_ref: RelayProjectRefSchema,
  delegation_ref: HostDelegationRefSchema,
  grant_ref: ProjectModelGrantRefSchema,
  installation_ref: HostInstallationRefSchema,
};
const CapabilityFields = {
  issuer: Type.String({ minLength: 1, maxLength: 200 }),
  nonce: IdempotencyKeySchema,
  issued_at: Type.Integer({ minimum: 0 }),
  expires_at: Type.Integer({ minimum: 0 }),
};
export const ManagedRuntimeAuthoritySchema = Type.Object(
  {
    version: Type.Literal(3),
    audience: Type.Literal("tutti-managed-runtime"),
    ...CapabilityFields,
    ...ManagedDelegationScopeFields,
    funding_kind: Type.Literal("trial"),
  },
  { additionalProperties: false },
);
export type ManagedRuntimeAuthority = Static<typeof ManagedRuntimeAuthoritySchema>;

// Operator/service control only; never issued to native or browser callers.
export const ManagedRevocationAuthoritySchema = Type.Object(
  {
    version: Type.Literal(1),
    audience: Type.Literal("tutti-managed-revocation"),
    ...CapabilityFields,
    ...ManagedDelegationScopeFields,
  },
  { additionalProperties: false },
);
export type ManagedRevocationAuthority = Static<typeof ManagedRevocationAuthoritySchema>;

export const NativeRuntimeAuthorizationSchema = Type.Object(
  {
    authorization: Type.String({
      pattern: "^tma3\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]{86}$",
      maxLength: 3500,
    }),
    expires_at: Type.Integer({ minimum: 0 }),
    control_origin: Type.String({ minLength: 1, maxLength: 500 }),
    delegation_ref: HostDelegationRefSchema,
  },
  { additionalProperties: false },
);

const managedId = (prefix: string) => Type.String({ pattern: `^${prefix}${ULID_BODY_PATTERN}$` });
export const ManagedRuntimeSessionRefSchema = managedId(ID_PREFIXES.managedSession);
export const ManagedRuntimeCredentialRefSchema = managedId(ID_PREFIXES.managedCredential);
export const ManagedRouteRefSchema = Type.String({ pattern: "^[a-z0-9][a-z0-9-]{1,60}$" });
export const ManagedProviderIdentitySchema = Type.Object(
  {
    base_url: Type.String({ minLength: 1, maxLength: 500 }),
    model: Type.String({ pattern: "^tutti-[a-z0-9-]{1,80}$" }),
  },
  { additionalProperties: false },
);
export const ManagedSessionResultSchema = Type.Object(
  {
    session_ref: ManagedRuntimeSessionRefSchema,
    route_ref: ManagedRouteRefSchema,
    disposition: Type.Union([Type.Literal("created"), Type.Literal("existing")]),
    provider: ManagedProviderIdentitySchema,
  },
  { additionalProperties: false },
);
export const ManagedCredentialProjectionSchema = Type.Object(
  {
    credential_ref: ManagedRuntimeCredentialRefSchema,
    session_ref: ManagedRuntimeSessionRefSchema,
    device_ref: managedId(ID_PREFIXES.managedDevice),
    state: Type.Union([
      Type.Literal("creating"),
      Type.Literal("active"),
      Type.Literal("expired"),
      Type.Literal("revoking"),
      Type.Literal("revoked"),
    ]),
    expires_at: Type.Integer({ minimum: 0 }),
    // Null removes only the credential cap; New API still enforces the account balance.
    quota_cap: Type.Union([Type.Null(), Type.Integer({ minimum: 1 })]),
  },
  { additionalProperties: false },
);
export const ManagedProviderCredentialSchema = Type.Object(
  {
    base_url: Type.String({ minLength: 1, maxLength: 500 }),
    model: Type.String({ pattern: "^tutti-[a-z0-9-]{1,80}$" }),
    api_key: Type.String({ minLength: 16, maxLength: 1024, pattern: "^[^\\s]+$" }),
  },
  { additionalProperties: false },
);
export const ManagedCredentialIssueResultSchema = Type.Union([
  Type.Object(
    {
      disposition: Type.Literal("issued"),
      credential: ManagedCredentialProjectionSchema,
      route_ref: ManagedRouteRefSchema,
      provider: ManagedProviderCredentialSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { disposition: Type.Literal("already_issued"), credential: ManagedCredentialProjectionSchema },
    { additionalProperties: false },
  ),
]);
export const ManagedCredentialRevokeResultSchema = Type.Object(
  { disposition: Type.Literal("revoked"), credential: ManagedCredentialProjectionSchema },
  { additionalProperties: false },
);
export type ManagedProviderCredential = Static<typeof ManagedProviderCredentialSchema>;
export type ManagedCredentialProjection = Static<typeof ManagedCredentialProjectionSchema>;
