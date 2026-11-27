import { useUiText } from "../failure-notice.js";
import { useState, type ComponentPropsWithoutRef, type FormEvent, type ReactNode } from "react";
import { Check, ChevronDown, LoaderCircle, MessageCircleQuestion, X } from "lucide-react";

import { cn } from "../../utils/index.js";
import { ActionButton } from "../button.js";
import type { TaskStatus } from "../status.js";
import {
  ChatEventCard,
  ChatEventCardBody,
  ChatEventCardHeader,
  type ChatEventCardTone,
} from "./chat-event-card.js";
import { MentionInput, MentionText, type MentionOption } from "./mention.js";
import { ComposerSendButton } from "./composer-send-button.js";

export type RoundCardMessage = {
  id: string;
  author: string;
  body: string;
  time?: string;
  avatar: ReactNode;
};

export type RoundCardProps = ComponentPropsWithoutRef<"article"> & {
  title: string;
  summary: string;
  request: string;
  messages: RoundCardMessage[];
  draft: string;
  contextLabel?: string;
  defaultOpen?: boolean;
  readOnly?: boolean;
  replyCount?: number;
  status?: TaskStatus;
  statusLabel?: string;
  mentionOptions?: MentionOption[];
  sendPending?: boolean;
  submitPending?: boolean;
  onDraftChange: (value: string) => void;
  onSendMessage: (event: FormEvent<HTMLFormElement>) => void;
  onSubmitRound: () => void;
};

function roundTone(status: TaskStatus): ChatEventCardTone {
  if (status === "done") {
    return "success";
  }
  if (status === "failed") {
    return "danger";
  }
  if (status === "pending") {
    return "warning";
  }
  return "neutral";
}

function roundIcon(status: TaskStatus) {
  if (status === "done") {
    return <Check aria-hidden="true" />;
  }
  if (status === "failed") {
    return <X aria-hidden="true" />;
  }
  return <MessageCircleQuestion aria-hidden="true" />;
}

export function RoundCard({
  title,
  summary,
  request,
  messages,
  draft,
  contextLabel,
  defaultOpen,
  readOnly = false,
  replyCount,
  status,
  statusLabel,
  mentionOptions,
  sendPending = false,
  submitPending = false,
  onDraftChange,
  onSendMessage,
  onSubmitRound,
  className,
  ...props
}: RoundCardProps) {
  const t = useUiText();

  const description = summary.trim() === "" ? request : summary;
  const accessibleDescription =
    contextLabel === undefined ? description : `${description} (${contextLabel})`;
  const [isOpen, setIsOpen] = useState(defaultOpen ?? true);
  const resolvedStatus = status ?? (readOnly ? "done" : "pending");
  const resolvedStatusLabel = statusLabel ?? (readOnly ? t("submitted") : t("needs input"));
  const visibleReplyCount = replyCount ?? messages.length;
  const submitDisabled = submitPending || visibleReplyCount === 0;
  const replyLabel =
    visibleReplyCount === 0
      ? t("No replies")
      : visibleReplyCount === 1
        ? t("1 reply")
        : t("{0} replies", { "0": visibleReplyCount });
  const tone = roundTone(resolvedStatus);
  const headerMeta = `${resolvedStatusLabel} · ${replyLabel}`;
  const bodyContent = (
    <ChatEventCardBody className="chat-clarification-card-body">
      <div className="chat-event-thread">
        {messages.map((message) => (
          <article className="chat-event-message" key={message.id}>
            {message.avatar}
            <div className="chat-event-message-copy">
              <div className="message-meta">
                <span className="message-author">{message.author}</span>
                {message.time === undefined ? null : (
                  <span className="message-time">{message.time}</span>
                )}
              </div>
              <p>
                <MentionText>{message.body}</MentionText>
              </p>
            </div>
          </article>
        ))}
      </div>
      {readOnly ? null : (
        <form
          className="chat-event-composer"
          aria-label={t("Round reply")}
          onSubmit={onSendMessage}
        >
          <div className="composer-input-shell chat-event-composer-input-shell">
            <MentionInput
              type="text"
              aria-label={t("Round message")}
              value={draft}
              placeholder={t("Reply in this round")}
              multiline
              maxRows={4}
              submitOnEnter
              {...(mentionOptions === undefined ? {} : { mentionOptions })}
              onValueChange={onDraftChange}
            />
            <div
              className="composer-tools chat-event-composer-tools"
              aria-label={t("Round message tools")}
            >
              <ComposerSendButton
                className="chat-event-send-button"
                disabled={draft.trim() === "" || sendPending}
                label={sendPending ? t("Sending round message") : t("Send round message")}
              />
            </div>
          </div>
        </form>
      )}
    </ChatEventCardBody>
  );

  return (
    <article className={cn("message is-chat-event", className)} {...props}>
      {readOnly ? (
        <ChatEventCard tone={tone} asChild>
          <details
            className="chat-clarification-card"
            open={isOpen}
            aria-label={accessibleDescription}
            onToggle={(event) => setIsOpen(event.currentTarget.open)}
          >
            <ChatEventCardHeader
              as="summary"
              icon={roundIcon(resolvedStatus)}
              title={title}
              meta={headerMeta}
              action={
                <span className="chat-event-card-toggle" aria-hidden="true">
                  <ChevronDown />
                </span>
              }
            />
            {bodyContent}
          </details>
        </ChatEventCard>
      ) : (
        <ChatEventCard tone={tone} asChild>
          <section
            className="chat-clarification-card is-fixed-open"
            aria-label={accessibleDescription}
          >
            <ChatEventCardHeader
              icon={roundIcon(resolvedStatus)}
              title={title}
              meta={headerMeta}
              tabIndex={-1}
              action={
                <ActionButton
                  className="chat-event-primary-action"
                  type="button"
                  aria-label={
                    visibleReplyCount === 0 ? t("Reply before submitting round") : t("Submit round")
                  }
                  aria-busy={submitPending}
                  disabled={submitDisabled}
                  title={
                    visibleReplyCount === 0 ? t("Reply before submitting round") : t("Submit round")
                  }
                  onClick={onSubmitRound}
                >
                  {submitPending ? (
                    <LoaderCircle aria-hidden="true" />
                  ) : (
                    <Check aria-hidden="true" />
                  )}
                  <span className="button-label">
                    {submitPending ? t("Submitting") : t("Submit")}
                  </span>
                </ActionButton>
              }
            />
            {bodyContent}
          </section>
        </ChatEventCard>
      )}
    </article>
  );
}
