import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import type {
  ProjectTimelineItem,
  ProjectTimelineResponse,
  ProjectTimelineTraceCard,
  ProjectTimelineTraceLink,
} from "@tutti/api-client";
import {
  scoreThemeById,
  type ScoreUnit,
  type TimelineEventItem,
  type TimelineTraceCard,
} from "@tutti/ui";

import { formatTimelineDateTime } from "./format.js";
import type { TimelineView } from "./workspace-types.js";

const timelineScoreTheme = scoreThemeById("beethoven-ode-to-joy");

function timelineScoreUnits(
  items: readonly TimelineEventItem[],
  t: UiTranslator = englishText,
): ScoreUnit[] {
  const chronologicalItems = [...items].reverse();
  return chronologicalItems.map((item, index) => {
    const sourceUnit = timelineScoreTheme.units[index % timelineScoreTheme.units.length];
    if (sourceUnit === undefined) {
      throw new Error("Timeline score theme unexpectedly has no units");
    }
    return {
      ...sourceUnit,
      id: item.id,
      label: t("Open {0}", { "0": item.stageLabel ?? item.title }),
    };
  });
}

export type TimelineLinkHandlers = {
  onOpenWorklistTask?: (taskId: string) => void;
  onOpenChatMessage?: (messageId: string) => void;
  onOpenReferenceFile?: (path: string) => void;
};

function formatTokens(value: number, t: UiTranslator = englishText): string {
  return value.toLocaleString(t.locale);
}

function statusTone(status: ProjectTimelineItem["status"]): TimelineEventItem["tone"] | undefined {
  if (status === undefined) {
    return undefined;
  }

  switch (status) {
    case "completed":
      return "success";
    case "failed":
      return "error";
    case "needs_human":
      return "warning";
  }
}

function timelineStageLabel(item: ProjectTimelineItem, t: UiTranslator = englishText): string {
  if (item.kind === "task_accepted") {
    return t("Task accepted");
  }
  if (item.kind === "checkpoint") {
    return t("Checkpoint");
  }

  switch (item.update_state) {
    case "completed":
      return t("Task completed");
    case "failed":
      return t("Task failed");
    case "needs_input":
      return t("Needs input");
    default:
      return t("Task update");
  }
}

function compareTimelineItemsByTimeDesc(
  left: ProjectTimelineItem,
  right: ProjectTimelineItem,
): number {
  const leftTime = Date.parse(left.occurred_at);
  const rightTime = Date.parse(right.occurred_at);
  const byTime =
    Number.isFinite(leftTime) && Number.isFinite(rightTime)
      ? rightTime - leftTime
      : right.occurred_at.localeCompare(left.occurred_at);
  return byTime === 0 ? right.id.localeCompare(left.id) : byTime;
}

function mapTimelineItem(
  item: ProjectTimelineItem,
  linkHandlers: TimelineLinkHandlers = {},
  t: UiTranslator = englishText,
): TimelineEventItem {
  const tokenTotal = item.token_usage?.total_tokens ?? 0;
  const tone = statusTone(item.status);
  const view: TimelineEventItem = {
    id: item.id,
    title: item.task_title ?? item.title,
    occurredAt: formatTimelineDateTime(item.occurred_at, t),
    kind: item.kind,
    stageLabel: timelineStageLabel(item, t),
  };

  if (tone !== undefined) {
    view.tone = tone;
  }
  if (tokenTotal > 0) {
    view.tokenLabel = `${formatTokens(tokenTotal, t)} tokens`;
  }
  if (item.task_id !== undefined) {
    view.taskId = item.task_id;
  }
  if (item.task_title !== undefined) {
    view.taskTitle = item.task_title;
  }
  if (item.trace_card !== undefined) {
    view.trace = mapTraceCard(item.trace_card, linkHandlers, t);
  }

  return view;
}

function linkOnClick(
  link: ProjectTimelineTraceLink,
  linkHandlers: TimelineLinkHandlers,
): (() => void) | undefined {
  if (link.kind === "worklist_task" && link.task_id !== undefined) {
    const handler = linkHandlers.onOpenWorklistTask;
    const taskId = link.task_id;
    return handler === undefined ? undefined : () => handler(taskId);
  }
  if (link.kind === "chat_message" && link.message_id !== undefined) {
    const handler = linkHandlers.onOpenChatMessage;
    const messageId = link.message_id;
    return handler === undefined ? undefined : () => handler(messageId);
  }
  if (link.kind === "reference_file" && link.path !== undefined) {
    const handler = linkHandlers.onOpenReferenceFile;
    const path = link.path;
    return handler === undefined ? undefined : () => handler(path);
  }
  return undefined;
}

