import { Type } from "@sinclair/typebox";

import {
  IsoDateTimeStringSchema,
  RelayProjectRefSchema,
  RelayUploadRefSchema,
} from "../domain/index.js";

import {
  NonEmptyStringSchema,
  commandEnvelopeSchema,
  commandResponseWithResultSchema,
} from "./primitives.js";

export const MAX_REFERENCE_STAGED_UPLOAD_BYTES = 100 * 1024 * 1024;
export const MAX_SKILL_ZIP_STAGED_UPLOAD_BYTES = 50 * 1024 * 1024;
export const MAX_STAGED_UPLOAD_BYTES = Math.max(MAX_SKILL_ZIP_STAGED_UPLOAD_BYTES, MAX_REFERENCE_STAGED_UPLOAD_BYTES);

export const RelayUploadPurposeSchema = Type.Union([
  Type.Literal("reference_file"),
  Type.Literal("skill_zip"),
]);

export const Sha256DigestSchema = Type.String({
  pattern: "^sha256:[a-f0-9]{64}$",
});

function stagedUploadReferenceProperties(maxBytes: number) {
  return {
    upload_id: RelayUploadRefSchema,
    file_name: NonEmptyStringSchema,
    size_bytes: Type.Integer({ minimum: 1, maximum: maxBytes }),
    sha256: Sha256DigestSchema,
    media_type: Type.Optional(NonEmptyStringSchema),
  } as const;
}

export function maxStagedUploadBytesForPurpose(purpose: "reference_file" | "skill_zip"): number {
  return purpose === "skill_zip"
    ? MAX_SKILL_ZIP_STAGED_UPLOAD_BYTES
    : MAX_REFERENCE_STAGED_UPLOAD_BYTES;
}

export const StagedUploadReferenceProperties =
  stagedUploadReferenceProperties(MAX_STAGED_UPLOAD_BYTES);

export const ReferenceStagedUploadReferenceProperties = stagedUploadReferenceProperties(
  MAX_REFERENCE_STAGED_UPLOAD_BYTES,
);

export const SkillZipStagedUploadReferenceProperties = stagedUploadReferenceProperties(
  MAX_SKILL_ZIP_STAGED_UPLOAD_BYTES,
);

const StartRelayUploadBaseProperties = {
  relay_project_ref: RelayProjectRefSchema,
  file_name: NonEmptyStringSchema,
  sha256: Sha256DigestSchema,
  media_type: Type.Optional(NonEmptyStringSchema),
} as const;

export const ReferenceFileStartRelayUploadPayloadSchema = Type.Object(
  {
    ...StartRelayUploadBaseProperties,
    purpose: Type.Literal("reference_file"),
    size_bytes: Type.Integer({ minimum: 1, maximum: MAX_REFERENCE_STAGED_UPLOAD_BYTES }),
  },
  { additionalProperties: false },
);

export const SkillZipStartRelayUploadPayloadSchema = Type.Object(
  {
    ...StartRelayUploadBaseProperties,
    purpose: Type.Literal("skill_zip"),
    size_bytes: Type.Integer({ minimum: 1, maximum: MAX_SKILL_ZIP_STAGED_UPLOAD_BYTES }),
  },
  { additionalProperties: false },
);

export const StagedUploadReferenceSchema = Type.Object(StagedUploadReferenceProperties, {
  additionalProperties: false,
});

export const StartRelayUploadPayloadSchema = Type.Union([
  ReferenceFileStartRelayUploadPayloadSchema,
  SkillZipStartRelayUploadPayloadSchema,
]);

export const RelayUploadProjectionSchema = Type.Object(
  {
    upload_id: RelayUploadRefSchema,
    relay_project_ref: RelayProjectRefSchema,
    purpose: RelayUploadPurposeSchema,
    file_name: NonEmptyStringSchema,
    size_bytes: Type.Integer({ minimum: 1, maximum: MAX_STAGED_UPLOAD_BYTES }),
    sha256: Sha256DigestSchema,
    media_type: Type.Optional(NonEmptyStringSchema),
    expires_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);

export const PresignedUploadPutSchema = Type.Object(
  {
    method: Type.Literal("PUT"),
    url: Type.String({ minLength: 1 }),
    headers: Type.Optional(Type.Record(Type.String({ minLength: 1 }), Type.String())),
  },
  { additionalProperties: false },
);

export const StartRelayUploadDispositionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("started") }, { additionalProperties: false }),
]);

export const StartRelayUploadResultSchema = Type.Object(
  {
    upload: RelayUploadProjectionSchema,
    put: PresignedUploadPutSchema,
  },
  { additionalProperties: false },
);

export const StartRelayUploadBodySchema = commandEnvelopeSchema(StartRelayUploadPayloadSchema);

export const StartRelayUploadResponseSchema = commandResponseWithResultSchema(
  StartRelayUploadDispositionSchema,
  StartRelayUploadResultSchema,
);
