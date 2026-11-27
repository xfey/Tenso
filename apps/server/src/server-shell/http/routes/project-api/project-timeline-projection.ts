import type {
  ActivityRef,
  ClarificationRoundRef,
  MessageId,
  RunResultId,
  TaskId,
  WorkflowInvocationRef,
} from "@tutti/shared/ids";
import type {
  ProjectTimelineItem,
  ProjectTimelineResponse,
  ProjectTimelineTraceCard,
  ProjectTimelineTraceLink,
} from "@tutti/shared/schemas/api";
import { clarificationAnswerRole } from "@tutti/shared/utils";

import { readSubmittedClarificationMessages } from "../../../../collaboration-state/index.js";
import {
  type ProviderUsageAnchorLookup,
  readProviderUsageBreakdownForAnchors,
  readProviderUsageModelSummariesForAnchors,
  readProviderUsageProjection,
  readProviderUsageSourceSummariesForAnchors,
} from "../../../../provider-usage/index.js";
import type { SqliteDatabase } from "../../../../store/index.js";
import { runGitRaw } from "../../../../workspace-ops/git.js";

const TIMELINE_LIMIT = 50;
const TASK_ACCEPTED_TIMELINE_LIMIT = 50;
const RUN_RESULT_TIMELINE_LIMIT = 50;
const CHECKPOINT_TIMELINE_LIMIT = 30;
const RUN_USAGE_SOURCES = [
  "workspace_write_run",
  "follow_up_run",
  "pipeline_self_correction",
] as const;
const TASK_ACCEPTED_USAGE_SOURCES = ["task_compile"] as const;
const TRACE_CONSENSUS_LIMIT = 3;
const TRACE_TASK_CHANGE_LIMIT = 2;
const TRACE_CONTRACT_SCOPE_LIMIT = 40;
const TRACE_CHANGED_PATH_LIMIT = 100;
const TRACE_CHECKPOINT_ITEM_LIMIT = 50;
const TRACE_GENERATED_FILE_LIMIT = 50;
const TRACE_SOURCE_SNIPPET_LIMIT = 3;
const TRACE_SOURCE_SNIPPET_BODY_LIMIT = 280;
const TRACE_CHANGE_LINK_LIMIT = 3;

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

type TaskAcceptedTimelineRow = {
  id: TaskId;
  title: string;
  summary: string;
  created_from_workflow_ref: WorkflowInvocationRef;
  created_at: string;
  module_name: string | null;
  contract_json: string | null;
  receipt_topic: string | null;
  receipt_background_summary: string | null;
  receipt_current_consensus_json: string | null;
  receipt_task_changes_json: string | null;
};

type RunResultTimelineRow = {
  id: RunResultId;
  activity_ref: ActivityRef;
  task_id: TaskId;
  result_kind: "needs_human" | "finished" | "failed";
  result_json: string;
  created_at: string;
  task_title: string | null;
  contract_json: string | null;
};

type CheckpointTimelineRow = {
  id: MessageId;
  body: string;
  refs_json: string;
  created_at: string;
};

type ParsedTaskContract = {
  goal: string;
  scope: string[];
};

type ParsedCheckpointFeedback = {
  status: "completed" | "failed";
  title: string;
  counters: {
    completed: number;
    failed: number;
    remaining: number;
  };
  items: Array<{
    task_id: TaskId;
    title: string;
    status: "done" | "failed";
    summary: string;
  }>;
  final_note?: string;
  generated_files?: Array<{
    path: string;
    name: string;
  }>;
  primary_task_id?: TaskId;
};

type ReceiptSourceSnippetRow = {
  message_id: MessageId;
  author_kind: "human" | "system" | "agent";
  author_display_name: string | null;
  body: string;
  created_at: string;
};

type ClarificationTraceRow = {
  thread_id: string;
  thread_status: "active" | "closed";
  round_id: ClarificationRoundRef;
  round_status: "writable" | "sealed";
  request_payload_json: string;
  card_message_id: MessageId;
  submitted_at: string | null;
  updated_at: string;
};

type ClarificationAnswerSnippets = {
  answer_count: number;
  answers: NonNullable<NonNullable<ProjectTimelineTraceCard["clarification"]>["answers"]>;
};

type ClarificationTraceResult = {
  clarification: NonNullable<ProjectTimelineTraceCard["clarification"]>;
  links: ProjectTimelineTraceLink[];
  decision_summary?: string;
};

type TimelineChangeTrace = NonNullable<ProjectTimelineTraceCard["changes"]>;
type TimelineChangeTraceItem = TimelineChangeTrace["items"][number];

