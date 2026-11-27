export {
  DEFAULT_VIEWER_MAX_BYTES,
  MAX_REFERENCE_UPLOAD_BYTES,
  MAX_VIEWER_MAX_BYTES,
  PROJECT_DOC_PATHS,
  REFERENCE_IMAGE_ASSET_CACHE_VERSION,
  REFERENCE_IMAGE_PREVIEW_MAX_EDGE_PX,
  REFERENCE_IMAGE_THUMBNAIL_MAX_EDGE_PX,
  REFERENCE_DIRECTORY_PATH,
  REFERENCE_FILES_DIRECTORY_PATH,
  REFERENCE_IMAGES_DIRECTORY_PATH,
  REFERENCE_INDEX_PATH,
  VIEWER_ASSET_READ_LIMIT_BYTES,
  VIEWER_HARD_READ_LIMIT_BYTES,
  WORKSPACE_OPS_MAINLINE_BRANCH,
} from "./constants.js";
export { WorkspaceOpsError } from "./errors.js";
export { commitOwnedPaths, requireOwnedPathsWriteReady } from "./system-commits.js";
export {
  collectProjectSourceDiff,
  createAcceptedCheckpoint,
  inspectProjectWorkspace,
  recoverAcceptedCheckpoint,
} from "./project-workspace.js";
export {
  initializeProjectDocs,
  readProjectDocsInitializationStatus,
  syncProjectDocs,
} from "./project-docs.js";
export {
  readManagedReferenceSnapshotState,
  uploadReferenceFile,
  writeManagedReferenceSnapshot,
} from "./reference-files.js";
export {
  isReferenceFilePath,
  referenceFileCategoryForPath,
  referenceFolderGroupForPath,
  referenceMediaTypeForPath,
} from "./reference-metadata.js";
export { readReferenceFileEntries } from "./reference-tree.js";
export {
  readReferenceSummaryEntries,
  readReferenceSummaryIndex,
  readReferenceSummaryTargets,
  referenceSummaryProjectionForEntry,
  updateReferenceSummaries,
} from "./reference-summaries.js";
export { readViewerAsset, readViewerFile, readViewerSnapshot, readViewerTree } from "./viewer.js";
export type { WorkspaceOpsErrorCode } from "./errors.js";
export type {
  AcceptedCheckpointRecoveryResult,
  AcceptedCheckpointResult,
  CreateAcceptedCheckpointOptions,
  InitializeProjectDocsOptions,
  InitializeProjectDocsResult,
  ProjectDocsInitializationContext,
  ProjectDocsInitializationDocument,
  ProjectDocsInitializationStatus,
  ProjectWorkspaceInspection,
  ReadViewerAssetOptions,
  ReadViewerFileOptions,
  ReadViewerTreeOptions,
  ReferenceFileCategory,
  ReferenceSummaryProjection,
  ReferenceSummaryRecord,
  ReferenceSummaryStatus,
  ReferenceSummaryTarget,
  RunDiffSummary,
  SyncProjectDocsResult,
  SyncProjectDocsUpdate,
  UpdateReferenceSummariesOptions,
  UpdateReferenceSummariesResult,
  UploadReferenceFileOptions,
  UploadReferenceFileResult,
  WriteManagedReferenceSnapshotOptions,
  WriteManagedReferenceSnapshotResult,
  ManagedReferenceSnapshotState,
  ViewerAssetResult,
  ViewerAssetVariant,
  ViewerEntryKind,
  ViewerFileContent,
  ViewerFileResult,
  ViewerRepoSnapshot,
  ViewerTreeEntry,
  ViewerTreeResult,
  WorkspaceViewerOptions,
} from "./types.js";
