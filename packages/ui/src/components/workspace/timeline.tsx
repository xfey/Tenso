import { useUiText } from "../failure-notice.js";
import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import { useEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import {
  ChartColumnBig,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  LoaderCircle,
  Minus,
  X,
} from "lucide-react";

import { cn } from "../../utils/index.js";
import { QuietButton } from "../button.js";
import { Panel } from "../panel.js";
import {
  ScoreStaff,
  TIMELINE_SCORE_ENGRAVING_SCALE,
  TIMELINE_SCORE_HORIZONTAL_SPACING_SCALE,
  type ScoreUnit,
} from "../score.js";
import { StatusTag } from "../status.js";
import { BottomSheet } from "./bottom-sheet.js";

export type TimelineTokenOverview = {
  totalLabel: ReactNode;
};

export type TimelineEventItem = {
  id: string;
  title: string;
  occurredAt: ReactNode;
  taskId?: string;
  taskTitle?: string;
  kind?: "task_accepted" | "task_update" | "checkpoint";
  stageLabel?: string;
  tone?: "success" | "sync" | "warning" | "error" | "neutral";
  tokenLabel?: string;
  trace?: TimelineTraceCard;
};

export type TimelineTraceLink = {
  id: string;
  label: string;
  onClick?: () => void;
};

export type TimelineTraceChange = {
  status: "added" | "modified" | "deleted" | "renamed" | "unknown";
  path: string;
  previousPath?: string;
};

export type TimelineTraceCard = {
  tone: "neutral" | "success" | "warning" | "error";
  summary?: ReactNode;
  origin?: {
    title?: ReactNode;
    summary?: ReactNode;
    unavailableReason?: ReactNode;
    sourceCount?: number;
    snippets?: Array<{
      id: string;
      author: ReactNode;
      body: ReactNode;
      createdAt: ReactNode;
      onClick?: () => void;
    }>;
  };
  decisions?: Array<{
    id: string;
    title?: ReactNode;
    summary: ReactNode;
  }>;
  clarification?: {
    title?: ReactNode;
    summary?: ReactNode;
    request?: ReactNode;
    status?: "active" | "resolved";
    answerCount?: number;
    answers?: Array<{
      id: string;
      author: ReactNode;
      body: ReactNode;
      createdAt: ReactNode;
      onClick?: () => void;
    }>;
  };
  contract?: {
    goal: ReactNode;
    scope: ReactNode[];
    truncated?: boolean;
  };
  result?: {
    summary: ReactNode;
    errorCode?: ReactNode;
  };
  changes?: {
    items: TimelineTraceChange[];
    totalCount: number;
    truncated: boolean;
  };
  verification?: {
    checks: "passed" | "failed" | "skipped";
    skipReasonCode?: ReactNode;
    skipReasonSummary?: ReactNode;
  };
  promotion?: {
    status: "promoted" | "not_promoted" | "not_attempted";
    commitShortOid?: ReactNode;
    summary?: ReactNode;
    reasonCode?: ReactNode;
  };
  checkpoint?: {
    counters: {
      completed: number;
      failed: number;
      remaining: number;
    };
    items: Array<{
      id: string;
      title: ReactNode;
      status: "done" | "failed";
      summary: ReactNode;
    }>;
    generatedFiles?: Array<{
      id: string;
      name: ReactNode;
      path: ReactNode;
    }>;
    truncated?: boolean;
  };
  links: TimelineTraceLink[];
};

export type TimelinePagePanelProps = Omit<ComponentPropsWithoutRef<"article">, "title"> & {
  tokenOverview: TimelineTokenOverview;
  items: TimelineEventItem[];
  scoreUnits?: ScoreUnit[];
  empty?: ReactNode;
  defaultExpandedItemIds?: string[];
  presentation?: "panel" | "sheet" | "feed";
  frameless?: boolean;
  showOverview?: boolean;
};

function TimelineTraceSection({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="timeline-trace-section">
      <span className="timeline-trace-label">{label}</span>
      <div className="timeline-trace-section-body">{children}</div>
    </section>
  );
}

function compactStatusLabel(value: string, t: UiTranslator = englishText): string {
  return t(value.replaceAll("_", " "));
}

function verificationTone(checks: NonNullable<TimelineTraceCard["verification"]>["checks"]) {
  if (checks === "passed") {
    return "success" as const;
  }
  if (checks === "failed") {
    return "error" as const;
  }

  return "warning" as const;
}

function promotionTone(promotion: NonNullable<TimelineTraceCard["promotion"]>) {
  if (promotion.status === "promoted") {
    return "success" as const;
  }
  if (promotion.status === "not_promoted") {
    return "error" as const;
  }

  return "neutral" as const;
}

function verificationSummary(
  verification: NonNullable<TimelineTraceCard["verification"]>,
  t: UiTranslator = englishText,
): ReactNode {
  if (verification.skipReasonSummary !== undefined) {
    return verification.skipReasonSummary;
  }

  switch (verification.checks) {
    case "passed":
      return t("All validation checks passed.");
    case "failed":
      return t("Validation checks failed.");
    case "skipped":
      return t("Validation was skipped.");
  }
}

function promotionSummary(
  promotion: NonNullable<TimelineTraceCard["promotion"]>,
  t: UiTranslator = englishText,
): ReactNode {
  if (promotion.summary !== undefined) {
    return promotion.summary;
  }

  switch (promotion.status) {
    case "promoted":
      return t("Changes were promoted after verification.");
    case "not_promoted":
      return t("Changes were not promoted.");
    case "not_attempted":
      return t("Promotion was not attempted.");
  }
}

function changeSymbol(status: TimelineTraceChange["status"]): string {
  switch (status) {
    case "added":
      return "+";
    case "modified":
      return "~";
    case "deleted":
      return "-";
    case "renamed":
      return "~";
    case "unknown":
      return "?";
  }
}

const TRACE_LIST_PREVIEW_LIMIT = 3;

function TimelineTraceToggleButton({
  expanded,
  collapsedLabel,
  expandedLabel,
  onClick,
}: {
  expanded: boolean;
  collapsedLabel: string;
  expandedLabel: string;
  onClick: () => void;
}) {
  return (
    <button
      aria-expanded={expanded}
      className={cn("timeline-trace-more", expanded && "is-expanded")}
      onClick={onClick}
      type="button"
    >
      <span>{expanded ? expandedLabel : collapsedLabel}</span>
      <ChevronDown aria-hidden="true" />
    </button>
  );
}

function TimelineTraceMoreButton({
  expanded,
  hiddenCount,
  label,
  onClick,
}: {
  expanded: boolean;
  hiddenCount: number;
  label: string;
  onClick: () => void;
}) {
  const t = useUiText();

  if (hiddenCount <= 0) return null;

  return (
    <TimelineTraceToggleButton
      collapsedLabel={t("Show {0} more {1}{2}", {
        "0": hiddenCount,
        "1": label,
        "2": hiddenCount === 1 ? "" : "s",
      })}
      expanded={expanded}
      expandedLabel={t("Show fewer {0}s", { "0": label })}
      onClick={onClick}
    />
  );
}

type TimelineTraceStage = {
  id: string;
  label: string;
  tone: "neutral" | "success" | "warning" | "error";
};

function timelineTraceStages(
  trace: TimelineTraceCard,
  t: UiTranslator = englishText,
): TimelineTraceStage[] {
  const stages: TimelineTraceStage[] = [];

  if (
    trace.origin !== undefined ||
    trace.decisions !== undefined ||
    trace.clarification !== undefined
  ) {
    stages.push({ id: "context", label: t("Context"), tone: "neutral" });
  }
  if (trace.contract !== undefined) {
    stages.push({ id: "contract", label: t("Contract"), tone: "neutral" });
  }
  if (trace.result !== undefined || trace.changes !== undefined) {
    stages.push({ id: "result", label: t("Result"), tone: trace.tone });
  }
  if (trace.verification !== undefined) {
    stages.push({
      id: "checks",
      label: t("Checks"),
      tone: verificationTone(trace.verification.checks),
    });
  }
  if (trace.promotion !== undefined) {
    stages.push({
      id: "promotion",
      label: t("Promotion"),
      tone: promotionTone(trace.promotion),
    });
  }
  if (trace.checkpoint !== undefined) {
    stages.push({ id: "checkpoint", label: t("Checkpoint"), tone: trace.tone });
  }

  return stages;
}

function TimelineTraceCardView({ trace }: { trace: TimelineTraceCard }) {
  const t = useUiText();

  const stages = timelineTraceStages(trace, t);
  const actionableLinks = trace.links.filter((link) => link.onClick !== undefined);
  const [expandedSectionIds, setExpandedSectionIds] = useState(() => new Set<string>());
  const originExpanded = expandedSectionIds.has("origin");
  const decisionsExpanded = expandedSectionIds.has("decisions");
  const clarificationAnswersExpanded = expandedSectionIds.has("clarification-answers");
  const scopeExpanded = expandedSectionIds.has("scope");
  const changesExpanded = expandedSectionIds.has("changes");
  const checkpointExpanded = expandedSectionIds.has("checkpoint");
  const generatedFilesExpanded = expandedSectionIds.has("generated-files");
  const originSnippets = trace.origin?.snippets ?? [];
  const visibleDecisions =
    trace.decisions === undefined || decisionsExpanded
      ? (trace.decisions ?? [])
      : trace.decisions.slice(0, TRACE_LIST_PREVIEW_LIMIT);
  const visibleClarificationAnswers =
    trace.clarification?.answers === undefined || clarificationAnswersExpanded
      ? (trace.clarification?.answers ?? [])
      : trace.clarification.answers.slice(0, TRACE_LIST_PREVIEW_LIMIT);
  const visibleScope =
    trace.contract === undefined || scopeExpanded
      ? (trace.contract?.scope ?? [])
      : trace.contract.scope.slice(0, TRACE_LIST_PREVIEW_LIMIT);
  const visibleCheckpointItems =
    trace.checkpoint === undefined || checkpointExpanded
      ? (trace.checkpoint?.items ?? [])
      : trace.checkpoint.items.slice(0, TRACE_LIST_PREVIEW_LIMIT);
  const visibleGeneratedFiles =
    trace.checkpoint?.generatedFiles === undefined || generatedFilesExpanded
      ? (trace.checkpoint?.generatedFiles ?? [])
      : trace.checkpoint.generatedFiles.slice(0, TRACE_LIST_PREVIEW_LIMIT);

  function toggleSection(sectionId: string): void {
    setExpandedSectionIds((current) => {
      const next = new Set(current);
      if (next.has(sectionId)) {
        next.delete(sectionId);
      } else {
        next.add(sectionId);
      }
      return next;
    });
  }

  return (
    <div className={cn("timeline-trace-card", `is-${trace.tone}`)}>
      {trace.summary === undefined || trace.result !== undefined ? null : (
        <p className="timeline-trace-summary">{trace.summary}</p>
      )}

      {stages.length === 0 ? null : (
        <ol className="timeline-trace-path" aria-label={t("Recorded task trace")}>
          {stages.map((stage) => (
            <li className={`is-${stage.tone}`} key={stage.id}>
              <span aria-hidden="true" />
              <strong>{stage.label}</strong>
            </li>
          ))}
        </ol>
      )}

      {trace.origin === undefined ? null : (
        <TimelineTraceSection label={t("Origin")}>
          {trace.origin.title === undefined ? null : (
            <strong className="timeline-trace-title">{trace.origin.title}</strong>
          )}
          {trace.origin.summary === undefined ? null : <p>{trace.origin.summary}</p>}
          {trace.origin.unavailableReason === undefined ? null : (
            <small className="timeline-trace-muted">{trace.origin.unavailableReason}</small>
          )}
          {originSnippets.length > 0 ? (
            <TimelineTraceToggleButton
              collapsedLabel={t("Show {0} source message{1}", {
                "0": originSnippets.length,
                "1": originSnippets.length === 1 ? "" : "s",
              })}
              expanded={originExpanded}
              expandedLabel={t("Show fewer source messages")}
              onClick={() => toggleSection("origin")}
            />
          ) : trace.origin.sourceCount === undefined ? null : (
            <small className="timeline-trace-muted">
              {trace.origin.sourceCount} {t("source message")}
              {trace.origin.sourceCount === 1 ? "" : "s"}
            </small>
          )}
          {!originExpanded || originSnippets.length === 0 ? null : (
            <ul className="timeline-trace-snippet-list">
              {originSnippets.map((snippet) => (
                <li className="timeline-trace-snippet" key={snippet.id}>
                  {snippet.onClick === undefined ? (
                    <>
                      <span>
                        {snippet.author} · {snippet.createdAt}
                      </span>
                      <p>{snippet.body}</p>
                    </>
                  ) : (
                    <button
                      className="timeline-trace-snippet-button"
                      onClick={snippet.onClick}
                      type="button"
                    >
                      <span>
                        {snippet.author} · {snippet.createdAt}
                      </span>
                      <p>{snippet.body}</p>
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </TimelineTraceSection>
      )}

      {trace.decisions === undefined || trace.decisions.length === 0 ? null : (
        <TimelineTraceSection label={t("Accepted Context")}>
          <ul className="timeline-trace-list">
            {visibleDecisions.map((decision) => (
              <li key={decision.id}>
                {decision.title === undefined ? null : (
                  <StatusTag tone="neutral">{decision.title}</StatusTag>
                )}
                <span>{decision.summary}</span>
              </li>
            ))}
          </ul>
          <TimelineTraceMoreButton
            expanded={decisionsExpanded}
            hiddenCount={Math.max(trace.decisions.length - TRACE_LIST_PREVIEW_LIMIT, 0)}
            label={t("context item")}
            onClick={() => toggleSection("decisions")}
          />
        </TimelineTraceSection>
      )}

      {trace.clarification === undefined ? null : (
        <TimelineTraceSection label={t("Clarification")}>
          {trace.clarification.title === undefined ? null : (
            <strong className="timeline-trace-title">{trace.clarification.title}</strong>
          )}
          {trace.clarification.summary === undefined ? null : <p>{trace.clarification.summary}</p>}
          {trace.clarification.request === undefined ? null : <p>{trace.clarification.request}</p>}
          {trace.clarification.status === undefined &&
          trace.clarification.answerCount === undefined ? null : (
            <div className="timeline-trace-inline">
              {trace.clarification.status === undefined ? null : (
                <StatusTag tone={trace.clarification.status === "active" ? "warning" : "success"}>
                  {trace.clarification.status === "active" ? t("needs input") : t("resolved")}
                </StatusTag>
              )}
              {trace.clarification.answerCount === undefined ? null : (
                <small className="timeline-trace-muted">
                  {t(trace.clarification.answerCount === 1 ? "{0} answer" : "{0} answers", {
                    "0": trace.clarification.answerCount.toLocaleString(t.locale),
                  })}
                </small>
              )}
            </div>
          )}
          {trace.clarification.answers === undefined ||
          trace.clarification.answers.length === 0 ? null : (
            <ul className="timeline-trace-snippet-list">
              {visibleClarificationAnswers.map((answer) => (
                <li className="timeline-trace-snippet" key={answer.id}>
                  {answer.onClick === undefined ? (
                    <>
                      <span>
                        {answer.author} · {answer.createdAt}
                      </span>
                      <p>{answer.body}</p>
                    </>
                  ) : (
                    <button
                      className="timeline-trace-snippet-button"
                      onClick={answer.onClick}
                      type="button"
                    >
                      <span>
                        {answer.author} · {answer.createdAt}
                      </span>
                      <p>{answer.body}</p>
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {trace.clarification.answers === undefined ? null : (
            <TimelineTraceMoreButton
              expanded={clarificationAnswersExpanded}
              hiddenCount={Math.max(
                trace.clarification.answers.length - TRACE_LIST_PREVIEW_LIMIT,
                0,
              )}
              label={t("answer")}
              onClick={() => toggleSection("clarification-answers")}
            />
          )}
        </TimelineTraceSection>
      )}

      {trace.contract === undefined ? null : (
        <TimelineTraceSection label={t("Contract")}>
          <p>{trace.contract.goal}</p>
          {visibleScope.length === 0 ? null : (
            <ul className="timeline-trace-list is-bulleted">
              {visibleScope.map((scope, index) => (
                <li key={`scope-${index}`}>
                  <span>{scope}</span>
                </li>
              ))}
            </ul>
          )}
          <TimelineTraceMoreButton
            expanded={scopeExpanded}
            hiddenCount={Math.max(trace.contract.scope.length - TRACE_LIST_PREVIEW_LIMIT, 0)}
            label={t("scope item")}
            onClick={() => toggleSection("scope")}
          />
          {scopeExpanded && trace.contract.truncated === true ? (
            <small className="timeline-trace-muted">
              {t("Additional scope items are outside this bounded audit preview.")}
            </small>
          ) : null}
        </TimelineTraceSection>
      )}

      {trace.result === undefined ? null : (
        <TimelineTraceSection label={t("Result")}>
          <p>{trace.result.summary}</p>
          {trace.result.errorCode === undefined ? null : (
            <code className="timeline-trace-code">{trace.result.errorCode}</code>
          )}
        </TimelineTraceSection>
      )}

      {trace.changes === undefined ? null : (
        <TimelineTraceSection label={t("Changes")}>
          {trace.changes.items.length === 0 ? (
            <p className="timeline-trace-muted">{t("No repo changes recorded.")}</p>
          ) : (
            <>
              <TimelineTraceToggleButton
                collapsedLabel={t("Show {0} file change{1}", {
                  "0": trace.changes.items.length,
                  "1": trace.changes.items.length === 1 ? "" : "s",
                })}
                expanded={changesExpanded}
                expandedLabel={t("Show fewer file changes")}
                onClick={() => toggleSection("changes")}
              />
              {changesExpanded ? (
                <ul className="timeline-trace-diff-list">
                  {trace.changes.items.map((change) => (
                    <li className={`is-${change.status}`} key={`${change.status}:${change.path}`}>
                      <span className="timeline-trace-diff-mark">
                        {changeSymbol(change.status)}
                      </span>
                      <code>
                        {change.previousPath === undefined
                          ? change.path
                          : `${change.previousPath} -> ${change.path}`}
                      </code>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          )}
          {changesExpanded && trace.changes.totalCount > trace.changes.items.length ? (
            <small className="timeline-trace-muted">
              {trace.changes.totalCount - trace.changes.items.length}{" "}
              {t("additional files are outside this bounded audit preview.")}
            </small>
          ) : null}
        </TimelineTraceSection>
      )}

      {trace.verification === undefined ? null : (
        <TimelineTraceSection label={t("Verification")}>
          <div className="timeline-trace-inline">
            <StatusTag tone={verificationTone(trace.verification.checks)}>
              {compactStatusLabel(trace.verification.checks, t)}
            </StatusTag>
            <p>{verificationSummary(trace.verification, t)}</p>
          </div>
        </TimelineTraceSection>
      )}

      {trace.promotion === undefined ? null : (
        <TimelineTraceSection label={t("Promotion")}>
          <div className="timeline-trace-inline">
            <StatusTag tone={promotionTone(trace.promotion)}>
              {compactStatusLabel(trace.promotion.status, t)}
            </StatusTag>
            <p>{promotionSummary(trace.promotion, t)}</p>
          </div>
        </TimelineTraceSection>
      )}

      {trace.checkpoint === undefined ? null : (
        <TimelineTraceSection label={t("Checkpoint")}>
          <div className="timeline-trace-counters">
            <span>
              {t("{0} completed", {
                "0": trace.checkpoint.counters.completed.toLocaleString(t.locale),
              })}
            </span>
            <span>
              {t("{0} failed", { "0": trace.checkpoint.counters.failed.toLocaleString(t.locale) })}
            </span>
            <span>
              {t("{0} remaining", {
                "0": trace.checkpoint.counters.remaining.toLocaleString(t.locale),
              })}
            </span>
          </div>
          <ul className="timeline-trace-list">
            {visibleCheckpointItems.map((item) => (
              <li key={item.id}>
                <StatusTag tone={item.status === "done" ? "success" : "error"}>
                  {item.status === "done" ? t("done") : t("failed")}
                </StatusTag>
                <strong>{item.title}</strong>
                <span>{item.summary}</span>
              </li>
            ))}
          </ul>
          <TimelineTraceMoreButton
            expanded={checkpointExpanded}
            hiddenCount={Math.max(trace.checkpoint.items.length - TRACE_LIST_PREVIEW_LIMIT, 0)}
            label={t("checkpoint item")}
            onClick={() => toggleSection("checkpoint")}
          />
          {trace.checkpoint.generatedFiles === undefined ||
          trace.checkpoint.generatedFiles.length === 0 ? null : (
            <ul className="timeline-trace-file-list">
              {visibleGeneratedFiles.map((file) => (
                <li key={file.id}>
                  <strong>{file.name}</strong>
                  <code>{file.path}</code>
                </li>
              ))}
            </ul>
          )}
          {trace.checkpoint.generatedFiles === undefined ? null : (
            <TimelineTraceMoreButton
              expanded={generatedFilesExpanded}
              hiddenCount={Math.max(
                trace.checkpoint.generatedFiles.length - TRACE_LIST_PREVIEW_LIMIT,
                0,
              )}
              label={t("generated file")}
              onClick={() => toggleSection("generated-files")}
            />
          )}
          {(checkpointExpanded || generatedFilesExpanded) && trace.checkpoint.truncated === true ? (
            <small className="timeline-trace-muted">
              {t("Additional checkpoint evidence is outside this bounded audit preview.")}
            </small>
          ) : null}
        </TimelineTraceSection>
      )}

      {actionableLinks.length === 0 ? null : (
        <TimelineTraceSection label={t("Links")}>
          <div className="timeline-trace-links">
            {actionableLinks.map((link) => (
              <QuietButton
                className="timeline-trace-link"
                key={link.id}
                onClick={link.onClick}
                type="button"
              >
                <ExternalLink aria-hidden="true" />
                <span>{link.label}</span>
              </QuietButton>
            ))}
          </div>
        </TimelineTraceSection>
      )}
    </div>
  );
}

function TimelineItem({
  item,
  presentation = "panel",
  expanded,
  active,
  onActivate,
  onToggle,
}: {
  item: TimelineEventItem;
  presentation?: "panel" | "sheet" | "feed";
  expanded: boolean;
  active: boolean;
  onActivate: () => void;
  onToggle?: () => void;
}) {
  const t = useUiText();

  const trace = item.trace;
  const hasTrace = trace !== undefined;
  const statusTone = item.tone ?? "neutral";
  const statusIcon =
    statusTone === "error" ? (
      <X aria-hidden="true" />
    ) : statusTone === "warning" ? (
      <Minus aria-hidden="true" />
    ) : statusTone === "sync" ? (
      <LoaderCircle aria-hidden="true" />
    ) : (
      <Check aria-hidden="true" />
    );
  return (
    <li
      className={cn(
        "timeline-event-item",
        hasTrace ? "has-trace" : undefined,
        expanded ? "is-expanded" : undefined,
        active ? "is-current" : undefined,
        item.tone === undefined ? undefined : `is-${item.tone}`,
      )}
      id={`timeline-event-${item.id}`}
    >
      {presentation !== "panel" ? null : (
        <>
          <time className="timeline-event-time">{item.occurredAt}</time>
          <div className="timeline-event-marker" aria-hidden="true" />
        </>
      )}
      <div className="timeline-event-main">
        <button
          aria-expanded={hasTrace && presentation !== "sheet" ? expanded : undefined}
          aria-haspopup={hasTrace && presentation === "sheet" ? "dialog" : undefined}
          className="timeline-event-toggle"
          disabled={!hasTrace}
          onClick={() => {
            onActivate();
            onToggle?.();
          }}
          type="button"
        >
          <span className={cn("timeline-event-status-icon", `is-${statusTone}`)} aria-hidden="true">
            {statusIcon}
          </span>
          <span className="timeline-event-copy">
            <span className="timeline-event-stage">
              {item.stageLabel ?? (item.kind === "checkpoint" ? t("Checkpoint") : t("Task event"))}
            </span>
            <span className="timeline-event-title-line">
              <h4>{item.taskTitle ?? item.title}</h4>
              {item.tokenLabel === undefined || presentation === "feed" ? null : (
                <span className="timeline-event-token">{item.tokenLabel}</span>
              )}
            </span>
            {presentation === "sheet" ? (
              <time className="timeline-event-time">{item.occurredAt}</time>
            ) : null}
          </span>
          {presentation === "feed" ? (
            <time className="timeline-event-time">{item.occurredAt}</time>
          ) : null}
          {hasTrace ? (
            presentation === "sheet" ? (
              <ChevronRight className="timeline-event-chevron" aria-hidden="true" />
            ) : (
              <ChevronDown className="timeline-event-chevron" aria-hidden="true" />
            )
          ) : null}
        </button>
        {trace !== undefined && expanded ? <TimelineTraceCardView trace={trace} /> : null}
      </div>
    </li>
  );
}

type TimelineEventGroup = {
  id: string;
  title: string;
  taskId?: string;
  items: TimelineEventItem[];
};

function groupTimelineItems(items: TimelineEventItem[]): TimelineEventGroup[] {
  const groups = new Map<string, TimelineEventGroup>();

  for (const item of items) {
    const groupId = item.taskId === undefined ? `event:${item.id}` : `task:${item.taskId}`;
    const group = groups.get(groupId);
    if (group === undefined) {
      groups.set(groupId, {
        id: groupId,
        title: item.taskTitle ?? item.title,
        ...(item.taskId === undefined ? {} : { taskId: item.taskId }),
        items: [item],
      });
    } else {
      group.items.push(item);
    }
  }

  return [...groups.values()];
}

/** Compact list and modal evidence reuse the same audit fields as the full panel. */
function TimelineSheetPanel({
  items,
  empty,
  className,
  ...props
}: Omit<
  TimelinePagePanelProps,
  "tokenOverview" | "scoreUnits" | "defaultExpandedItemIds" | "presentation"
>) {
  const t = useUiText();

  const [selectedId, setSelectedId] = useState<string>();
  const selected = items.find((item) => item.id === selectedId);
  return (
    <Panel
      title={t("Timeline")}
      frameless
      className={cn("timeline-panel is-sheet", className)}
      {...props}
    >
      <section className="timeline-events" aria-label={t("Project timeline")}>
        {items.length === 0 ? (
          empty
        ) : (
          <ol className="timeline-event-list">
            {items.map((item) => (
              <TimelineItem
                key={item.id}
                item={item}
                presentation="sheet"
                expanded={false}
                active={selected?.id === item.id}
                onActivate={() => setSelectedId(item.id)}
              />
            ))}
          </ol>
        )}
      </section>
      <BottomSheet
        open={selected?.trace !== undefined}
        title={t("Details")}
        onClose={() => setSelectedId(undefined)}
      >
        {selected?.trace === undefined ? null : (
          <div className="timeline-sheet-detail" key={selected.id}>
            <header className="timeline-sheet-detail-header">
              <h3>{selected.taskTitle ?? selected.title}</h3>
              <span>{selected.stageLabel ?? selected.title}</span>
              <time>{selected.occurredAt}</time>
            </header>
            <TimelineTraceCardView trace={selected.trace} />
          </div>
        )}
      </BottomSheet>
    </Panel>
  );
}

/** A chronological App feed; expansion reuses the same redacted evidence card. */
function TimelineFeedPanel({
  items,
  empty,
  className,
  defaultExpandedItemIds,
  ...props
}: Omit<TimelinePagePanelProps, "tokenOverview" | "scoreUnits" | "presentation" | "showOverview">) {
  const t = useUiText();

  const [expanded, setExpanded] = useState(() => new Set(defaultExpandedItemIds ?? []));
  return (
    <Panel
      title={t("Timeline")}
      frameless
      className={cn("timeline-panel is-feed", className)}
      {...props}
    >
      <section
        className={cn("timeline-events", items.length === 0 && "is-empty")}
        aria-label={t("Project timeline")}
      >
        {items.length === 0 ? (
          empty
        ) : (
          <ol className="timeline-event-list">
            {items.map((item) => (
              <TimelineItem
                key={item.id}
                item={item}
                presentation="feed"
                expanded={expanded.has(item.id)}
                active={false}
                onActivate={() =>
                  setExpanded((current) => {
                    const next = new Set(current);
                    if (next.has(item.id)) next.delete(item.id);
                    else next.add(item.id);
                    return next;
                  })
                }
              />
            ))}
          </ol>
        )}
      </section>
    </Panel>
  );
}

export function TimelinePagePanel({
  presentation = "panel",
  showOverview = true,
  tokenOverview,
  scoreUnits = [],
  defaultExpandedItemIds = [],
  ...props
}: TimelinePagePanelProps) {
  return presentation === "feed" ? (
    <TimelineFeedPanel {...props} defaultExpandedItemIds={defaultExpandedItemIds} />
  ) : presentation === "sheet" ? (
    <TimelineSheetPanel {...props} />
  ) : (
    <TimelineFullPanel
      {...props}
      showOverview={showOverview}
      tokenOverview={tokenOverview}
      scoreUnits={scoreUnits}
      defaultExpandedItemIds={defaultExpandedItemIds}
    />
  );
}

function TimelineFullPanel({
  frameless = false,
  showOverview = true,
  tokenOverview,
  items,
  scoreUnits = [],
  empty,
  defaultExpandedItemIds,
  className,
  ...props
}: TimelinePagePanelProps) {
  const t = useUiText();

  const [expandedItemIds, setExpandedItemIds] = useState(
    () => new Set(defaultExpandedItemIds ?? []),
  );
  const [activeItemId, setActiveItemId] = useState(() => scoreUnits.at(-1)?.id);
  const [scoreViewportWidth, setScoreViewportWidth] = useState(0);
  const scoreIndexRef = useRef<HTMLDivElement>(null);
  const groups = groupTimelineItems(items);
  const taskCount = new Set(
    items.flatMap((item) => (item.taskId === undefined ? [] : [item.taskId])),
  ).size;

  useEffect(() => {
    if (scoreUnits.length === 0) {
      setActiveItemId(undefined);
      return;
    }
    if (activeItemId === undefined || !scoreUnits.some((unit) => unit.id === activeItemId)) {
      setActiveItemId(scoreUnits.at(-1)?.id);
    }
  }, [activeItemId, scoreUnits]);

  useEffect(() => {
    const scoreIndex = scoreIndexRef.current;
    if (scoreIndex === null) return;
    const scoreIndexElement = scoreIndex;

    scoreIndexElement.scrollLeft = scoreIndexElement.scrollWidth;

    function handleWheel(event: WheelEvent): void {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;

      const maxScrollLeft = Math.max(
        0,
        scoreIndexElement.scrollWidth - scoreIndexElement.clientWidth,
      );
      const nextScrollLeft = Math.min(
        maxScrollLeft,
        Math.max(0, scoreIndexElement.scrollLeft + event.deltaY),
      );
      if (nextScrollLeft === scoreIndexElement.scrollLeft) return;

      event.preventDefault();
      scoreIndexElement.scrollLeft = nextScrollLeft;
    }

    // React delegates wheel listeners as passive in some browsers. Register directly so a
    // vertical mouse wheel can drive the horizontal score without also moving the page.
    scoreIndexElement.addEventListener("wheel", handleWheel, { passive: false });
    return () => scoreIndexElement.removeEventListener("wheel", handleWheel);
  }, [scoreUnits.length]);

  useEffect(() => {
    const scoreIndex = scoreIndexRef.current;
    if (scoreIndex === null) return;

    const measure = () => setScoreViewportWidth(scoreIndex.clientWidth);
    measure();

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }

    const observer = new ResizeObserver(measure);
    observer.observe(scoreIndex);
    return () => observer.disconnect();
  }, [scoreUnits.length]);

  function activateItem(itemId: string, reveal = false): void {
    setActiveItemId(itemId);
    if (reveal) {
      setExpandedItemIds((current) => new Set(current).add(itemId));
      window.requestAnimationFrame(() => {
        document.getElementById(`timeline-event-${itemId}`)?.scrollIntoView({
          behavior: "smooth",
          block: "center",
        });
      });
    }
  }

  function toggleItem(itemId: string): void {
    setExpandedItemIds((current) => {
      const next = new Set(current);
      if (next.has(itemId)) {
        next.delete(itemId);
      } else {
        next.add(itemId);
      }

      return next;
    });
  }

  return (
    <Panel
      className={cn("timeline-panel", className)}
      title={t("Timeline")}
      frameless={frameless}
      icon={<ChartColumnBig aria-hidden="true" />}
      {...props}
    >
      <div className="timeline-board-body">
        <section
          className={cn("timeline-events", items.length === 0 && "is-empty")}
          aria-label={t("Project timeline")}
        >
          {items.length > 0 || !frameless ? (
            <div className="timeline-audit-header">
              <div className="timeline-audit-intro">
                <h4>{t("Task traceability")}</h4>
                <div className="timeline-audit-meta" aria-label={t("Timeline record summary")}>
                  <span>{taskCount === 1 ? t("1 task") : t("{0} tasks", { "0": taskCount })}</span>
                  <span>
                    {items.length === 1 ? t("1 record") : t("{0} records", { "0": items.length })}
                  </span>
                </div>
              </div>
            </div>
          ) : null}
          {items.length === 0 ? (
            empty
          ) : (
            <div className="timeline-task-groups">
              {groups.map((group) => (
                <section className="timeline-task-group" aria-label={group.title} key={group.id}>
                  <header className="timeline-task-group-head">
                    <span>
                      {group.taskId === undefined ? t("Project record") : t("Task trace")}
                    </span>
                    <strong>{group.title}</strong>
                  </header>
                  <ol className="timeline-event-list">
                    {group.items.map((item) => (
                      <TimelineItem
                        active={activeItemId === item.id}
                        expanded={expandedItemIds.has(item.id)}
                        item={item}
                        key={item.id}
                        onActivate={() => activateItem(item.id)}
                        onToggle={() => toggleItem(item.id)}
                      />
                    ))}
                  </ol>
                </section>
              ))}
            </div>
          )}
        </section>
        {showOverview ? (
          <section className="timeline-overview" aria-label={t("Timeline score and token usage")}>
            {scoreUnits.length === 0 ? null : (
              <div
                className="timeline-score-index"
                ref={scoreIndexRef}
                role="group"
                aria-label={t("Timeline score index")}
              >
                <ScoreStaff
                  aria-label={t("Timeline event score")}
                  {...(activeItemId === undefined ? {} : { activeUnitId: activeItemId })}
                  edgePadding={0}
                  minimumWidth={scoreViewportWidth}
                  onUnitSelect={(unitId) => activateItem(unitId, true)}
                  openingBarline="double"
                  openingClef="treble"
                  horizontalSpacingScale={TIMELINE_SCORE_HORIZONTAL_SPACING_SCALE}
                  reveal
                  scale={TIMELINE_SCORE_ENGRAVING_SCALE}
                  units={scoreUnits}
                />
              </div>
            )}
            <div className="timeline-overview-token" aria-label={t("Total tokens")}>
              <span>{t("Total tokens")}</span>
              <strong>{tokenOverview.totalLabel}</strong>
            </div>
          </section>
        ) : null}
      </div>
    </Panel>
  );
}
