import type { UiCopy } from "@tutti/shared/i18n";
import { useUiText } from "./failure-notice.js";
import { ActionFailureNotice, type ActionFailureNoticeProps } from "./failure-notice.js";
import type { ComponentPropsWithoutRef, CSSProperties, ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Info, LoaderCircle, X, XCircle } from "lucide-react";

import { cn } from "../utils/index.js";

export type EmptyStateTone = "neutral" | "warning" | "error";

export type EmptyStateProps = ComponentPropsWithoutRef<"div"> & {
  icon?: ReactNode;
  watermark?: ReactNode;
  tone?: EmptyStateTone;
  details?: ReactNode;
  children: ReactNode;
};

export function EmptyState({
  icon,
  watermark,
  tone = "neutral",
  details,
  children,
  className,
  ...props
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "empty-state",
        watermark === undefined ? undefined : "has-watermark",
        `is-${tone}`,
        className,
      )}
      {...props}
    >
      {watermark === undefined ? null : (
        <span className="empty-state-watermark" aria-hidden="true">
          {watermark}
        </span>
      )}
      {icon === undefined ? null : <span className="empty-state-icon">{icon}</span>}
      <p>{children}</p>
      {details}
    </div>
  );
}

export type LoadingLinesProps = ComponentPropsWithoutRef<"div"> & {
  count?: 1 | 2 | 3;
};

export function LoadingLines({ count = 3, className, ...props }: LoadingLinesProps) {
  const t = useUiText();

  return (
    <div className={cn("loading-lines", className)} aria-label={t("Loading")} {...props}>
      {Array.from({ length: count }).map((_, index) => (
        <span key={index} />
      ))}
    </div>
  );
}

export type NoticeTone = "loading" | "success" | "error" | "warning" | "info";

export type NoticeToastProps = Omit<ComponentPropsWithoutRef<"article">, "title"> & {
  tone: NoticeTone;
  title: string;
  titleCopy?: UiCopy;
  message?: string;
  messageCopy?: UiCopy;
  failure?: ActionFailureNoticeProps;
  durationMs?: number;
  persistent?: boolean;
  dismissible?: boolean;
  dismissLabel?: string;
  onDismiss?: () => void;
};

export type NoticeStackItem = {
  id: string;
  tone: NoticeTone;
  title: string;
  titleCopy?: UiCopy;
  message?: string;
  messageCopy?: UiCopy;
  failure?: ActionFailureNoticeProps;
  durationMs?: number;
  persistent?: boolean;
  dismissible?: boolean;
};

export type NoticeStackProps = Omit<ComponentPropsWithoutRef<"div">, "children"> & {
  notices: NoticeStackItem[];
  onDismiss?: (id: string) => void;
};

function NoticeIcon({ tone }: { tone: NoticeTone }) {
  switch (tone) {
    case "loading":
      return <LoaderCircle className="is-spinning" aria-hidden="true" />;
    case "success":
      return <CheckCircle2 aria-hidden="true" />;
    case "error":
      return <XCircle aria-hidden="true" />;
    case "warning":
      return <AlertTriangle aria-hidden="true" />;
    case "info":
      return <Info aria-hidden="true" />;
  }
}

function noticeRole(tone: NoticeTone): "alert" | "status" {
  return tone === "error" || tone === "warning" ? "alert" : "status";
}

function noticeStyle(durationMs: number | undefined, style: CSSProperties | undefined) {
  if (durationMs === undefined) {
    return style;
  }

  return {
    ...style,
    "--notice-duration-ms": `${durationMs}ms`,
  } as CSSProperties;
}

export function NoticeToast({
  tone,
  title,
  titleCopy,
  message,
  messageCopy,
  failure,
  durationMs,
  persistent = tone === "loading",
  dismissible = tone !== "loading",
  dismissLabel,
  onDismiss,
  className,
  role,
  "aria-live": ariaLive,
  style,
  ...props
}: NoticeToastProps) {
  const t = useUiText();
  dismissLabel ??= t("Dismiss notification");

  const canDismiss = dismissible && onDismiss !== undefined;

  return (
    <article
      className={cn(
        "notice-toast",
        `is-${tone}`,
        persistent ? "is-persistent" : undefined,
        className,
      )}
      role={role ?? noticeRole(tone)}
      aria-live={ariaLive ?? (tone === "error" || tone === "warning" ? "assertive" : "polite")}
      style={noticeStyle(durationMs, style)}
      {...props}
    >
      <span className="notice-toast-icon">
        <NoticeIcon tone={tone} />
      </span>
      <div className="notice-toast-main">
        <strong>{titleCopy ? t(titleCopy.source, titleCopy.values) : title}</strong>
        {failure ? (
          <ActionFailureNotice
            {...failure}
            onRecovery={() => {
              failure.onRecovery?.();
              onDismiss?.();
            }}
          />
        ) : message === undefined ? null : (
          <span>{messageCopy ? t(messageCopy.source, messageCopy.values) : message}</span>
        )}
      </div>
      {canDismiss ? (
        <button
          className="notice-toast-close"
          type="button"
          aria-label={dismissLabel}
          onClick={onDismiss}
        >
          <X aria-hidden="true" />
        </button>
      ) : null}
    </article>
  );
}

export function NoticeStack({ notices, onDismiss, className, ...props }: NoticeStackProps) {
  const t = useUiText();

  // Keep the empty host outside modal aria-hiding before a later error arrives.
  // Each toast owns its assertive/polite announcement; the host stays silent.
  return (
    <div
      className={cn("notice-stack", className)}
      aria-label={t("Notifications")}
      aria-live="off"
      {...props}
    >
      {notices.map((notice) => (
        <NoticeToast
          key={notice.id}
          tone={notice.tone}
          title={notice.title}
          {...(notice.titleCopy ? { titleCopy: notice.titleCopy } : {})}
          {...(notice.messageCopy ? { messageCopy: notice.messageCopy } : {})}
          {...(notice.failure ? { failure: notice.failure } : {})}
          {...(notice.message === undefined ? {} : { message: notice.message })}
          {...(notice.durationMs === undefined ? {} : { durationMs: notice.durationMs })}
          {...(notice.persistent === undefined ? {} : { persistent: notice.persistent })}
          {...(notice.dismissible === undefined ? {} : { dismissible: notice.dismissible })}
          {...(onDismiss === undefined ? {} : { onDismiss: () => onDismiss(notice.id) })}
        />
      ))}
    </div>
  );
}
