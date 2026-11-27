import { useUiText } from "../failure-notice.js";
import { useState, type ComponentPropsWithoutRef } from "react";
import { Check, ChevronDown, Clock3, ShieldAlert, X } from "lucide-react";

import { cn } from "../../utils/index.js";
import { ActionButton, QuietButton } from "../button.js";
import {
  ChatEventCard,
  ChatEventCardBody,
  ChatEventCardFooter,
  ChatEventCardHeader,
  type ChatEventCardTone,
} from "./chat-event-card.js";

export type ApprovalRequestCardDecision = {
  decisionId: string;
  label: string;
  tone: "primary" | "neutral" | "danger";
};

export type ApprovalRequestCardProps = ComponentPropsWithoutRef<"article"> & {
  title: string;
  summary: string;
  reason?: string;
  status: "pending" | "resolved" | "expired";
  statusLabel: string;
  detailLabel?: string;
  detail?: string;
  detailCode?: boolean;
  decisions?: ApprovalRequestCardDecision[];
  decisionPending?: boolean;
  resolutionLabel?: string;
  defaultOpen?: boolean;
  onDecide?: (decisionId: string) => void;
};

function ApprovalDecisionButton({
  decision,
  disabled,
  onDecide,
}: {
  decision: ApprovalRequestCardDecision;
  disabled: boolean;
  onDecide: (decisionId: string) => void;
}) {
  const ButtonComponent = decision.tone === "primary" ? ActionButton : QuietButton;
  const icon = decision.decisionId.startsWith("allow") ? (
    <Check aria-hidden="true" />
  ) : (
    <X aria-hidden="true" />
  );

  return (
    <ButtonComponent
      type="button"
      className={cn(
        "chat-approval-card-decision",
        decision.tone === "primary" ? "is-primary" : undefined,
        decision.tone === "danger" ? "is-danger" : undefined,
      )}
      disabled={disabled}
      onClick={() => onDecide(decision.decisionId)}
    >
      {icon}
      <span className="button-label">{decision.label}</span>
    </ButtonComponent>
  );
}

function approvalTone(
  status: ApprovalRequestCardProps["status"],
  statusLabel: string,
): ChatEventCardTone {
  if (status === "pending") {
    return "warning";
  }
  if (status === "resolved") {
    return "success";
  }
  return /expired|cancelled/iu.test(statusLabel) ? "neutral" : "danger";
}

function approvalIcon(tone: ChatEventCardTone) {
  if (tone === "success") {
    return <Check aria-hidden="true" />;
  }
  if (tone === "danger") {
    return <X aria-hidden="true" />;
  }
  if (tone === "neutral") {
    return <Clock3 aria-hidden="true" />;
  }
  return <ShieldAlert aria-hidden="true" />;
}

export function ApprovalRequestCard({
  title,
  summary,
  reason,
  status,
  statusLabel,
  detailLabel,
  detail,
  detailCode = false,
  decisions = [],
  decisionPending = false,
  resolutionLabel,
  defaultOpen,
  onDecide,
  className,
  ...props
}: ApprovalRequestCardProps) {
  const t = useUiText();

  const [isOpen, setIsOpen] = useState(defaultOpen ?? status === "pending");
  const tone = approvalTone(status, statusLabel);
  const sortedDecisions = [...decisions].sort((left, right) => {
    if (left.tone === right.tone) {
      return 0;
    }
    return left.tone === "primary" ? -1 : right.tone === "primary" ? 1 : 0;
  });
  const decisionActions =
    status === "pending" && onDecide !== undefined ? (
      <ChatEventCardFooter className="chat-approval-card-actions">
        {sortedDecisions.map((decision) => (
          <ApprovalDecisionButton
            key={decision.decisionId}
            decision={decision}
            disabled={decisionPending}
            onDecide={onDecide}
          />
        ))}
      </ChatEventCardFooter>
    ) : null;
  const bodyContent = (
    <ChatEventCardBody className="chat-approval-card-body">
      <div className="chat-approval-card-content">
        <p className="chat-approval-card-summary">{summary}</p>
        {reason === undefined ? null : <p className="chat-approval-card-reason">{reason}</p>}
        {detail === undefined ? null : (
          <div className="chat-approval-card-detail">
            {detailLabel === undefined ? null : (
              <span className="chat-approval-card-detail-label">{detailLabel}</span>
            )}
            {detailCode ? (
              <code className="chat-approval-card-detail-code">{detail}</code>
            ) : (
              <span className="chat-approval-card-detail-text">{detail}</span>
            )}
          </div>
        )}
        {status === "pending" || resolutionLabel === undefined ? null : (
          <p className="chat-approval-card-resolution">{resolutionLabel}</p>
        )}
      </div>
    </ChatEventCardBody>
  );

  return (
    <article className={cn("message is-chat-event", className)} {...props}>
      {status === "pending" ? (
        <ChatEventCard tone={tone} asChild>
          <section className="chat-approval-card is-fixed-open" aria-label={summary}>
            <ChatEventCardHeader
              icon={approvalIcon(tone)}
              title={title}
              meta={t(statusLabel)}
              tabIndex={-1}
            />
            {bodyContent}
            {decisionActions}
          </section>
        </ChatEventCard>
      ) : (
        <ChatEventCard tone={tone} asChild>
          <details
            className="chat-approval-card"
            open={isOpen}
            aria-label={summary}
            onToggle={(event) => setIsOpen(event.currentTarget.open)}
          >
            <ChatEventCardHeader
              as="summary"
              icon={approvalIcon(tone)}
              title={title}
              meta={t(statusLabel)}
              action={
                <span className="chat-event-card-toggle" aria-hidden="true">
                  <ChevronDown />
                </span>
              }
            />
            {bodyContent}
          </details>
        </ChatEventCard>
      )}
    </article>
  );
}
