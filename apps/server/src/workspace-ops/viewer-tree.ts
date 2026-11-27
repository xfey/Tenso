import { basename, extname, posix } from "node:path";

import { WorkspaceOpsError } from "./errors.js";
import {
  entryKind,
  lsDirectoryChildren,
  lsPath,
  readViewerSnapshot,
  type RawTreeEntry,
} from "./viewer-git.js";
import {
  isPathAllowedForProjection,
  requireNormalizedViewerPath,
} from "./viewer-paths.js";
import type {
  ReadViewerTreeOptions,
  ViewerTreeEntry,
  ViewerTreeResult,
} from "./types.js";

const PROJECT_DOC_LANGUAGE_HINTS = new Map<string, string>([
  [".js", "javascript"],
  [".jsx", "javascript"],
  [".ts", "typescript"],
  [".tsx", "typescript"],
  [".json", "json"],
  [".md", "markdown"],
  [".markdown", "markdown"],
  [".css", "css"],
  [".html", "html"],
  [".yml", "yaml"],
  [".yaml", "yaml"],
  [".toml", "toml"],
  [".py", "python"],
  [".rs", "rust"],
  [".go", "go"],
  [".java", "java"],
  [".rb", "ruby"],
  [".sh", "shell"],
]);

function extensionForPath(path: string): string | undefined {
  const extension = extname(path).replace(/^\./u, "").toLowerCase();
  return extension === "" ? undefined : extension;
}

function languageHintForPath(path: string): string | undefined {
  const extension = extname(path).toLowerCase();
  return PROJECT_DOC_LANGUAGE_HINTS.get(extension);
}

export function createViewerTreeEntry(
  entry: RawTreeEntry,
  options: { path: string; parentPath?: string; depth: number },
): ViewerTreeEntry {
  const kind = entryKind(entry);
  const projection: ViewerTreeEntry = {
    path: options.path,
    name: basename(options.path),
    kind,
    depth: options.depth,
    ...(options.parentPath === undefined || options.parentPath === ""
      ? {}
      : { parent_path: options.parentPath }),
    mode: entry.mode,
  };

  if (kind === "file" || kind === "symlink") {
    projection.blob_oid = entry.oid;
    if (entry.size !== undefined) {
      projection.size_bytes = entry.size;
    }
    const extension = extensionForPath(options.path);
    if (extension !== undefined) {
      projection.extension = extension;
    }
    const languageHint = languageHintForPath(options.path);
    if (languageHint !== undefined) {
      projection.language_hint = languageHint;
    }
  }

  return projection;
}

function createRootEntry(path: string, depth = 0): ViewerTreeEntry {
  const parentPath = posix.dirname(path) === "." ? "" : posix.dirname(path);

  return {
    path,
    name: path === "" ? "" : basename(path),
    kind: "directory",
    depth,
    ...(path === "" ? {} : { parent_path: parentPath }),
  };
}

function compareEntries(left: ViewerTreeEntry, right: ViewerTreeEntry): number {
  if (left.kind === "directory" && right.kind !== "directory") {
    return -1;
  }
  if (left.kind !== "directory" && right.kind === "directory") {
    return 1;
  }

  return left.name.localeCompare(right.name, "en", { sensitivity: "base" });
}

function readTreeItemsRecursive(options: {
  workspaceRoot: string;
  parentPath: string;
  depthRemaining: number;
  rootDepth: number;
}): ViewerTreeEntry[] {
  if (options.depthRemaining <= 0) {
    return [];
  }

  const children = lsDirectoryChildren(options.workspaceRoot, options.parentPath)
    .map((raw) => {
      const path = options.parentPath === "" ? raw.path : `${options.parentPath}/${raw.path}`;
      return { raw, path };
    })
    .filter(({ path }) => isPathAllowedForProjection(path))
    .map(({ raw, path }) =>
      createViewerTreeEntry(raw, {
        path,
        parentPath: options.parentPath,
        depth: options.rootDepth + 1,
      }),
    )
    .sort(compareEntries);

  const result: ViewerTreeEntry[] = [];
  for (const child of children) {
    const withChildren = { ...child };
    if (child.kind === "directory") {
      const nested = readTreeItemsRecursive({
        workspaceRoot: options.workspaceRoot,
        parentPath: child.path,
        depthRemaining: options.depthRemaining - 1,
        rootDepth: options.rootDepth + 1,
      });
      withChildren.has_children = nested.length > 0;
      result.push(withChildren, ...nested);
    } else {
      result.push(withChildren);
    }
  }

  return result;
}

export function readViewerTree(options: ReadViewerTreeOptions): ViewerTreeResult {
  const path = requireNormalizedViewerPath(options.path);
  const depth = options.depth ?? 1;
  if (!Number.isInteger(depth) || depth < 1 || depth > 3) {
    throw new WorkspaceOpsError("bad_request", "Viewer tree depth must be an integer from 1 to 3");
  }

  const snapshot = readViewerSnapshot(options);
  const rootEntry = path === "" ? null : lsPath(options.workspaceRoot, path);
  if (rootEntry === null && path !== "") {
    throw new WorkspaceOpsError("not_found", "Viewer tree path was not found");
  }
  if (rootEntry !== null && entryKind(rootEntry) !== "directory") {
    throw new WorkspaceOpsError("validation_failed", "Viewer tree path is not a directory");
  }

  const root =
    rootEntry === null
      ? createRootEntry(path)
      : createViewerTreeEntry(rootEntry, {
          path,
          parentPath: posix.dirname(path) === "." ? "" : posix.dirname(path),
          depth: 0,
        });
  const items = readTreeItemsRecursive({
    workspaceRoot: options.workspaceRoot,
    parentPath: path,
    depthRemaining: depth,
    rootDepth: 0,
  });

  return { snapshot, root, items };
}
