import type {
  GetReferenceFilesRequest,
  GetReferenceFilesResponse,
  QueryInvalidationHint,
  ReferenceDirectoryProjection,
} from "@tutti/shared/schemas/api";

import { toReferenceFileProjection } from "../../../../collaboration-ingestion/index.js";

import {
  REFERENCE_DIRECTORY_PATH,
  REFERENCE_FILES_DIRECTORY_PATH,
  REFERENCE_IMAGES_DIRECTORY_PATH,
  REFERENCE_INDEX_PATH,
  WorkspaceOpsError,
  readReferenceFileEntries,
  readReferenceSummaryIndex,
  readViewerFile,
  readViewerSnapshot,
  referenceFileCategoryForPath,
  type ViewerTreeEntry,
} from "../../../../workspace-ops/index.js";

import { paginateViewerItems, viewerPageLimit } from "./viewer-projections.js";

function referenceDirectoryProjection(options: {
  workspaceRoot: string;
  directoryStatus: ReferenceDirectoryProjection["status"];
  now?: () => Date;
}): ReferenceDirectoryProjection {
  if (options.directoryStatus === "missing") {
    return {
      path: REFERENCE_DIRECTORY_PATH,
      status: "missing",
      index_path: REFERENCE_INDEX_PATH,
      files_path: REFERENCE_FILES_DIRECTORY_PATH,
      images_path: REFERENCE_IMAGES_DIRECTORY_PATH,
      index_status: "missing",
    };
  }

  try {
    const file = readViewerFile({
      workspaceRoot: options.workspaceRoot,
      path: REFERENCE_INDEX_PATH,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    if (file.content.kind === "text") {
      return {
        path: REFERENCE_DIRECTORY_PATH,
        status: "available",
        index_path: REFERENCE_INDEX_PATH,
        files_path: REFERENCE_FILES_DIRECTORY_PATH,
        images_path: REFERENCE_IMAGES_DIRECTORY_PATH,
        index_status: "available",
      };
    }

    return {
      path: REFERENCE_DIRECTORY_PATH,
      status: "available",
      index_path: REFERENCE_INDEX_PATH,
      files_path: REFERENCE_FILES_DIRECTORY_PATH,
      images_path: REFERENCE_IMAGES_DIRECTORY_PATH,
      index_status: "unreadable",
      index_unreadable_reason: file.content.reason,
    };
  } catch (error) {
    if (error instanceof WorkspaceOpsError && error.code === "not_found") {
      return {
        path: REFERENCE_DIRECTORY_PATH,
        status: "available",
        index_path: REFERENCE_INDEX_PATH,
        files_path: REFERENCE_FILES_DIRECTORY_PATH,
        images_path: REFERENCE_IMAGES_DIRECTORY_PATH,
        index_status: "missing",
      };
    }

    throw error;
  }
}

export function readReferenceFilesResponse(
  options: {
    workspaceRoot: string;
    now?: () => Date;
  },
  query: GetReferenceFilesRequest,
): GetReferenceFilesResponse {
  const workspaceRoot = options.workspaceRoot;
  const now = options.now;
  const snapshot = readViewerSnapshot({
    workspaceRoot,
    ...(now === undefined ? {} : { now }),
  });

  let entries: ViewerTreeEntry[];
  try {
    entries = readReferenceFileEntries({ workspaceRoot });
  } catch (error) {
    if (error instanceof WorkspaceOpsError && error.code === "not_found") {
      return {
        snapshot,
        directory: referenceDirectoryProjection({
          workspaceRoot,
          directoryStatus: "missing",
          ...(now === undefined ? {} : { now }),
        }),
        items: [],
        page: {
          has_more: false,
          limit: viewerPageLimit(query.limit),
        },
      };
    }

    throw error;
  }

  const includeIndex = query.include_index ?? false;
  const summaryIndex = readReferenceSummaryIndex({ workspaceRoot });
  const referenceItems = entries
    .filter((entry) => includeIndex || entry.path !== REFERENCE_INDEX_PATH)
    .filter(
      (entry) =>
        entry.path === REFERENCE_INDEX_PATH ||
        referenceFileCategoryForPath(entry.path) !== undefined,
    )
    .sort((left, right) => {
      const leftCategory = referenceFileCategoryForPath(left.path) ?? "file";
      const rightCategory = referenceFileCategoryForPath(right.path) ?? "file";
      if (leftCategory !== rightCategory) {
        return leftCategory.localeCompare(rightCategory, "en", { sensitivity: "base" });
      }

      const nameOrder = left.name.localeCompare(right.name, "en", { sensitivity: "base" });
      return nameOrder === 0
        ? left.path.localeCompare(right.path, "en", { sensitivity: "base" })
        : nameOrder;
    })
    .map((entry) =>
      toReferenceFileProjection({
        workspaceRoot,
        entry,
        summaryIndex,
        ...(now === undefined ? {} : { now }),
      }),
    );
  const page = paginateViewerItems(referenceItems, query);

  return {
    snapshot,
    directory: referenceDirectoryProjection({
      workspaceRoot,
      directoryStatus: "available",
      ...(now === undefined ? {} : { now }),
    }),
    items: page.items,
    page: page.page,
  };
}

export function referenceSummaryProcedureInvalidates(): QueryInvalidationHint[] {
  return [{ kind: "execution_status" }, { kind: "bootstrap" }];
}
