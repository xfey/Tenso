import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, posix } from "node:path";

import { PROJECT_DOC_PATHS } from "./constants.js";
import { WorkspaceOpsError } from "./errors.js";
import { commitOwnedPaths, requireOwnedPathsWriteReady } from "./system-commits.js";
import { projectDocTemplate, repoFactHints } from "./project-doc-templates.js";
import type {
  InitializeProjectDocsOptions,
  InitializeProjectDocsResult,
  ProjectDocsInitializationStatus,
  SyncProjectDocsResult,
  SyncProjectDocsUpdate,
  WorkspaceViewerOptions,
} from "./types.js";
import { entryKind, lsPath, readViewerSnapshot, requireNormalizedViewerPath } from "./viewer.js";

const MAX_PROJECT_DOC_SYNC_BYTES = 512 * 1024;

function projectDocExists(workspaceRoot: string, path: string): boolean {
  return lsPath(workspaceRoot, path) !== null;
}

function requireProjectDocsSyncPath(options: { workspaceRoot: string; path: string }): string {
  const path = requireNormalizedViewerPath(options.path);
  if (path === "") {
    throw new WorkspaceOpsError("validation_failed", "Project docs sync path is required");
  }

  if ((PROJECT_DOC_PATHS as readonly string[]).includes(path)) {
    return path;
  }

  const parentPath = posix.dirname(path);
  const isReadmePath = path === "README.md" || path.endsWith("/README.md");
  if (isReadmePath) {
    if (parentPath !== ".") {
      const parent = lsPath(options.workspaceRoot, parentPath);
      if (parent === null || entryKind(parent) !== "directory") {
        throw new WorkspaceOpsError(
          "validation_failed",
          "Context sync README parent directory does not exist",
        );
      }
    }

    return path;
  }

  const isMarkdownPath = extname(path).toLowerCase() === ".md";
  if (isMarkdownPath) {
    const existing = lsPath(options.workspaceRoot, path);
    if (existing === null || entryKind(existing) !== "file") {
      throw new WorkspaceOpsError(
        "validation_failed",
        "Context sync can only update existing Markdown documentation files",
      );
    }

    return path;
  }

  throw new WorkspaceOpsError(
    "forbidden",
    "Context sync may only update project docs, README.md files, or existing Markdown documentation files",
  );
}

export function readProjectDocsInitializationStatus(
  options: WorkspaceViewerOptions,
): ProjectDocsInitializationStatus {
  readViewerSnapshot(options);
  const existingPaths: string[] = [];
  const missingPaths: string[] = [];
  for (const path of PROJECT_DOC_PATHS) {
    if (projectDocExists(options.workspaceRoot, path)) {
      existingPaths.push(path);
    } else {
      missingPaths.push(path);
    }
  }

  return {
    ready: missingPaths.length === 0,
    missing_paths: missingPaths,
    existing_paths: existingPaths,
  };
}

export function initializeProjectDocs(
  options: InitializeProjectDocsOptions,
): InitializeProjectDocsResult {
  const createdPaths: string[] = [];
  const repoHints = repoFactHints(options.workspaceRoot);
  const providedDocuments = new Map<string, string>();

  for (const document of options.documents ?? []) {
    let path: string;
    try {
      path = requireNormalizedViewerPath(document.path);
    } catch (error) {
      if (error instanceof WorkspaceOpsError) {
        continue;
      }
      throw error;
    }
    if (
      (PROJECT_DOC_PATHS as readonly string[]).includes(path) &&
      document.content.trim().length > 0
    ) {
      providedDocuments.set(path, document.content);
    }
  }

  const missingPaths = PROJECT_DOC_PATHS.filter(
    (path) => !projectDocExists(options.workspaceRoot, path),
  );
  if (missingPaths.length === 0) {
    return { created_paths: [] };
  }
  requireOwnedPathsWriteReady(options.workspaceRoot, missingPaths);

  for (const path of PROJECT_DOC_PATHS) {
    if (projectDocExists(options.workspaceRoot, path)) {
      continue;
    }

    const content =
      providedDocuments.get(path) ??
      projectDocTemplate(path, options.projectName, options.context, repoHints);
    writeFileSync(join(options.workspaceRoot, path), `${content.trimEnd()}\n`, "utf8");
    createdPaths.push(path);
  }

  const commitOid = commitOwnedPaths({
    workspaceRoot: options.workspaceRoot,
    paths: createdPaths,
    message: "Initialize project docs",
  });
  if (commitOid === null) {
    throw new WorkspaceOpsError("git_failed", "Project docs write produced no owned-path commit");
  }

  return {
    created_paths: createdPaths,
    commit_oid: commitOid,
  };
}

export function syncProjectDocs(
  options: WorkspaceViewerOptions & {
    updates: SyncProjectDocsUpdate[];
  },
): SyncProjectDocsResult {
  const normalizedUpdates = options.updates.map((update) => {
    const normalizedPath = requireProjectDocsSyncPath({
      workspaceRoot: options.workspaceRoot,
      path: update.path,
    });
    const content = update.content.trimEnd();
    if (content.length === 0) {
      throw new WorkspaceOpsError("validation_failed", "Project docs sync content cannot be empty");
    }
    if (Buffer.byteLength(content, "utf8") > MAX_PROJECT_DOC_SYNC_BYTES) {
      throw new WorkspaceOpsError(
        "validation_failed",
        `Project docs sync content cannot exceed ${MAX_PROJECT_DOC_SYNC_BYTES} bytes`,
      );
    }

    return {
      path: normalizedPath,
      content: `${content}\n`,
    };
  });

  const seenPaths = new Set<string>();
  for (const update of normalizedUpdates) {
    if (seenPaths.has(update.path)) {
      throw new WorkspaceOpsError(
        "validation_failed",
        "Context sync cannot update the same path more than once",
      );
    }
    seenPaths.add(update.path);
  }
  if (normalizedUpdates.length === 0) {
    return { updated_paths: [] };
  }
  requireOwnedPathsWriteReady(
    options.workspaceRoot,
    normalizedUpdates.map((update) => update.path),
  );

  const updatedPaths: string[] = [];
  for (const update of normalizedUpdates) {
    const filesystemPath = join(options.workspaceRoot, ...update.path.split("/"));
    const existing = existsSync(filesystemPath) ? readFileSync(filesystemPath, "utf8") : "";
    if (existing === update.content) {
      continue;
    }

    const directory = posix.dirname(update.path);
    if (directory !== ".") {
      mkdirSync(join(options.workspaceRoot, ...directory.split("/")), { recursive: true });
    }
    writeFileSync(filesystemPath, update.content, "utf8");
    updatedPaths.push(update.path);
  }

  if (updatedPaths.length === 0) {
    return { updated_paths: [] };
  }

  const commitOid = commitOwnedPaths({
    workspaceRoot: options.workspaceRoot,
    paths: updatedPaths,
    message: "Sync project docs",
  });
  if (commitOid === null) {
    throw new WorkspaceOpsError("git_failed", "Project docs sync produced no owned-path commit");
  }

  return {
    updated_paths: updatedPaths,
    commit_oid: commitOid,
  };
}
