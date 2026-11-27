import type { ActivityRef, TaskId } from "@tutti/shared/ids";
import type {
  MessageCreatedEventPayload,
  MessageProjection,
  TaskResultRef,
  TaskDetailProjection,
  TaskProjection,
  WorklistFeedbackGeneratedFile,
  WorklistFeedbackItem,
  WorklistFeedbackRef,
} from "@tutti/shared/schemas/api";

import {
  readViewerFile,
  referenceFolderGroupForPath,
  referenceMediaTypeForPath,
  type ViewerFileResult,
} from "../workspace-ops/index.js";
import {
  createMainChatAgentMessage,
  hasMainChatTaskResultMessage,
  hasMainChatWorklistFeedbackMessage,
  readCompletedWorklistFeedbackTaskIds,
  readTaskDetailProjection,
  readWorklistProjection,
} from "../collaboration-state/index.js";
import type { HostProjectStore } from "../store/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";

import { mainChatInvalidates } from "./invalidations.js";

import { isDeliverablePath } from "../artifacts/completed-results.js";

const BODY_ITEM_LIMIT = 12;

type WorklistTaskEntry = {
  task: TaskProjection;
  moduleName: string;
  detail: TaskDetailProjection | null;
};

type EmitWorklistFeedbackInput = {
  store: HostProjectStore;
  events: WorkspaceEventBus;
  workspaceRoot?: string;
  now: () => Date;
};

function summaryText(value: string | undefined, fallback: string): string {
  const trimmed = (value ?? "").trim();
  return trimmed.length === 0 ? fallback : trimmed;
}

function readWorklistTaskEntries(store: HostProjectStore): WorklistTaskEntry[] {
  const worklist = readWorklistProjection(store.db);
  return worklist.modules.flatMap((entry) =>
    entry.tasks.map((task) => ({
      task,
      moduleName: entry.module.name,
      detail: readTaskDetailProjection(store.db, task.id as TaskId),
    })),
  );
}

function feedbackItemFromEntry(entry: WorklistTaskEntry): WorklistFeedbackItem {
  const result = entry.detail?.detail.result;
  const item: WorklistFeedbackItem = {
    task_id: entry.task.id,
    title: entry.task.title,
    status: entry.task.status === "done" ? "done" : "failed",
    summary: summaryText(result?.summary, entry.task.summary),
    module_name: entry.moduleName,
  };
  if (result?.latest_run_result_id !== undefined) {
    item.latest_run_result_id = result.latest_run_result_id;
  }

  return item;
}

