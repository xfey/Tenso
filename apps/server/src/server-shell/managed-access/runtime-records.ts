import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { ProjectIdSchema, IdempotencyKeySchema } from "@tutti/shared/schemas/domain";
import {
  HostDelegationRefSchema,
  HostInstallationRefSchema,
  ProjectModelGrantRefSchema,
  ManagedRuntimeSessionRefSchema,
  ManagedRouteRefSchema,
  ManagedCredentialProjectionSchema,
  ManagedProviderCredentialSchema,
} from "@tutti/shared/schemas/internal";
import { ManagedLocalStateError } from "./private-store.js";
import { upgradeTieredPrivateRecord } from "./legacy-records.js";

export const ModelSessionOwnerSchema = Type.Object(
  {
    kind: Type.Union([Type.Literal("chat"), Type.Literal("workflow"), Type.Literal("task")]),
    ref: Type.String({ pattern: "^[A-Za-z0-9_-]{1,150}$" }),
  },
  { additionalProperties: false },
);
export type ModelSessionOwner = Static<typeof ModelSessionOwnerSchema>;
const Common = {
  version: Type.Literal(2),
  project_id: ProjectIdSchema,
  delegation_ref: HostDelegationRefSchema,
  grant_ref: ProjectModelGrantRefSchema,
  installation_ref: HostInstallationRefSchema,
  owner: ModelSessionOwnerSchema,
  session_ref: ManagedRuntimeSessionRefSchema,
  route_ref: Type.Optional(ManagedRouteRefSchema),
  provider_identity: Type.Optional(
    Type.Object(
      {
        model: Type.String({ minLength: 1, maxLength: 100 }),
        base_url: Type.String({ minLength: 1, maxLength: 500 }),
      },
      { additionalProperties: false },
    ),
  ),
};
const SessionSchema = Type.Union([
  Type.Object({ ...Common, state: Type.Literal("ready") }, { additionalProperties: false }),
  Type.Object(
    { ...Common, state: Type.Literal("issuing"), request_ref: IdempotencyKeySchema },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...Common,
      state: Type.Literal("active"),
      request_ref: IdempotencyKeySchema,
      credential: ManagedCredentialProjectionSchema,
      provider: ManagedProviderCredentialSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...Common,
      state: Type.Literal("revoking"),
      request_ref: IdempotencyKeySchema,
      credential: ManagedCredentialProjectionSchema,
    },
    { additionalProperties: false },
  ),
]);
export type NativeModelSession = Static<typeof SessionSchema>;
export function parseNativeModelSession(value: unknown): NativeModelSession {
  value = upgradeTieredPrivateRecord(value);
  if (!Value.Check(SessionSchema, value))
    throw new ManagedLocalStateError("managed_model_session_invalid");
  if (
    (value.state === "active" || value.state === "revoking") &&
    value.credential.session_ref !== value.session_ref
  )
    throw new ManagedLocalStateError("managed_model_session_invalid");
  return value;
}
export function readyModelSession(
  row: NativeModelSession,
): NativeModelSession & { state: "ready" } {
  return {
    version: row.version,
    project_id: row.project_id,
    delegation_ref: row.delegation_ref,
    grant_ref: row.grant_ref,
    installation_ref: row.installation_ref,
    owner: row.owner,
    session_ref: row.session_ref,
    state: "ready",
    ...(row.route_ref === undefined ? {} : { route_ref: row.route_ref }),
    ...(row.provider_identity === undefined ? {} : { provider_identity: row.provider_identity }),
  };
}
