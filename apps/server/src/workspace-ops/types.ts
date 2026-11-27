import type { ActivityRef, IdempotencyKey, TaskId } from "@tutti/shared/ids";

import type { REFERENCE_INDEX_PATH, WORKSPACE_OPS_MAINLINE_BRANCH } from "./constants.js";

export type ViewerRepoSnapshot = {
  source: "mainline";
  branch: typeof WORKSPACE_OPS_MAINLINE_BRANCH;
  head: {
    oid: string;
    short_oid: string;
  };
  mainline_clean: boolean;
  generated_at: string;
};

export type ViewerEntryKind = "directory" | "file" | "symlink" | "submodule";

export type ViewerTreeEntry = {
  path: string;
  name: string;
  kind: ViewerEntryKind;
  depth: number;
  parent_path?: string;
  size_bytes?: number;
  blob_oid?: string;
  mode?: string;
  extension?: string;
  language_hint?: string;
  has_children?: boolean;
};

export type ViewerTreeResult = {
  snapshot: ViewerRepoSnapshot;
  root: ViewerTreeEntry;
  items: ViewerTreeEntry[];
};

export type ViewerFileContent =
  | {
      kind: "text";
      encoding: "utf-8";
      text: string;
      truncated: boolean;
      bytes_returned: number;
      total_bytes: number;
      line_count?: number;
    }
  | {
      kind: "omitted";
      reason: "binary" | "unsupported_encoding" | "too_large";
      total_bytes: number;
    };

export type ViewerFileResult = {
  snapshot: ViewerRepoSnapshot;
  file: ViewerTreeEntry & {
    kind: "file";
    size_bytes: number;
    blob_oid: string;
  };
  content: ViewerFileContent;
};

export type ReferenceFileCategory = "file" | "image";

export type ViewerAssetVariant = "thumbnail" | "preview" | "original";

export type ReferenceSummaryStatus = "available" | "unavailable";

export type ReferenceSummaryRecord = {
  path: string;
  status: ReferenceSummaryStatus;
  generated_at: string;
  source_blob_oid?: string;
  summary?: string;
  unavailable_reason?: string;
  read_paths?: string[];
};

export type ReferenceSummaryProjection = {
  status: "available" | "missing" | "stale" | "unavailable";
  text?: string;
  generated_at?: string;
  source_blob_oid?: string;
  unavailable_reason?: string;
  read_paths?: string[];
};

export type ReferenceSummaryTarget = {
  path: string;
  name: string;
  category: ReferenceFileCategory;
  size_bytes: number;
  blob_oid: string;
  media_type?: string;
  summary: ReferenceSummaryProjection;
};

export type ViewerAssetResult = {
  snapshot: ViewerRepoSnapshot;
  file: ViewerTreeEntry & {
    kind: "file";
    size_bytes: number;
    blob_oid: string;
  };
  variant: ViewerAssetVariant;
  cache_version?: string;
  media_type: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  content: Buffer;
};

export type WorkspaceViewerOptions = {
  workspaceRoot: string;
  now?: () => Date;
};

export type ReadViewerTreeOptions = WorkspaceViewerOptions & {
  path?: string;
  depth?: number;
};

export type ReadViewerFileOptions = WorkspaceViewerOptions & {
  path: string;
  maxBytes?: number;
  offsetBytes?: number;
  expectedBlobOid?: string;
};

export type ReadViewerAssetOptions = WorkspaceViewerOptions & {
  path: string;
  variant: ViewerAssetVariant;
  version: string;
  assetCacheRoot: string;
};

export type UploadReferenceFileOptions = WorkspaceViewerOptions & {
  commandId: IdempotencyKey;
  fileName: string;
  content: Buffer;
  mediaType?: string;
  note?: string;
};

export type UploadReferenceFileResult = {
  file: ViewerFileResult["file"];
  category: ReferenceFileCategory;
  index_path: typeof REFERENCE_INDEX_PATH;
  commit_oid?: string;
};

export type WriteManagedReferenceSnapshotOptions = WorkspaceViewerOptions & {
  path: string;
  content: Buffer;
  expectedBlobOid?: string;
  note?: string;
};

export type WriteManagedReferenceSnapshotResult = {
  disposition: "created" | "updated" | "unchanged";
  file: ViewerFileResult["file"];
  category: ReferenceFileCategory;
  index_path: typeof REFERENCE_INDEX_PATH;
  previous_blob_oid?: string;
  commit_oid?: string;
};

export type ManagedReferenceSnapshotState =
  | { exists: false; path: string }
  | {
      exists: true;
      path: string;
      blob_oid: string;
      content_sha256: string;
      size_bytes: number;
    };

export type UpdateReferenceSummariesOptions = WorkspaceViewerOptions & {
  summaries: ReferenceSummaryRecord[];
};

export type UpdateReferenceSummariesResult = {
  updated_paths: string[];
  commit_oid?: string;
};

export type InitializeProjectDocsOptions = WorkspaceViewerOptions & {
  projectName: string;
  context?: ProjectDocsInitializationContext;
  documents?: ProjectDocsInitializationDocument[];
};

export type InitializeProjectDocsResult = {
  created_paths: string[];
  commit_oid?: string;
};

export type ProjectDocsInitializationDocument = {
  path: string;
  content: string;
};

export type ProjectDocsInitializationContext = {
  source: "scratchpad_submit" | "manual_command";
  scratchpad?: {
    topic: string;
    background_summary: string;
    current_consensus: string[];
    open_questions: string[];
    task_changes: string[];
  };
};

export type ProjectDocsInitializationStatus = {
  ready: boolean;
  missing_paths: string[];
  existing_paths: string[];
};

export type SyncProjectDocsUpdate = {
  path: string;
  content: string;
};

export type SyncProjectDocsResult = {
  updated_paths: string[];
  commit_oid?: string;
};

export type RunDiffSummary = {
  has_changes: boolean;
  changed_paths: string[];
  summary: string;
};

export type ProjectWorkspaceInspection = {
  workspace_root: string;
  head_ref: string;
  previous_accepted_commit_oid: string | null;
};

export type CreateAcceptedCheckpointOptions = WorkspaceViewerOptions & {
  taskId: TaskId;
  activityRef: ActivityRef;
  summary: string;
};

export type AcceptedCheckpointResult = {
  promoted_commit_oid: string;
  accepted_tag: string;
  disposition: "created" | "already_accepted";
};

export type AcceptedCheckpointRecoveryResult =
  | { kind: "not_found" }
  | {
      kind: "recovered";
      recovered_from: "accepted_tag" | "head_trailer";
      commit_oid: string;
      accepted_tag: string;
      changed_paths: string[];
    };
