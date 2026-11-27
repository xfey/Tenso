import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { ProjectId } from "@tutti/shared/ids";
import {
  IdempotencyKeySchema,
  ProjectIdSchema,
  RelayProjectRefSchema,
} from "@tutti/shared/schemas/domain";
import {
  AuthoritySecretSchema,
  AuthorityTimestampSchema,
  isAuthorityTimestamp,
  HostInstallationRefSchema,
  HostDelegationProjectionSchema,
  ManagedCreationRefSchema,
} from "@tutti/shared/schemas/internal";
import { ManagedLocalStateError } from "./private-store.js";
import { upgradeTieredPrivateRecord } from "./legacy-records.js";

export const InstallationSchema = Type.Object(
  {
    version: Type.Literal(1),
    relay_origin: Type.String({ maxLength: 500 }),
    installation_ref: HostInstallationRefSchema,
    secret: AuthoritySecretSchema,
    created_at: AuthorityTimestampSchema,
  },
  { additionalProperties: false },
);
export type Installation = Static<typeof InstallationSchema>;

const DraftFields = {
  version: Type.Literal(2),
  request_ref: IdempotencyKeySchema,
  project_id: ProjectIdSchema,
  relay_origin: Type.String({ maxLength: 500 }),
  installation_ref: HostInstallationRefSchema,
  workspace_root: Type.String({ minLength: 1, maxLength: 4096 }),
  display_name: Type.String({ minLength: 1, maxLength: 80 }),
  description: Type.Optional(Type.String({ maxLength: 160 })),
  surface: Type.Union([Type.Literal("standalone"), Type.Literal("feishu")]),
  existing_relay_project_ref: Type.Optional(RelayProjectRefSchema),
  previous_request_ref: Type.Optional(IdempotencyKeySchema),
  handoff_token: AuthoritySecretSchema,
  host_registration_secret: AuthoritySecretSchema,
  created_at: AuthorityTimestampSchema,
  expires_at: AuthorityTimestampSchema,
};
export const CreationJournalSchema = Type.Union([
  Type.Object(
    { ...DraftFields, state: Type.Literal("awaiting_authorization") },
    { additionalProperties: false },
  ),
  Type.Object(
    { ...DraftFields, state: Type.Literal("prepared"), creation_ref: ManagedCreationRefSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...DraftFields,
      state: Type.Union([
        Type.Literal("validated"),
        Type.Literal("validation_unknown"),
        Type.Literal("validation_failed"),
      ]),
      creation_ref: ManagedCreationRefSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...DraftFields,
      state: Type.Literal("registered"),
      creation_ref: ManagedCreationRefSchema,
      authority: HostDelegationProjectionSchema,
    },
    { additionalProperties: false },
  ),
]);
export type CreationJournal = Static<typeof CreationJournalSchema> & { project_id: ProjectId };

export const NativeProjectPointerSchema = Type.Object(
  {
    version: Type.Literal(1),
    project_id: ProjectIdSchema,
    request_ref: IdempotencyKeySchema,
    disabled: Type.Optional(Type.Literal(true)),
  },
  { additionalProperties: false },
);

export function parseInstallation(raw: unknown, origin: string): Installation {
  if (
    !Value.Check(InstallationSchema, raw) ||
    raw.relay_origin !== origin ||
    !isAuthorityTimestamp(raw.created_at)
  )
    throw new ManagedLocalStateError("managed_installation_invalid");
  return raw;
}
export function parseJournal(raw: unknown, origin: string, requestRef: string): CreationJournal {
  raw = upgradeTieredPrivateRecord(raw, true);
  if (
    !Value.Check(CreationJournalSchema, raw) ||
    raw.relay_origin !== origin ||
    raw.request_ref !== requestRef ||
    !isAuthorityTimestamp(raw.created_at) ||
    !isAuthorityTimestamp(raw.expires_at) ||
    raw.expires_at <= raw.created_at
  )
    throw new ManagedLocalStateError("managed_journal_invalid");
  // ProjectIdSchema checked the complete branded ID pattern above.
  return raw as CreationJournal;
}
