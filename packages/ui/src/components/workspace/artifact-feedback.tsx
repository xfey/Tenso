import { ARTIFACT_FEEDBACK_MAX_COMMENT_LENGTH } from "@tutti/shared/schemas/api";
import { useUiText } from "../failure-notice.js";
import type {
  ComponentPropsWithoutRef,
  FormEvent,
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
} from "react";
import { Check, ChevronDown, LocateFixed, MessageSquareText, Plus, X } from "lucide-react";

import { cn, isImeEvent } from "../../utils/index.js";
import { ActionButton, IconButton, QuietButton } from "../button.js";
import { ChatMessage } from "./messages.js";
import { ComposerSendButton } from "./composer-send-button.js";

export type ArtifactElementSummaryView = {
  elementKind: "control" | "content" | "container";
  tagName: string;
  role?: string;
  accessibleName?: string;
  textExcerpt?: string;
  context?: string[];
};

export type ArtifactFeedbackDraftAnnotationView = {
  key: string;
  documentUrl: string;
  comment: string;
  time: string;
  target: ArtifactElementSummaryView;
};

function firstMeaningfulText(target: ArtifactElementSummaryView): string | undefined {
  return target.accessibleName?.trim() || target.textExcerpt?.trim() || undefined;
}

export function artifactElementSummaryLabel(target: ArtifactElementSummaryView): string {
  const kind = target.role?.trim() || target.tagName.trim() || target.elementKind;
  const text = firstMeaningfulText(target);
  return text === undefined ? kind : `${kind} “${text}”`;
}

export type ArtifactCommentsActionProps = Omit<ComponentPropsWithoutRef<"button">, "children"> & {
  active: boolean;
  pending?: boolean;
};

export function ArtifactCommentsAction({
  active,
  pending = false,
  className,
  ...props
}: ArtifactCommentsActionProps) {
  const t = useUiText();

  const label = pending ? t("Submitting…") : active ? t("Submit change feedback") : t("Comments");
  const content = (
    <>
      {active ? <Check aria-hidden="true" /> : <Plus aria-hidden="true" />}
      <span>{label}</span>
    </>
  );

  return active ? (
    <ActionButton
      className={cn("artifact-comments-action", "is-active", className)}
      type="button"
      aria-label={label}
      {...props}
    >
      {content}
    </ActionButton>
  ) : (
    <QuietButton
      className={cn("artifact-comments-action", className)}
      type="button"
      aria-label={label}
      {...props}
    >
      {content}
    </QuietButton>
  );
}

export type ArtifactCommentsRailProps = ComponentPropsWithoutRef<"aside"> & {
  author: string;
  avatar: ReactNode;
  comment: string;
  annotations: ArtifactFeedbackDraftAnnotationView[];
  selectedTarget?: ArtifactElementSummaryView;
  selectedTime?: string;
  stale?: boolean;
  bridgeUnavailableReason?: string;
  sendDisabledReason?: string;
  onCommentChange: (value: string) => void;
  onAddAnnotation: () => void;
  onCancelSelection: () => void;
  onRemoveAnnotation: (index: number) => void;
  onReset: () => void;
  onClose?: (() => void) | undefined;
};