function emptyUsageOverview(): ProjectTimelineResponse["usage_overview"] {
  const emptyBreakdown = {
    input_tokens: 0,
    cached_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 0,
    event_count: 0,
  };

  return {
    total_tokens: 0,
    totals: { ...emptyBreakdown },
    by_source: [],
    by_model: [],
    recent_windows: {
      today: { ...emptyBreakdown },
      last_7_days: { ...emptyBreakdown },
      last_30_days: { ...emptyBreakdown },
    },
  };
}

function parseJsonObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return {};
  }

  return {};
}

function parseJsonStringArray(value: string | null): string[] {
  if (value === null) {
    return [];
  }

  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.filter((item): item is string => typeof item === "string" && item.trim() !== "");
  } catch {
    return [];
  }
}

function stringValue(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function stringArrayValue(record: Record<string, unknown>, key: string): string[] | undefined {
  const value = record[key];
  if (!Array.isArray(value)) {
    return undefined;
  }

  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

function parseTaskContract(value: string | null): ParsedTaskContract {
  if (value === null) {
    return { goal: "", scope: [] };
  }

  const parsed = parseJsonObject(value);
  return {
    goal: stringValue(parsed, "goal") ?? "",
    scope: stringArrayValue(parsed, "scope") ?? [],
  };
}

function attachProviderUsageToItem(
  db: SqliteDatabase,
  item: ProjectTimelineItem,
  anchors: ProviderUsageAnchorLookup,
  options: { sources?: readonly string[] } = {},
): void {
  const tokenUsage = readProviderUsageBreakdownForAnchors(db, anchors, options);
  if (tokenUsage.event_count <= 0) {
    return;
  }

  item.token_usage = tokenUsage;
  item.usage_sources = readProviderUsageSourceSummariesForAnchors(db, anchors, options);
  item.usage_models = readProviderUsageModelSummariesForAnchors(db, anchors, options);
}

function worklistTaskLink(taskId: TaskId): ProjectTimelineTraceLink {
  return {
    kind: "worklist_task",
    label: "Open Worklist Task",
    task_id: taskId,
  };
}

function chatMessageLink(messageId: MessageId): ProjectTimelineTraceLink {
  return {
    kind: "chat_message",
    label: "Open in Chat",
    message_id: messageId,
  };
}

function authorLabel(row: {
  author_kind: "human" | "system" | "agent";
  author_display_name: string | null;
}): string {
  if (row.author_display_name !== null && row.author_display_name.trim() !== "") {
    return row.author_display_name;
  }
  if (row.author_kind === "agent") {
    return "Tenso";
  }
  if (row.author_kind === "system") {
    return "System";
  }

  return "Member";
}

function truncateSnippetBody(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= TRACE_SOURCE_SNIPPET_BODY_LIMIT) {
    return trimmed;
  }

  return `${trimmed.slice(0, TRACE_SOURCE_SNIPPET_BODY_LIMIT - 3)}...`;
}

function readReceiptSourceCount(db: SqliteDatabase, workflowRef: WorkflowInvocationRef): number {
  const row = db
    .prepare<[WorkflowInvocationRef], { source_count: number }>(
      `
        SELECT COUNT(*) AS source_count
        FROM scratchpad_receipt_sources
        WHERE workflow_ref = ?
      `,
    )
    .get(workflowRef);

  return row?.source_count ?? 0;
}

function readReceiptSourceSnippets(
  db: SqliteDatabase,
  workflowRef: WorkflowInvocationRef,
): NonNullable<NonNullable<ProjectTimelineTraceCard["origin"]>["snippets"]> {
  const rows = db
    .prepare<[WorkflowInvocationRef], ReceiptSourceSnippetRow>(
      `
        SELECT
          messages.id AS message_id,
          messages.author_kind,
          messages.author_display_name,
          messages.body,
          messages.created_at
        FROM scratchpad_receipt_sources
        JOIN messages ON messages.id = scratchpad_receipt_sources.message_id
        WHERE scratchpad_receipt_sources.workflow_ref = ?
        ORDER BY scratchpad_receipt_sources.created_at ASC, scratchpad_receipt_sources.message_id ASC
        LIMIT ${TRACE_SOURCE_SNIPPET_LIMIT}
      `,
    )
    .all(workflowRef);

  return rows.map((source) => ({
    message_id: source.message_id,
    author: authorLabel(source),
    body: truncateSnippetBody(source.body),
    created_at: source.created_at,
  }));
}

function clarificationChatLink(messageId: MessageId): ProjectTimelineTraceLink {
  return {
    kind: "chat_message",
    label: "Open clarification in Chat",
    message_id: messageId,
  };
}

function readClarificationAnswerSnippets(
  db: SqliteDatabase,
  roundId: ClarificationRoundRef,
): ClarificationAnswerSnippets {
  const answers = readSubmittedClarificationMessages(db, roundId).filter(
    (message) => clarificationAnswerRole(message) !== null,
  );
  const visibleAnswers = answers.slice(0, TRACE_SOURCE_SNIPPET_LIMIT).map((answer) => {
    let author = authorLabel({
      author_kind: answer.author.kind,
      author_display_name: answer.author.display_name ?? null,
    });
    if (clarificationAnswerRole(answer) === "operator") {
      const displayName = answer.author.display_name?.trim();
      author = displayName ? `${displayName} (operator)` : "Development operator";
    }
    return {
      message_id: answer.id,
      author,
      body: truncateSnippetBody(answer.body),
      created_at: answer.created_at,
    };
  });

  return {
    answer_count: answers.length,
    answers: visibleAnswers,
  };
}

function clarificationTraceFromRow(
  db: SqliteDatabase,
  row: ClarificationTraceRow,
): ClarificationTraceResult {
  const payload = parseJsonObject(row.request_payload_json);
  const answers = readClarificationAnswerSnippets(db, row.round_id);
  const visibleAnswers = answers.answers;
  const title = stringValue(payload, "title");
  const summary = stringValue(payload, "summary");
  const request = stringValue(payload, "request");
  const clarification: NonNullable<ProjectTimelineTraceCard["clarification"]> = {
    ...(title === undefined ? {} : { title }),
    ...(summary === undefined ? {} : { summary }),
    ...(request === undefined ? {} : { request }),
    status: row.round_status === "sealed" ? "resolved" : "active",
    answer_count: answers.answer_count,
    ...(visibleAnswers.length === 0 ? {} : { answers: visibleAnswers }),
  };
  const firstAnswer = visibleAnswers[0]?.body;

  return {
    clarification,
    links: [clarificationChatLink(row.card_message_id)],
    ...(firstAnswer === undefined
      ? summary === undefined
        ? {}
        : { decision_summary: summary }
      : { decision_summary: firstAnswer }),
  };
}

function readLatestTaskCompileClarificationTrace(
  db: SqliteDatabase,
  workflowRef: WorkflowInvocationRef,
): ClarificationTraceResult | undefined {
  const row = db
    .prepare<[WorkflowInvocationRef], ClarificationTraceRow>(
      `
        SELECT
          clarification_threads.id AS thread_id,
          clarification_threads.status AS thread_status,
          clarification_rounds.id AS round_id,
          clarification_rounds.status AS round_status,
          clarification_rounds.request_payload_json,
          clarification_rounds.card_message_id,
          clarification_rounds.submitted_at,
          clarification_rounds.updated_at
        FROM clarification_rounds
        JOIN clarification_threads
          ON clarification_threads.id = clarification_rounds.clarification_thread_id
        WHERE clarification_threads.owner_kind = 'task_compile'
          AND clarification_threads.owner_workflow_ref = ?
          AND clarification_rounds.status = 'sealed'
          AND clarification_rounds.submitted_at IS NOT NULL
        ORDER BY clarification_rounds.round_index DESC, clarification_rounds.submitted_at DESC
        LIMIT 1
      `,
    )
    .get(workflowRef);

  return row === undefined ? undefined : clarificationTraceFromRow(db, row);
}

function readLatestClarificationTraceByThread(
  db: SqliteDatabase,
  threadId: string,
): ClarificationTraceResult | undefined {
  const row = db
    .prepare<[string], ClarificationTraceRow>(
      `
        SELECT
          clarification_threads.id AS thread_id,
          clarification_threads.status AS thread_status,
          clarification_rounds.id AS round_id,
          clarification_rounds.status AS round_status,
          clarification_rounds.request_payload_json,
          clarification_rounds.card_message_id,
          clarification_rounds.submitted_at,
          clarification_rounds.updated_at
        FROM clarification_threads
        JOIN clarification_rounds
          ON clarification_rounds.clarification_thread_id = clarification_threads.id
        WHERE clarification_threads.id = ?
        ORDER BY
          CASE
            WHEN clarification_rounds.id = clarification_threads.current_round_id THEN 0
            ELSE 1
          END,
          clarification_rounds.round_index DESC,
          clarification_rounds.updated_at DESC
        LIMIT 1
      `,
    )
    .get(threadId);

  return row === undefined ? undefined : clarificationTraceFromRow(db, row);
}

function readLatestResolvedTaskClarificationTrace(
  db: SqliteDatabase,
  taskId: TaskId,
  throughCreatedAt: string,
): ClarificationTraceResult | undefined {
  const row = db
    .prepare<[TaskId, string], ClarificationTraceRow>(
      `
        SELECT
          clarification_threads.id AS thread_id,
          clarification_threads.status AS thread_status,
          clarification_rounds.id AS round_id,
          clarification_rounds.status AS round_status,
          clarification_rounds.request_payload_json,
          clarification_rounds.card_message_id,
          clarification_rounds.submitted_at,
          clarification_rounds.updated_at
        FROM clarification_rounds
        JOIN clarification_threads
          ON clarification_threads.id = clarification_rounds.clarification_thread_id
        WHERE clarification_threads.owner_kind = 'task'
          AND clarification_threads.owner_task_id = ?
          AND clarification_threads.status = 'closed'
          AND clarification_rounds.status = 'sealed'
          AND clarification_rounds.submitted_at IS NOT NULL
          AND clarification_rounds.submitted_at <= ?
        ORDER BY clarification_rounds.submitted_at DESC, clarification_rounds.round_index DESC
        LIMIT 1
      `,
    )
    .get(taskId, throughCreatedAt);

  return row === undefined ? undefined : clarificationTraceFromRow(db, row);
}

function taskAcceptedTraceCard(
  db: SqliteDatabase,
  row: TaskAcceptedTimelineRow,
): ProjectTimelineTraceCard {
  const consensus = parseJsonStringArray(row.receipt_current_consensus_json);
  const taskChanges = parseJsonStringArray(row.receipt_task_changes_json);
  const contract = parseTaskContract(row.contract_json);
  const sourceCount = readReceiptSourceCount(db, row.created_from_workflow_ref);
  const sourceSnippets =
    sourceCount === 0 ? [] : readReceiptSourceSnippets(db, row.created_from_workflow_ref);
  const clarification = readLatestTaskCompileClarificationTrace(db, row.created_from_workflow_ref);
  const decisions = [
    ...consensus.slice(0, TRACE_CONSENSUS_LIMIT).map((summary) => ({
      title: "Consensus",
      summary,
      source: "scratchpad" as const,
    })),
    ...taskChanges.slice(0, TRACE_TASK_CHANGE_LIMIT).map((summary) => ({
      title: "Task change",
      summary,
      source: "scratchpad" as const,
    })),
    ...(clarification?.decision_summary === undefined
      ? []
      : [
          {
            title: "Clarified decision",
            summary: clarification.decision_summary,
            source: "clarification" as const,
          },
        ]),
  ];
  const scope = contract.scope.slice(0, TRACE_CONTRACT_SCOPE_LIMIT);
  const hasReceipt =
    row.receipt_topic !== null ||
    row.receipt_background_summary !== null ||
    consensus.length > 0 ||
    taskChanges.length > 0;

  return {
    tone: "success",
    summary: row.summary,
    origin: {
      title:
        row.receipt_topic !== null && row.receipt_topic.trim() !== ""
          ? row.receipt_topic
          : row.title,
      ...(row.receipt_background_summary === null
        ? {}
        : { summary: row.receipt_background_summary }),
      ...(sourceCount === 0
        ? {
            unavailable_reason: hasReceipt
              ? "Source message refs unavailable; showing Scratchpad summary."
              : "Scratchpad receipt unavailable.",
          }
        : {
            source_count: sourceCount,
            snippets: sourceSnippets,
          }),
    },
    ...(decisions.length === 0 ? {} : { decisions }),
    ...(clarification === undefined ? {} : { clarification: clarification.clarification }),
    contract: {
      goal: contract.goal,
      scope,
      ...(contract.scope.length > scope.length ? { truncated: true } : {}),
    },
    links: [
      worklistTaskLink(row.id),
      ...sourceSnippets.map((snippet, index) => ({
        kind: "chat_message" as const,
        label: index === 0 ? "Open source in Chat" : `Open source ${index + 1} in Chat`,
        message_id: snippet.message_id,
      })),
      ...(clarification?.links ?? []),
    ],
  };
}

function readTaskAcceptedTimelineItems(db: SqliteDatabase | undefined): ProjectTimelineItem[] {
  if (db === undefined) {
    return [];
  }

  const rows = db
    .prepare<[], TaskAcceptedTimelineRow>(
      `
        SELECT
          tasks.id,
          tasks.title,
          tasks.summary,
          tasks.created_from_workflow_ref,
          tasks.created_at,
          task_modules.name AS module_name,
          task_details.contract_json,
          scratchpad_receipts.topic AS receipt_topic,
          scratchpad_receipts.background_summary AS receipt_background_summary,
          scratchpad_receipts.current_consensus_json AS receipt_current_consensus_json,
          scratchpad_receipts.task_changes_json AS receipt_task_changes_json
        FROM tasks
        LEFT JOIN task_modules ON task_modules.id = tasks.module_id
        LEFT JOIN task_details ON task_details.task_id = tasks.id
        LEFT JOIN scratchpad_receipts
          ON scratchpad_receipts.workflow_ref = tasks.created_from_workflow_ref
        ORDER BY tasks.created_at DESC, tasks.id DESC
        LIMIT ${TASK_ACCEPTED_TIMELINE_LIMIT}
      `,
    )
    .all();

  return rows.map((row): ProjectTimelineItem => {
    const item: ProjectTimelineItem = {
      id: `task_accepted:${row.id}`,
      kind: "task_accepted",
      occurred_at: row.created_at,
      title: `Task accepted: ${row.title}`,
      summary: row.summary,
      task_id: row.id,
      task_title: row.title,
      workflow_ref: row.created_from_workflow_ref,
      status: "completed",
      trace_card: taskAcceptedTraceCard(db, row),
    };
    attachProviderUsageToItem(
      db,
      item,
      { workflow_ref: row.created_from_workflow_ref },
      { sources: TASK_ACCEPTED_USAGE_SOURCES },
    );

    return item;
  });
}

function readRunResultTimelineRows(db: SqliteDatabase): RunResultTimelineRow[] {
  return db
    .prepare<[], RunResultTimelineRow>(
      `
        SELECT
          run_results.id,
          run_results.activity_ref,
          run_results.task_id,
          run_results.result_kind,
          run_results.result_json,
          run_results.created_at,
          tasks.title AS task_title,
          task_details.contract_json
        FROM run_results
        LEFT JOIN tasks ON tasks.id = run_results.task_id
        LEFT JOIN task_details ON task_details.task_id = run_results.task_id
        ORDER BY run_results.created_at DESC, run_results.id DESC
        LIMIT ${RUN_RESULT_TIMELINE_LIMIT}
      `,
    )
    .all();
}

function runUpdateState(
  row: RunResultTimelineRow,
  result: Record<string, unknown>,
): NonNullable<ProjectTimelineItem["update_state"]> {
  if (row.result_kind === "needs_human") {
    return "needs_input";
  }
  if (row.result_kind === "failed" || result.outcome === "failed") {
    return "failed";
  }

  return "completed";
}

function timelineStatusForUpdate(
  updateState: NonNullable<ProjectTimelineItem["update_state"]>,
): NonNullable<ProjectTimelineItem["status"]> {
  if (updateState === "needs_input") {
    return "needs_human";
  }
  if (updateState === "failed") {
    return "failed";
  }

  return "completed";
}

function runUpdateTitle(
  row: RunResultTimelineRow,
  updateState: NonNullable<ProjectTimelineItem["update_state"]>,
): string {
  const taskTitle = row.task_title ?? "Task";
  if (updateState === "needs_input") {
    return `Task needs input: ${taskTitle}`;
  }
  if (updateState === "failed") {
    return `Task failed: ${taskTitle}`;
  }

  return `Task completed: ${taskTitle}`;
}

function traceToneForUpdate(
  updateState: NonNullable<ProjectTimelineItem["update_state"]>,
): ProjectTimelineTraceCard["tone"] {
  if (updateState === "needs_input") {
    return "warning";
  }
  if (updateState === "failed") {
    return "error";
  }

  return "success";
}

function gitChangeStatus(status: string): TimelineChangeTraceItem["status"] {
  if (status.startsWith("R")) {
    return "renamed";
  }

  switch (status) {
    case "A":
      return "added";
    case "M":
      return "modified";
    case "D":
      return "deleted";
    default:
      return "unknown";
  }
}

function isSafeRepoRelativePath(path: string): boolean {
  return (
    path.trim() !== "" &&
    !path.startsWith("/") &&
    !path.includes("\0") &&
    !path.split("/").includes("..")
  );
}

function promotedCommitOid(result: Record<string, unknown>): string | undefined {
  const promotion = result.promotion;
  if (typeof promotion !== "object" || promotion === null || Array.isArray(promotion)) {
    return undefined;
  }

  const promotionRecord = promotion as Record<string, unknown>;
  if (promotionRecord.status !== "promoted") {
    return undefined;
  }

  return stringValue(promotionRecord, "commit_oid");
}

function readPromotedCommitChanges(
  workspaceRoot: string | undefined,
  commitOid: string | undefined,
): TimelineChangeTraceItem[] | undefined {
  if (workspaceRoot === undefined || commitOid === undefined) {
    return undefined;
  }

  const result = runGitRaw(
    ["show", "--name-status", "--find-renames", "-z", "--format=", commitOid, "--"],
    workspaceRoot,
    1024 * 1024,
  );
  if (result.status !== 0) {
    return undefined;
  }

  const fields = result.stdout
    .toString("utf8")
    .split("\0")
    .filter((field) => field !== "");
  const changes: TimelineChangeTraceItem[] = [];
  for (let index = 0; index < fields.length; ) {
    const status = fields[index];
    if (status === undefined) {
      break;
    }

    if (status.startsWith("R")) {
      const previousPath = fields[index + 1];
      const nextPath = fields[index + 2];
      index += 3;
      if (
        previousPath !== undefined &&
        nextPath !== undefined &&
        isSafeRepoRelativePath(previousPath) &&
        isSafeRepoRelativePath(nextPath)
      ) {
        changes.push({
          status: "renamed",
          path: nextPath,
          previous_path: previousPath,
        });
      }
      continue;
    }

    const path = fields[index + 1];
    index += 2;
    if (path === undefined || !isSafeRepoRelativePath(path)) {
      continue;
    }

    changes.push({
      status: gitChangeStatus(status),
      path,
    });
  }

  return changes;
}

function changesTrace(
  result: Record<string, unknown>,
  workspaceRoot: string | undefined,
): ProjectTimelineTraceCard["changes"] {
  const changedPaths = stringArrayValue(result, "changed_paths");
  const commitChanges = readPromotedCommitChanges(workspaceRoot, promotedCommitOid(result));
  const changeItems =
    commitChanges ??
    changedPaths?.filter(isSafeRepoRelativePath).map((path) => ({
      status: "unknown" as const,
      path,
    }));
  if (changeItems === undefined) {
    return undefined;
  }

  const visibleChanges = changeItems.slice(0, TRACE_CHANGED_PATH_LIMIT);
  return {
    items: visibleChanges,
    total_count: changeItems.length,
    truncated: changeItems.length > visibleChanges.length,
  };
}

function changeLinks(changes: ProjectTimelineTraceCard["changes"]): ProjectTimelineTraceLink[] {
  if (changes === undefined) {
    return [];
  }

  return changes.items
    .filter((change) => change.status !== "deleted")
    .slice(0, TRACE_CHANGE_LINK_LIMIT)
    .map((change, index) => ({
      kind: "repo_path" as const,
      label: index === 0 ? "Open changed file" : `Open changed file ${index + 1}`,
      path: change.path,
    }));
}

function verificationTrace(
  result: Record<string, unknown>,
): ProjectTimelineTraceCard["verification"] {
  const checks = result.checks;
  if (checks !== "passed" && checks !== "failed" && checks !== "skipped") {
    return undefined;
  }
  const skipReasonCode = stringValue(result, "skip_reason_code");
  const skipReasonSummary = stringValue(result, "skip_reason_summary");

  return {
    checks,
    ...(skipReasonCode === undefined ? {} : { skip_reason_code: skipReasonCode }),
    ...(skipReasonSummary === undefined ? {} : { skip_reason_summary: skipReasonSummary }),
  };
}

function promotionTrace(result: Record<string, unknown>): ProjectTimelineTraceCard["promotion"] {
  const promotion = result.promotion;
  if (typeof promotion !== "object" || promotion === null || Array.isArray(promotion)) {
    return undefined;
  }

  const promotionRecord = promotion as Record<string, unknown>;
  const status = promotionRecord.status;
  if (status !== "promoted" && status !== "not_promoted" && status !== "not_attempted") {
    return undefined;
  }

  const commitOid = stringValue(promotionRecord, "commit_oid");
  const summary = stringValue(promotionRecord, "summary");
  const reasonCode = stringValue(promotionRecord, "reason_code");
  return {
    status,
    ...(commitOid === undefined
      ? {}
      : { commit_oid: commitOid, commit_short_oid: commitOid.slice(0, 12) }),
    ...(summary === undefined ? {} : { summary }),
    ...(reasonCode === undefined ? {} : { reason_code: reasonCode }),
  };
}

function runUpdateTraceCard(
  db: SqliteDatabase,
  row: RunResultTimelineRow,
  result: Record<string, unknown>,
  updateState: NonNullable<ProjectTimelineItem["update_state"]>,
  workspaceRoot: string | undefined,
): ProjectTimelineTraceCard {
  const contract = parseTaskContract(row.contract_json);
  const summary = stringValue(result, "summary") ?? "";
  const errorCode = stringValue(result, "error_code");
  const changes = changesTrace(result, workspaceRoot);
  const verification = verificationTrace(result);
  const promotion = promotionTrace(result);
  const clarificationThreadRef = stringValue(result, "clarification_thread_ref");
  const clarification =
    updateState === "needs_input" && clarificationThreadRef !== undefined
      ? readLatestClarificationTraceByThread(db, clarificationThreadRef)
      : updateState === "completed" || updateState === "failed"
        ? readLatestResolvedTaskClarificationTrace(db, row.task_id, row.created_at)
        : undefined;

  return {
    tone: traceToneForUpdate(updateState),
    summary,
    result: {
      summary,
      ...(errorCode === undefined ? {} : { error_code: errorCode }),
    },
    contract: {
      goal: contract.goal,
      scope: contract.scope.slice(0, TRACE_CONTRACT_SCOPE_LIMIT),
      ...(contract.scope.length > TRACE_CONTRACT_SCOPE_LIMIT ? { truncated: true } : {}),
    },
    ...(changes === undefined ? {} : { changes }),
    ...(verification === undefined ? {} : { verification }),
    ...(promotion === undefined ? {} : { promotion }),
    ...(clarification === undefined ? {} : { clarification: clarification.clarification }),
    links: [
      worklistTaskLink(row.task_id),
      ...(clarification?.links ?? []),
      ...changeLinks(changes),
    ],
  };
}

function readTaskUpdateTimelineItems(
  db: SqliteDatabase | undefined,
  rows: RunResultTimelineRow[],
  workspaceRoot: string | undefined,
): ProjectTimelineItem[] {
  if (db === undefined) {
    return [];
  }

  return rows.map((row): ProjectTimelineItem => {
    const result = parseJsonObject(row.result_json);
    const updateState = runUpdateState(row, result);
    const status = timelineStatusForUpdate(updateState);
    const item: ProjectTimelineItem = {
      id: `task_update:${row.id}`,
      kind: "task_update",
      occurred_at: row.created_at,
      title: runUpdateTitle(row, updateState),
      task_id: row.task_id,
      activity_ref: row.activity_ref,
      run_result_id: row.id,
      status,
      update_state: updateState,
      trace_card: runUpdateTraceCard(db, row, result, updateState, workspaceRoot),
    };
    if (row.task_title !== null && row.task_title.trim() !== "") {
      item.task_title = row.task_title;
    }
    const summary = stringValue(result, "summary");
    if (summary !== undefined) {
      item.summary = summary;
    }
    attachProviderUsageToItem(
      db,
      item,
      { activity_ref: row.activity_ref, run_result_id: row.id },
      { sources: RUN_USAGE_SOURCES },
    );

    return item;
  });
}

function parseCheckpointFeedback(refsJson: string): ParsedCheckpointFeedback | null {
  const refs = parseJsonObject(refsJson);
  const feedback = refs.worklist_feedback;
  if (typeof feedback !== "object" || feedback === null || Array.isArray(feedback)) {
    return null;
  }

  const record = feedback as Record<string, unknown>;
  const status = record.status;
  const counters = record.counters;
  const rawItems = record.items;
  if (
    (status !== "completed" && status !== "failed") ||
    typeof counters !== "object" ||
    counters === null ||
    Array.isArray(counters) ||
    !Array.isArray(rawItems)
  ) {
    return null;
  }

  const counterRecord = counters as Record<string, unknown>;
  const parsedItems = rawItems.flatMap((item): ParsedCheckpointFeedback["items"] => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return [];
    }
    const itemRecord = item as Record<string, unknown>;
    if (
      typeof itemRecord.task_id !== "string" ||
      typeof itemRecord.title !== "string" ||
      (itemRecord.status !== "done" && itemRecord.status !== "failed")
    ) {
      return [];
    }

    return [
      {
        task_id: itemRecord.task_id as TaskId,
        title: itemRecord.title,
        status: itemRecord.status,
        summary: typeof itemRecord.summary === "string" ? itemRecord.summary : "",
      },
    ];
  });
  const rawGeneratedFiles = record.generated_files;
  const generatedFiles: ParsedCheckpointFeedback["generated_files"] = Array.isArray(
    rawGeneratedFiles,
  )
    ? rawGeneratedFiles.flatMap((file) => {
        if (typeof file !== "object" || file === null || Array.isArray(file)) {
          return [];
        }
        const fileRecord = file as Record<string, unknown>;
        if (typeof fileRecord.path !== "string" || typeof fileRecord.name !== "string") {
          return [];
        }

        return [{ path: fileRecord.path, name: fileRecord.name }];
      })
    : undefined;
  const finalNote = stringValue(record, "final_note");

  return {
    status,
    title: stringValue(record, "title") ?? "Worklist checkpoint",
    counters: {
      completed: typeof counterRecord.completed === "number" ? counterRecord.completed : 0,
      failed: typeof counterRecord.failed === "number" ? counterRecord.failed : 0,
      remaining: typeof counterRecord.remaining === "number" ? counterRecord.remaining : 0,
    },
    items: parsedItems,
    ...(finalNote === undefined ? {} : { final_note: finalNote }),
    ...(generatedFiles === undefined || generatedFiles.length === 0
      ? {}
      : { generated_files: generatedFiles }),
    ...(typeof record.primary_task_id === "string"
      ? { primary_task_id: record.primary_task_id as TaskId }
      : {}),
  };
}

