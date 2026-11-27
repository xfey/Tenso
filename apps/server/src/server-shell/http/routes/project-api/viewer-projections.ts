import type { ViewerFileProjection, ViewerTreeEntryProjection } from "@tutti/shared/schemas/api";

import { projectDocKeyForPath } from "../../../../project-docs/context.js";
import {
  VIEWER_HARD_READ_LIMIT_BYTES,
  type ViewerFileResult,
  type ViewerTreeEntry,
} from "../../../../workspace-ops/index.js";

import { HostProjectBadRequestError } from "./errors.js";

const DEFAULT_VIEWER_LIMIT = 200;
const MAX_VIEWER_LIMIT = 1000;

export function viewerPageLimit(limit: number | undefined): number {
  return limit ?? DEFAULT_VIEWER_LIMIT;
}

function cursorOffset(cursor: string | undefined): number {
  if (cursor === undefined) {
    return 0;
  }

  const match = /^offset:(\d+)$/u.exec(cursor);
  if (match === null) {
    throw new HostProjectBadRequestError("Viewer cursor is invalid");
  }

  return Number(match[1]);
}

export function paginateViewerItems<T>(
  items: T[],
  request: { limit?: number; cursor?: string },
): { items: T[]; page: { next_cursor?: string; has_more: boolean; limit: number } } {
  const limit = viewerPageLimit(request.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_VIEWER_LIMIT) {
    throw new HostProjectBadRequestError("Viewer limit must be an integer from 1 to 1000");
  }

  const offset = cursorOffset(request.cursor);
  const pageItems = items.slice(offset, offset + limit);
  const nextOffset = offset + pageItems.length;
  const hasMore = nextOffset < items.length;

  return {
    items: pageItems,
    page: {
      ...(hasMore ? { next_cursor: `offset:${nextOffset}` } : {}),
      has_more: hasMore,
      limit,
    },
  };
}

function textReadForTreeEntry(entry: ViewerTreeEntry): ViewerTreeEntryProjection["text_read"] {
  if (entry.kind === "directory") {
    return { can_read: false, blocked_reason: "directory" };
  }
  if (entry.kind === "symlink") {
    return { can_read: false, blocked_reason: "symlink" };
  }
  if (entry.kind === "submodule") {
    return { can_read: false, blocked_reason: "submodule" };
  }
  if (entry.size_bytes !== undefined && entry.size_bytes > VIEWER_HARD_READ_LIMIT_BYTES) {
    return { can_read: false, blocked_reason: "too_large" };
  }

  return { can_read: true };
}

export function toViewerTreeEntryProjection(entry: ViewerTreeEntry): ViewerTreeEntryProjection {
  const projection: ViewerTreeEntryProjection = {
    path: entry.path,
    name: entry.name,
    kind: entry.kind,
    depth: entry.depth,
    text_read: textReadForTreeEntry(entry),
  };

  if (entry.parent_path !== undefined) {
    projection.parent_path = entry.parent_path;
  }
  if (entry.size_bytes !== undefined) {
    projection.size_bytes = entry.size_bytes;
  }
  if (entry.blob_oid !== undefined) {
    projection.blob_oid = entry.blob_oid;
  }
  if (entry.extension !== undefined) {
    projection.extension = entry.extension;
  }
  if (entry.language_hint !== undefined) {
    projection.language_hint = entry.language_hint;
  }
  if (entry.has_children !== undefined) {
    projection.has_children = entry.has_children;
  }

  const docKey = projectDocKeyForPath(entry.path);
  if (docKey !== undefined) {
    projection.project_doc_key = docKey;
  }

  return projection;
}

export function toViewerFileProjection(file: ViewerFileResult["file"]): ViewerFileProjection {
  const projection: ViewerFileProjection = {
    path: file.path,
    name: file.name,
    kind: "file",
    size_bytes: file.size_bytes,
  };

  if (file.blob_oid !== undefined) {
    projection.blob_oid = file.blob_oid;
  }
  if (file.extension !== undefined) {
    projection.extension = file.extension;
  }
  if (file.language_hint !== undefined) {
    projection.language_hint = file.language_hint;
  }

  return projection;
}