function userNoteCandidateFromEntry(entry: WorklistTaskEntry): string | undefined {
  const trimmed = (entry.detail?.detail.result.user_note_candidate ?? "").trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function normalizedUserNoteLine(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

function finalNoteForCompletedEntries(entries: WorklistTaskEntry[]): string | undefined {
  const notes = entries
    .map(userNoteCandidateFromEntry)
    .filter((note): note is string => note !== undefined)
    .map(normalizedUserNoteLine)
    .filter((note) => note.length > 0);
  if (notes.length === 0) {
    return undefined;
  }
  if (entries.length === 1) {
    return notes[0];
  }

  return `Completed work across ${entries.length} tasks: ${notes.join(" ")}`;
}

function shouldInspectGeneratedFiles(entry: WorklistTaskEntry): boolean {
  const result = entry.detail?.detail.result;
  return (
    result?.result_kind === "finished" &&
    result.outcome === "completed" &&
    result.promotion?.status === "promoted" &&
    Array.isArray(result.changed_paths)
  );
}

function generatedFileProjection(file: ViewerFileResult["file"]): WorklistFeedbackGeneratedFile {
  const projection: WorklistFeedbackGeneratedFile = {
    path: file.path,
    name: file.name,
    size_bytes: file.size_bytes,
  };
  const group = referenceFolderGroupForPath(file.path);
  if (group !== undefined) {
    projection.group = group;
  }
  const mediaType = referenceMediaTypeForPath(file.path);
  if (mediaType !== undefined) {
    projection.media_type = mediaType;
  }

  return projection;
}

function readGeneratedFile(input: {
  workspaceRoot: string;
  path: string;
  now: () => Date;
}): WorklistFeedbackGeneratedFile | null {
  if (!isDeliverablePath(input.path)) {
    return null;
  }

  try {
    const file = readViewerFile({
      workspaceRoot: input.workspaceRoot,
      path: input.path,
      maxBytes: 1,
      now: input.now,
    });
    return generatedFileProjection(file.file);
  } catch {
    return null;
  }
}

function generatedFilesForCompletedEntries(
  input: EmitWorklistFeedbackInput,
  entries: WorklistTaskEntry[],
): WorklistFeedbackGeneratedFile[] {
  const workspaceRoot = input.workspaceRoot;
  if (workspaceRoot === undefined) {
    return [];
  }

  const paths = new Set<string>();
  for (const entry of entries) {
    if (!shouldInspectGeneratedFiles(entry)) {
      continue;
    }
    for (const path of entry.detail?.detail.result.changed_paths ?? []) {
      if (isDeliverablePath(path)) {
        paths.add(path);
      }
    }
  }

  return [...paths]
    .map((path) =>
      readGeneratedFile({
        workspaceRoot,
        path,
        now: input.now,
      }),
    )
    .filter((file): file is WorklistFeedbackGeneratedFile => file !== null)
    .sort((left, right) => {
      const groupOrder = (left.group ?? "").localeCompare(right.group ?? "", "en", {
        sensitivity: "base",
      });
      if (groupOrder !== 0) {
        return groupOrder;
      }

      return left.name.localeCompare(right.name, "en", { sensitivity: "base" });
    });
}

function feedbackCounters(entries: WorklistTaskEntry[]): WorklistFeedbackRef["counters"] {
  const completed = entries.filter((entry) => entry.task.status === "done").length;
  const failed = entries.filter((entry) => entry.task.status === "failed").length;
  return {
    completed,
    failed,
    remaining: Math.max(0, entries.length - completed - failed),
  };
}

function completedFeedbackKey(items: WorklistFeedbackItem[]): string {
  const runResultKeys = items.map((item) => item.latest_run_result_id ?? item.task_id).join(",");
  return `worklist-completed:${items.length}:${runResultKeys}`;
}

function failedFeedbackKey(item: WorklistFeedbackItem): string {
  return `worklist-failed:${item.task_id}:${item.latest_run_result_id ?? "no-result"}`;
}

function hasExistingFeedback(store: HostProjectStore, feedbackKey: string): boolean {
  return hasMainChatWorklistFeedbackMessage(store.db, feedbackKey);
}

function taskCountLabel(count: number): string {
  return `${count} ${count === 1 ? "task" : "tasks"}`;
}

function markdownFallback(feedback: WorklistFeedbackRef): string {
  const lines = [feedback.title, ""];
  if (feedback.final_note !== undefined && feedback.final_note.trim().length > 0) {
    lines.push(feedback.final_note.trim(), "");
  }
  if (feedback.generated_files !== undefined && feedback.generated_files.length > 0) {
    lines.push("Generated files:");
    for (const file of feedback.generated_files) {
      lines.push(`- ${file.name}`);
    }
    lines.push("");
  }
  const visibleItems = feedback.items.slice(0, BODY_ITEM_LIMIT);
  for (const item of visibleItems) {
    const prefix = item.status === "done" ? "- Done" : "- Failed";
    const moduleText = item.module_name === undefined ? "" : ` (${item.module_name})`;
    lines.push(`${prefix}: ${item.title}${moduleText}`);
    if (item.summary.trim().length > 0) {
      lines.push(`  ${item.summary}`);
    }
  }
  if (feedback.items.length > visibleItems.length) {
    lines.push(`- ${taskCountLabel(feedback.items.length - visibleItems.length)} hidden.`);
  }
  lines.push("");
  if (feedback.status === "completed") {
    lines.push("All Worklist tasks are done. Review the result or start the next discussion.");
  } else {
    lines.push(
      "This run has no reliable continuation path. Review the Worklist task detail and add the next step in chat.",
    );
  }

  return lines.join("\n");
}

function taskResultKey(item: WorklistFeedbackItem): string {
  return `task-result:${item.status}:${item.task_id}:${item.latest_run_result_id ?? "no-result"}`;
}

function taskResultFallback(result: TaskResultRef): string {
  const moduleText = result.module_name === undefined ? "" : ` (${result.module_name})`;
  const lines = [result.title, "", `${result.task_title}${moduleText}`, ""];
  if (result.final_note !== undefined && result.final_note.trim().length > 0) {
    lines.push(result.final_note.trim(), "");
  }
  if (result.generated_files !== undefined && result.generated_files.length > 0) {
    lines.push("Generated files:");
    for (const file of result.generated_files) {
      lines.push(`- ${file.name}`);
    }
    lines.push("");
  }
  if (result.summary.trim().length > 0) {
    lines.push(result.summary.trim(), "");
  }
  if (result.status === "failed") {
    lines.push("Review the Worklist task detail for the failure context.");
  } else {
    lines.push("Open the Worklist task detail to review the result.");
  }

  return lines.join("\n");
}

function publishTaskResultMessage(input: EmitWorklistFeedbackInput, result: TaskResultRef) {
  if (hasMainChatTaskResultMessage(input.store.db, result.result_key)) {
    return null;
  }

  const message = createMainChatAgentMessage(input.store.db, {
    body: taskResultFallback(result),
    refs: {
      scratchpad_source: "exclude",
      task_id: result.task_id,
      ...(result.activity_ref === undefined ? {} : { activity_ref: result.activity_ref }),
      task_result: result,
    },
    now: input.now,
  });
  input.events.publish<MessageCreatedEventPayload>({
    event_type: "message.created",
    payload: { message },
    invalidates: mainChatInvalidates(),
  });

  return message;
}

export function emitTaskCompletedResultMessage(
  input: EmitWorklistFeedbackInput & { taskId: TaskId; activityRef?: ActivityRef },
): MessageProjection | null {
  const entry = readWorklistTaskEntries(input.store).find((item) => item.task.id === input.taskId);
  if (entry === undefined || entry.task.status !== "done") {
    return null;
  }

  const item = feedbackItemFromEntry(entry);
  const finalNote = userNoteCandidateFromEntry(entry);
  const generatedFiles = generatedFilesForCompletedEntries(input, [entry]);
  const result: TaskResultRef = {
    kind: "task_result",
    status: "completed",
    title: "Task completed",
    task_id: item.task_id,
    task_title: item.title,
    result_key: taskResultKey(item),
    summary: item.summary,
    ...(item.module_name === undefined ? {} : { module_name: item.module_name }),
    ...(item.latest_run_result_id === undefined
      ? {}
      : { latest_run_result_id: item.latest_run_result_id }),
    ...(input.activityRef === undefined ? {} : { activity_ref: input.activityRef }),
    ...(finalNote === undefined ? {} : { final_note: finalNote }),
    ...(generatedFiles.length === 0 ? {} : { generated_files: generatedFiles }),
  };

  return publishTaskResultMessage(input, result);
}

export function emitTaskFailedResultMessage(
  input: EmitWorklistFeedbackInput & { taskId: TaskId; activityRef?: ActivityRef },
): MessageProjection | null {
  const entry = readWorklistTaskEntries(input.store).find((item) => item.task.id === input.taskId);
  if (entry === undefined || entry.task.status !== "failed") {
    return null;
  }

  const item = feedbackItemFromEntry(entry);
  const errorCode = entry.detail?.detail.result.error_code;
  const result: TaskResultRef = {
    kind: "task_result",
    status: "failed",
    title: "Task failed",
    task_id: item.task_id,
    task_title: item.title,
    result_key: taskResultKey(item),
    summary: item.summary,
    ...(item.module_name === undefined ? {} : { module_name: item.module_name }),
    ...(item.latest_run_result_id === undefined
      ? {}
      : { latest_run_result_id: item.latest_run_result_id }),
    ...(input.activityRef === undefined ? {} : { activity_ref: input.activityRef }),
    ...(errorCode === undefined ? {} : { error_code: errorCode }),
    ...(entry.detail?.detail.result.failure === undefined
      ? {}
      : { failure: entry.detail.detail.result.failure }),
    ...(entry.detail?.detail.result.retry_action === undefined
      ? {}
      : { retry_action: entry.detail.detail.result.retry_action }),
  };

  return publishTaskResultMessage(input, result);
}

function publishFeedbackMessage(input: EmitWorklistFeedbackInput, feedback: WorklistFeedbackRef) {
  if (hasExistingFeedback(input.store, feedback.feedback_key)) {
    return null;
  }

  const message = createMainChatAgentMessage(input.store.db, {
    body: markdownFallback(feedback),
    refs: {
      scratchpad_source: "exclude",
      worklist_feedback: feedback,
    },
    now: input.now,
  });
  input.events.publish<MessageCreatedEventPayload>({
    event_type: "message.created",
    payload: { message },
    invalidates: mainChatInvalidates(),
  });

  return message;
}

export function emitWorklistCompletedFeedback(
  input: EmitWorklistFeedbackInput,
): MessageProjection | null {
  const entries = readWorklistTaskEntries(input.store);
  if (entries.length === 0 || entries.some((entry) => entry.task.status !== "done")) {
    return null;
  }

  const alreadyReportedTaskIds = readCompletedWorklistFeedbackTaskIds(input.store.db);
  const newCompletedEntries = entries.filter(
    (entry) => !alreadyReportedTaskIds.has(entry.task.id as TaskId),
  );
  if (newCompletedEntries.length === 0) {
    return null;
  }

  const items = newCompletedEntries.map(feedbackItemFromEntry);
  const finalNote = finalNoteForCompletedEntries(newCompletedEntries);
  const generatedFiles = generatedFilesForCompletedEntries(input, newCompletedEntries);
  const feedback: WorklistFeedbackRef = {
    kind: "worklist_terminal",
    status: "completed",
    reason: "all_tasks_done",
    title: `Completed ${taskCountLabel(items.length)}`,
    feedback_key: completedFeedbackKey(items),
    counters: feedbackCounters(newCompletedEntries),
    items,
    ...(finalNote === undefined ? {} : { final_note: finalNote }),
    ...(generatedFiles.length === 0 ? {} : { generated_files: generatedFiles }),
  };

  return publishFeedbackMessage(input, feedback);
}

export function emitWorklistFailedFeedback(
  input: EmitWorklistFeedbackInput & { taskId: TaskId },
): MessageProjection | null {
  const entries = readWorklistTaskEntries(input.store);
  const failedEntry = entries.find((entry) => entry.task.id === input.taskId);
  if (failedEntry === undefined || failedEntry.task.status !== "failed") {
    return null;
  }

  const item = feedbackItemFromEntry(failedEntry);
  const feedback: WorklistFeedbackRef = {
    kind: "worklist_terminal",
    status: "failed",
    reason: "run_failed",
    title: `"${failedEntry.task.title}" failed`,
    feedback_key: failedFeedbackKey(item),
    counters: feedbackCounters(entries),
    items: [item],
    primary_task_id: input.taskId,
  };

  return publishFeedbackMessage(input, feedback);
}
