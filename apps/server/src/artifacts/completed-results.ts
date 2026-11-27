import { posix } from "node:path";
import { classifyViewerPath } from "@tutti/shared/utils";
import type { CompletedResult, CompletedResultFile } from "@tutti/shared/schemas/api";
import { readCompletedResultRecord } from "../collaboration-state/completed-results.js";
import type { SqliteDatabase } from "../store/index.js";
import { runGitRaw } from "../workspace-ops/git.js";
import { WorkspaceOpsError } from "../workspace-ops/errors.js";

export const RESULT_FILE_LIMIT_BYTES = 16 * 1024 * 1024;
const PREVIEW_TEXT_LIMIT = 512 * 1024;
const FILE_LIMIT = 100;
const excludedSegments = new Set([
  "node_modules",
  "vendor",
  "coverage",
  "__pycache__",
  "cache",
  "logs",
]);

export function isDeliverablePath(path: string): boolean {
  const classification = classifyViewerPath(path);
  return (
    path.length <= 1024 &&
    classification.kind === "allowed" &&
    classification.normalized_path === path &&
    (path.startsWith("outputs/") || path.startsWith("docs/reference/")) &&
    path !== "docs/reference/README.md" &&
    !path
      .split("/")
      .some((segment) => segment.startsWith(".") || excludedSegments.has(segment.toLowerCase())) &&
    !/\.(?:sqlite(?:3)?|db|log|map)$/iu.test(path)
  );
}

function filePresentation(
  path: string,
  size: number,
): Pick<CompletedResultFile, "media_type" | "preview"> {
  const extension = posix.extname(path).toLowerCase();
  const images: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
  };
  if (images[extension])
    return { media_type: images[extension], preview: size <= 8 * 1024 * 1024 ? "image" : "none" };
  if ([".md", ".markdown", ".txt", ".csv", ".tsv", ".json"].includes(extension))
    return {
      media_type: extension === ".md" || extension === ".markdown" ? "text/markdown" : "text/plain",
      preview:
        size > PREVIEW_TEXT_LIMIT
          ? "none"
          : extension === ".md" || extension === ".markdown"
            ? "markdown"
            : "text",
    };
  return { media_type: "application/octet-stream", preview: "none" };
}

type ResultOptions = {
  db: SqliteDatabase;
  workspaceRoot: string;
  resultId?: string;
  downloadLimitBytes?: number;
  cursor?: string;
};
type SnapshotFile = { path: string; oid: string; size: number };
function readSnapshot(options: ResultOptions) {
  let cursor: { result: string; path: string } | undefined;
  if (options.cursor) {
    try {
      const value = JSON.parse(Buffer.from(options.cursor, "base64url").toString("utf8")) as Record<
        string,
        unknown
      >;
      if (
        typeof value.result !== "string" ||
        typeof value.path !== "string" ||
        (options.resultId !== undefined && value.result !== options.resultId) ||
        !isDeliverablePath(value.path)
      )
        throw new Error();
      cursor = { result: value.result, path: value.path };
    } catch {
      throw new WorkspaceOpsError("bad_request", "Invalid completed result cursor");
    }
  }
  const record = readCompletedResultRecord(options.db, cursor?.result ?? options.resultId);
  if (!record) {
    if (options.resultId)
      throw new WorkspaceOpsError("not_found", "Completed result was not found");
    return null;
  }
  const saved = JSON.parse(record.result_json) as {
    summary?: string;
    user_note_candidate?: string;
    changed_paths?: string[];
    promotion?: { status?: string; commit_oid?: string };
  };
  const commit = saved.promotion?.status === "promoted" ? saved.promotion.commit_oid : undefined;
  const raw =
    commit && /^[a-f0-9]{40,64}$/u.test(commit)
      ? runGitRaw(
          ["ls-tree", "-r", "-z", "-l", commit, "--", "outputs", "docs/reference"],
          options.workspaceRoot,
          2 * 1024 * 1024,
        )
      : null;
  const changed = new Set((saved.changed_paths ?? []).filter(isDeliverablePath));
  const files: SnapshotFile[] = [];
  if (raw?.status === 0)
    for (const line of raw.stdout.toString("utf8").split("\0")) {
      const match = /^(100644|100755) blob ([a-f0-9]{40,64})\s+(\d+)\t(.+)$/u.exec(line);
      if (!match || !changed.has(match[4]!)) continue;
      files.push({ path: match[4]!, oid: match[2]!, size: Number(match[3]) });
    }
  files.sort((a, b) => a.path.localeCompare(b.path, "en"));
  const cursorIndex = cursor ? files.findIndex((file) => file.path === cursor.path) : -1;
  if (cursor && cursorIndex < 0)
    throw new WorkspaceOpsError("bad_request", "Completed result cursor is unavailable");
  const page = files.slice(cursorIndex + 1, cursorIndex + 1 + FILE_LIMIT);
  const hasMore = cursorIndex + 1 + page.length < files.length;
  const result: CompletedResult = {
    id: record.id,
    task_id: record.task_id,
    title: record.title,
    summary: (saved.user_note_candidate?.trim() || saved.summary || "").slice(0, 12000),
    created_at: record.created_at,
    snapshot_available: saved.promotion?.status !== "promoted" || raw?.status === 0,
    files: page.map((file) => ({
      path: file.path,
      name: posix.basename(file.path),
      size_bytes: file.size,
      ...filePresentation(file.path, file.size),
      downloadable: file.size <= (options.downloadLimitBytes ?? RESULT_FILE_LIMIT_BYTES),
    })),
    files_truncated: hasMore,
    ...(hasMore
      ? {
          next_cursor: Buffer.from(
            JSON.stringify({ result: record.id, path: page.at(-1)!.path }),
          ).toString("base64url"),
        }
      : {}),
  };
  return { result, files };
}

export function readCompletedResult(options: ResultOptions): { result: CompletedResult | null } {
  return { result: readSnapshot(options)?.result ?? null };
}

export function readCompletedResultFile(
  options: ResultOptions & { resultId: string; path: string },
) {
  const file = readCompletedResultFileDescriptor(options);
  if (file.size > RESULT_FILE_LIMIT_BYTES)
    throw new WorkspaceOpsError("validation_failed", "This file exceeds the 16 MB preview limit");
  const raw = runGitRaw(
    ["cat-file", "blob", file.oid],
    options.workspaceRoot,
    RESULT_FILE_LIMIT_BYTES + 1024,
  );
  if (raw.status !== 0 || raw.stdout.length !== file.size)
    throw new WorkspaceOpsError("repo_snapshot_unavailable", "The completed file is unavailable");
  return {
    content: raw.stdout,
    name: posix.basename(file.path),
    ...filePresentation(file.path, file.size),
  };
}

export function readCompletedResultFileDescriptor(
  options: ResultOptions & { resultId: string; path: string },
) {
  if (!isDeliverablePath(options.path))
    throw new WorkspaceOpsError("forbidden", "This file is not a deliverable");
  const snapshot = readSnapshot(options);
  if (!snapshot?.result.snapshot_available)
    throw new WorkspaceOpsError(
      "repo_snapshot_unavailable",
      "The completed snapshot is unavailable",
    );
  const file = snapshot.files.find((entry) => entry.path === options.path);
  if (!file)
    throw new WorkspaceOpsError("not_found", "This file is not part of the completed result");
  return file;
}
