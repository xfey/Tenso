import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { redactText } from "@tutti/shared/utils";

import { REFERENCE_INDEX_PATH } from "./constants.js";
import { referenceFileCategoryForPath, referenceMediaTypeForPath } from "./reference-metadata.js";
import { readReferenceFileEntries } from "./reference-tree.js";
import { commitOwnedPaths, requireOwnedPathsWriteReady } from "./system-commits.js";
import type {
  ReferenceSummaryProjection,
  ReferenceSummaryRecord,
  ReferenceSummaryTarget,
  UpdateReferenceSummariesOptions,
  UpdateReferenceSummariesResult,
  ViewerTreeEntry,
} from "./types.js";

const SUMMARY_SECTION_HEADING = "## Summaries";
const SUMMARY_BLOCK_START = "<!-- tutti-reference-summaries:v1";
const SUMMARY_BLOCK_END = "-->";
const SUMMARY_MAX_CHARS = 700;
const SUMMARY_READ_PATHS_MAX_ITEMS = 20;

type ReferenceSummaryIndex = Map<string, ReferenceSummaryRecord>;

function replaceControlCharacters(value: string): string {
  let result = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    result += codePoint !== undefined && (codePoint < 32 || codePoint === 127) ? " " : character;
  }

  return result;
}

function normalizeOneLine(value: string, maxChars = SUMMARY_MAX_CHARS): string {
  const normalized = replaceControlCharacters(redactText(value))
    .replace(/<!--/gu, "<--")
    .replace(/-->/gu, "->")
    .replace(/\s+/gu, " ")
    .trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }

  return `${normalized.slice(0, maxChars - 3).trimEnd()}...`;
}

function sanitizeReadPaths(paths: string[]): string[] {
  const safePaths = paths
    .map((path) => path.trim())
    .filter((path) => path !== "")
    .filter((path) => !path.startsWith("/") && !path.includes("\\"))
    .filter((path) => !path.split("/").includes(".."))
    .filter((path) => path.length <= 300);

  return [...new Set(safePaths)].slice(0, SUMMARY_READ_PATHS_MAX_ITEMS);
}

function summaryRecordFromUnknown(value: unknown): ReferenceSummaryRecord | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.path !== "string" || record.path.trim() === "") {
    return undefined;
  }
  if (record.status !== "available" && record.status !== "unavailable") {
    return undefined;
  }
  if (typeof record.generated_at !== "string" || Number.isNaN(Date.parse(record.generated_at))) {
    return undefined;
  }

  const summary: ReferenceSummaryRecord = {
    path: record.path,
    status: record.status,
    generated_at: record.generated_at,
  };
  if (typeof record.source_blob_oid === "string" && record.source_blob_oid.trim() !== "") {
    summary.source_blob_oid = record.source_blob_oid;
  }
  if (typeof record.summary === "string" && record.summary.trim() !== "") {
    summary.summary = normalizeOneLine(record.summary);
  }
  if (typeof record.unavailable_reason === "string" && record.unavailable_reason.trim() !== "") {
    summary.unavailable_reason = normalizeOneLine(record.unavailable_reason, 240);
  }
  if (Array.isArray(record.read_paths)) {
    const readPaths = sanitizeReadPaths(
      record.read_paths.filter((path): path is string => typeof path === "string"),
    );
    if (readPaths.length !== 0) {
      summary.read_paths = readPaths;
    }
  }

  return summary;
}

function parseSummaryIndex(content: string): ReferenceSummaryIndex {
  const index: ReferenceSummaryIndex = new Map();
  const start = content.indexOf(SUMMARY_BLOCK_START);
  if (start === -1) {
    return index;
  }
  const jsonStart = content.indexOf("\n", start);
  if (jsonStart === -1) {
    return index;
  }
  const end = content.indexOf(SUMMARY_BLOCK_END, jsonStart);
  if (end === -1) {
    return index;
  }

  try {
    const parsed = JSON.parse(content.slice(jsonStart + 1, end).trim()) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return index;
    }
    const items = (parsed as { items?: unknown }).items;
    if (!Array.isArray(items)) {
      return index;
    }
    for (const item of items) {
      const record = summaryRecordFromUnknown(item);
      if (record !== undefined) {
        index.set(record.path, record);
      }
    }
  } catch {
    return index;
  }

  return index;
}

