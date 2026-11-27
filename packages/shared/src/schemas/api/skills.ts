import { Type } from "@sinclair/typebox";

import { IsoDateTimeStringSchema } from "../domain/index.js";

import {
  InterruptedCommandDispositionSchema,
  NonEmptyStringSchema,
  commandEnvelopeSchema,
  commandResponseSchema,
  commandResponseWithResultSchema,
} from "./primitives.js";
import { SkillZipStagedUploadReferenceProperties } from "./uploads.js";

export const SkillNameSchema = Type.String({
  minLength: 1,
  maxLength: 96,
  pattern: "^[a-z0-9_-]+$",
});

const SkillRevisionSchema = Type.String({ pattern: "^[a-f0-9]{64}$" });
const SkillInstallationSchema = Type.Object(
  {
    source: Type.Union([Type.Literal("catalog"), Type.Literal("import")]),
    package_sha256: SkillRevisionSchema,
    version: Type.Optional(Type.String({ maxLength: 80 })),
    repository: Type.Optional(Type.String({ maxLength: 200 })),
    upstream_revision: Type.Optional(Type.String({ maxLength: 80 })),
  },
  { additionalProperties: false },
);

export const SkillProjectionSchema = Type.Object(
  {
    name: SkillNameSchema,
    description: NonEmptyStringSchema,
    short_description: Type.Optional(NonEmptyStringSchema),
    enabled: Type.Boolean(),
    source: Type.Literal("user"),
    installation: Type.Optional(SkillInstallationSchema),
    updated_at: Type.Optional(IsoDateTimeStringSchema),
  },
  { additionalProperties: false },
);

export const SkillDetailProjectionSchema = Type.Object(
  {
    name: SkillNameSchema,
    description: NonEmptyStringSchema,
    short_description: Type.Optional(NonEmptyStringSchema),
    enabled: Type.Boolean(),
    source: Type.Literal("user"),
    installation: Type.Optional(SkillInstallationSchema),
    updated_at: Type.Optional(IsoDateTimeStringSchema),
    skill_md: Type.String({ minLength: 1 }),
    revision: Type.Optional(SkillRevisionSchema),
    locally_modified: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export const GetSkillsResponseSchema = Type.Object(
  {
    items: Type.Array(SkillProjectionSchema),
  },
  { additionalProperties: false },
);

export const GetSkillParamsSchema = Type.Object(
  {
    skill_name: SkillNameSchema,
  },
  { additionalProperties: false },
);

export const GetSkillResponseSchema = Type.Object(
  {
    skill: SkillDetailProjectionSchema,
  },
  { additionalProperties: false },
);

export const ImportSkillZipPayloadSchema = Type.Object(
  {
    ...SkillZipStagedUploadReferenceProperties,
    expected_revision: Type.Optional(Type.Union([SkillRevisionSchema, Type.Null()])),
    expected_name: Type.Optional(SkillNameSchema),
    catalog_id: Type.Optional(SkillNameSchema),
  },
  { additionalProperties: false },
);

export const ImportSkillZipDispositionSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal("created"),
      skill_name: SkillNameSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("replaced"),
      skill_name: SkillNameSchema,
    },
    { additionalProperties: false },
  ),
  InterruptedCommandDispositionSchema,
]);

export const ImportSkillZipResultSchema = Type.Object(
  {
    skill: SkillDetailProjectionSchema,
  },
  { additionalProperties: false },
);

export const ImportSkillZipBodySchema = commandEnvelopeSchema(ImportSkillZipPayloadSchema);

export const ImportSkillZipResponseSchema = commandResponseWithResultSchema(
  ImportSkillZipDispositionSchema,
  ImportSkillZipResultSchema,
);

export const DeleteSkillPayloadSchema = Type.Object(
  {
    skill_name: SkillNameSchema,
    expected_revision: Type.Optional(SkillRevisionSchema),
  },
  { additionalProperties: false },
);

export const DeleteSkillDispositionSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal("deleted"),
      skill_name: SkillNameSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("not_found"),
      skill_name: SkillNameSchema,
    },
    { additionalProperties: false },
  ),
  InterruptedCommandDispositionSchema,
]);

export const DeleteSkillBodySchema = commandEnvelopeSchema(DeleteSkillPayloadSchema);

export const DeleteSkillResponseSchema = commandResponseSchema(DeleteSkillDispositionSchema);
