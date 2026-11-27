import type { ClarificationRoundRef, TaskId } from "@tutti/shared/ids";
import type { MessageProjection } from "@tutti/shared/schemas/api";
import {
  readActiveClarificationProjection,
  readClarificationRoundMessagesWindow,
  readMainChatMessageWindow,
  readTaskProjection,
} from "../collaboration-state/index.js";
import { readCommunicationLanguage } from "../collaboration-state/communication-language.js";
import { createLanguageContext, messageLanguageEvidence } from "../communication-language/index.js";
import type { SqliteDatabase } from "../store/index.js";

/** Shared scope boundary for model inheritance and pre-call static notices. */
export function chatLanguagePreference(db: SqliteDatabase, trigger: MessageProjection) {
  if (trigger.scope.kind === "main_chat") return readCommunicationLanguage(db);
  const active = readActiveClarificationProjection(db);
  // Never borrow a newer project-wide preference for a task/compile round.
  if (active.state !== "active" || active.round.id !== trigger.scope.clarification_round_ref)
    return null;
  const owner = active.thread.owner;
  const task = owner.kind === "task" ? readTaskProjection(db, owner.task_id as TaskId) : null;
  const workflowRef =
    owner.kind === "task_compile" ? owner.workflow_ref : task?.created_from_workflow_ref;
  return (
    (task === null ? null : readCommunicationLanguage(db, { kind: "task", ref: task.id })) ??
    (workflowRef === undefined
      ? null
      : readCommunicationLanguage(db, { kind: "workflow", ref: workflowRef }))
  );
}

/** Same compact scope as Q&A, never boundary-after main chat for a round. */
export function chatLanguageContext(
  db: SqliteDatabase,
  trigger: MessageProjection,
  limits: { mainChat: number; round: number },
) {
  const inherited = chatLanguagePreference(db, trigger);
  let messages: MessageProjection[];
  if (trigger.scope.kind === "main_chat") {
    messages = readMainChatMessageWindow(db, { limit: limits.mainChat }).items;
  } else {
    messages =
      readClarificationRoundMessagesWindow(
        db,
        trigger.scope.clarification_round_ref as ClarificationRoundRef,
        {
          anchor: "start",
          limit: limits.round,
        },
      )?.items ?? [];
  }
  return createLanguageContext({
    scope: "reply",
    inherited,
    messages: [
      ...messages.filter(
        (message) =>
          message.created_at < trigger.created_at ||
          (message.created_at === trigger.created_at && message.id < trigger.id),
      ),
      trigger,
    ].map(messageLanguageEvidence),
  });
}
