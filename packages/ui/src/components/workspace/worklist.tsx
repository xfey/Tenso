import { useUiText } from "../failure-notice.js";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { Check, ListChecks, LoaderCircle, Minus, X } from "lucide-react";

import { FailureNotice, type FailureNoticeProps } from "../failure-notice.js";
import { cn } from "../../utils/index.js";
import { Panel } from "../panel.js";
import { TaskTag, type TaskStatus } from "../status.js";
import { TaskRetryAction, type TaskRetryActionState } from "./task-retry-action.js";
import { BottomSheet } from "./bottom-sheet.js";

type WorklistTaskRowProps = ComponentPropsWithoutRef<"button"> & {
  title: string;
  status: TaskStatus;
  selected?: boolean;
};

function TaskCheck({ status }: { status: TaskStatus }) {
  if (status === "done") {
    return (
      <span className="task-check" aria-hidden="true">
        <Check />
      </span>
    );
  }
  if (status === "pending") {
    return (
      <span className="task-check" aria-hidden="true">
        <Minus />
      </span>
    );
  }
  if (status === "failed") {
    return (
      <span className="task-check" aria-hidden="true">
        <X />
      </span>
    );
  }
  if (status === "running") {
    return (
      <span className="task-check" aria-hidden="true">
        <LoaderCircle />
      </span>
    );
  }

  return <span className="task-check" aria-hidden="true" />;
}

function TaskRow({
  title,
  status,
  selected = false,
  className,
  type = "button",
  ...props
}: WorklistTaskRowProps) {
  return (
    <button
      className={cn("task-row", selected ? "is-selected" : undefined, `is-${status}`, className)}
      type={type}
      aria-current={selected ? "true" : undefined}
      {...props}
    >
      <TaskCheck status={status} />
      <div className="task-row-main">
        <div className="task-title-line">
          <strong>{title}</strong>
        </div>
      </div>
    </button>
  );
}

export type WorklistPageRow = {
  id: string;
  title: string;
  status: TaskStatus;
  selected?: boolean;
};

export type WorklistPageModule = {
  label: string;
  rows: WorklistPageRow[];
};

export type DetailRowItem = {
  label: string;
  value: ReactNode;
  code?: boolean;
  status?: TaskStatus;
};

export type WorklistRunResultItem = {
  id: string;
  title: string;
  meta?: string;
  status?: TaskStatus;
};

export type WorklistTaskDetail = {
  taskId: string;
  title: string;
  status: TaskStatus;
  summary: string;
  contractRows: DetailRowItem[];
  resultRows: DetailRowItem[];
  failure?: FailureNoticeProps;
  evidenceRows?: DetailRowItem[];
  runResults: WorklistRunResultItem[];
  retryAction?: {
    state: TaskRetryActionState;
    onRetry?: () => void;
  };
};

export type WorklistPagePanelProps = Omit<ComponentPropsWithoutRef<"section">, "title"> & {
  modules: WorklistPageModule[];
  taskCount: number;
  detail?: WorklistTaskDetail;
  detailPlaceholder?: {
    title: string;
    description: string;
  };
  layout?: "split" | "stacked" | "sheet";
  presentation?: "panel" | "content";
  detailOpen?: boolean;
  onCloseDetail?: () => void;
  missingTaskId?: string;
  runNote?: ReactNode;
  onSelectTask?: (taskId: string) => void;
  empty?: ReactNode;
};

function DetailRow({ label, value, code = false, status }: DetailRowItem) {
  return (
    <div className="detail-row">
      <span>{label}</span>
      {status === undefined ? (
        code ? (
          <code>{value}</code>
        ) : (
          <strong>{value}</strong>
        )
      ) : (
        <strong>
          <TaskTag status={status}>{value}</TaskTag>
        </strong>
      )}
    </div>
  );
}

function DetailRows({ rows }: { rows: DetailRowItem[] }) {
  return (
    <>
      {rows.map((row, index) => (
        <DetailRow {...row} key={`${row.label}-${index}`} />
      ))}
    </>
  );
}

function WorklistPageTaskRow({ ...props }: WorklistTaskRowProps) {
  return <TaskRow {...props} />;
}

