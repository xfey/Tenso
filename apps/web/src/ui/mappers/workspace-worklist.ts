import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import type {
  GetTaskRunResultsResponse,
  TaskDetailProjection,
  TaskProjection,
  WorklistProjection,
} from "@tutti/api-client";
import type { RunResultProjection } from "@tutti/shared/schemas/api";
import type { DetailRowItem, WorklistRunResultItem } from "@tutti/ui";

import { formatTimelineDateTime } from "./format.js";
import type { WorklistPageView, WorklistTaskDetailView } from "./workspace-types.js";

export function mapWorklistPage(
  worklist: WorklistProjection,
  selectedTaskId: string | undefined,
): WorklistPageView {
  const modules = worklist.modules
    .map((moduleGroup) => ({
      label: moduleGroup.module.name,
      rows: moduleGroup.tasks.map((task) => ({
        id: task.id,
        title: task.title,
        status: task.status,
        selected: task.id === selectedTaskId,
      })),
    }))
    .filter((moduleGroup) => moduleGroup.rows.length > 0);

  return {
    modules,
    taskCount: modules.reduce((count, moduleGroup) => count + moduleGroup.rows.length, 0),
  };
}

export function flattenWorklist(worklist: WorklistProjection): TaskProjection[] {
  return worklist.modules.flatMap((moduleGroup) => moduleGroup.tasks);
}

function normalizeText(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

function readableText(value: string | undefined, fallback = "None"): string {
  const normalized = normalizeText(value ?? "");
  return normalized.length === 0 ? fallback : normalized;
}

function joinDetailLines(items: string[], t: UiTranslator = englishText): string {
  const normalized = items.map(normalizeText).filter((item) => item.length > 0);

  return normalized.length === 0 ? t("None") : normalized.join("\n");
}

function promotionStatusLabel(
  promotion: NonNullable<TaskDetailProjection["detail"]["result"]["promotion"]>,
  t: UiTranslator = englishText,
): string {
  if (promotion.status === "promoted") {
    return t("promoted");
  }
  if (promotion.status === "not_promoted") {
    return t("not promoted");
  }

  return t("not attempted");
}

function resultStatusLabel(
  result: TaskDetailProjection["detail"]["result"],
  t: UiTranslator = englishText,
): string {
  if (result.result_kind === "needs_human") {
    return t("needs human");
  }
  if (result.result_kind === "failed") {
    return t("failed");
  }
  if (result.result_kind === "finished") {
    return result.outcome === "completed"
      ? t("completed")
      : result.outcome === "failed"
        ? t("failed")
        : t("finished");
  }

  return t("none");
}

function resultTagStatus(
  result: TaskDetailProjection["detail"]["result"],
): DetailRowItem["status"] {
  if (result.result_kind === "needs_human") {
    return "pending";
  }
  if (result.result_kind === "failed") {
    return "failed";
  }
  if (result.result_kind === "finished") {
    return result.outcome === "completed" ? "done" : "failed";
  }

  return undefined;
}

function runResultStatus(
  result: RunResultProjection,
): NonNullable<WorklistRunResultItem["status"]> {
  if (result.result_kind === "needs_human") {
    return "pending";
  }
  if (result.result_kind === "failed") {
    return "failed";
  }

  return result.outcome === "completed" ? "done" : "failed";
}

function runResultTitle(result: RunResultProjection, t: UiTranslator = englishText): string {
  if (result.result_kind === "needs_human") {
    return t("Needs human");
  }
  if (result.result_kind === "failed") {
    return t("Failed");
  }

  return result.outcome === "completed" ? t("Finished") : t("Finished with failure");
}

function mapRunResultItem(
  result: RunResultProjection,
  t: UiTranslator = englishText,
): WorklistRunResultItem {
  return {
    id: result.id,
    title: runResultTitle(result, t),
    meta: formatTimelineDateTime(result.created_at, t),
    status: runResultStatus(result),
  };
}

export function mapWorklistTaskDetail(
  taskDetail: TaskDetailProjection | undefined,
  runResults: GetTaskRunResultsResponse | undefined,
  options: { includeRetryAction?: boolean } = {},
  t: UiTranslator = englishText,
): WorklistTaskDetailView | undefined {
  if (taskDetail === undefined) {
    return undefined;
  }

  const result = taskDetail.detail.result;
  const contract = taskDetail.detail.contract;
  const failed = result.result_kind === "failed" || result.outcome === "failed";
  const status = resultTagStatus(result);
  const resultRows: DetailRowItem[] = [
    status === undefined
      ? { label: t("STATUS"), value: resultStatusLabel(result, t) }
      : { label: t("STATUS"), value: resultStatusLabel(result, t), status },
  ];
  if (result.updated_at !== undefined) {
    resultRows.push({ label: t("UPDATED"), value: formatTimelineDateTime(result.updated_at, t) });
  }
  if (!failed)
    resultRows.push({
      label: t("RESULT"),
      value: readableText(result.summary, t("No run result yet.")),
    });
  if (result.checks !== undefined) {
    resultRows.push({ label: t("CHECKS"), value: result.checks });
  }
  if (result.docs !== undefined) {
    resultRows.push({ label: t("DOCS"), value: result.docs });
  }
  if (result.promotion !== undefined) {
    resultRows.push({ label: t("PROMOTE"), value: promotionStatusLabel(result.promotion, t) });
  }
  if (!failed && result.error_code !== undefined) {
    resultRows.push({ label: t("ERROR"), value: result.error_code });
  }

  return {
    taskId: taskDetail.task.id,
    title: taskDetail.task.title,
    status: taskDetail.task.status,
    summary: readableText(taskDetail.task.summary),
    contractRows: [
      { label: t("GOAL"), value: contract.goal || t("None") },
      { label: t("SCOPE"), value: joinDetailLines(contract.scope, t) },
    ],
    ...(failed
      ? {
          failure: {
            failure: result.failure,
            code:
              result.error_code ??
              (result.checks === "failed" ? "checks_failed" : result.promotion?.reason_code),
            diagnosticId: result.latest_run_result_id,
            originalSummary: result.summary,
          },
        }
      : {}),
    resultRows,
    evidenceRows: resultRows,
    runResults: (runResults?.items ?? []).map((result) => mapRunResultItem(result, t)),
    ...(result.retry_action === undefined || options.includeRetryAction === false
      ? {}
      : { retryAction: { state: result.retry_action } }),
  };
}
