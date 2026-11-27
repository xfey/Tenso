import type { IdempotencyKey } from "@tutti/shared/ids";
import type {
  MessageCreatedEventPayload,
  MessageProjection,
  QueryInvalidateEventPayload,
  ReferenceFileProjection,
  UploadReferenceFileDisposition,
  UploadReferenceFilePayload,
  UploadReferenceFileResponse,
  UploadReferenceFileResult,
} from "@tutti/shared/schemas/api";

import {
  createMainChatMessage,
  recordReadNotificationEvent,
} from "../collaboration-state/index.js";
import type { HostProjectStore, SqliteDatabase } from "../store/index.js";
import {
  REFERENCE_DIRECTORY_PATH,
  VIEWER_HARD_READ_LIMIT_BYTES,
  readReferenceSummaryIndex,
  readViewerFile,
  referenceFileCategoryForPath,
  referenceMediaTypeForPath,
  referenceSummaryProjectionForEntry,
  uploadReferenceFile,
  type ViewerFileContent,
  type ViewerTreeEntry,
} from "../workspace-ops/index.js";
import { executeIdempotentCommand } from "../server-shell/command-idempotency/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";

import { referenceIngestionInvalidates } from "./invalidations.js";
import type {
  ReferenceSummaryStarter,
  ScratchpadSourceNotifier,
  TrustedCollaborationAuthor,
} from "./types.js";

export const REFERENCE_FILE_INGESTION_COMMAND_NAME = "references.files.upload" as const;
export const REFERENCE_FILE_INGESTION_TARGET_REF = REFERENCE_DIRECTORY_PATH;

function unreadableReasonForReferenceContent(
  content: ViewerFileContent,
): ReferenceFileProjection["text_read"]["blocked_reason"] | undefined {
  return content.kind === "text" ? undefined : content.reason;
}

function referenceTextReadProjection(
  workspaceRoot: string,
  entry: ViewerTreeEntry,
  now?: () => Date,
): ReferenceFileProjection["text_read"] {
  if (entry.size_bytes !== undefined && entry.size_bytes > VIEWER_HARD_READ_LIMIT_BYTES) {
    return { can_read: false, blocked_reason: "too_large" };
  }

  try {
    const file = readViewerFile({
      workspaceRoot,
      path: entry.path,
      maxBytes: 1,
      ...(now === undefined ? {} : { now }),
    });
    const reason = unreadableReasonForReferenceContent(file.content);
    return reason === undefined ? { can_read: true } : { can_read: false, blocked_reason: reason };
  } catch {
    return { can_read: false, blocked_reason: "unknown" };
  }
}

export function toReferenceFileProjection(options: {
  workspaceRoot: string;
  entry: ViewerTreeEntry;
  summaryIndex?: ReturnType<typeof readReferenceSummaryIndex>;
  now?: () => Date;
}): ReferenceFileProjection {
  const category = referenceFileCategoryForPath(options.entry.path) ?? "file";
  const summaryIndex =
    options.summaryIndex ?? readReferenceSummaryIndex({ workspaceRoot: options.workspaceRoot });
  const projection: ReferenceFileProjection = {
    path: options.entry.path,
    name: options.entry.name,
    category,
    size_bytes: options.entry.size_bytes ?? 0,
    text_read: referenceTextReadProjection(options.workspaceRoot, options.entry, options.now),
    summary: referenceSummaryProjectionForEntry({
      entry: options.entry,
      summaries: summaryIndex,
    }),
  };
  if (options.entry.blob_oid !== undefined) {
    projection.blob_oid = options.entry.blob_oid;
  }
  if (options.entry.extension !== undefined) {
    projection.extension = options.entry.extension;
  }
  if (options.entry.language_hint !== undefined) {
    projection.language_hint = options.entry.language_hint;
  }
  const mediaType = referenceMediaTypeForPath(options.entry.path);
  if (mediaType !== undefined) {
    projection.media_type = mediaType;
  }

  return projection;
}

function referenceUploadMessageBody(file: ReferenceFileProjection): string {
  return file.category === "image" ? `Uploaded image: ${file.name}` : `Uploaded file: ${file.name}`;
}

