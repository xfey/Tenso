import type {
  ClarificationRoundRef,
  ClarificationThreadRef,
  MessageId,
  WorkflowInvocationRef,
} from "@tutti/shared/ids";
import { clarificationAnswerRole } from "@tutti/shared/utils";

import {
  readActiveClarificationProjection,
  readClarificationRoundProjection,
  readClarificationRoundsForThread,
  readMessageProjectionById,
  readTaskCompileClarificationRoundsByWorkflowRef,
} from "../collaboration-state/index.js";
import type { HostProjectStore } from "../store/index.js";
import { messageAuthorNameForModel } from "../collaboration-state/message-context.js";
import type {
  TaskCompilePromptClarificationMessage,
  TaskCompileWorkflowInput,
} from "./workflows/index.js";

function answerMessage(
  store: HostProjectStore,
  messageId: string,
  roundId: ClarificationRoundRef,
): TaskCompilePromptClarificationMessage | null {
  const message = readMessageProjectionById(store.db, messageId as MessageId);
  if (
    message === null ||
    message.scope.kind !== "clarification_round" ||
    message.scope.clarification_round_ref !== roundId ||
    (message.message_kind !== "user_text" && message.message_kind !== "agent_text")
  ) {
    return null;
  }

  const role =
    message.author.kind === "agent" && message.message_kind === "agent_text"
      ? "assistant"
      : clarificationAnswerRole(message);
  if (role === null) return null;
  const displayName = messageAuthorNameForModel(message);
  return {
    role,
    ...(displayName !== undefined
      ? { author_display_name: displayName }
      : {}),
    text: message.body,
  };
}

export function readTaskCompileClarificationRounds(input: {
  store: HostProjectStore;
  workflowRef: WorkflowInvocationRef;
  throughRoundId: ClarificationRoundRef;
}): NonNullable<TaskCompileWorkflowInput["clarification_rounds"]> {
  const active = readActiveClarificationProjection(input.store.db);
  if (
    active.state !== "active" ||
    active.thread.owner.kind !== "task_compile" ||
    active.thread.owner.workflow_ref !== input.workflowRef ||
    active.round.id !== input.throughRoundId
  ) {
    throw new Error("Task Compile clarification owner does not match its pinned context");
  }
  const throughRound = readClarificationRoundProjection(input.store.db, input.throughRoundId);
  if (throughRound === null || throughRound.status !== "sealed") {
    throw new Error("Task Compile continuation requires a sealed clarification round");
  }

  const rounds = readClarificationRoundsForThread(
    input.store.db,
    throughRound.thread_id as ClarificationThreadRef,
    {
      throughRoundIndex: throughRound.round_index,
    },
  );
  return materializeTaskCompileClarificationRounds(input.store, rounds);
}

function materializeTaskCompileClarificationRounds(
  store: HostProjectStore,
  rounds: ReturnType<typeof readClarificationRoundsForThread>,
): NonNullable<TaskCompileWorkflowInput["clarification_rounds"]> {
  return rounds.map((round) => {
    if (round.status !== "sealed") {
      throw new Error("Task Compile clarification context cannot include a writable round");
    }
    const answerMessages = (round.submitted_message_refs ?? [])
      .filter(
        (messageId) =>
          messageId !== round.opening_message_id && messageId !== round.card_message_id,
      )
      .flatMap((messageId) => {
        const mapped = answerMessage(store, messageId, round.id as ClarificationRoundRef);
        return mapped === null ? [] : [mapped];
      });
    return {
      request_payload: round.request_payload,
      answer_messages: answerMessages,
    };
  });
}

export function readCompletedTaskCompileClarificationRounds(input: {
  store: HostProjectStore;
  workflowRef: WorkflowInvocationRef;
}): NonNullable<TaskCompileWorkflowInput["clarification_rounds"]> {
  return materializeTaskCompileClarificationRounds(
    input.store,
    readTaskCompileClarificationRoundsByWorkflowRef(input.store.db, input.workflowRef),
  );
}
