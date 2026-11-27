import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import type { ExecutionStatusProjection } from "@tutti/api-client";
import type { StatusTone } from "@tutti/ui";

export type FeishuProjectStatusView = {
  state: ExecutionStatusProjection["status"];
  label: string;
  summary: string;
  tone?: StatusTone;
};

/** The full clarification / approval cards own their content and actions. */
export function mapFeishuProjectStatus(
  executionStatus: ExecutionStatusProjection,
  t: UiTranslator = englishText,
): FeishuProjectStatusView {
  const presentation = {
    running: { label: t("Running"), tone: "sync" },
    pending: { label: t("Needs input"), tone: "warning" },
    failed: { label: t("Needs attention"), tone: "error" },
    idle: { label: t("Idle"), tone: "neutral" },
  } as const;
  const active = executionStatus.active_activity;
  let label: string = presentation[executionStatus.status].label;
  if (executionStatus.status === "running" && active !== undefined) {
    if (active.activity_kind === "run") label = t("Running task");
    else {
      switch (active.workflow_kind) {
        case "context_sync":
          label = t("Updating docs");
          break;
        case "task_compile":
          label = t("Preparing tasks");
          break;
        case "project_context_bootstrap":
          label = t("Preparing project");
          break;
        case "scratchpad_refresh":
          label = t("Refreshing");
          break;
        case "reference_summary_refresh":
          label = t("Reading files");
          break;
        case "follow_up_check":
          label = t("Reviewing input");
          break;
      }
    }
  }
  return {
    ...presentation[executionStatus.status],
    state: executionStatus.status,
    label,
    summary: executionStatus.summary,
  };
}