function mapTraceCard(
  trace: ProjectTimelineTraceCard,
  linkHandlers: TimelineLinkHandlers = {},
  t: UiTranslator = englishText,
): TimelineTraceCard {
  return {
    tone: trace.tone,
    ...(trace.summary === undefined ? {} : { summary: trace.summary }),
    ...(trace.origin === undefined
      ? {}
      : {
          origin: {
            ...(trace.origin.title === undefined ? {} : { title: trace.origin.title }),
            ...(trace.origin.summary === undefined ? {} : { summary: trace.origin.summary }),
            ...(trace.origin.unavailable_reason === undefined
              ? {}
              : { unavailableReason: trace.origin.unavailable_reason }),
            ...(trace.origin.source_count === undefined
              ? {}
              : { sourceCount: trace.origin.source_count }),
            ...(trace.origin.snippets === undefined
              ? {}
              : {
                  snippets: trace.origin.snippets.map((snippet) => ({
                    id: snippet.message_id,
                    author: snippet.author,
                    body: snippet.body,
                    createdAt: formatTimelineDateTime(snippet.created_at, t),
                    ...(linkHandlers.onOpenChatMessage === undefined
                      ? {}
                      : {
                          onClick: () => linkHandlers.onOpenChatMessage?.(snippet.message_id),
                        }),
                  })),
                }),
          },
        }),
    ...(trace.decisions === undefined
      ? {}
      : {
          decisions: trace.decisions.map((decision, index) => ({
            id: `${index}:${decision.source ?? "decision"}`,
            ...(decision.title === undefined ? {} : { title: decision.title }),
            summary: decision.summary,
          })),
        }),
    ...(trace.clarification === undefined
      ? {}
      : {
          clarification: {
            ...(trace.clarification.title === undefined
              ? {}
              : { title: trace.clarification.title }),
            ...(trace.clarification.summary === undefined
              ? {}
              : { summary: trace.clarification.summary }),
            ...(trace.clarification.request === undefined
              ? {}
              : { request: trace.clarification.request }),
            ...(trace.clarification.status === undefined
              ? {}
              : { status: trace.clarification.status }),
            ...(trace.clarification.answer_count === undefined
              ? {}
              : { answerCount: trace.clarification.answer_count }),
            ...(trace.clarification.answers === undefined
              ? {}
              : {
                  answers: trace.clarification.answers.map((answer) => ({
                    id: answer.message_id,
                    author: answer.author,
                    body: answer.body,
                    createdAt: formatTimelineDateTime(answer.created_at, t),
                    ...(linkHandlers.onOpenChatMessage === undefined
                      ? {}
                      : {
                          onClick: () => linkHandlers.onOpenChatMessage?.(answer.message_id),
                        }),
                  })),
                }),
          },
        }),
    ...(trace.contract === undefined
      ? {}
      : {
          contract: {
            goal: trace.contract.goal,
            scope: trace.contract.scope,
            ...(trace.contract.truncated === undefined
              ? {}
              : { truncated: trace.contract.truncated }),
          },
        }),
    ...(trace.result === undefined
      ? {}
      : {
          result: {
            summary: trace.result.summary,
            ...(trace.result.error_code === undefined
              ? {}
              : { errorCode: trace.result.error_code }),
          },
        }),
    ...(trace.changes === undefined
      ? {}
      : {
          changes: {
            items: trace.changes.items.map((change) => ({
              status: change.status,
              path: change.path,
              ...(change.previous_path === undefined ? {} : { previousPath: change.previous_path }),
            })),
            totalCount: trace.changes.total_count,
            truncated: trace.changes.truncated,
          },
        }),
    ...(trace.verification === undefined
      ? {}
      : {
          verification: {
            checks: trace.verification.checks,
            ...(trace.verification.skip_reason_code === undefined
              ? {}
              : { skipReasonCode: trace.verification.skip_reason_code }),
            ...(trace.verification.skip_reason_summary === undefined
              ? {}
              : { skipReasonSummary: trace.verification.skip_reason_summary }),
          },
        }),
    ...(trace.promotion === undefined
      ? {}
      : {
          promotion: {
            status: trace.promotion.status,
            ...(trace.promotion.commit_short_oid === undefined
              ? {}
              : { commitShortOid: trace.promotion.commit_short_oid }),
            ...(trace.promotion.summary === undefined ? {} : { summary: trace.promotion.summary }),
            ...(trace.promotion.reason_code === undefined
              ? {}
              : { reasonCode: trace.promotion.reason_code }),
          },
        }),
    ...(trace.checkpoint === undefined
      ? {}
      : {
          checkpoint: {
            counters: trace.checkpoint.counters,
            items: trace.checkpoint.items.map((item) => ({
              id: item.task_id,
              title: item.title,
              status: item.status,
              summary: item.summary,
            })),
            ...(trace.checkpoint.generated_files === undefined
              ? {}
              : {
                  generatedFiles: trace.checkpoint.generated_files.map((file) => ({
                    id: file.path,
                    name: file.name,
                    path: file.path,
                  })),
                }),
            ...(trace.checkpoint.truncated === undefined
              ? {}
              : { truncated: trace.checkpoint.truncated }),
          },
        }),
    links: trace.links.flatMap((link) => {
      const detail = link.task_id ?? link.message_id ?? link.path;
      const onClick = linkOnClick(link, linkHandlers);
      return onClick === undefined
        ? []
        : [
            {
              id: `${link.kind}:${detail ?? link.label}`,
              label: link.label,
              onClick,
            },
          ];
    }),
  };
}

export function mapTimelineView(
  response: ProjectTimelineResponse,
  linkHandlers: TimelineLinkHandlers = {},
  t: UiTranslator = englishText,
): TimelineView {
  const usage = response.usage_overview;
  const sortedRawItems = [...response.items].sort(compareTimelineItemsByTimeDesc);
  const items = sortedRawItems.map((item) => mapTimelineItem(item, linkHandlers, t));

  return {
    tokenOverview: {
      totalLabel: formatTokens(usage.total_tokens, t),
    },
    items,
    scoreUnits: timelineScoreUnits(items, t),
  };
}
