import type { ActivityRef, WorkflowInvocationRef } from "@tutti/shared/ids";
import type { ProjectDocKey } from "@tutti/shared/schemas/api";

export type ProjectBriefSourceDocumentStatus = "available" | "missing" | "unreadable";

export type ProjectBriefSourceDocument = {
  doc_key: ProjectDocKey;
  path: string;
  status: ProjectBriefSourceDocumentStatus;
  size_bytes?: number;
  blob_oid?: string;
  unreadable_reason?: string;
  content?: string;
  content_truncated?: boolean;
};

export type ProjectBriefSourceDocumentFingerprint = Omit<ProjectBriefSourceDocument, "content">;

export type ProjectBriefSnapshot = {
  product_summary: string;
  tech_summary: string;
  structure_summary: string;
  principles_summary: string;
};

export type ProjectBriefRecord = ProjectBriefSnapshot & {
  source_docs: ProjectBriefSourceDocumentFingerprint[];
  updated_at: string;
  updated_by_activity_ref?: ActivityRef;
  updated_by_workflow_ref?: WorkflowInvocationRef;
};

export type ProjectBriefProjection =
  | {
      id: "current";
      state: "missing";
    }
  | ({
      id: "current";
      state: "ready" | "stale";
    } & ProjectBriefRecord);

export type UpsertProjectBriefInput = ProjectBriefSnapshot & {
  source_docs: ProjectBriefSourceDocument[];
  updated_by_activity_ref?: ActivityRef;
  updated_by_workflow_ref?: WorkflowInvocationRef;
  now?: () => Date;
};
