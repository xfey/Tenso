import type { ProjectDocSummaryProjection } from "@tutti/shared/schemas/api";

import { PROJECT_DOCS } from "../project-docs/context.js";
import {
  WorkspaceOpsError,
  readViewerFile,
  type ViewerFileContent,
} from "../workspace-ops/index.js";

import type { ProjectBriefSourceDocument, ProjectBriefSourceDocumentFingerprint } from "./types.js";

const PROJECT_BRIEF_SOURCE_MAX_BYTES = 24 * 1024;

function unreadableReason(
  content: ViewerFileContent,
): ProjectDocSummaryProjection["unreadable_reason"] {
  if (content.kind === "text") {
    return undefined;
  }

  return content.reason;
}

export function projectBriefSourceFingerprint(
  source: ProjectBriefSourceDocument,
): ProjectBriefSourceDocumentFingerprint {
  const fingerprint: ProjectBriefSourceDocumentFingerprint = {
    doc_key: source.doc_key,
    path: source.path,
    status: source.status,
  };
  if (source.size_bytes !== undefined) {
    fingerprint.size_bytes = source.size_bytes;
  }
  if (source.blob_oid !== undefined) {
    fingerprint.blob_oid = source.blob_oid;
  }
  if (source.unreadable_reason !== undefined) {
    fingerprint.unreadable_reason = source.unreadable_reason;
  }
  if (source.content_truncated !== undefined) {
    fingerprint.content_truncated = source.content_truncated;
  }

  return fingerprint;
}

export function projectBriefSourceFingerprints(
  sources: ProjectBriefSourceDocument[],
): ProjectBriefSourceDocumentFingerprint[] {
  return sources.map(projectBriefSourceFingerprint);
}

export function readProjectBriefSourceDocuments(options: {
  workspaceRoot: string;
  now?: () => Date;
}): ProjectBriefSourceDocument[] {
  return PROJECT_DOCS.map<ProjectBriefSourceDocument>((doc) => {
    try {
      const file = readViewerFile({
        workspaceRoot: options.workspaceRoot,
        path: doc.path,
        maxBytes: PROJECT_BRIEF_SOURCE_MAX_BYTES,
        ...(options.now === undefined ? {} : { now: options.now }),
      });
      if (file.content.kind !== "text") {
        const unreadable = unreadableReason(file.content);
        return {
          doc_key: doc.doc_key,
          path: doc.path,
          status: "unreadable",
          size_bytes: file.file.size_bytes,
          blob_oid: file.file.blob_oid,
          ...(unreadable === undefined ? {} : { unreadable_reason: unreadable }),
        };
      }

      return {
        doc_key: doc.doc_key,
        path: doc.path,
        status: "available",
        size_bytes: file.file.size_bytes,
        blob_oid: file.file.blob_oid,
        content: file.content.text,
        content_truncated: file.content.truncated,
      };
    } catch (error) {
      if (error instanceof WorkspaceOpsError && error.code === "not_found") {
        return {
          doc_key: doc.doc_key,
          path: doc.path,
          status: "missing",
        };
      }

      throw error;
    }
  }).filter(
    (doc) => doc.doc_key === "product" || doc.doc_key === "development" || doc.status !== "missing",
  );
}
