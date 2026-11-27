import { Type } from "@sinclair/typebox";

import { ArtifactTitleSchema } from "./artifacts.js";

export const ARTIFACT_FEEDBACK_MAX_ANNOTATIONS = 200;
export const ARTIFACT_FEEDBACK_MAX_SUMMARY_LENGTH = 1_000;
export const ARTIFACT_FEEDBACK_MAX_COMMENT_LENGTH = 5_000;
export const ARTIFACT_FEEDBACK_MAX_AUTHORED_TEXT_LENGTH = 1_001_000;
export const ARTIFACT_FEEDBACK_MAX_SERIALIZED_BYTES = 8 * 1_024 * 1_024;

export const ArtifactElementKindSchema = Type.Union([
  Type.Literal("control"),
  Type.Literal("content"),
  Type.Literal("container"),
]);

export const ArtifactSemanticContextSchema = Type.Object(
  {
    tag_name: Type.String({ minLength: 1, maxLength: 64 }),
    role: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
    accessible_name: Type.Optional(Type.String({ minLength: 1, maxLength: 160 })),
  },
  { additionalProperties: false },
);

export const ArtifactSemanticStateSchema = Type.Object(
  {
    expanded: Type.Optional(Type.Boolean()),
    selected: Type.Optional(Type.Boolean()),
    checked: Type.Optional(Type.Boolean()),
    pressed: Type.Optional(Type.Boolean()),
    disabled: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false, minProperties: 1 },
);

export const ArtifactSemanticSnapshotSchema = Type.Object(
  {
    element_kind: ArtifactElementKindSchema,
    tag_name: Type.String({ minLength: 1, maxLength: 64 }),
    role: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
    accessible_name: Type.Optional(Type.String({ minLength: 1, maxLength: 160 })),
    text_excerpt: Type.Optional(Type.String({ minLength: 1, maxLength: 280 })),
    context: Type.Array(ArtifactSemanticContextSchema, { maxItems: 3 }),
    state: Type.Optional(ArtifactSemanticStateSchema),
  },
  { additionalProperties: false },
);

export const ArtifactElementAnchorSchema = Type.Object(
  {
    version: Type.Literal(1),
    explicit_anchor: Type.Optional(Type.String({ minLength: 1, maxLength: 160 })),
    stable_attributes: Type.Optional(
      Type.Object(
        {
          id: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
          test_id: Type.Optional(Type.String({ minLength: 1, maxLength: 160 })),
        },
        { additionalProperties: false, minProperties: 1 },
      ),
    ),
    semantic_path: Type.Array(
      Type.Object(
        {
          role: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
          accessible_name: Type.Optional(Type.String({ minLength: 1, maxLength: 160 })),
        },
        { additionalProperties: false, minProperties: 1 },
      ),
      { maxItems: 4 },
    ),
    selector_path: Type.Array(
      Type.Object(
        {
          root: Type.Union([Type.Literal("document"), Type.Literal("open_shadow_root")]),
          selector: Type.String({ minLength: 1, maxLength: 1_024 }),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 4 },
    ),
  },
  { additionalProperties: false },
);

export const ArtifactElementTargetSchema = Type.Object(
  {
    snapshot: ArtifactSemanticSnapshotSchema,
    anchor: ArtifactElementAnchorSchema,
    fallback_context: Type.Optional(
      Type.Object(
        {
          snapshot: ArtifactSemanticSnapshotSchema,
          anchor: ArtifactElementAnchorSchema,
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export const ArtifactFeedbackAnnotationSchema = Type.Object(
  {
    document_url: Type.String({ minLength: 1, maxLength: 2_048, pattern: "^/" }),
    comment: Type.String({ minLength: 1, maxLength: ARTIFACT_FEEDBACK_MAX_COMMENT_LENGTH }),
    target: ArtifactElementTargetSchema,
  },
  { additionalProperties: false },
);

export const ArtifactFeedbackCommandSchema = Type.Object(
  {
    expected_preview_generation: Type.String({ minLength: 1, maxLength: 256 }),
    summary: Type.Optional(
      Type.String({ minLength: 1, maxLength: ARTIFACT_FEEDBACK_MAX_SUMMARY_LENGTH }),
    ),
    annotations: Type.Array(ArtifactFeedbackAnnotationSchema, {
      minItems: 1,
      maxItems: ARTIFACT_FEEDBACK_MAX_ANNOTATIONS,
    }),
  },
  { additionalProperties: false },
);

export const ArtifactFeedbackRefSchema = Type.Object(
  {
    kind: Type.Literal("artifact_feedback"),
    version: Type.Literal(1),
    preview_generation: Type.String({ minLength: 1, maxLength: 256 }),
    artifact_title: ArtifactTitleSchema,
    inspector_version: Type.Literal(1),
    summary: Type.Optional(
      Type.String({ minLength: 1, maxLength: ARTIFACT_FEEDBACK_MAX_SUMMARY_LENGTH }),
    ),
    annotations: Type.Array(ArtifactFeedbackAnnotationSchema, {
      minItems: 1,
      maxItems: ARTIFACT_FEEDBACK_MAX_ANNOTATIONS,
    }),
  },
  { additionalProperties: false },
);
