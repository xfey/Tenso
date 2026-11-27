import type { ProjectDocKey, ProjectDocSummaryProjection } from "@tutti/shared/schemas/api";

import {
  WorkspaceOpsError,
  readViewerFile,
  readViewerSnapshot,
  type ViewerFileContent,
  type ViewerFileResult,
} from "../workspace-ops/index.js";

export const PROJECT_DOCS: ReadonlyArray<{ doc_key: ProjectDocKey; path: string }> = [
  { doc_key: "product", path: "product.md" },
  { doc_key: "development", path: "development.md" },
  { doc_key: "tech", path: "tech.md" },
  { doc_key: "structure", path: "structure.md" },
  { doc_key: "architecture_principles", path: "architecture-principles.md" },
];

export function projectDocKeyForPath(path: string): ProjectDocKey | undefined {
  return PROJECT_DOCS.find((doc) => doc.path === path)?.doc_key;
}

function unreadableReasonForContent(
  content: ViewerFileContent,
): ProjectDocSummaryProjection["unreadable_reason"] {
  if (content.kind === "text") {
    return undefined;
  }

  return content.reason;
}

export function projectDocSummaryFromFile(
  docKey: ProjectDocKey,
  file: ViewerFileResult,
): ProjectDocSummaryProjection {
  if (file.content.kind === "text") {
    return {
      doc_key: docKey,
      path: file.file.path,
      status: "available",
      size_bytes: file.file.size_bytes,
      blob_oid: file.file.blob_oid,
    };
  }

  const summary: ProjectDocSummaryProjection = {
    doc_key: docKey,
    path: file.file.path,
    status: "unreadable",
    size_bytes: file.file.size_bytes,
    blob_oid: file.file.blob_oid,
  };
  const unreadableReason = unreadableReasonForContent(file.content);
  if (unreadableReason !== undefined) {
    summary.unreadable_reason = unreadableReason;
  }

  return summary;
}

function missingProjectDocSummary(
  docKey: ProjectDocKey,
  path: string,
): ProjectDocSummaryProjection {
  return {
    doc_key: docKey,
    path,
    status: "missing",
  };
}

function readProjectDocSummary(options: {
  workspaceRoot: string;
  docKey: ProjectDocKey;
  path: string;
  now?: () => Date;
}): ProjectDocSummaryProjection {
  try {
    return projectDocSummaryFromFile(
      options.docKey,
      readViewerFile({
        workspaceRoot: options.workspaceRoot,
        path: options.path,
        ...(options.now === undefined ? {} : { now: options.now }),
      }),
    );
  } catch (error) {
    if (error instanceof WorkspaceOpsError && error.code === "not_found") {
      return missingProjectDocSummary(options.docKey, options.path);
    }

    throw error;
  }
}

export function readProjectDocsResponse(options: { workspaceRoot: string; now?: () => Date }) {
  return {
    snapshot: readViewerSnapshot({
      workspaceRoot: options.workspaceRoot,
      ...(options.now === undefined ? {} : { now: options.now }),
    }),
    docs: readProjectDocsSummaries(options),
  };
}

export function readProjectDocsSummaries(options: {
  workspaceRoot: string;
  now?: () => Date;
}): ProjectDocSummaryProjection[] {
  return PROJECT_DOCS.map((doc) =>
    readProjectDocSummary({
      workspaceRoot: options.workspaceRoot,
      docKey: doc.doc_key,
      path: doc.path,
      ...(options.now === undefined ? {} : { now: options.now }),
    }),
  ).filter(
    (doc) => doc.doc_key === "product" || doc.doc_key === "development" || doc.status !== "missing",
  );
}

export function projectDocPath(docKey: ProjectDocKey): string {
  const doc = PROJECT_DOCS.find((candidate) => candidate.doc_key === docKey);
  if (doc === undefined) {
    throw new WorkspaceOpsError("bad_request", "Project doc key is invalid");
  }

  return doc.path;
}
