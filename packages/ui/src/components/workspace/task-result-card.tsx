import { useUiText } from "../failure-notice.js";
import type { ComponentPropsWithoutRef } from "react";
import { Check, ChevronRight, File as FileIcon, X } from "lucide-react";

import { FailureNotice, useFailureLocale, type FailureNoticeProps } from "../failure-notice.js";
import { cn } from "../../utils/index.js";
import { ChatEventCard, ChatEventCardStatusIcon } from "./chat-event-card.js";
import { TaskRetryAction, type TaskRetryActionState } from "./task-retry-action.js";

export type TaskResultCardGeneratedFile = {
  path: string;
  name: string;
  meta: string;
  group?: string;
};

export type TaskResultCardProps = ComponentPropsWithoutRef<"article"> & {
  status: "completed" | "failed";
  title: string;
  taskId: string;
  taskTitle: string;
  summary: string;
  moduleName?: string;
  finalNote?: string;
  generatedFiles?: TaskResultCardGeneratedFile[];
  errorCode?: string;
  failure?: FailureNoticeProps["failure"];
  diagnosticId?: string | undefined;
  onOpenResult?: () => void;
  onOpenTask?: (taskId: string) => void;
  retryState?: TaskRetryActionState;
  onRetry?: () => void;
};

export function TaskResultCard({
  status,
  title,
  taskId,
  taskTitle,
  summary,
  moduleName,
  finalNote,
  generatedFiles = [],
  errorCode,
  failure,
  diagnosticId,
  onOpenResult,
  onOpenTask,
  retryState,
  onRetry,
  className,
  ...props
}: TaskResultCardProps) {
  const t = useUiText();

  const locale = useFailureLocale();
  const finalNoteText = finalNote?.trim() ?? "";
  const summaryText = summary.trim();
  const displayCopy = finalNoteText.length > 0 ? finalNoteText : summaryText;
  const statusLabel =
    status === "completed"
      ? t("Task completed")
      : locale === "zh-Hans"
        ? "任务未完成"
        : t("Task not completed");

  return (
    <article className={cn("message is-chat-event is-task-result", className)} {...props}>
      <ChatEventCard
        tone={status === "completed" ? "success" : "danger"}
        className={cn("chat-task-result-card", `is-${status}`)}
      >
        <button
          className="chat-task-result-card-open"
          disabled={onOpenResult === undefined && onOpenTask === undefined}
          onClick={() => (onOpenResult ? onOpenResult() : onOpenTask?.(taskId))}
          type="button"
          aria-label={onOpenResult ? `${t("View result")}: ${taskTitle}` : `${title}: ${taskTitle}`}
        >
          <ChatEventCardStatusIcon aria-hidden="true">
            {status === "completed" ? <Check /> : <X />}
          </ChatEventCardStatusIcon>
          <span className="chat-task-result-card-main">
            <span className="chat-task-result-card-state">{statusLabel}</span>
            <strong>{taskTitle}</strong>
            {moduleName === undefined ? null : (
              <span className="chat-task-result-card-module">{moduleName}</span>
            )}
            {displayCopy.length === 0 || status === "failed" ? null : (
              <span className="chat-task-result-card-summary">{displayCopy}</span>
            )}
            {generatedFiles.length === 0 ? null : (
              <span className="chat-task-result-card-files" aria-label={t("Generated files")}>
                {generatedFiles.map((file) => (
                  <span className="chat-task-result-card-file" key={file.path}>
                    <FileIcon aria-hidden="true" />
                    <span>{file.name}</span>
                  </span>
                ))}
              </span>
            )}
          </span>
          <span className="chat-task-result-card-arrow" aria-hidden="true">
            <ChevronRight />
          </span>
        </button>
        {status === "failed" ? (
          <FailureNotice
            failure={failure}
            code={errorCode}
            diagnosticId={diagnosticId}
            originalSummary={displayCopy}
            retryAvailable={retryState === "retryable" && onRetry !== undefined}
          />
        ) : null}
        {onOpenResult && onOpenTask ? (
          <footer className="chat-task-result-card-actions">
            <button
              className="desktop-text-button"
              type="button"
              onClick={() => onOpenTask(taskId)}
            >
              {t("Task details")}
            </button>
          </footer>
        ) : null}
        {retryState === undefined ? null : (
          <footer className="chat-task-result-card-actions">
            <TaskRetryAction state={retryState} onClick={onRetry} />
          </footer>
        )}
      </ChatEventCard>
    </article>
  );
}
