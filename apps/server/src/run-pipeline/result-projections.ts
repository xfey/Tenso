import type { CheckSkipReasonCode } from "@tutti/shared/schemas/api";

import type { ChecksExecutionResult } from "../checks/index.js";
import type { RunPipelineResult } from "../control-plane/index.js";
import type { TaskRunDocsStatus } from "./task-run-output.js";

export type RunPromotionProjection = NonNullable<
  Extract<RunPipelineResult, { result_kind: "finished" }>["promotion"]
>;

export function checksSummary(checks: ChecksExecutionResult): string {
  if (checks.status === "skipped") {
    return `Checks skipped: ${checks.skip_reason_summary}`;
  }

  const labels = checks.commands.map((command) => command.label).join(", ");
  if (checks.status === "passed") {
    return labels.length === 0 ? "Checks passed." : `Checks passed: ${labels}.`;
  }

  const failed = checks.commands
    .filter((command) => command.status !== "passed")
    .map((command) => `${command.label} (${command.status})`)
    .join(", ");
  return failed.length === 0 ? "Checks failed." : `Checks failed: ${failed}.`;
}

function splitSummarySentences(summary: string): string[] {
  return summary
    .split(/(?<=[.!?])\s+|\n+/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function describesValidationLimitation(sentence: string): boolean {
  return (
    /\bTenso checks still need to run\b/iu.test(sentence) ||
    (/\b(?:unable|could not|cannot|can't|not able|did not|didn't|blocked|unavailable)\b/iu.test(
      sentence,
    ) &&
      /\b(?:check|checks|test|tests|build|typecheck|lint|validation|command|commands)\b/iu.test(
        sentence,
      )) ||
    (/\b(?:check|checks|test|tests|build|typecheck|lint|validation|command|commands)\b/iu.test(
      sentence,
    ) &&
      /\b(?:not run|not executed|unavailable|blocked|unable|could not|cannot|can't)\b/iu.test(
        sentence,
      ))
  );
}

function implementationSummary(summary: string): string {
  const retained = splitSummarySentences(summary).filter(
    (sentence) => !describesValidationLimitation(sentence),
  );
  const text = retained.join(" ").trim();
  return text.length === 0 ? "Task implementation completed." : text;
}

function sentence(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return "";
  }
  return /[.!?]$/u.test(trimmed) ? trimmed : `${trimmed}.`;
}

export function successfulRunSummary(input: {
  implementation: string;
  checks: ChecksExecutionResult;
  completion: string;
}): string {
  void input.checks;
  void input.completion;
  return sentence(implementationSummary(input.implementation));
}

export function checkStatus(checks: ChecksExecutionResult): "passed" | "failed" | "skipped" {
  return checks.status;
}

export function checkSkipFields(checks: ChecksExecutionResult): {
  skip_reason_code?: CheckSkipReasonCode;
  skip_reason_summary?: string;
} {
  if (checks.status !== "skipped") {
    return {};
  }

  return {
    skip_reason_code: checks.skip_reason_code,
    skip_reason_summary: checks.skip_reason_summary,
  };
}

function isDocumentationPath(path: string): boolean {
  const normalized = path.replace(/\\/gu, "/").toLowerCase();
  const name = normalized.split("/").at(-1) ?? normalized;
  return name === "readme.md" || normalized.endsWith(".md") || normalized.endsWith(".mdx");
}

export function docsStatusForChangedPaths(changedPaths: readonly string[]): TaskRunDocsStatus {
  return changedPaths.some(isDocumentationPath) ? "updated" : "not_checked";
}

export function promotionNotAttempted(reasonCode: string, summary: string): RunPromotionProjection {
  return {
    status: "not_attempted",
    reason_code: reasonCode,
    summary,
  };
}

export function promotionNotPromoted(reasonCode: string, summary: string): RunPromotionProjection {
  return {
    status: "not_promoted",
    reason_code: reasonCode,
    summary,
  };
}

export function failedFinishedResult(input: {
  summary: string;
  checks: ChecksExecutionResult;
  docs: TaskRunDocsStatus;
  changedPaths: string[];
  promotion: RunPromotionProjection;
}): RunPipelineResult {
  return {
    result_kind: "finished",
    outcome: "failed",
    summary: input.summary,
    checks: checkStatus(input.checks),
    docs: input.docs,
    ...checkSkipFields(input.checks),
    changed_paths: input.changedPaths,
    promotion: input.promotion,
  };
}

export function failedBeforeChecks(input: {
  summary: string;
  errorCode: string;
  retryable: boolean;
  changedPaths?: string[];
  promotion?: RunPromotionProjection;
}): Extract<RunPipelineResult, { result_kind: "failed" }> {
  return {
    result_kind: "failed",
    summary: input.summary,
    error_code: input.errorCode,
    retryable: input.retryable,
    ...(input.changedPaths === undefined ? {} : { changed_paths: input.changedPaths }),
    promotion:
      input.promotion ??
      promotionNotAttempted("run_failed_before_promotion", "Run failed before promotion."),
  };
}

export function completedWithoutRepoChanges(input: {
  summary: string;
  userNoteCandidate?: string;
}): RunPipelineResult {
  return {
    result_kind: "finished",
    outcome: "completed",
    summary: input.summary,
    ...(input.userNoteCandidate === undefined
      ? {}
      : { user_note_candidate: input.userNoteCandidate }),
    checks: "skipped",
    docs: "checked_no_change",
    skip_reason_code: "validation_not_applicable",
    skip_reason_summary: "No repository validation was required for this task.",
    changed_paths: [],
    promotion: promotionNotAttempted(
      "no_repo_changes_required",
      "No repository candidate changes were required for this task.",
    ),
  };
}
