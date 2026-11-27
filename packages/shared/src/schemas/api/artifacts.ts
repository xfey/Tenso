import { Type } from "@sinclair/typebox";

import { IsoDateTimeStringSchema } from "../domain/index.js";

import {
  InterruptedCommandDispositionSchema,
  NonEmptyStringSchema,
  commandEnvelopeSchema,
  commandResponseWithResultSchema,
} from "./primitives.js";

export const ArtifactKindSchema = Type.Union([Type.Literal("static"), Type.Literal("server")]);

export const ArtifactTitleSchema = Type.String({ minLength: 1, maxLength: 120, pattern: "\\S" });

const ArtifactRepoPathSchema = Type.String({ minLength: 1 });

export const ArtifactStaticManifestSchema = Type.Object(
  {
    title: ArtifactTitleSchema,
    kind: Type.Literal("static"),
    root: ArtifactRepoPathSchema,
    entry: ArtifactRepoPathSchema,
    network: Type.Boolean(),
  },
  { additionalProperties: false },
);

export const ArtifactServerManifestSchema = Type.Object(
  {
    title: ArtifactTitleSchema,
    kind: Type.Literal("server"),
    cwd: ArtifactRepoPathSchema,
    entry: Type.String({ minLength: 1, maxLength: 256, pattern: "^/" }),
    network: Type.Boolean(),
  },
  { additionalProperties: false },
);

export const ArtifactManifestSchema = Type.Object(
  {
    version: Type.Literal(1),
    artifact: Type.Union([ArtifactStaticManifestSchema, ArtifactServerManifestSchema]),
  },
  { additionalProperties: false },
);

export const ArtifactPreviewStatusSchema = Type.Union([
  Type.Literal("ready"),
  Type.Literal("starting"),
  Type.Literal("idle"),
  Type.Literal("failed"),
]);

export const ArtifactSummaryProjectionSchema = Type.Object(
  {
    title: ArtifactTitleSchema,
    kind: ArtifactKindSchema,
    network: Type.Boolean(),
  },
  { additionalProperties: false },
);

export const ArtifactPreviewProjectionSchema = Type.Object(
  {
    status: ArtifactPreviewStatusSchema,
    url: Type.Optional(Type.String({ minLength: 1 })),
    error_message: Type.Optional(NonEmptyStringSchema),
    error_code: Type.Optional(NonEmptyStringSchema),
  },
  { additionalProperties: false },
);

export const ArtifactProjectionSchema = Type.Union([
  Type.Object(
    {
      status: Type.Literal("not_declared"),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      status: Type.Literal("invalid"),
      error: Type.Object(
        {
          code: NonEmptyStringSchema,
          message: NonEmptyStringSchema,
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      status: Type.Literal("declared"),
      preview_generation: NonEmptyStringSchema,
      artifact: ArtifactSummaryProjectionSchema,
      preview: ArtifactPreviewProjectionSchema,
    },
    { additionalProperties: false },
  ),
]);

export const GetArtifactsResponseSchema = Type.Object(
  {
    artifact: ArtifactProjectionSchema,
  },
  { additionalProperties: false },
);

export const IssueArtifactPreviewSessionPayloadSchema = Type.Object(
  {},
  { additionalProperties: false },
);

export const IssueArtifactPreviewSessionDispositionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("issued") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("not_declared") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("invalid_manifest"),
      message: NonEmptyStringSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("preview_not_ready"),
      status: Type.Union([Type.Literal("starting"), Type.Literal("idle"), Type.Literal("failed")]),
      message: Type.Optional(NonEmptyStringSchema),
    },
    { additionalProperties: false },
  ),
  InterruptedCommandDispositionSchema,
]);

export const IssueArtifactPreviewSessionResultSchema = Type.Object(
  {
    bootstrap_url: Type.String({ minLength: 1 }),
    expires_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);

export const IssueArtifactPreviewSessionBodySchema = commandEnvelopeSchema(
  IssueArtifactPreviewSessionPayloadSchema,
);
export const IssueArtifactPreviewSessionResponseSchema = commandResponseWithResultSchema(
  IssueArtifactPreviewSessionDispositionSchema,
  IssueArtifactPreviewSessionResultSchema,
);
