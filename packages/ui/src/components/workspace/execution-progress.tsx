import { useUiText } from "../failure-notice.js";
import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { Check, Circle, CircleX, LoaderCircle, TriangleAlert, Workflow } from "lucide-react";

import { FailureNotice, useFailureLocale, type FailureNoticeProps } from "../failure-notice.js";
import { cn } from "../../utils/index.js";
import { Panel } from "../panel.js";

export type ExecutionProgressStepStatus = "waiting" | "running" | "done" | "failed" | "pending";

export type ExecutionProgressStep = {
  id: string;
  label: string;
  status: ExecutionProgressStepStatus;
  elapsedLabel?: string;
  detailPrefix?: string;
  detail?: string;
  activityLabel?: string;
  metrics?: string[];
};

export type ExecutionProgressTone = "running" | "complete" | "failed" | "pending";

export type ExecutionProgressPanelProps = Omit<ComponentPropsWithoutRef<"article">, "title"> & {
  failure?: FailureNoticeProps | undefined;
  title: string;
  summary: string;
  tone: ExecutionProgressTone;
  steps: ExecutionProgressStep[];
  metaLabel?: string;
  presentation?: "panel" | "compact";
};

function markerIcon(status: ExecutionProgressStepStatus): ReactNode {
  if (status === "done") {
    return <Check aria-hidden="true" />;
  }
  if (status === "failed") {
    return <CircleX aria-hidden="true" />;
  }
  if (status === "pending") {
    return <TriangleAlert aria-hidden="true" />;
  }
  if (status === "running") {
    return <LoaderCircle aria-hidden="true" />;
  }

  return <Circle aria-hidden="true" />;
}

function toneLabel(tone: ExecutionProgressTone, t: UiTranslator = englishText): string {
  if (tone === "complete") {
    return t("Complete");
  }
  if (tone === "failed") {
    return t("Failed");
  }
  if (tone === "pending") {
    return t("Needs input");
  }

  return t("Running");
}

function toneIcon(tone: ExecutionProgressTone): ReactNode {
  return <Workflow aria-hidden="true" data-tone={tone} />;
}

export function ExecutionProgressPanel({
  failure,
  title,
  summary,
  tone,
  steps,
  metaLabel,
  presentation = "panel",
  className,
  ...props
}: ExecutionProgressPanelProps) {
  const t = useUiText();

  const locale = useFailureLocale();
  if (tone === "failed" && failure)
    return (
      <article
        className={cn("execution-summary", "is-failed", className)}
        aria-label={t("Execution progress")}
        {...props}
      >
        <header>{locale === "zh-Hans" ? "任务未完成" : t("Task not completed")}</header>
        <FailureNotice {...failure} />
      </article>
    );
  const stateLabel = metaLabel ?? toneLabel(tone, t);
  const ariaLabel = props["aria-label"] ?? `${title}. ${stateLabel}. ${summary}`;

  if (presentation === "compact") {
    const step =
      steps.find(
        (item) =>
          item.status === "running" || item.status === "pending" || item.status === "failed",
      ) ?? steps.at(-1);
    const metrics = [
      ...new Set([...(step?.detailPrefix ? [step.detailPrefix] : []), ...(step?.metrics ?? [])]),
    ];
    return (
      <article
        className={cn("execution-summary", `is-${tone}`, className)}
        aria-label={t("Execution progress")}
        {...props}
      >
        <header>
          <span className="execution-summary-status">
            {markerIcon(tone === "complete" ? "done" : tone)}
            {toneLabel(tone, t)}
          </span>
          {tone !== "complete" && (step?.elapsedLabel || metrics.length > 0) ? (
            <span className="execution-summary-meta">
              {metrics.length > 0 ? (
                <span
                  className="execution-summary-usage"
                  title={t("Tokens reported for the current activity")}
                >
                  {metrics.join(" · ")}
                </span>
              ) : null}
              {step?.elapsedLabel ? <span>{step.elapsedLabel}</span> : null}
            </span>
          ) : null}
        </header>
        {tone === "complete" ? (
          <strong>{t("Work completed")}</strong>
        ) : step?.label !== toneLabel(tone, t) ? (
          <strong>{step?.label ?? summary}</strong>
        ) : null}
        {tone === "failed" || tone === "pending" ? (
          <p>{summary}</p>
        ) : tone !== "complete" && step?.detail ? (
          <p>{step.detail}</p>
        ) : null}
        {tone === "running" && step?.activityLabel ? <small>{step.activityLabel}</small> : null}
      </article>
    );
  }

  return (
    <Panel
      title={title}
      icon={toneIcon(tone)}
      className={cn("execution-progress-panel", `is-${tone}`, className)}
      aria-label={ariaLabel}
      {...props}
    >
      <div className="execution-progress-body">
        <div className="execution-progress-list">
          {steps.map((step) => (
            <div className={cn("execution-progress-step", `is-${step.status}`)} key={step.id}>
              <span
                className={cn("execution-progress-marker", `is-${step.status}`)}
                aria-hidden="true"
              >
                {markerIcon(step.status)}
              </span>
              <span className="execution-progress-step-content">
                <span className="execution-progress-step-title">
                  <span className="execution-progress-step-label">{step.label}</span>
                  {step.elapsedLabel === undefined ? null : (
                    <span className="execution-progress-step-elapsed"> ({step.elapsedLabel})</span>
                  )}
                </span>
                {step.detail === undefined && step.detailPrefix === undefined ? null : (
                  <span className="execution-progress-step-detail">
                    {step.detailPrefix === undefined ? null : (
                      <span className="execution-progress-step-detail-prefix">
                        {step.detailPrefix}
                      </span>
                    )}
                    {step.detailPrefix === undefined || step.detail === undefined ? null : (
                      <span className="execution-progress-step-detail-separator" aria-hidden="true">
                        {" · "}
                      </span>
                    )}
                    {step.detail}
                  </span>
                )}
                {step.activityLabel === undefined ? null : (
                  <span className="execution-progress-step-activity">{step.activityLabel}</span>
                )}
                {step.metrics === undefined || step.metrics.length === 0 ? null : (
                  <span className="execution-progress-step-metrics">
                    {step.metrics.map((metric) => (
                      <span className="execution-progress-step-metric" key={metric}>
                        {metric}
                      </span>
                    ))}
                  </span>
                )}
              </span>
            </div>
          ))}
        </div>
      </div>
    </Panel>
  );
}
