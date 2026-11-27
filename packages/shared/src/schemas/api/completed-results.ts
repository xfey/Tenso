import { Type, type Static } from "@sinclair/typebox";
import { RunResultIdSchema, TaskIdSchema, IsoDateTimeStringSchema } from "../domain/index.js";

export const RESULT_DOWNLOAD_MAX_BYTES = 1024 * 1024 * 1024;
export const CompletedResultDownloadStatusSchema = Type.Object(
  {
    status: Type.Union([Type.Literal("preparing"), Type.Literal("ready"), Type.Literal("failed")]),
  },
  { additionalProperties: false },
);
export type CompletedResultDownloadStatus = Static<typeof CompletedResultDownloadStatusSchema>;

export const CompletedResultQuerySchema = Type.Object(
  {
    result_id: Type.Optional(RunResultIdSchema),
    cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
  },
  { additionalProperties: false },
);
export const CompletedResultFileQuerySchema = Type.Object(
  {
    result_id: RunResultIdSchema,
    path: Type.String({ minLength: 1, maxLength: 1024 }),
  },
  { additionalProperties: false },
);
export const CompletedResultFileSchema = Type.Object(
  {
    path: Type.String(),
    name: Type.String(),
    size_bytes: Type.Integer({ minimum: 0 }),
    media_type: Type.String(),
    preview: Type.Union([
      Type.Literal("markdown"),
      Type.Literal("text"),
      Type.Literal("image"),
      Type.Literal("none"),
    ]),
    downloadable: Type.Boolean(),
  },
  { additionalProperties: false },
);
export const CompletedResultSchema = Type.Object(
  {
    id: RunResultIdSchema,
    task_id: TaskIdSchema,
    title: Type.String(),
    summary: Type.String(),
    created_at: IsoDateTimeStringSchema,
    snapshot_available: Type.Boolean(),
    files: Type.Array(CompletedResultFileSchema, { maxItems: 100 }),
    files_truncated: Type.Boolean(),
    next_cursor: Type.Optional(Type.String()),
    download_delivery: Type.Optional(Type.Literal("r2")),
  },
  { additionalProperties: false },
);
export const GetCompletedResultResponseSchema = Type.Object(
  {
    result: Type.Union([CompletedResultSchema, Type.Null()]),
  },
  { additionalProperties: false },
);
export type CompletedResultQuery = Static<typeof CompletedResultQuerySchema>;
export type CompletedResultFileQuery = Static<typeof CompletedResultFileQuerySchema>;
export type CompletedResultFile = Static<typeof CompletedResultFileSchema>;
export type CompletedResult = Static<typeof CompletedResultSchema>;
export type GetCompletedResultResponse = Static<typeof GetCompletedResultResponseSchema>;