export function ArtifactCommentsRail({
  author,
  avatar,
  comment,
  annotations,
  selectedTarget,
  selectedTime,
  stale = false,
  bridgeUnavailableReason,
  sendDisabledReason,
  onCommentChange,
  onAddAnnotation,
  onCancelSelection,
  onRemoveAnnotation,
  onReset,
  onClose,
  className,
  ...props
}: ArtifactCommentsRailProps) {
  const t = useUiText();

  const canAdd = selectedTarget !== undefined && comment.trim().length > 0 && !stale;

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (canAdd) {
      onAddAnnotation();
    }
  }

  function handleCommentKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key !== "Enter" || event.shiftKey || event.metaKey || isImeEvent(event.nativeEvent)) {
      return;
    }
    event.preventDefault();
    if (canAdd) {
      onAddAnnotation();
    }
  }

  return (
    <aside
      className={cn("artifact-comments-rail", className)}
      aria-label={t("Artifact comments")}
      {...props}
    >
      {onClose ? (
        <div className="artifact-comments-heading">
          <span>{t("Comments")}</span>
          <IconButton
            appearance="plain"
            label={t("Exit comments")}
            icon={<X />}
            onClick={onClose}
          />
        </div>
      ) : null}
      {!selectedTarget && annotations.length === 0 && !stale ? (
        <p className="artifact-comments-hint">{t("Select an element to comment.")}</p>
      ) : null}
      {stale ? (
        <div className="artifact-comments-state is-warning" role="status">
          <strong>{t("Artifact updated")}</strong>
          <span>{t("These comments belong to an earlier preview.")}</span>
          <QuietButton type="button" onClick={onReset}>
            {t("Start over")}
          </QuietButton>
        </div>
      ) : null}
      {bridgeUnavailableReason === undefined ? null : (
        <div className="artifact-comments-state is-warning" role="status">
          <strong>{t("Comments unavailable")}</strong>
          <span>{bridgeUnavailableReason}</span>
        </div>
      )}
      {sendDisabledReason === undefined ? null : (
        <div className="artifact-comments-state is-warning" role="status">
          <strong>{t("Comments cannot be submitted yet")}</strong>
          <span>{sendDisabledReason}</span>
        </div>
      )}

      {annotations.map((annotation, index) => (
        <ChatMessage
          aria-label={t("Comment {0} on {1}", {
            "0": index + 1,
            "1": artifactElementSummaryLabel(annotation.target),
          })}
          author={author}
          avatar={avatar}
          className="artifact-comment-card is-sent"
          key={annotation.key}
          {...(annotation.time === undefined ? {} : { time: annotation.time })}
        >
          <p>{annotation.comment}</p>
          <IconButton
            className="artifact-comment-dismiss"
            label={t("Remove comment {0}", { "0": index + 1 })}
            icon={<X aria-hidden="true" />}
            type="button"
            onClick={() => onRemoveAnnotation(index)}
          />
        </ChatMessage>
      ))}

      {selectedTarget === undefined || stale ? null : (
        <ChatMessage
          aria-label={t("Comment on {0}", { "0": artifactElementSummaryLabel(selectedTarget) })}
          author={author}
          avatar={avatar}
          className="artifact-comment-card is-composing"
          {...(selectedTime === undefined ? {} : { time: selectedTime })}
        >
          <IconButton
            className="artifact-comment-dismiss"
            label={t("Cancel selected element")}
            icon={<X aria-hidden="true" />}
            type="button"
            onClick={onCancelSelection}
          />
          <form className="artifact-comment-composer composer" onSubmit={handleSubmit}>
            <div className="composer-input-shell">
              <textarea
                aria-label={t("Comment for selected element")}
                autoFocus
                maxLength={ARTIFACT_FEEDBACK_MAX_COMMENT_LENGTH}
                placeholder={t("Write a comment")}
                rows={1}
                value={comment}
                onChange={(event) => onCommentChange(event.target.value)}
                onKeyDown={handleCommentKeyDown}
              />
              <div className="composer-tools">
                <ComposerSendButton label={t("Add comment")} disabled={!canAdd} />
              </div>
            </div>
          </form>
        </ChatMessage>
      )}
    </aside>
  );
}

export type ArtifactFeedbackCardAnnotation = {
  documentUrl: string;
  comment: string;
  target: ArtifactElementSummaryView;
  canView?: boolean;
};

export type ArtifactFeedbackCardProps = ComponentPropsWithoutRef<"details"> & {
  artifactTitle: string;
  summary?: string;
  annotations: ArtifactFeedbackCardAnnotation[];
  onViewAnnotation?: (index: number) => void;
};

export function ArtifactFeedbackCard({
  artifactTitle,
  summary,
  annotations,
  onViewAnnotation,
  className,
  ...props
}: ArtifactFeedbackCardProps) {
  const t = useUiText();

  const preview = summary?.trim() || annotations[0]?.comment.trim() || t("Artifact feedback");
  return (
    <details className={cn("artifact-feedback-card", className)} {...props}>
      <summary>
        <MessageSquareText aria-hidden="true" />
        <span className="artifact-feedback-card-heading">
          <strong>{artifactTitle}</strong>
          <span>
            {t(annotations.length === 1 ? "{0} note" : "{0} notes", {
              "0": annotations.length.toLocaleString(t.locale),
            })}
          </span>
          <small>{preview}</small>
        </span>
        <ChevronDown className="artifact-feedback-card-chevron" aria-hidden="true" />
      </summary>
      <div className="artifact-feedback-card-body">
        {summary?.trim() ? <p className="artifact-feedback-card-summary">{summary}</p> : null}
        <ol>
          {annotations.map((annotation, index) => (
            <li key={`${annotation.documentUrl}:${index}`}>
              <span className="artifact-feedback-note-index">{index + 1}</span>
              <span className="artifact-feedback-note-copy">
                <strong>{artifactElementSummaryLabel(annotation.target)}</strong>
                <small>{annotation.documentUrl}</small>
                <span>{annotation.comment}</span>
                {annotation.canView && onViewAnnotation !== undefined ? (
                  <button type="button" onClick={() => onViewAnnotation(index)}>
                    <LocateFixed aria-hidden="true" />
                    {t("View in Artifact")}
                  </button>
                ) : null}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </details>
  );
}