function readReferenceIndexContent(workspaceRoot: string): string {
  const indexPath = join(workspaceRoot, "docs", "reference", "README.md");
  if (!existsSync(indexPath)) {
    return [
      "# Reference Files",
      "",
      "Shared project reference files maintained by project members and Tenso.",
      "",
      "## Files",
      "",
      "## Images",
      "",
    ].join("\n");
  }

  return readFileSync(indexPath, "utf8");
}

export function readReferenceSummaryIndex(options: {
  workspaceRoot: string;
}): ReferenceSummaryIndex {
  return parseSummaryIndex(readReferenceIndexContent(options.workspaceRoot));
}

export function referenceSummaryProjectionForEntry(options: {
  entry: ViewerTreeEntry;
  summaries: ReferenceSummaryIndex;
}): ReferenceSummaryProjection {
  const record = options.summaries.get(options.entry.path);
  if (record === undefined) {
    return { status: "missing" };
  }

  const base = {
    ...(record.generated_at === undefined ? {} : { generated_at: record.generated_at }),
    ...(record.source_blob_oid === undefined ? {} : { source_blob_oid: record.source_blob_oid }),
    ...(record.read_paths === undefined ? {} : { read_paths: record.read_paths }),
  };
  if (options.entry.blob_oid !== undefined && record.source_blob_oid !== options.entry.blob_oid) {
    return {
      status: "stale",
      ...base,
      ...(record.summary === undefined ? {} : { text: record.summary }),
      ...(record.unavailable_reason === undefined
        ? {}
        : { unavailable_reason: record.unavailable_reason }),
    };
  }
  if (record.status === "unavailable") {
    return {
      status: "unavailable",
      ...base,
      ...(record.summary === undefined ? {} : { text: record.summary }),
      ...(record.unavailable_reason === undefined
        ? {}
        : { unavailable_reason: record.unavailable_reason }),
    };
  }

  return {
    status: "available",
    ...base,
    ...(record.summary === undefined ? {} : { text: record.summary }),
  };
}

function readSummaryFileEntries(options: { workspaceRoot: string }): ViewerTreeEntry[] {
  return readReferenceFileEntries({ workspaceRoot: options.workspaceRoot })
    .filter((entry) => entry.kind === "file")
    .filter((entry) => referenceFileCategoryForPath(entry.path) !== undefined)
    .filter(
      (entry): entry is ViewerTreeEntry & { blob_oid: string; size_bytes: number } =>
        entry.blob_oid !== undefined && entry.size_bytes !== undefined,
    )
    .sort((left, right) => left.path.localeCompare(right.path, "en", { sensitivity: "base" }));
}

export function readReferenceSummaryEntries(options: {
  workspaceRoot: string;
  paths?: string[];
  now?: () => Date;
}): ReferenceSummaryTarget[] {
  const summaries = readReferenceSummaryIndex({ workspaceRoot: options.workspaceRoot });
  const requested = options.paths === undefined ? undefined : new Set(options.paths);
  return readSummaryFileEntries(options)
    .filter((entry) => requested === undefined || requested.has(entry.path))
    .map((entry) => {
      const category = referenceFileCategoryForPath(entry.path) ?? "file";
      const summary = referenceSummaryProjectionForEntry({ entry, summaries });
      return {
        path: entry.path,
        name: entry.name,
        category,
        size_bytes: entry.size_bytes ?? 0,
        blob_oid: entry.blob_oid as string,
        ...(referenceMediaTypeForPath(entry.path) === undefined
          ? {}
          : { media_type: referenceMediaTypeForPath(entry.path) as string }),
        summary,
      };
    });
}

export function readReferenceSummaryTargets(options: {
  workspaceRoot: string;
  paths?: string[];
  now?: () => Date;
}): ReferenceSummaryTarget[] {
  return readReferenceSummaryEntries(options).filter(
    (target) => target.summary.status !== "available",
  );
}

