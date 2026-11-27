import { posix } from "node:path";

import { REFERENCE_DIRECTORY_PATH } from "./constants.js";
import { WorkspaceOpsError } from "./errors.js";
import { entryKind, lsPath, lsTreeRecursive } from "./viewer-git.js";
import { isPathAllowedForProjection } from "./viewer-paths.js";
import { createViewerTreeEntry } from "./viewer-tree.js";
import type { ViewerTreeEntry } from "./types.js";

/**
 * Enumerate every committed regular file in the shared Reference directory.
 * The generic Repo Viewer intentionally keeps its bounded depth contract; this
 * Reference-specific reader is the single recursive source for the API,
 * summaries, and agent context.
 */
export function readReferenceFileEntries(options: { workspaceRoot: string }): ViewerTreeEntry[] {
  const root = lsPath(options.workspaceRoot, REFERENCE_DIRECTORY_PATH);
  if (root === null) {
    throw new WorkspaceOpsError("not_found", "Reference directory was not found");
  }
  if (entryKind(root) !== "directory") {
    throw new WorkspaceOpsError("validation_failed", "Reference path is not a directory");
  }

  return lsTreeRecursive(options.workspaceRoot, REFERENCE_DIRECTORY_PATH)
    .filter((entry) => entryKind(entry) === "file")
    .filter((entry) => isPathAllowedForProjection(entry.path))
    .map((entry) => {
      const relativePath = entry.path.slice(REFERENCE_DIRECTORY_PATH.length + 1);
      return createViewerTreeEntry(entry, {
        path: entry.path,
        parentPath: posix.dirname(entry.path),
        depth: relativePath.split("/").length,
      });
    })
    .sort((left, right) => left.path.localeCompare(right.path, "en", { sensitivity: "base" }));
}
