import type { MessageId } from "@tutti/shared/ids";

import { readMessageProjectionById } from "../collaboration-state/index.js";
import type { SqliteDatabase } from "../store/index.js";
import type { PromptSourceMessage } from "./task-source-context-types.js";
import { messageAuthorNameForModel, messageTextForModel } from "../collaboration-state/message-context.js";

export type TaskSourceMessageRef = {
  message_id: string;
};

function promptSourceMessage(
  db: SqliteDatabase,
  source: TaskSourceMessageRef,
): PromptSourceMessage {
  const message = readMessageProjectionById(db, source.message_id as MessageId);
  if (message === null) {
    throw new Error("Task source message is unavailable");
  }
  if (message.scope.kind !== "main_chat") {
    throw new Error("Task source message is outside main chat");
  }

  if (
    message.message_kind === "user_text" &&
    (message.author.kind === "human" ||
      (message.author.kind === "system" && message.refs?.development_operator === true))
  ) {
    const displayName = message.author.display_name?.trim();
    return {
      role: message.refs?.development_operator === true ? "operator" : "human",
      ...(displayName === undefined || displayName === ""
        ? {}
        : { author_display_name: displayName }),
      text: messageTextForModel(message),
      ...(message.refs?.external_references === undefined
        ? {}
        : {
            external_references: message.refs.external_references.map((reference) => ({
              ...reference,
            })),
          }),
    };
  }

  if (message.message_kind === "agent_text" && message.author.kind === "agent") {
    const displayName = messageAuthorNameForModel(message);
    return {
      role: "assistant",
      ...(displayName === undefined ? {} : { author_display_name: displayName }),
      text: messageTextForModel(message),
    };
  }

  throw new Error("Task source message has an unsupported kind or author");
}

export function materializePromptSourceMessages(
  db: SqliteDatabase,
  sources: TaskSourceMessageRef[],
): PromptSourceMessage[] {
  return sources.map((source) => promptSourceMessage(db, source));
}
