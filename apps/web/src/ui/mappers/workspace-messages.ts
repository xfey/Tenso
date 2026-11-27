import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import type { ActiveClarificationProjection, MessageProjection } from "@tutti/api-client";
import { createAccountAvatarInitials, type AccountAvatarProjection } from "@tutti/shared/domain";
import { ID_PREFIXES, isPrefixedId } from "@tutti/shared/ids";
import { clarificationAnswerRole } from "@tutti/shared/utils";

import { shortTime } from "./format.js";
import { mapArtifactElementSummary } from "./workspace-artifacts.js";
import type { ActiveClarificationView, WorkspaceMessageView } from "./workspace-types.js";

export type WorkspaceMessageAuthorProfile = {
  displayName?: string;
  avatar: AccountAvatarProjection;
  online?: boolean;
};

function fallbackInitialsAvatar(
  message: MessageProjection,
  t: UiTranslator = englishText,
): AccountAvatarProjection {
  return {
    kind: "initials",
    initials: createAccountAvatarInitials(authorName(message, t)),
    color: "blue",
  };
}

function legacyRelayAvatar(
  message: MessageProjection,
  t: UiTranslator = englishText,
): AccountAvatarProjection | null {
  if (
    message.author.ref === undefined ||
    !isPrefixedId(message.author.ref, ID_PREFIXES.relayAccount)
  ) {
    return null;
  }

  return {
    kind: "image",
    image_url: `/api/v1/accounts/${encodeURIComponent(message.author.ref)}/avatar`,
    initials: createAccountAvatarInitials(authorName(message, t)),
    color: "blue",
  };
}

function authorName(message: MessageProjection, t: UiTranslator = englishText): string {
  if (clarificationAnswerRole(message) === "operator")
    return t("{0} (operator)", { "0": message.author.display_name ?? t("Dev Observer") });
  return message.author.display_name ?? (message.author.kind === "human" ? t("Member") : "Tenso");
}

function authorAvatar(
  message: MessageProjection,
  profiles: Record<string, WorkspaceMessageAuthorProfile> = {},
  t: UiTranslator = englishText,
): {
  avatarKind: NonNullable<WorkspaceMessageView["avatarKind"]>;
  avatar?: AccountAvatarProjection;
  online: boolean;
} {
  if (
    message.author.kind === "agent" ||
    (message.author.kind === "system" && clarificationAnswerRole(message) !== "operator")
  ) {
    return {
      avatarKind: "tutti",
      online: false,
    };
  }
  const profile = message.author.ref === undefined ? undefined : profiles[message.author.ref];
  if (profile !== undefined) {
    return {
      avatarKind: "member",
      avatar: profile.avatar,
      online: profile.online ?? false,
    };
  }
  if (message.author.avatar !== undefined) {
    return {
      avatarKind: "member",
      avatar: message.author.avatar,
      online: profiles[message.author.ref ?? ""]?.online ?? false,
    };
  }

  return {
    avatarKind: "member",
    avatar: legacyRelayAvatar(message, t) ?? fallbackInitialsAvatar(message, t),
    online: false,
  };
}

function formatGeneratedFileBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function mapMessage(
  message: MessageProjection,
  options: {
    requestStatus?: string;
    authorProfiles?: Record<string, WorkspaceMessageAuthorProfile>;
    referenceAssetUrl?: (path: string, variant: "thumbnail", version: string) => string;
    taskRetryState?: (
      taskId: string,
      runResultId: string,
      canonical: "retryable" | "retried" | undefined,
    ) => "retryable" | "retrying" | "retried" | undefined;
    artifactFeedbackPreviewGeneration?: string;
  } = {},
  t: UiTranslator = englishText,
): WorkspaceMessageView {
  const view: WorkspaceMessageView = {
    id: message.id,
    messageKind: message.message_kind,
    isClarificationAnswer: clarificationAnswerRole(message) !== null,
    author: message.author.kind === "human" && message.author.ref ? options.authorProfiles?.[message.author.ref]?.displayName ?? authorName(message, t) : authorName(message, t),
    body: message.body,
    createdAt: message.created_at,
    time: shortTime(message.created_at, t),
    ...(options.requestStatus === undefined ? {} : { requestStatus: options.requestStatus }),
    ...authorAvatar(message, options.authorProfiles, t),
  };
  if (message.refs?.workflow_ref !== undefined) {
    view.workflowRef = message.refs.workflow_ref;
  }
  if (message.refs?.reference_file !== undefined) {
    const referenceFile = message.refs.reference_file;
    view.referenceFile = {
      path: referenceFile.path,
      name: referenceFile.name,
      category: referenceFile.category,
      ...(referenceFile.media_type === undefined ? {} : { mediaType: referenceFile.media_type }),
      sizeBytes: referenceFile.size_bytes,
      ...(referenceFile.category === "image" &&
      referenceFile.blob_oid !== undefined &&
      options.referenceAssetUrl !== undefined
        ? {
            imageUrl: options.referenceAssetUrl(
              referenceFile.path,
              "thumbnail",
              referenceFile.blob_oid,
            ),
          }
        : {}),
    };
  }
  if (message.clarification_card !== undefined) {
    view.clarificationCard = {
      threadId: message.clarification_card.thread_id,
      roundId: message.clarification_card.round_id,
      ...(message.clarification_card.title === undefined
        ? {}
        : { title: message.clarification_card.title }),
      summary: message.clarification_card.summary,
      status: message.clarification_card.status,
      isCurrentRound: message.clarification_card.is_current_round,
    };
  }
  if (message.refs?.task_result !== undefined) {
    const result = message.refs.task_result;
    const retryState =
      result.latest_run_result_id === undefined
        ? result.retry_action
        : (options.taskRetryState?.(
            result.task_id,
            result.latest_run_result_id,
            result.retry_action,
          ) ?? result.retry_action);
    view.taskResult = {
      title: result.title,
      status: result.status,
      taskId: result.task_id,
      taskTitle: result.task_title,
      summary: result.summary,
      ...(result.module_name === undefined ? {} : { moduleName: result.module_name }),
      ...(result.latest_run_result_id === undefined
        ? {}
        : { latestRunResultId: result.latest_run_result_id }),
      ...(result.final_note === undefined ? {} : { finalNote: result.final_note }),
      ...(result.generated_files === undefined
        ? {}
        : {
            generatedFiles: result.generated_files.map((file) => ({
              path: file.path,
              name: file.name,
              meta:
                file.media_type === undefined
                  ? formatGeneratedFileBytes(file.size_bytes)
                  : `${file.media_type} · ${formatGeneratedFileBytes(file.size_bytes)}`,
              ...(file.group === undefined ? {} : { group: file.group }),
            })),
          }),
      ...(result.error_code === undefined ? {} : { errorCode: result.error_code }),
      ...(result.failure === undefined ? {} : { failure: result.failure }),
      ...(result.activity_ref === undefined ? {} : { diagnosticId: result.activity_ref }),
      ...(retryState === undefined ? {} : { retryState }),
    };
  }
  if (message.refs?.artifact_feedback !== undefined) {
    const feedback = message.refs.artifact_feedback;
    const canView = feedback.preview_generation === options.artifactFeedbackPreviewGeneration;
    view.artifactFeedback = {
      artifactTitle: feedback.artifact_title,
      ...(feedback.summary === undefined ? {} : { summary: feedback.summary }),
      annotations: feedback.annotations.map((annotation) => ({
        documentUrl: annotation.document_url,
        comment: annotation.comment,
        target: mapArtifactElementSummary(annotation.target.snapshot),
        canView,
      })),
    };
  }

  return view;
}

export function mapActiveClarification(
  active: ActiveClarificationProjection,
  t: UiTranslator = englishText,
): ActiveClarificationView | null {
  if (active.state === "none") {
    return null;
  }

  return {
    threadId: active.thread.id,
    roundId: active.round.id,
    ...(active.round.answer_revision === undefined
      ? {}
      : { answerRevision: active.round.answer_revision }),
    cardMessageId: active.round.card_message_id,
    title: active.round.request_payload.title ?? t("Clarification"),
    summary: active.round.request_payload.summary,
    request: active.round.request_payload.request,
    ownerLabel:
      active.thread.owner.kind === "task"
        ? t("Task-bound clarification {0}", { "0": active.thread.owner.task_id })
        : t("Workflow clarification"),
    status: active.round.status,
  };
}
