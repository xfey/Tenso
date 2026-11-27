import { useUiText } from "@tutti/ui";
import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import { commandWasRejected } from "./command-failure.js";
import { useFailureLocale } from "@tutti/ui";
import { failurePresentation, type FailureLocale } from "@tutti/shared/utils";
import { useQuery } from "@tanstack/react-query";
import { type SubmitWorklistResponse } from "@tutti/api-client";
import type {
  CurrentWorklistSubmission,
  WorklistSubmissionQuery,
  WorklistSubmissionStatus,
} from "@tutti/shared/schemas/api";
import type { ProcedureActionTracker } from "./shared.js";

export type RequestObservation = "current" | "reconnecting" | "stale" | "unknown";

export function submissionTracker(
  response: SubmitWorklistResponse,
  commandId: string,
): ProcedureActionTracker {
  if (response.disposition.kind !== "accepted" && response.disposition.kind !== "already_running")
    return null;
  const activityRef = response.result?.activity_ref;
  const workflowRef = response.result?.submission_ref ?? response.result?.workflow_ref;
  if (activityRef === undefined)
    return workflowRef === undefined ? null : { kind: "unconfirmed", commandId };
  return { kind: "activity", activityRef, ...(workflowRef === undefined ? {} : { workflowRef }) };
}

export function unconfirmedSubmission(
  error: unknown,
  supported: boolean,
  commandId: string,
): ProcedureActionTracker {
  // A definitive rejection is not a lost acceptance response. Do not poll an absent command forever.
  if (!supported || commandWasRejected(error)) return null;
  return { kind: "unconfirmed", commandId };
}

/** A read-only observer: errors/reconnects never resend the originating command. */
export function useSubmissionObservation(input: {
  enabled: boolean;
  key: readonly string[];
  tracker: ProcedureActionTracker;
  read: (query: WorklistSubmissionQuery, signal: AbortSignal) => Promise<CurrentWorklistSubmission>;
}) {
  const t = useUiText();

  const locale = useFailureLocale();
  const filter: WorklistSubmissionQuery =
    input.tracker?.kind === "unconfirmed"
      ? { command_id: input.tracker.commandId }
      : input.tracker?.kind === "activity" && input.tracker.workflowRef
        ? { workflow_ref: input.tracker.workflowRef }
        : {};
  const query = useQuery({
    queryKey: [...input.key, "submission", filter],
    queryFn: ({ signal }) => input.read(filter, signal),
    enabled: input.enabled && input.tracker?.kind !== "request",
    retry: false,
    refetchInterval: (state) =>
      state.state.error
        ? 15_000
        : state.state.data?.request?.status === "running" ||
            state.state.data?.request?.status === "waiting_input" ||
            input.tracker !== null
          ? 1_500
          : 10_000,
    refetchIntervalInBackground: false,
    staleTime: 0,
  });
  const observation: RequestObservation =
    query.fetchStatus === "paused"
      ? "reconnecting"
      : query.isError
        ? query.data
          ? "stale"
          : "unknown"
        : query.data
          ? "current"
          : "unknown";
  return {
    ...query,
    request: input.enabled ? query.data?.request : undefined,
    observation,
    note: input.enabled
      ? submissionObservationNote(query.data?.request, observation, input.tracker, locale, t)
      : undefined,
  };
}

export function submissionObservationNote(
  request: WorklistSubmissionStatus | null | undefined,
  observation: RequestObservation,
  tracker: ProcedureActionTracker,
  locale: FailureLocale = "en",
  t: UiTranslator = englishText,
): string | undefined {
  const zh = locale === "zh-Hans";
  if (tracker?.kind === "request") return undefined;
  if (!request && tracker?.kind === "unconfirmed")
    return zh
      ? "尚未确认请求是否已接收。请先检查项目状态，暂勿重复提交。"
      : t("Acceptance is not confirmed. Check the project status before submitting again.");
  if (
    observation !== "current" &&
    (request?.status === "running" || request?.status === "waiting_input" || tracker !== null)
  ) {
    return zh
      ? "正在重新连接，尚未确认最新进度。请勿重复执行。"
      : t("Reconnecting. The latest request status is not confirmed; do not run it again yet.");
  }
  if (request?.status === "unknown")
    return zh
      ? "暂时无法确认请求结果。请先刷新状态，再开始新的执行。"
      : t("Request status is unavailable. Refresh before starting another run.");
  if (request?.status === "failed") {
    const view = failurePresentation({ code: request.failure.code, context: "submission", locale });
    return `${view.description} ${view.guidance}`;
  }
  return undefined;
}