function WorklistTaskDetailCard({
  detail,
  placeholder,
  missingTaskId,
  stacked = false,
}: {
  detail?: WorklistTaskDetail;
  placeholder?: WorklistPagePanelProps["detailPlaceholder"];
  missingTaskId?: string;
  stacked?: boolean;
}) {
  const t = useUiText();

  if (detail === undefined) {
    const title =
      placeholder?.title ??
      (missingTaskId === undefined ? t("No task selected") : t("Task not found"));
    const description =
      placeholder?.description ??
      (missingTaskId === undefined
        ? t("Select a task to inspect its contract, latest result, and run history.")
        : t("No task exists for {0}. Select another task from the Worklist.", {
            "0": missingTaskId,
          }));
    return (
      <aside
        className={cn("task-detail-card", stacked ? "is-stacked" : undefined)}
        aria-label={t("Selected task details")}
      >
        <div className="task-detail-head">
          <h4>{title}</h4>
        </div>
        <p>{description}</p>
      </aside>
    );
  }

  return (
    <aside
      className={cn("task-detail-card", stacked ? "is-stacked" : undefined)}
      aria-label={t("Selected task details")}
    >
      <div className="task-detail-head">
        <TaskTag status={detail.status}>{t(detail.status)}</TaskTag>
        <h4>{detail.title}</h4>
      </div>
      <p>{detail.summary}</p>

      <section className="task-detail-section" aria-label={t("Task contract")}>
        <span className="task-section-label">{t("Task contract")}</span>
        <DetailRows rows={detail.contractRows} />
      </section>

      <section className="task-detail-section task-evidence-section" aria-label={t("Evidence")}>
        <span className="task-section-label">{t("Evidence")}</span>
        {detail.failure ? (
          <FailureNotice
            {...detail.failure}
            retryAvailable={
              detail.retryAction?.state === "retryable" && detail.retryAction.onRetry !== undefined
            }
          />
        ) : null}
        <DetailRows rows={detail.evidenceRows ?? detail.resultRows} />
      </section>

      {detail.retryAction === undefined ? null : (
        <div className="task-detail-retry-row">
          <TaskRetryAction state={detail.retryAction.state} onClick={detail.retryAction.onRetry} />
        </div>
      )}

      <section className="task-detail-section" aria-label={t("Run result history")}>
        <span className="task-section-label">{t("Run result history")}</span>
        {detail.runResults.length === 0 ? (
          <p>{t("No run result yet.")}</p>
        ) : (
          <div className="run-result-list">
            {detail.runResults.map((result) => (
              <article className="run-result-item" key={result.id}>
                <div className="run-result-item-head">
                  <span>
                    <strong>{result.title}</strong>
                    {result.meta === undefined ? null : <small>{result.meta}</small>}
                  </span>
                  {result.status === undefined ? null : (
                    <TaskTag status={result.status}>{t(result.status)}</TaskTag>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </aside>
  );
}

export function WorklistPagePanel({
  modules,
  taskCount,
  detail,
  detailPlaceholder,
  layout = "split",
  presentation = "panel",
  detailOpen = false,
  onCloseDetail,
  missingTaskId,
  runNote,
  onSelectTask,
  empty,
  className,
  ...props
}: WorklistPagePanelProps) {
  const t = useUiText();

  const stacked = layout !== "split";
  const detailContent = (
    <WorklistTaskDetailCard
      {...(detail === undefined ? {} : { detail })}
      placeholder={detailPlaceholder}
      {...(missingTaskId === undefined ? {} : { missingTaskId })}
      stacked={stacked}
    />
  );
  return (
    <Panel
      title={t("Worklist")}
      frameless={layout === "sheet" || presentation === "content"}
      icon={<ListChecks aria-hidden="true" />}
      action={
        <div className="worklist-header-summary">
          <span className="mini-meta">
            {taskCount === 1 ? t("1 task") : t("{0} tasks", { "0": taskCount })}
          </span>
        </div>
      }
      className={cn("tasks worklist-page-panel", className)}
      {...props}
    >
      <div className={cn("worklist-page-body", stacked ? "is-stacked" : undefined)}>
        {runNote === undefined ? null : <p className="worklist-run-note">{runNote}</p>}
        {modules.length === 0 ? (
          <div className="worklist-page-empty">
            {empty ?? <div className="reference-empty">{t("No compiled tasks")}</div>}
          </div>
        ) : (
          <div className={cn("task-board-body", stacked ? "is-stacked" : undefined)}>
            <div
              className={cn("task-list", stacked ? "is-stacked" : undefined)}
              aria-label={t("Tasks")}
            >
              {modules.map((module) => (
                <div className="task-section" key={module.label}>
                  <span className="task-section-label">{module.label}</span>
                  {module.rows.map((row) => (
                    <WorklistPageTaskRow
                      title={row.title}
                      status={row.status}
                      key={row.id}
                      onClick={() => onSelectTask?.(row.id)}
                      {...(row.selected === undefined ? {} : { selected: row.selected })}
                    />
                  ))}
                </div>
              ))}
            </div>
            {layout === "sheet" ? null : detailContent}
          </div>
        )}
      </div>
      {layout === "sheet" ? (
        <BottomSheet open={detailOpen} title={t("Details")} onClose={() => onCloseDetail?.()}>
          {detailContent}
        </BottomSheet>
      ) : null}
    </Panel>
  );
}
