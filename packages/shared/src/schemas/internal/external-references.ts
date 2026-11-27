import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  ExternalReferenceListSchema,
  ReferenceSubmissionRefSchema,
  type ExternalReferenceList,
  ReferenceAuthorizationRefSchema,
  ReferenceAuthorizationRequiredSchema,
  ReferenceAuthorizationSchema,
  type ReferenceAuthorization,
  type ReferenceAuthorizationRequired,
} from "../api/external-references.js";
import {
  ExternalReferenceDescriptorSchema,
  ExternalReferenceRefSchema,
} from "../api/external-references.js";
import {
  HostConnectionRefSchema,
  EventRefSchema,
  ProjectIdSchema,
  RelayProjectRefSchema,
  RelayUploadRefSchema,
} from "../domain/index.js";

export const EXTERNAL_REFERENCE_CONTROL_PATH = "/internal/v1/external-references";
export const EXTERNAL_REFERENCE_HOST_PATH = "/host-control/v1/external-references";
export const ExternalReferenceAuthoritySchema = Type.Object(
  {
    project_ref: RelayProjectRefSchema,
    lifecycle_version: Type.Optional(Type.Integer({ minimum: 1 })),
    installation_ref: Type.String({ minLength: 1, maxLength: 512 }),
    binding_ref: Type.String({ minLength: 1, maxLength: 512 }),
    external_subject_ref: Type.String({ pattern: "^open_id:[A-Za-z0-9_-]{1,500}$" }),
    role: Type.Union([Type.Literal("owner"), Type.Literal("member")]),
  },
  { additionalProperties: false },
);
const common = {
  authority: ExternalReferenceAuthoritySchema,
  request_ref: Type.String({ pattern: "^eref_[a-f0-9]{32}$" }),
};
const SourceRead = { source_ref: ExternalReferenceRefSchema };
// PUT URL is a transient, private Relay-issued staging capability. Never log or persist it.
export const ExternalReferenceControlRequestSchema = Type.Union([
  Type.Object(
    { ...common, action: Type.Literal("list"), include_pending: Type.Optional(Type.Boolean()) },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...common,
      action: Type.Literal("register"),
      document_url: Type.String({ minLength: 1, maxLength: 2048 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { ...common, action: Type.Literal("confirm"), submission_ref: ReferenceSubmissionRefSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    { ...common, ...SourceRead, action: Type.Literal("prepare") },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...common,
      action: Type.Literal("resolve"),
      document_url: Type.String({ minLength: 1, maxLength: 2048 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...common,
      action: Type.Literal("authorization_status"),
      authorization_ref: ReferenceAuthorizationRefSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...common,
      ...SourceRead,
      action: Type.Literal("transfer"),
      transfer_ref: Type.String({ pattern: "^transfer_[a-f0-9]{32}$" }),
      put_url: Type.String({ maxLength: 8192, pattern: "^https://" }),
      headers: Type.Record(Type.String({ maxLength: 128 }), Type.String({ maxLength: 2048 })),
    },
    { additionalProperties: false },
  ),
]);
export const ExternalReferencePreparedSchema = Type.Object(
  {
    source: ExternalReferenceDescriptorSchema,
    revision: Type.String({ minLength: 1, maxLength: 256 }),
    sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }),
    size_bytes: Type.Integer({ minimum: 0, maximum: 10485760 }),
    media_type: Type.String({ minLength: 1, maxLength: 128 }),
    transfer_ref: Type.String({ pattern: "^transfer_[a-f0-9]{32}$" }),
  },
  { additionalProperties: false },
);
export const ExternalReferenceReadResultSchema = Type.Object(
  {
    ...ExternalReferencePreparedSchema.properties,
    upload_id: Type.Optional(RelayUploadRefSchema),
  },
  { additionalProperties: false },
);
export const ExternalReferenceHostRequestSchema = Type.Object(
  {
    supports_drive_files: Type.Optional(Type.Boolean()),
    invocation_ref: Type.Optional(EventRefSchema),
    project_identity: Type.Object(
      { source: Type.Literal("git_config"), project_id: ProjectIdSchema },
      { additionalProperties: false },
    ),
    host_auth: Type.Object(
      {
        kind: Type.Literal("host_registration_secret_v1"),
        secret: Type.String({ minLength: 1, maxLength: 512 }),
      },
      { additionalProperties: false },
    ),
    relay_project_ref: RelayProjectRefSchema,
    host_connection_ref: HostConnectionRefSchema,
    request_ref: common.request_ref,
    action: Type.Union([
      Type.Literal("list"),
      Type.Literal("read"),
      Type.Literal("resolve"),
      Type.Literal("authorization_status"),
    ]),
    authorization_ref: Type.Optional(ReferenceAuthorizationRefSchema),
    source_ref: Type.Optional(ExternalReferenceRefSchema),
    document_url: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
  },
  { additionalProperties: false },
);
export type ExternalReferenceAuthority = Static<typeof ExternalReferenceAuthoritySchema>;
export type ExternalReferenceControlRequest = Static<typeof ExternalReferenceControlRequestSchema>;
export type ExternalReferencePrepared = Static<typeof ExternalReferencePreparedSchema>;
export type ExternalReferenceReadResult = Static<typeof ExternalReferenceReadResultSchema>;
export type ExternalReferenceHostRequest = Static<typeof ExternalReferenceHostRequestSchema>;
export function isReferenceAuthorization(value: unknown): value is ReferenceAuthorization {
  return Value.Check(ReferenceAuthorizationSchema, value);
}
export function isReferenceAuthorizationRequired(
  value: unknown,
): value is ReferenceAuthorizationRequired {
  return Value.Check(ReferenceAuthorizationRequiredSchema, value);
}
export function isExternalReferenceDescriptor(
  value: unknown,
): value is Static<typeof ExternalReferenceDescriptorSchema> {
  return Value.Check(ExternalReferenceDescriptorSchema, value);
}
export function isExternalReferenceList(value: unknown): value is ExternalReferenceList {
  return Value.Check(ExternalReferenceListSchema, value);
}
export function isExternalReferenceReadResult(
  value: unknown,
): value is ExternalReferenceReadResult {
  return (
    Value.Check(ExternalReferenceReadResultSchema, value) &&
    (value.size_bytes === 0 || value.upload_id !== undefined)
  );
}
