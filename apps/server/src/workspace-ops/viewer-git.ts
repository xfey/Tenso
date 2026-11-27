import { WORKSPACE_OPS_MAINLINE_BRANCH } from "./constants.js";
import { WorkspaceOpsError } from "./errors.js";
import { runGitRaw, summarizeGitFailure, tryGitText } from "./git.js";
import type { ViewerEntryKind, ViewerRepoSnapshot, WorkspaceViewerOptions } from "./types.js";

export type RawTreeEntry = {
  mode: string;
  type: string;
  oid: string;
  size?: number;
  path: string;
};

export function readViewerSnapshot(options: WorkspaceViewerOptions): ViewerRepoSnapshot {
  const oid = tryGitText(
    ["rev-parse", "--verify", `${WORKSPACE_OPS_MAINLINE_BRANCH}^{commit}`],
    options.workspaceRoot,
  );
  if (oid === null || oid.length === 0) {
    throw new WorkspaceOpsError(
      "repo_snapshot_unavailable",
      "Repo does not have a readable tutti/mainline HEAD",
    );
  }

  const status = tryGitText(["status", "--porcelain"], options.workspaceRoot);

  return {
    source: "mainline",
    branch: WORKSPACE_OPS_MAINLINE_BRANCH,
    head: {
      oid,
      short_oid: oid.slice(0, 12),
    },
    mainline_clean: status === "",
    generated_at: (options.now ?? (() => new Date()))().toISOString(),
  };
}

function parseTreeEntries(output: Buffer): RawTreeEntry[] {
  const text = output.toString("utf8");
  if (text.trim() === "") {
    return [];
  }

  return text
    .split("\0")
    .filter((line) => line.length > 0)
    .map((line) => {
      const tabIndex = line.indexOf("\t");
      if (tabIndex < 0) {
        throw new WorkspaceOpsError("git_failed", "Unexpected git ls-tree output");
      }
      const metadata = line.slice(0, tabIndex).trim().split(/\s+/u);
      const [mode, type, oid, sizeText] = metadata;
      if (mode === undefined || type === undefined || oid === undefined) {
        throw new WorkspaceOpsError("git_failed", "Unexpected git ls-tree metadata");
      }

      const size = sizeText === undefined || sizeText === "-" ? undefined : Number(sizeText);
      const entry: RawTreeEntry = {
        mode,
        type,
        oid,
        path: line.slice(tabIndex + 1),
      };
      if (typeof size === "number" && Number.isSafeInteger(size)) {
        entry.size = size;
      }

      return entry;
    });
}

function lsTree(workspaceRoot: string, args: readonly string[]): RawTreeEntry[] {
  const result = runGitRaw(args, workspaceRoot);
  if (result.status !== 0) {
    throw new WorkspaceOpsError("git_failed", summarizeGitFailure(args, result));
  }

  return parseTreeEntries(result.stdout);
}

export function lsPath(workspaceRoot: string, normalizedPath: string): RawTreeEntry | null {
  if (normalizedPath === "") {
    return null;
  }

  const entries = lsTree(workspaceRoot, [
    "ls-tree",
    "-z",
    "-l",
    WORKSPACE_OPS_MAINLINE_BRANCH,
    "--",
    normalizedPath,
  ]);

  return entries.find((entry) => entry.path === normalizedPath) ?? null;
}

export function lsDirectoryChildren(workspaceRoot: string, normalizedPath: string): RawTreeEntry[] {
  const treeish =
    normalizedPath === ""
      ? WORKSPACE_OPS_MAINLINE_BRANCH
      : `${WORKSPACE_OPS_MAINLINE_BRANCH}:${normalizedPath}`;

  return lsTree(workspaceRoot, ["ls-tree", "-z", "-l", treeish]);
}

export function lsTreeRecursive(workspaceRoot: string, normalizedPath: string): RawTreeEntry[] {
  return lsTree(workspaceRoot, [
    "ls-tree",
    "-r",
    "-z",
    "-l",
    WORKSPACE_OPS_MAINLINE_BRANCH,
    "--",
    normalizedPath,
  ]);
}

export function entryKind(entry: RawTreeEntry): ViewerEntryKind {
  if (entry.mode === "040000" || entry.type === "tree") {
    return "directory";
  }
  if (entry.mode === "120000") {
    return "symlink";
  }
  if (entry.mode === "160000" || entry.type === "commit") {
    return "submodule";
  }

  return "file";
}

export function requireFileEntry(options: {
  workspaceRoot: string;
  path: string;
}): RawTreeEntry & { size: number } {
  const entry = lsPath(options.workspaceRoot, options.path);
  if (entry === null) {
    throw new WorkspaceOpsError("not_found", "Viewer file path was not found");
  }
  if (entryKind(entry) !== "file") {
    throw new WorkspaceOpsError("validation_failed", "Viewer file path is not a regular file");
  }
  if (entry.size === undefined || !Number.isSafeInteger(entry.size)) {
    throw new WorkspaceOpsError("git_failed", "Viewer file size is unavailable");
  }

  return entry as RawTreeEntry & { size: number };
}

export function readBlob(workspaceRoot: string, oid: string, expectedSize: number): Buffer {
  const result = runGitRaw(
    ["cat-file", "blob", oid],
    workspaceRoot,
    Math.max(expectedSize + 1024, 1024),
  );
  if (result.status !== 0) {
    throw new WorkspaceOpsError(
      "git_failed",
      summarizeGitFailure(["cat-file", "blob", oid], result),
    );
  }

  return result.stdout;
}