function removeSummarySection(content: string): string {
  const headingPattern = /(^|\n)## Summaries\n/u;
  const match = headingPattern.exec(content);
  if (match === null || match.index === undefined) {
    return content.trimEnd();
  }
  const sectionStart = match.index + (match[1] === "\n" ? 1 : 0);
  const afterHeading = sectionStart + `${SUMMARY_SECTION_HEADING}\n`.length;
  const nextSection = content.indexOf("\n## ", afterHeading);
  if (nextSection === -1) {
    return content.slice(0, sectionStart).trimEnd();
  }

  return `${content.slice(0, sectionStart).trimEnd()}\n${content
    .slice(nextSection + 1)
    .trimStart()}`.trimEnd();
}

function renderSummaryRecord(record: ReferenceSummaryRecord): ReferenceSummaryRecord {
  const rendered: ReferenceSummaryRecord = {
    path: record.path,
    status: record.status,
    generated_at: record.generated_at,
  };
  if (record.source_blob_oid !== undefined) {
    rendered.source_blob_oid = record.source_blob_oid;
  }
  if (record.summary !== undefined && record.summary.trim() !== "") {
    rendered.summary = normalizeOneLine(record.summary);
  }
  if (record.unavailable_reason !== undefined && record.unavailable_reason.trim() !== "") {
    rendered.unavailable_reason = normalizeOneLine(record.unavailable_reason, 240);
  }
  if (record.read_paths !== undefined && record.read_paths.length !== 0) {
    rendered.read_paths = sanitizeReadPaths(record.read_paths);
  }

  return rendered;
}

function renderSummariesSection(records: ReferenceSummaryRecord[]): string {
  const items = records
    .map(renderSummaryRecord)
    .sort((left, right) => left.path.localeCompare(right.path, "en", { sensitivity: "base" }));
  const json = JSON.stringify({ items }, null, 2);
  const lines = [
    SUMMARY_SECTION_HEADING,
    "",
    `${SUMMARY_BLOCK_START}`,
    json,
    SUMMARY_BLOCK_END,
    "",
  ];
  if (items.length === 0) {
    lines.push("No reference summaries yet.");
  } else {
    for (const item of items) {
      const label =
        item.status === "available"
          ? item.summary
          : `Summary unavailable${
              item.unavailable_reason === undefined ? "" : `: ${item.unavailable_reason}`
            }`;
      lines.push(`- \`${item.path}\`: ${label ?? "Summary unavailable"}`);
    }
  }

  return lines.join("\n");
}

export function updateReferenceSummaries(
  options: UpdateReferenceSummariesOptions,
): UpdateReferenceSummariesResult {
  if (options.summaries.length === 0) {
    return { updated_paths: [] };
  }

  requireOwnedPathsWriteReady(options.workspaceRoot, [REFERENCE_INDEX_PATH]);

  const existingContent = readReferenceIndexContent(options.workspaceRoot);
  const existing = parseSummaryIndex(existingContent);
  const changedPaths: string[] = [];
  for (const summary of options.summaries) {
    const rendered = renderSummaryRecord(summary);
    if (JSON.stringify(existing.get(summary.path)) !== JSON.stringify(rendered)) {
      changedPaths.push(summary.path);
    }
    existing.set(summary.path, rendered);
  }

  const currentPaths = new Set(
    readSummaryFileEntries({
      workspaceRoot: options.workspaceRoot,
    }).map((entry) => entry.path),
  );
  const records = [...existing.values()].filter((record) => currentPaths.has(record.path));
  const nextContent = `${removeSummarySection(existingContent)}\n\n${renderSummariesSection(
    records,
  )}\n`;
  const indexPath = join(options.workspaceRoot, "docs", "reference", "README.md");
  writeFileSync(indexPath, nextContent, "utf8");

  const commitOid = commitOwnedPaths({
    workspaceRoot: options.workspaceRoot,
    paths: [REFERENCE_INDEX_PATH],
    message: "Update reference summaries",
  });
  if (commitOid === null) {
    return { updated_paths: [] };
  }

  return {
    updated_paths:
      changedPaths.length === 0 ? options.summaries.map((summary) => summary.path) : changedPaths,
    commit_oid: commitOid,
  };
}
