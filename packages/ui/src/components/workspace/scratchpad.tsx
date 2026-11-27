import { useUiText } from "../failure-notice.js";
import { useEffect, useMemo, useState } from "react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { ChevronRight, Check, CircleHelp, LoaderCircle, Play, SquareDashed } from "lucide-react";

import { FailureNotice, type FailureNoticeProps } from "../failure-notice.js";
import { cn } from "../../utils/index.js";
import { ActionButton } from "../button.js";
import { DotPager } from "../pager.js";
import { Panel } from "../panel.js";
import type { TaskStatus } from "../status.js";
import { ScratchpadIcon } from "./scratchpad-icon.js";

export type ScratchpadRowKind = "confirmed" | "question" | "task-change";

const scratchpadIconByKind: Record<ScratchpadRowKind, ReactNode> = {
  confirmed: <Check aria-hidden="true" />,
  question: <CircleHelp aria-hidden="true" />,
  "task-change": <SquareDashed aria-hidden="true" />,
};

export type ScratchpadRowProps = ComponentPropsWithoutRef<"div"> & {
  kind: ScratchpadRowKind;
  children: ReactNode;
};

export function ScratchpadRow({ kind, children, className, ...props }: ScratchpadRowProps) {
  return (
    <div className={cn("scratchpad-row", `is-${kind}`, className)} {...props}>
      <span className="scratchpad-marker" aria-hidden="true">
        {scratchpadIconByKind[kind]}
      </span>
      <p>{children}</p>
    </div>
  );
}

export type ScratchpadSection = {
  id: string;
  label: string;
  rows: Array<{ kind: ScratchpadRowKind; text: string }>;
};

export type ScratchpadFooterNote = {
  text: string;
  tone?: "neutral" | "error";
};

export type ScratchpadCompiledTask = {
  taskId: string;
  title: string;
  moduleName: string;
  status: TaskStatus;
};

export type ScratchpadPanelPage = {
  key: string;
  title: string;
  summary: string;
  sections: ScratchpadSection[];
  updatedLabel?: string;
  updatedLabelPrefix?: string;
  footerNote?: ScratchpadFooterNote;
  submitAvailable?: boolean;
  submitted?: boolean;
  compiledTasks?: ScratchpadCompiledTask[];
};

export type ScratchpadPanelProps = Omit<ComponentPropsWithoutRef<"article">, "title"> & {
  failure?: FailureNoticeProps | undefined;
  title: string;
  summary: string;
  sections: ScratchpadSection[];
  updatedLabel?: string;
  updatedLabelPrefix?: string;
  footerNote?: ScratchpadFooterNote;
  submitAvailable?: boolean;
  pages?: ScratchpadPanelPage[];
  empty?: ReactNode;
  actionsDisabled?: boolean;
  showSubmitAction?: boolean;
  compact?: boolean;
  presentation?: "panel" | "document" | "rail";
  syncPending?: boolean;
  submitPending?: boolean;
  onSubmitScratchpad?: () => void;
  onOpenCompiledTask?: (taskId: string) => void;
};

/** The same submit behavior can appear in a panel footer or a container header. */
export function ScratchpadSubmitAction({
  page,
  actionsDisabled = false,
  syncPending = false,
  submitPending = false,
  onSubmitScratchpad,
}: Pick<
  ScratchpadPanelProps,
  "actionsDisabled" | "syncPending" | "submitPending" | "onSubmitScratchpad"
> & {
  page: Pick<ScratchpadPanelPage, "sections" | "submitAvailable" | "submitted">;
}) {
  const t = useUiText();
  const pending = syncPending || submitPending;
  const available = page.submitAvailable ?? page.sections.length > 0;
  return (
    <ActionButton
      className={cn("scratchpad-submit-button", pending ? "is-pending" : undefined)}
      type="button"
      aria-busy={pending}
      disabled={actionsDisabled || pending || !available || page.submitted === true}
      onClick={onSubmitScratchpad}
    >
      {pending ? <LoaderCircle aria-hidden="true" /> : <Play aria-hidden="true" />}
      <span>{submitPending ? t("Running") : syncPending ? t("Refreshing") : t("Run")}</span>
    </ActionButton>
  );
}

type ScratchpadSubmittedReceiptProps = {
  compiledTasks?: ScratchpadCompiledTask[];
  onOpenCompiledTask?: (taskId: string) => void;
};