function firstNonEmptyLine(value: string): string | undefined {
  return value
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
}

function checkpointTraceCard(
  feedback: ParsedCheckpointFeedback,
  messageId: MessageId,
  body: string,
): ProjectTimelineTraceCard {
  const visibleItems = feedback.items.slice(0, TRACE_CHECKPOINT_ITEM_LIMIT);
  const visibleGeneratedFiles = feedback.generated_files?.slice(0, TRACE_GENERATED_FILE_LIMIT);

  return {
    tone: feedback.status === "completed" ? "success" : "error",
    summary: feedback.final_note ?? firstNonEmptyLine(body) ?? feedback.title,
    checkpoint: {
      counters: feedback.counters,
      items: visibleItems,
      ...(visibleGeneratedFiles === undefined ? {} : { generated_files: visibleGeneratedFiles }),
      ...(feedback.items.length > visibleItems.length ||
      (feedback.generated_files?.length ?? 0) > (visibleGeneratedFiles?.length ?? 0)
        ? { truncated: true }
        : {}),
    },
    links: [chatMessageLink(messageId)],
  };
}

function readCheckpointTimelineItems(db: SqliteDatabase | undefined): ProjectTimelineItem[] {
  if (db === undefined) {
    return [];
  }

  const rows = db
    .prepare<[], CheckpointTimelineRow>(
      `
        SELECT id, body, refs_json, created_at
        FROM messages
        WHERE scope_kind = 'main_chat'
          AND refs_json IS NOT NULL
          AND json_type(refs_json, '$.worklist_feedback') = 'object'
        ORDER BY created_at DESC, id DESC
        LIMIT ${CHECKPOINT_TIMELINE_LIMIT}
      `,
    )
    .all();

  return rows.flatMap((row): ProjectTimelineItem[] => {
    const feedback = parseCheckpointFeedback(row.refs_json);
    if (feedback === null) {
      return [];
    }

    const item: ProjectTimelineItem = {
      id: `checkpoint:${row.id}`,
      kind: "checkpoint",
      occurred_at: row.created_at,
      title: feedback.title,
      status: feedback.status === "completed" ? "completed" : "failed",
      message_id: row.id,
      trace_card: checkpointTraceCard(feedback, row.id, row.body),
    };
    const summary = feedback.final_note ?? firstNonEmptyLine(row.body);
    if (summary !== undefined) {
      item.summary = summary;
    }
    if (feedback.primary_task_id !== undefined) {
      item.task_id = feedback.primary_task_id;
    }

    return [item];
  });
}

export function readProjectTimelineProjection(input: {
  db?: SqliteDatabase;
  workspaceRoot?: string;
  now?: () => Date;
}): ProjectTimelineResponse {
  const now = input.now ?? (() => new Date());
  const runRows = input.db === undefined ? [] : readRunResultTimelineRows(input.db);
  const items = [
    ...readTaskAcceptedTimelineItems(input.db),
    ...readTaskUpdateTimelineItems(input.db, runRows, input.workspaceRoot),
    ...readCheckpointTimelineItems(input.db),
  ].sort(compareTimelineItemsByTimeDesc);

  return {
    generated_at: now().toISOString(),
    usage_overview:
      input.db === undefined
        ? emptyUsageOverview()
        : readProviderUsageProjection(input.db, { now }),
    items: items.slice(0, TIMELINE_LIMIT),
  };
}
