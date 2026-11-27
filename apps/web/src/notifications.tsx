import { recordDiagnostic } from "./diagnostics.js";
import type { UiCopy } from "@tutti/shared/i18n";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createNoticeId } from "@tutti/shared/ids";
import {
  NoticeStack,
  type NoticeStackItem,
  type NoticeTone,
  type ActionFailureNoticeProps,
} from "@tutti/ui";

const DEFAULT_NOTICE_DURATION_MS: Record<Exclude<NoticeTone, "loading">, number> = {
  success: 3_000,
  error: 9_000,
  warning: 6_000,
  info: 4_500,
};

const MAX_VISIBLE_NOTICES = 5;

type AppNotice = NoticeStackItem;

export type NotifyInput = {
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

export type NotifyUpdate = Partial<NotifyInput>;

export type NotificationApi = {
  notify: (input: NotifyInput) => string;
  update: (
    id: string | undefined,
    input: NotifyUpdate & Pick<NotifyInput, "tone" | "title">,
  ) => void;
  dismiss: (id: string) => void;
};

const NotificationContext = createContext<NotificationApi | null>(null);

function noticeDuration(input: NotifyInput): number | undefined {
  if (input.persistent === true || input.tone === "loading") {
    return input.durationMs;
  }

  return input.durationMs ?? DEFAULT_NOTICE_DURATION_MS[input.tone];
}

function noticePersistent(input: NotifyInput): boolean {
  return input.persistent ?? (input.tone === "loading" || input.failure !== undefined);
}

function noticeDismissible(input: NotifyInput): boolean {
  return input.dismissible ?? input.tone !== "loading";
}

function buildNotice(id: string, input: NotifyInput): AppNotice {
  const durationMs = noticeDuration(input);

  return {
    id,
    tone: input.tone,
    title: input.title,
    ...(input.titleCopy ? { titleCopy: input.titleCopy } : {}),
    ...(input.messageCopy ? { messageCopy: input.messageCopy } : {}),
    persistent: noticePersistent(input),
    dismissible: noticeDismissible(input),
    ...(input.message === undefined ? {} : { message: input.message }),
    ...(input.failure === undefined ? {} : { failure: input.failure }),
    ...(durationMs === undefined ? {} : { durationMs }),
  };
}

function updateNotice(current: AppNotice, input: NotifyUpdate): AppNotice {
  const preserveTiming = input.tone === undefined;
  const nextInput: NotifyInput = {
    tone: input.tone ?? current.tone,
    title: input.title ?? current.title,
    ...(input.titleCopy
      ? { titleCopy: input.titleCopy }
      : input.title === undefined && current.titleCopy
        ? { titleCopy: current.titleCopy }
        : {}),
    ...(input.messageCopy
      ? { messageCopy: input.messageCopy }
      : input.message === undefined && current.messageCopy && preserveTiming
        ? { messageCopy: current.messageCopy }
        : {}),
    ...(input.failure === undefined ? {} : { failure: input.failure }),
    ...(input.message === undefined
      ? current.message === undefined
        ? {}
        : { message: current.message }
      : { message: input.message }),
    ...(input.durationMs === undefined
      ? !preserveTiming || current.durationMs === undefined
        ? {}
        : { durationMs: current.durationMs }
      : { durationMs: input.durationMs }),
    ...(input.persistent === undefined
      ? !preserveTiming || current.persistent === undefined
        ? {}
        : { persistent: current.persistent }
      : { persistent: input.persistent }),
    ...(input.dismissible === undefined
      ? !preserveTiming || current.dismissible === undefined
        ? {}
        : { dismissible: current.dismissible }
      : { dismissible: input.dismissible }),
  };

  return buildNotice(current.id, nextInput);
}

function timerKey(notice: AppNotice): string {
  return [
    notice.id,
    notice.tone,
    notice.title,
    notice.message ?? "",
    notice.durationMs ?? "",
    notice.persistent === true ? "persistent" : "timed",
  ].join(":");
}

export function NotificationProvider({ children }: { children: ReactNode }) {
  const [notices, setNotices] = useState<AppNotice[]>([]);
  const timersRef = useRef(new Map<string, { key: string; timeout: number }>());

  const dismiss = useCallback((id: string) => {
    setNotices((current) => current.filter((notice) => notice.id !== id));
  }, []);

  const notify = useCallback((input: NotifyInput) => {
    if (input.failure) recordDiagnostic(input.failure.facts, input.failure.context);
    const id = createNoticeId();
    const notice = buildNotice(id, input);
    setNotices((current) => [...current, notice].slice(-MAX_VISIBLE_NOTICES));
    return id;
  }, []);

  const update = useCallback(
    (id: string | undefined, input: NotifyUpdate & Pick<NotifyInput, "tone" | "title">) => {
      if (id === undefined) {
        notify(input);
        return;
      }

      if (input.failure) recordDiagnostic(input.failure.facts, input.failure.context);
      setNotices((current) =>
        current.map((notice) => (notice.id === id ? updateNotice(notice, input) : notice)),
      );
    },
    [notify],
  );

  useEffect(() => {
    const activeIds = new Set(notices.map((notice) => notice.id));
    for (const [id, timer] of timersRef.current) {
      if (!activeIds.has(id)) {
        window.clearTimeout(timer.timeout);
        timersRef.current.delete(id);
      }
    }

    for (const notice of notices) {
      const existing = timersRef.current.get(notice.id);
      const key = timerKey(notice);
      if (existing !== undefined && existing.key !== key) {
        window.clearTimeout(existing.timeout);
        timersRef.current.delete(notice.id);
      }
      if (notice.persistent === true || notice.durationMs === undefined) {
        continue;
      }
      if (timersRef.current.has(notice.id)) {
        continue;
      }

      const timeout = window.setTimeout(() => dismiss(notice.id), notice.durationMs);
      timersRef.current.set(notice.id, { key, timeout });
    }
  }, [dismiss, notices]);

  useEffect(() => {
    return () => {
      for (const timer of timersRef.current.values()) {
        window.clearTimeout(timer.timeout);
      }
      timersRef.current.clear();
    };
  }, []);

  const api = useMemo<NotificationApi>(
    () => ({ notify, update, dismiss }),
    [dismiss, notify, update],
  );

  return (
    <NotificationContext.Provider value={api}>
      {children}
      <NoticeStack notices={notices} onDismiss={dismiss} />
    </NotificationContext.Provider>
  );
}

export function useNotify(): NotificationApi {
  const context = useContext(NotificationContext);
  if (context === null) {
    throw new Error("useNotify must be used inside NotificationProvider");
  }

  return context;
}