function ScratchpadSubmittedReceipt({
  compiledTasks = [],
  onOpenCompiledTask,
}: ScratchpadSubmittedReceiptProps) {
  const t = useUiText();

  return (
    <section className="scratchpad-submitted-receipt" aria-label={t("Submitted to Worklist")}>
      <div className="scratchpad-submitted-receipt-header">
        <strong>{t("Submitted to Worklist")}</strong>
        <Check className="scratchpad-submitted-receipt-check" aria-hidden="true" />
      </div>
      {compiledTasks.length === 0 ? (
        <div className="scratchpad-submitted-empty" role="status">
          <SquareDashed aria-hidden="true" />
          <span className="scratchpad-submitted-empty-copy">
            <span>{t("No new task created")}</span>
            <small>{t("This Scratchpad was submitted, but no Worklist task was added.")}</small>
          </span>
        </div>
      ) : (
        <div className="scratchpad-submitted-task-list">
          {compiledTasks.map((task) => (
            <button
              className="scratchpad-submitted-task"
              disabled={onOpenCompiledTask === undefined}
              key={task.taskId}
              onClick={() => onOpenCompiledTask?.(task.taskId)}
              type="button"
            >
              <span className="scratchpad-submitted-task-copy">
                <span>{task.title}</span>
                <small>{task.moduleName}</small>
              </span>
              <ChevronRight aria-hidden="true" />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

export function ScratchpadPanel({
  failure,
  title,
  summary,
  sections,
  updatedLabel,
  updatedLabelPrefix = "Updated",
  footerNote,
  submitAvailable,
  pages,
  empty,
  actionsDisabled = false,
  showSubmitAction = true,
  compact = false,
  presentation = "panel",
  syncPending = false,
  submitPending = false,
  onSubmitScratchpad,
  onOpenCompiledTask,
  className,
  ...props
}: ScratchpadPanelProps) {
  const t = useUiText();

  const hasExplicitPages = pages !== undefined && pages.length > 0;
  const effectivePages = useMemo<ScratchpadPanelPage[]>(() => {
    if (pages !== undefined && pages.length > 0) {
      return pages;
    }

    return [
      {
        key: "current",
        title,
        summary,
        sections,
        ...(updatedLabel === undefined ? {} : { updatedLabel }),
        updatedLabelPrefix,
        ...(footerNote === undefined ? {} : { footerNote }),
        ...(submitAvailable === undefined ? {} : { submitAvailable }),
      },
    ];
  }, [
    footerNote,
    pages,
    sections,
    submitAvailable,
    summary,
    title,
    updatedLabel,
    updatedLabelPrefix,
  ]);
  const latestPageIndex = Math.max(0, effectivePages.length - 1);
  const latestPageKey = effectivePages[latestPageIndex]?.key;
  const [pageIndex, setPageIndex] = useState(latestPageIndex);
  useEffect(() => {
    setPageIndex(latestPageIndex);
  }, [latestPageIndex, latestPageKey]);

  const boundedPageIndex = Math.min(pageIndex, Math.max(0, effectivePages.length - 1));
  const page = effectivePages[boundedPageIndex] ?? {
    key: "current",
    title,
    summary,
    sections,
    ...(updatedLabel === undefined ? {} : { updatedLabel }),
    updatedLabelPrefix,
    ...(footerNote === undefined ? {} : { footerNote }),
    ...(submitAvailable === undefined ? {} : { submitAvailable }),
  };
  const actionsPending = syncPending || submitPending;
  const updated =
    page.updatedLabel === undefined ? null : (
      <span
        className="scratchpad-updated-at"
        title={`${page.updatedLabelPrefix ?? t("Updated")} ${page.updatedLabel}`}
      >
        <span>{page.updatedLabelPrefix ?? t("Updated")}</span>
        <span>{page.updatedLabel}</span>
      </span>
    );
  const receipt =
    page.submitted === true ? (
      <ScratchpadSubmittedReceipt
        compiledTasks={page.compiledTasks ?? []}
        {...(onOpenCompiledTask === undefined ? {} : { onOpenCompiledTask })}
      />
    ) : null;
  const showFooter =
    showSubmitAction ||
    failure !== undefined ||
    page.footerNote !== undefined ||
    (!compact && presentation !== "rail" && updated !== null);
  return (
    <Panel
      title={t("Scratchpad")}
      frameless={presentation === "document"}
      icon={<ScratchpadIcon aria-hidden="true" />}
      action={presentation === "rail" ? updated : undefined}
      className={cn(
        "scratchpad-panel",
        compact ? "is-compact" : undefined,
        presentation !== "panel" ? "is-document" : undefined,
        className,
      )}
      aria-busy={actionsPending}
      {...props}
    >
      <div className="scratchpad-panel-body scratchpad">
        {!hasExplicitPages && page.sections.length === 0 ? (
          (empty ?? <div />)
        ) : (
          <div
            className={cn(
              "scratchpad-content",
              page.submitted === true ? "is-submitted" : undefined,
            )}
            key={page.key}
          >
            <div className="scratchpad-head">
              <div>
                <h4>{page.title}</h4>
              </div>
            </div>
            <p className="scratchpad-summary">{page.summary}</p>
            {receipt}
            {page.sections.map((section) => (
              <section className="scratchpad-section" aria-labelledby={section.id} key={section.id}>
                <span className="scratchpad-label" id={section.id}>
                  {section.label}
                </span>
                <div className="scratchpad-list">
                  {section.rows.map((row) => (
                    <ScratchpadRow kind={row.kind} key={`${section.id}:${row.text}`}>
                      {row.text}
                    </ScratchpadRow>
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
        {!compact && effectivePages.length > 1 ? (
          <div className="scratchpad-history-nav">
            <DotPager
              aria-label={t("Scratchpad history")}
              currentPage={boundedPageIndex}
              maxVisible={7}
              showArrows={false}
              pageAriaLabel={(index) => t("Scratchpad page {0}", { "0": index + 1 })}
              pageCount={effectivePages.length}
              onPageChange={setPageIndex}
            />
          </div>
        ) : null}
        {showFooter ? (
          <div className="scratchpad-footer">
            {failure ? <FailureNotice {...failure} /> : null}
            {page.footerNote === undefined ? null : (
              <p
                className={cn(
                  "scratchpad-footer-note",
                  page.footerNote.tone === "error" ? "is-error" : undefined,
                )}
                title={page.footerNote.text}
              >
                {page.footerNote.text}
              </p>
            )}
            {compact || presentation === "rail" ? null : (
              <div className="scratchpad-submit-context">{updated}</div>
            )}
            {showSubmitAction ? (
              <div className="scratchpad-footer-actions">
                <ScratchpadSubmitAction
                  page={page}
                  actionsDisabled={actionsDisabled}
                  syncPending={syncPending}
                  submitPending={submitPending}
                  {...(onSubmitScratchpad === undefined ? {} : { onSubmitScratchpad })}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Panel>
  );
}
