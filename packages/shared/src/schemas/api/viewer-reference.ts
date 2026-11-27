import { Type } from "@sinclair/typebox";

import {
  ActivityRefSchema,
  CursorSchema,
  IsoDateTimeStringSchema,
  WorkflowInvocationRefSchema,
} from "../domain/index.js";

import { MessageProjectionSchema, ReferenceFileCategorySchema } from "./messages.js";
import {
  InterruptedCommandDispositionSchema,
  NonEmptyStringSchema,
  commandEnvelopeSchema,
  commandResponseWithResultSchema,
} from "./primitives.js";
import { ReferenceStagedUploadReferenceProperties } from "./uploads.js";

export const ViewerPathSchema = Type.String();

export const ViewerRepoSnapshotSchema = Type.Object(
  {
    source: Type.Literal("mainline"),
    branch: Type.Literal("tutti/mainline"),
    head: Type.Optional(
      Type.Object(
        {
          oid: NonEmptyStringSchema,
          short_oid: NonEmptyStringSchema,
        },
        { additionalProperties: false },
      ),
    ),
    mainline_clean: Type.Boolean(),
    generated_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);

export const ProjectDocKeySchema = Type.Union([
  Type.Literal("product"),
  Type.Literal("development"),
  Type.Literal("tech"),
  Type.Literal("structure"),
  Type.Literal("architecture_principles"),
]);

export const ViewerUnreadableReasonSchema = Type.Union([
  Type.Literal("restricted_path"),
  Type.Literal("secret_like"),
  Type.Literal("binary"),
  Type.Literal("unsupported_encoding"),
  Type.Literal("too_large"),
]);

export const ProjectDocSummaryProjectionSchema = Type.Object(
  {
    doc_key: ProjectDocKeySchema,
    path: ViewerPathSchema,
    status: Type.Union([
      Type.Literal("available"),
      Type.Literal("missing"),
      Type.Literal("unreadable"),
    ]),
    unreadable_reason: Type.Optional(ViewerUnreadableReasonSchema),
    size_bytes: Type.Optional(Type.Integer({ minimum: 0 })),
    blob_oid: Type.Optional(NonEmptyStringSchema),
    last_commit: Type.Optional(
      Type.Object(
        {
          oid: NonEmptyStringSchema,
          short_oid: NonEmptyStringSchema,
          committed_at: IsoDateTimeStringSchema,
          title: Type.Optional(NonEmptyStringSchema),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export const ViewerTreeTextReadBlockedReasonSchema = Type.Union([
  Type.Literal("directory"),
  Type.Literal("symlink"),
  Type.Literal("submodule"),
  Type.Literal("restricted_path"),
  Type.Literal("secret_like"),
  Type.Literal("binary"),
  Type.Literal("too_large"),
  Type.Literal("unknown"),
]);

export const ViewerTreeEntryProjectionSchema = Type.Object(
  {
    path: ViewerPathSchema,
    name: Type.String(),
    kind: Type.Union([
      Type.Literal("directory"),
      Type.Literal("file"),
      Type.Literal("symlink"),
      Type.Literal("submodule"),
    ]),
    depth: Type.Integer({ minimum: 0 }),
    parent_path: Type.Optional(ViewerPathSchema),
    size_bytes: Type.Optional(Type.Integer({ minimum: 0 })),
    blob_oid: Type.Optional(NonEmptyStringSchema),
    extension: Type.Optional(NonEmptyStringSchema),
    language_hint: Type.Optional(NonEmptyStringSchema),
    has_children: Type.Optional(Type.Boolean()),
    project_doc_key: Type.Optional(ProjectDocKeySchema),
    text_read: Type.Object(
      {
        can_read: Type.Boolean(),
        blocked_reason: Type.Optional(ViewerTreeTextReadBlockedReasonSchema),
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

export const ViewerFileContentProjectionSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal("text"),
      encoding: Type.Literal("utf-8"),
      text: Type.String(),
      truncated: Type.Boolean(),
      bytes_returned: Type.Integer({ minimum: 0 }),
      total_bytes: Type.Integer({ minimum: 0 }),
      line_count: Type.Optional(Type.Integer({ minimum: 0 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("omitted"),
      reason: Type.Union([
        Type.Literal("binary"),
        Type.Literal("unsupported_encoding"),
        Type.Literal("too_large"),
      ]),
      total_bytes: Type.Integer({ minimum: 0 }),
    },
    { additionalProperties: false },
  ),
]);

export const ViewerFileProjectionSchema = Type.Object(
  {
    path: ViewerPathSchema,
    name: NonEmptyStringSchema,
    kind: Type.Literal("file"),
    size_bytes: Type.Integer({ minimum: 0 }),
    blob_oid: Type.Optional(NonEmptyStringSchema),
    extension: Type.Optional(NonEmptyStringSchema),
    language_hint: Type.Optional(NonEmptyStringSchema),
    media_type: Type.Optional(NonEmptyStringSchema),
  },
  { additionalProperties: false },
);

export const GetProjectDocsResponseSchema = Type.Object(
  {
    snapshot: ViewerRepoSnapshotSchema,
    docs: Type.Array(ProjectDocSummaryProjectionSchema),
  },
  { additionalProperties: false },
);

export const ProjectDocParamsSchema = Type.Object(
  {
    doc_key: ProjectDocKeySchema,
  },
  { additionalProperties: false },
);

export const GetProjectDocRequestSchema = Type.Object(
  {
    max_bytes: Type.Optional(Type.Integer({ minimum: 1, maximum: 1_048_576 })),
  },
  { additionalProperties: false },
);

export const GetProjectDocResponseSchema = Type.Object(
  {
    snapshot: ViewerRepoSnapshotSchema,
    doc: ProjectDocSummaryProjectionSchema,
    content: ViewerFileContentProjectionSchema,
  },
  { additionalProperties: false },
);

export const GetViewerTreeRequestSchema = Type.Object(
  {
    path: Type.Optional(ViewerPathSchema),
    depth: Type.Optional(Type.Integer({ minimum: 1, maximum: 3 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000 })),
    cursor: Type.Optional(CursorSchema),
  },
  { additionalProperties: false },
);

export const ViewerPageSchema = Type.Object(
  {
    next_cursor: Type.Optional(CursorSchema),
    has_more: Type.Boolean(),
    limit: Type.Integer({ minimum: 1, maximum: 1000 }),
  },
  { additionalProperties: false },
);

export const GetViewerTreeResponseSchema = Type.Object(
  {
    snapshot: ViewerRepoSnapshotSchema,
    root: ViewerTreeEntryProjectionSchema,
    items: Type.Array(ViewerTreeEntryProjectionSchema),
    page: ViewerPageSchema,
  },
  { additionalProperties: false },
);

export const GetViewerFileRequestSchema = Type.Object(
  {
    path: ViewerPathSchema,
    max_bytes: Type.Optional(Type.Integer({ minimum: 1, maximum: 1_048_576 })),
  },
  { additionalProperties: false },
);

export const ViewerAssetVariantSchema = Type.Union([
  Type.Literal("thumbnail"),
  Type.Literal("preview"),
  Type.Literal("original"),
]);

export const GetViewerAssetRequestSchema = Type.Object(
  {
    path: ViewerPathSchema,
    variant: ViewerAssetVariantSchema,
    v: NonEmptyStringSchema,
  },
  { additionalProperties: false },
);

export const GetViewerFileResponseSchema = Type.Object(
  {
    snapshot: ViewerRepoSnapshotSchema,
    file: ViewerFileProjectionSchema,
    content: ViewerFileContentProjectionSchema,
  },
  { additionalProperties: false },
);

export const ReferenceDirectoryProjectionSchema = Type.Object(
  {
    path: Type.Literal("docs/reference"),
    status: Type.Union([Type.Literal("available"), Type.Literal("missing")]),
    index_path: Type.Literal("docs/reference/README.md"),
    files_path: Type.Literal("docs/reference/files"),
    images_path: Type.Literal("docs/reference/images"),
    index_status: Type.Union([
      Type.Literal("available"),
      Type.Literal("missing"),
      Type.Literal("unreadable"),
    ]),
    index_unreadable_reason: Type.Optional(ViewerUnreadableReasonSchema),
  },
  { additionalProperties: false },
);

export const ReferenceTextReadBlockedReasonSchema = Type.Union([
  Type.Literal("binary"),
  Type.Literal("too_large"),
  Type.Literal("unsupported_encoding"),
  Type.Literal("restricted_path"),
  Type.Literal("secret_like"),
  Type.Literal("unknown"),
]);

export const ReferenceSummaryProjectionSchema = Type.Object(
  {
    status: Type.Union([
      Type.Literal("available"),
      Type.Literal("missing"),
      Type.Literal("stale"),
      Type.Literal("unavailable"),
    ]),
    text: Type.Optional(Type.String()),
    generated_at: Type.Optional(IsoDateTimeStringSchema),
    source_blob_oid: Type.Optional(NonEmptyStringSchema),
    unavailable_reason: Type.Optional(Type.String()),
    read_paths: Type.Optional(Type.Array(ViewerPathSchema)),
  },
  { additionalProperties: false },
);

export const ReferenceFileProjectionSchema = Type.Object(
  {
    path: ViewerPathSchema,
    name: NonEmptyStringSchema,
    category: ReferenceFileCategorySchema,
    size_bytes: Type.Integer({ minimum: 0 }),
    media_type: Type.Optional(NonEmptyStringSchema),
    extension: Type.Optional(NonEmptyStringSchema),
    language_hint: Type.Optional(NonEmptyStringSchema),
    blob_oid: Type.Optional(NonEmptyStringSchema),
    text_read: Type.Object(
      {
        can_read: Type.Boolean(),
        blocked_reason: Type.Optional(ReferenceTextReadBlockedReasonSchema),
      },
      { additionalProperties: false },
    ),
    summary: Type.Optional(ReferenceSummaryProjectionSchema),
  },
  { additionalProperties: false },
);

export const GetReferenceFilesRequestSchema = Type.Object(
  {
    include_index: Type.Optional(Type.Boolean()),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000 })),
    cursor: Type.Optional(CursorSchema),
  },
  { additionalProperties: false },
);

export const GetReferenceFilesResponseSchema = Type.Object(
  {
    snapshot: ViewerRepoSnapshotSchema,
    directory: ReferenceDirectoryProjectionSchema,
    items: Type.Array(ReferenceFileProjectionSchema),
    page: ViewerPageSchema,
  },
  { additionalProperties: false },
);

export const UploadReferenceFilePayloadSchema = Type.Object(
  {
    ...ReferenceStagedUploadReferenceProperties,
    note: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

export const UploadReferenceFileDispositionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("created") }, { additionalProperties: false }),
  InterruptedCommandDispositionSchema,
]);

export const UploadReferenceFileResultSchema = Type.Object(
  {
    file: ReferenceFileProjectionSchema,
    message: MessageProjectionSchema,
    index_path: Type.Literal("docs/reference/README.md"),
  },
  { additionalProperties: false },
);

export const UploadReferenceFileBodySchema = commandEnvelopeSchema(
  UploadReferenceFilePayloadSchema,
);

export const UploadReferenceFileResponseSchema = commandResponseWithResultSchema(
  UploadReferenceFileDispositionSchema,
  UploadReferenceFileResultSchema,
);

export const RefreshReferenceSummariesPayloadSchema = Type.Object(
  {
    paths: Type.Optional(Type.Array(ViewerPathSchema)),
  },
  { additionalProperties: false },
);

export const RefreshReferenceSummariesDispositionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("accepted") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("already_running"),
      activity_ref: ActivityRefSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object({ kind: Type.Literal("no_targets") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("provider_not_configured") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("provider_unavailable"),
      reason: Type.Union([
        Type.Literal("provider_auth_invalid"),
        Type.Literal("provider_quota_or_billing_required"),
        Type.Literal("provider_rate_limited"),
        Type.Literal("provider_model_unavailable"),
        Type.Literal("provider_network_error"),
        Type.Literal("provider_request_rejected"),
      ]),
      retryable: Type.Boolean(),
    },
    { additionalProperties: false },
  ),
  InterruptedCommandDispositionSchema,
]);

export const RefreshReferenceSummariesResultSchema = Type.Object(
  {
    activity_ref: Type.Optional(ActivityRefSchema),
    workflow_ref: Type.Optional(WorkflowInvocationRefSchema),
    target_count: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  { additionalProperties: false },
);

export const RefreshReferenceSummariesBodySchema = commandEnvelopeSchema(
  RefreshReferenceSummariesPayloadSchema,
);

export const RefreshReferenceSummariesResponseSchema = commandResponseWithResultSchema(
  RefreshReferenceSummariesDispositionSchema,
  RefreshReferenceSummariesResultSchema,
);
