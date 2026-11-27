import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, posix } from "node:path";

import type { IdempotencyKey } from "@tutti/shared/ids";
import { classifyViewerPath } from "@tutti/shared/utils";

import {
  MAX_REFERENCE_UPLOAD_BYTES,
  REFERENCE_DIRECTORY_PATH,
  REFERENCE_IMAGES_DIRECTORY_PATH,
  REFERENCE_INDEX_PATH,
} from "./constants.js";
import { WorkspaceOpsError } from "./errors.js";
import { classifyReferenceUpload } from "./reference-metadata.js";
import { commitOwnedPaths, requireOwnedPathsWriteReady } from "./system-commits.js";
import type {
  ReferenceFileCategory,
  UploadReferenceFileOptions,
  UploadReferenceFileResult,
  WriteManagedReferenceSnapshotOptions,
  WriteManagedReferenceSnapshotResult,
  ManagedReferenceSnapshotState,
} from "./types.js";
import { requireNormalizedViewerPath } from "./viewer-paths.js";
import { readBlob, requireFileEntry } from "./viewer-git.js";
import { readViewerFile } from "./viewer.js";

const MAX_REFERENCE_FILE_NAME_BYTES = 240;
const WINDOWS_RESERVED_FILE_STEMS = /^(?:con|prn|aux|nul|clock\$|com[1-9]|lpt[1-9])$/iu;
const WINDOWS_INVALID_FILE_NAME_CHARACTERS = /[<>:"|?*]/u;

function normalizeReferenceFileName(fileName: string): string {
  if (fileName.length === 0 || fileName.trim().length === 0) {
    throw new WorkspaceOpsError("validation_failed", "Reference file name cannot be empty");
  }
  if (fileName !== fileName.trim()) {
    throw new WorkspaceOpsError(
      "validation_failed",
      "Reference file name must not have leading or trailing whitespace",
    );
  }

  const normalized = fileName.normalize("NFC");
  if (normalized.includes("/") || normalized.includes("\\")) {
    throw new WorkspaceOpsError(
      "validation_failed",
      "Reference file name must not include directories",
    );
  }
  if (WINDOWS_INVALID_FILE_NAME_CHARACTERS.test(normalized)) {
    throw new WorkspaceOpsError(
      "validation_failed",
      "Reference file name contains a platform-reserved character",
    );
  }
  if (normalized.endsWith(".") || /^\.+$/u.test(normalized)) {
    throw new WorkspaceOpsError(
      "validation_failed",
      "Reference file name must not end with a dot or consist only of dots",
    );
  }
  const reservedStem = normalized.split(".", 1)[0] ?? normalized;
  if (WINDOWS_RESERVED_FILE_STEMS.test(reservedStem)) {
    throw new WorkspaceOpsError(
      "validation_failed",
      "Reference file name is reserved by the platform",
    );
  }
  if (Buffer.byteLength(normalized, "utf8") > MAX_REFERENCE_FILE_NAME_BYTES) {
    throw new WorkspaceOpsError(
      "validation_failed",
      `Reference file name cannot exceed ${MAX_REFERENCE_FILE_NAME_BYTES} UTF-8 bytes`,
    );
  }

  const rawClassification = classifyViewerPath(normalized);
  if (rawClassification.kind === "rejected") {
    throw new WorkspaceOpsError(
      "validation_failed",
      `Reference file name is rejected: ${rawClassification.reason_code}`,
      { reason_code: rawClassification.reason_code },
    );
  }

  return normalized;
}

function truncateUtf8(value: string, maxBytes: number): string {
  let result = "";
  let bytes = 0;
  for (const character of value) {
    const characterBytes = Buffer.byteLength(character, "utf8");
    if (bytes + characterBytes > maxBytes) {
      break;
    }
    result += character;
    bytes += characterBytes;
  }
  return result;
}

function conflictFileName(fileName: string, suffix: string): string {
  const extension = extname(fileName);
  const stem = extension.length === 0 ? fileName : fileName.slice(0, -extension.length);
  const marker = `-${suffix}`;
  const maxStemBytes =
    MAX_REFERENCE_FILE_NAME_BYTES -
    Buffer.byteLength(marker, "utf8") -
    Buffer.byteLength(extension, "utf8");
  if (maxStemBytes <= 0) {
    throw new WorkspaceOpsError(
      "validation_failed",
      "Reference file name is too long to resolve a path conflict",
    );
  }
  const boundedStem = truncateUtf8(stem, maxStemBytes).replace(/[.\s]+$/u, "");
  if (boundedStem.length === 0) {
    throw new WorkspaceOpsError(
      "validation_failed",
      "Reference file name cannot be disambiguated safely",
    );
  }
  return `${boundedStem}${marker}${extension}`;
}

function commandSuffixes(commandId: IdempotencyKey): string[] {
  const normalized = commandId.toLowerCase().replace(/[^a-z0-9]/gu, "");
  const lengths = [8, 12, 16, 24];
  return [...new Set(lengths.map((length) => normalized.slice(-length)).filter(Boolean))];
}

function sameFileContent(path: string, content: Buffer): boolean {
  return existsSync(path) && readFileSync(path).equals(content);
}

function resolveReferenceFileName(options: {
  workspaceRoot: string;
  directoryPath: string;
  fileName: string;
  commandId: IdempotencyKey;
  content: Buffer;
}): string {
  const originalPath = join(
    options.workspaceRoot,
    ...options.directoryPath.split("/"),
    options.fileName,
  );
  if (!existsSync(originalPath) || sameFileContent(originalPath, options.content)) {
    return options.fileName;
  }

  for (const suffix of commandSuffixes(options.commandId)) {
    const candidate = conflictFileName(options.fileName, suffix);
    const candidatePath = join(
      options.workspaceRoot,
      ...options.directoryPath.split("/"),
      candidate,
    );
    if (!existsSync(candidatePath) || sameFileContent(candidatePath, options.content)) {
      return candidate;
    }
  }

  throw new WorkspaceOpsError("conflict", "Reference file name conflicts with an existing upload");
}

function requireSafeReferencePath(directoryPath: string, fileName: string): void {
  const path = `${directoryPath}/${fileName}`;
  const classification = classifyViewerPath(path);
  if (classification.kind === "rejected") {
    throw new WorkspaceOpsError(
      "validation_failed",
      `Reference file path is rejected: ${classification.reason_code}`,
      { reason_code: classification.reason_code },
    );
  }
}

function markdownLinkLabel(value: string): string {
  return value.replaceAll("[", "\\[").replaceAll("]", "\\]");
}

function markdownLinkPath(value: string): string {
  return value.split("/").map(encodeURIComponent).join("/");
}

function appendReferenceIndexEntry(options: {
  workspaceRoot: string;
  fileName: string;
  repoPath: string;
  category: ReferenceFileCategory;
  note?: string;
}): void {
  const indexPath = join(options.workspaceRoot, "docs", "reference", "README.md");
  const existing = existsSync(indexPath) ? readFileSync(indexPath, "utf8") : "";
  let content =
    existing.trim().length === 0
      ? [
          "# Reference Files",
          "",
          "Shared project reference files maintained by project members and Tenso.",
          "",
          "## Files",
          "",
          "## Images",
          "",
        ].join("\n")
      : existing.replace(/\s*$/u, "\n");
  if (!content.includes("\n## Files\n")) {
    content = `${content.trimEnd()}\n\n## Files\n\n`;
  }
  if (!content.includes("\n## Images\n")) {
    content = `${content.trimEnd()}\n\n## Images\n\n`;
  }

  const relativePath = posix.relative(REFERENCE_DIRECTORY_PATH, options.repoPath);
  const link = `./${markdownLinkPath(relativePath)}`;
  const note = options.note?.trim();
  const description = note === undefined || note.length === 0 ? "" : ` - ${note}`;
  const line = `- [${markdownLinkLabel(options.fileName)}](${link})${description}\n`;

  if (content.includes(`](${link})`)) {
    writeFileSync(indexPath, content, "utf8");
    return;
  }

  const section = options.category === "image" ? "Images" : "Files";
  const sectionStart = content.indexOf(`\n## ${section}\n`);
  if (sectionStart === -1) {
    writeFileSync(indexPath, `${content.trimEnd()}\n\n## ${section}\n\n${line}`, "utf8");
    return;
  }

  const insertAfter = sectionStart + `\n## ${section}\n`.length;
  const nextSection = content.indexOf("\n## ", insertAfter);
  const insertAt = nextSection === -1 ? content.length : nextSection;
  const before = content.slice(0, insertAt).replace(/\s*$/u, "\n\n");
  const after = content.slice(insertAt).replace(/^\n*/u, "");
  const nextContent = after.length === 0 ? `${before}${line}` : `${before}${line}\n${after}`;
  writeFileSync(indexPath, nextContent, "utf8");
}

export function uploadReferenceFile(
  options: UploadReferenceFileOptions,
): UploadReferenceFileResult {
  if (options.content.byteLength > MAX_REFERENCE_UPLOAD_BYTES) {
    throw new WorkspaceOpsError(
      "validation_failed",
      `Reference file content cannot exceed ${MAX_REFERENCE_UPLOAD_BYTES} bytes`,
    );
  }

  const normalizedName = normalizeReferenceFileName(options.fileName);
  const classification = classifyReferenceUpload({
    fileName: normalizedName,
    content: options.content,
    ...(options.mediaType === undefined ? {} : { mediaType: options.mediaType }),
  });
  const safeName = resolveReferenceFileName({
    workspaceRoot: options.workspaceRoot,
    directoryPath: classification.directoryPath,
    fileName: normalizedName,
    commandId: options.commandId,
    content: options.content,
  });
  requireSafeReferencePath(classification.directoryPath, safeName);
  const referenceDirectory = join(
    options.workspaceRoot,
    ...classification.directoryPath.split("/"),
  );
  const repoPath = `${classification.directoryPath}/${safeName}`;
  const filesystemPath = join(referenceDirectory, safeName);
  requireOwnedPathsWriteReady(options.workspaceRoot, [REFERENCE_INDEX_PATH, repoPath]);

  mkdirSync(referenceDirectory, { recursive: true });
  if (!existsSync(filesystemPath)) {
    writeFileSync(filesystemPath, options.content);
  }

  appendReferenceIndexEntry({
    workspaceRoot: options.workspaceRoot,
    fileName: safeName,
    repoPath,
    category: classification.category,
    ...(options.note === undefined ? {} : { note: options.note }),
  });

  const commitOid = commitOwnedPaths({
    workspaceRoot: options.workspaceRoot,
    paths: [REFERENCE_INDEX_PATH, repoPath],
    message: `Add reference file: ${safeName}`,
  });
  const resolvedCommitOid =
    commitOid ??
    readViewerFile({ workspaceRoot: options.workspaceRoot, path: repoPath }).snapshot.head.oid;
  const file = readViewerFile({
    workspaceRoot: options.workspaceRoot,
    path: repoPath,
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  return {
    file: file.file,
    category: classification.category,
    index_path: REFERENCE_INDEX_PATH,
    commit_oid: resolvedCommitOid,
  };
}

function managedReferenceSnapshotPath(path: string): {
  repoPath: string;
  directoryPath: string;
  fileName: string;
  category: ReferenceFileCategory;
} {
  const repoPath = requireNormalizedViewerPath(path);
  if (repoPath !== path || !repoPath.startsWith(`${REFERENCE_DIRECTORY_PATH}/`)) {
    throw new WorkspaceOpsError(
      "validation_failed",
      "Managed reference snapshot path must be normalized and inside the Reference directory",
    );
  }
  if (repoPath === REFERENCE_INDEX_PATH) {
    throw new WorkspaceOpsError(
      "validation_failed",
      "Managed reference snapshot cannot replace the Reference index",
    );
  }

  const fileName = posix.basename(repoPath);
  if (normalizeReferenceFileName(fileName) !== fileName) {
    throw new WorkspaceOpsError(
      "validation_failed",
      "Managed reference snapshot file name is not normalized",
    );
  }
  const directoryPath = posix.dirname(repoPath);
  const category: ReferenceFileCategory = repoPath.startsWith(`${REFERENCE_IMAGES_DIRECTORY_PATH}/`)
    ? "image"
    : "file";

  return { repoPath, directoryPath, fileName, category };
}

function readManagedSnapshotPathEntry(path: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return undefined;
    }
    throw new WorkspaceOpsError(
      "forbidden",
      "Managed reference snapshot path could not be inspected",
      { reason_code: "managed_reference_snapshot_path_unavailable" },
    );
  }
}

function inspectManagedReferenceSnapshotFilesystemPath(options: {
  workspaceRoot: string;
  repoPath: string;
}): { filesystemPath: string; exists: boolean } {
  const segments = options.repoPath.split("/");
  let currentPath = options.workspaceRoot;
  for (const [index, segment] of segments.entries()) {
    currentPath = join(currentPath, segment);
    const entry = readManagedSnapshotPathEntry(currentPath);
    if (entry === undefined) {
      return {
        filesystemPath: join(options.workspaceRoot, ...segments),
        exists: false,
      };
    }
    if (entry.isSymbolicLink()) {
      throw new WorkspaceOpsError(
        "forbidden",
        "Managed reference snapshot path must not traverse a symbolic link",
        { reason_code: "managed_reference_snapshot_symlink" },
      );
    }
    const isTarget = index === segments.length - 1;
    if (!isTarget && !entry.isDirectory()) {
      throw new WorkspaceOpsError(
        "conflict",
        "Managed reference snapshot parent path is not a directory",
        { reason_code: "managed_reference_snapshot_parent_invalid" },
      );
    }
    if (isTarget && !entry.isFile()) {
      throw new WorkspaceOpsError(
        "conflict",
        "Managed reference snapshot target is not a regular file",
        { reason_code: "managed_reference_snapshot_target_invalid" },
      );
    }
  }

  return {
    filesystemPath: join(options.workspaceRoot, ...segments),
    exists: true,
  };
}

/**
 * Writes a caller-managed logical Reference snapshot at one stable path.
 *
 * Platform adapters remain responsible for external source identity and
 * revision discovery. Updates use the committed blob oid as a compare-and-set
 * boundary so a stale adapter cannot overwrite a newer local snapshot.
 */
export function writeManagedReferenceSnapshot(
  options: WriteManagedReferenceSnapshotOptions,
): WriteManagedReferenceSnapshotResult {
  if (options.content.byteLength > 10 * 1024 * 1024) {
    throw new WorkspaceOpsError(
      "validation_failed",
      "Managed reference snapshot cannot exceed 10 MiB",
    );
  }

  const { repoPath, directoryPath, fileName, category } = managedReferenceSnapshotPath(
    options.path,
  );
  const pathState = inspectManagedReferenceSnapshotFilesystemPath({
    workspaceRoot: options.workspaceRoot,
    repoPath,
  });
  const filesystemPath = pathState.filesystemPath;
  const indexOwnedPaths = pathState.exists ? [repoPath] : [REFERENCE_INDEX_PATH, repoPath];
  requireOwnedPathsWriteReady(options.workspaceRoot, indexOwnedPaths);

  let previous: ReturnType<typeof readViewerFile> | undefined;
  if (pathState.exists) {
    previous = readViewerFile({
      workspaceRoot: options.workspaceRoot,
      path: repoPath,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    if (options.expectedBlobOid === undefined) {
      throw new WorkspaceOpsError("conflict", "Managed reference snapshot already exists", {
        reason_code: "managed_reference_snapshot_exists",
      });
    }
    if (previous.file.blob_oid !== options.expectedBlobOid) {
      throw new WorkspaceOpsError(
        "conflict",
        "Managed reference snapshot changed before this update",
        { reason_code: "managed_reference_snapshot_stale" },
      );
    }
    if (sameFileContent(filesystemPath, options.content)) {
      return {
        disposition: "unchanged",
        file: previous.file,
        category,
        index_path: REFERENCE_INDEX_PATH,
        previous_blob_oid: previous.file.blob_oid,
        commit_oid: previous.snapshot.head.oid,
      };
    }
  } else if (options.expectedBlobOid !== undefined) {
    throw new WorkspaceOpsError("conflict", "Managed reference snapshot no longer exists", {
      reason_code: "managed_reference_snapshot_missing",
    });
  }

  mkdirSync(join(options.workspaceRoot, ...directoryPath.split("/")), { recursive: true });
  writeFileSync(filesystemPath, options.content);
  if (previous === undefined) {
    appendReferenceIndexEntry({
      workspaceRoot: options.workspaceRoot,
      fileName,
      repoPath,
      category,
      ...(options.note === undefined ? {} : { note: options.note }),
    });
  }

  const commitOid = commitOwnedPaths({
    workspaceRoot: options.workspaceRoot,
    paths: indexOwnedPaths,
    message:
      previous === undefined
        ? `Add managed reference snapshot: ${fileName}`
        : `Update managed reference snapshot: ${fileName}`,
  });
  const file = readViewerFile({
    workspaceRoot: options.workspaceRoot,
    path: repoPath,
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  return {
    disposition: previous === undefined ? "created" : "updated",
    file: file.file,
    category,
    index_path: REFERENCE_INDEX_PATH,
    ...(previous === undefined ? {} : { previous_blob_oid: previous.file.blob_oid }),
    ...(commitOid === null ? {} : { commit_oid: commitOid }),
  };
}

export function readManagedReferenceSnapshotState(options: {
  workspaceRoot: string;
  path: string;
  now?: () => Date;
}): ManagedReferenceSnapshotState {
  const { repoPath } = managedReferenceSnapshotPath(options.path);
  const pathState = inspectManagedReferenceSnapshotFilesystemPath({
    workspaceRoot: options.workspaceRoot,
    repoPath,
  });
  requireOwnedPathsWriteReady(
    options.workspaceRoot,
    pathState.exists ? [repoPath] : [REFERENCE_INDEX_PATH, repoPath],
  );
  if (!pathState.exists) {
    return { exists: false, path: repoPath };
  }
  const entry = requireFileEntry({
    workspaceRoot: options.workspaceRoot,
    path: repoPath,
  });
  const content = readBlob(options.workspaceRoot, entry.oid, entry.size);
  return {
    exists: true,
    path: repoPath,
    blob_oid: entry.oid,
    content_sha256: `sha256:${createHash("sha256").update(content).digest("hex")}`,
    size_bytes: entry.size,
  };
}
