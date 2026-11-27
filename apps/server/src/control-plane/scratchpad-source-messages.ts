import type { MessageProjection, WorklistProjection } from "@tutti/shared/schemas/api";

import type {
  ScratchpadRefreshSourceMessageInput,
  ScratchpadRefreshWorklistInput,
} from "./workflows/index.js";
import { messageAuthorNameForModel, messageTextForModel } from "../collaboration-state/message-context.js";

const MESSAGE_BOUNDARY = "\n\n--- next message ---\n\n";
const MIDDLE_OMISSION = "\n...[middle omitted by Tenso]...\n";
const MAX_WORKLIST_SUMMARY_CHARS = 800;

export class ScratchpadSourceBudgetExceededError extends Error {
  constructor() {
    super("Scratchpad source messages exceed the minimum deterministic context budget");
    this.name = "ScratchpadSourceBudgetExceededError";
  }
}

export function shouldUseMessageAsScratchpadSource(message: MessageProjection): boolean {
  const explicitSource = message.refs?.scratchpad_source;
  if (explicitSource !== undefined) {
    return message.scope.kind === "main_chat" && explicitSource === "include";
  }

  if (message.scope.kind !== "main_chat") {
    return false;
  }

  if (
    message.message_kind === "user_text" &&
    (message.author.kind === "human" ||
      (message.author.kind === "system" && message.refs?.development_operator === true))
  ) {
    return true;
  }

  if (message.message_kind === "agent_text" && message.author.kind === "agent") {
    return message.refs?.workflow_ref === undefined && message.refs?.activity_ref === undefined;
  }

  return false;
}

export function filterScratchpadSourceMessages(messages: MessageProjection[]): MessageProjection[] {
  return messages.filter(shouldUseMessageAsScratchpadSource);
}

function compactRole(message: MessageProjection): ScratchpadRefreshSourceMessageInput["role"] {
  return message.refs?.development_operator === true
    ? "operator"
    : message.author.kind === "agent"
      ? "assistant"
      : "human";
}

export function truncateTextMiddle(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  if (maxChars < MIDDLE_OMISSION.length + 2) {
    throw new ScratchpadSourceBudgetExceededError();
  }

  const remaining = maxChars - MIDDLE_OMISSION.length;
  const headLength = Math.ceil(remaining / 2);
  const tailLength = Math.floor(remaining / 2);
  return `${trimmed.slice(0, headLength)}${MIDDLE_OMISSION}${trimmed.slice(-tailLength)}`;
}

function sourceText(message: MessageProjection): string {
  const reference = message.refs?.reference_file;
  if (reference === undefined) {
    return messageTextForModel(message);
  }

  return `Reference file (${reference.category}:${reference.name})\n${message.body}`;
}

function sourceAuthorDisplayName(message: MessageProjection): string | undefined {
  if (message.author.kind === "system" && message.refs?.development_operator !== true) {
    return undefined;
  }

  return messageAuthorNameForModel(message);
}

function compactSourceMessage(
  message: MessageProjection,
): ScratchpadRefreshSourceMessageInput {
  const authorDisplayName = sourceAuthorDisplayName(message);
  return {
    role: compactRole(message),
    ...(authorDisplayName === undefined ? {} : { author_display_name: authorDisplayName }),
    text: sourceText(message),
  };
}

function mergeCompactSourceMessages(
  messages: ScratchpadRefreshSourceMessageInput[],
): ScratchpadRefreshSourceMessageInput[] {
  const merged: ScratchpadRefreshSourceMessageInput[] = [];
  for (const message of messages) {
    const previous = merged.at(-1);
    if (
      previous !== undefined &&
      previous.role === message.role &&
      previous.author_display_name === message.author_display_name
    ) {
      previous.text = `${previous.text}${MESSAGE_BOUNDARY}${message.text}`;
      continue;
    }

    merged.push({ ...message });
  }

  return merged;
}

export function compactScratchpadSourceMessages(
  messages: MessageProjection[],
): ScratchpadRefreshSourceMessageInput[] {
  if (messages.length === 0) {
    return [];
  }

  return mergeCompactSourceMessages(messages.map(compactSourceMessage));
}

export function compactScratchpadWorklist(
  worklist: WorklistProjection,
  options: { summaryChars?: number; includeSummaries?: boolean } = {},
): ScratchpadRefreshWorklistInput {
  const summaryChars = options.summaryChars ?? MAX_WORKLIST_SUMMARY_CHARS;
  const includeSummaries = options.includeSummaries ?? true;
  return {
    modules: worklist.modules
      .filter((entry) => !entry.module.archived)
      .map((entry) => ({
        name: entry.module.name,
        tasks: entry.tasks.map((task) => ({
          title: task.title,
          ...(includeSummaries && task.summary.trim() !== ""
            ? { summary: truncateTextMiddle(task.summary, summaryChars) }
            : {}),
          status: task.status,
        })),
      })),
  };
}