function referenceFileMessageRef(
  file: ReferenceFileProjection,
): NonNullable<NonNullable<MessageProjection["refs"]>["reference_file"]> {
  const ref: NonNullable<NonNullable<MessageProjection["refs"]>["reference_file"]> = {
    path: file.path,
    name: file.name,
    source: "human_upload",
    category: file.category,
    size_bytes: file.size_bytes,
    text_read: file.text_read,
  };
  if (file.media_type !== undefined) {
    ref.media_type = file.media_type;
  }
  if (file.blob_oid !== undefined) {
    ref.blob_oid = file.blob_oid;
  }

  return ref;
}

export type IngestReferenceFileOptions = {
  store: HostProjectStore;
  workspaceRoot: string;
  events: WorkspaceEventBus;
  commandId: IdempotencyKey;
  payload: UploadReferenceFilePayload;
  content: Buffer | undefined;
  author: TrustedCollaborationAuthor;
  afterCreate?: (
    tx: SqliteDatabase,
    file: ReferenceFileProjection,
    message: MessageProjection,
  ) => void;
  afterCommit?: () => Promise<void>;
  scratchpadSource?: ScratchpadSourceNotifier;
  referenceSummaries?: ReferenceSummaryStarter;
  now?: () => Date;
};

export async function ingestReferenceFile(
  options: IngestReferenceFileOptions,
): Promise<UploadReferenceFileResponse> {
  const invalidates = referenceIngestionInvalidates();
  const execution = executeIdempotentCommand<
    UploadReferenceFileDisposition,
    UploadReferenceFileResult
  >({
    db: options.store.db,
    command_id: options.commandId,
    command_name: REFERENCE_FILE_INGESTION_COMMAND_NAME,
    target_ref: REFERENCE_FILE_INGESTION_TARGET_REF,
    payload: options.payload,
    ...(options.now === undefined ? {} : { now: options.now }),
    execute: (tx) => {
      if (options.content === undefined) {
        throw new Error("Staged reference upload was not downloaded");
      }
      const uploaded = uploadReferenceFile({
        workspaceRoot: options.workspaceRoot,
        commandId: options.commandId,
        fileName: options.payload.file_name,
        content: options.content,
        ...(options.payload.media_type === undefined
          ? {}
          : { mediaType: options.payload.media_type }),
        ...(options.payload.note === undefined ? {} : { note: options.payload.note }),
        ...(options.now === undefined ? {} : { now: options.now }),
      });
      const file = toReferenceFileProjection({
        workspaceRoot: options.workspaceRoot,
        entry: uploaded.file,
        ...(options.now === undefined ? {} : { now: options.now }),
      });
      const message = createMainChatMessage(tx, {
        body: referenceUploadMessageBody(file),
        author: {
          kind: "human",
          ref: options.author.account_ref,
          display_name: options.author.display_name,
          ...(options.author.avatar === undefined ? {} : { avatar: options.author.avatar }),
        },
        refs: { reference_file: referenceFileMessageRef(file) },
        ...(options.now === undefined ? {} : { now: options.now }),
      });
      recordReadNotificationEvent(tx, {
        scope: "references",
        source_kind: "reference_file",
        source_ref: file.path,
        actor: { kind: "human", ref: options.author.account_ref },
        occurred_at: message.created_at,
      });
      options.afterCreate?.(tx, file, message);

      return {
        disposition: { kind: "created" },
        result: { file, message, index_path: uploaded.index_path },
      };
    },
  });
  const response: UploadReferenceFileResponse = {
    command_id: execution.command_id,
    disposition: execution.disposition,
    invalidates,
  };
  if (execution.result !== undefined) {
    response.result = execution.result;
  }
  if (!execution.replayed && execution.result !== undefined) {
    await options.afterCommit?.();
    options.events.publish<MessageCreatedEventPayload>({
      event_type: "message.created",
      payload: { message: execution.result.message },
      invalidates,
    });
    options.events.publish<QueryInvalidateEventPayload>({
      event_type: "query.invalidate",
      payload: {
        reason: "viewer_changed",
        message: "Reference files changed.",
      },
      invalidates,
    });
    options.scratchpadSource?.notify(execution.result.message);
    options.referenceSummaries?.start([execution.result.file.path]);
  }

  return response;
}
