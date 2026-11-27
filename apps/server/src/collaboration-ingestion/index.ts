export {
  ingestTrustedConversationSource,
  TRUSTED_INTEGRATION_INGESTION_PATH,
  type IngestTrustedConversationSourceOptions,
} from "./external-source.js";
export {
  ingestMainChatMessage,
  type IngestMainChatMessageOptions,
  type MainChatMessageMaterialization,
} from "./main-chat.js";
export {
  ingestManagedReferenceSnapshot,
  publishManagedReferenceSnapshotChanged,
  type IngestManagedReferenceSnapshotOptions,
} from "./managed-reference-snapshots.js";
export {
  ingestTrustedManagedReference,
  readManagedReferenceSourcePaths,
  type IngestTrustedManagedReferenceOptions,
  type ResolvedManagedReferenceContent,
} from "./managed-reference-sources.js";
export {
  ingestReferenceFile,
  REFERENCE_FILE_INGESTION_COMMAND_NAME,
  REFERENCE_FILE_INGESTION_TARGET_REF,
  toReferenceFileProjection,
  type IngestReferenceFileOptions,
} from "./reference-files.js";
export {
  ingestTrustedReferenceAttachment,
  TRUSTED_INTEGRATION_REFERENCE_ATTACHMENT_PATH,
  type IngestTrustedReferenceAttachmentOptions,
  type ResolvedReferenceAttachmentContent,
} from "./reference-attachments.js";
export type {
  ChatAssistantEnqueuer,
  ReferenceSummaryStarter,
  ScratchpadSourceNotifier,
  TrustedCollaborationAuthor,
} from "./types.js";
export { ingestClarificationMessage, submitClarificationAnswers } from "./clarification.js";
export { executeTrustedClarification } from "./platform-clarification.js";
