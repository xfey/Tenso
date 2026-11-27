import type {
  ClarificationRoundRef,
  ClarificationThreadRef,
  MessageId,
  TaskId,
  WorkflowInvocationRef,
} from "@tutti/shared/ids";
import { clarificationAnswerRole } from "@tutti/shared/utils";

import {
  readSubmittedClarificationMessages,
  readClarificationRoundProjection,
  readClarificationRoundsForThread,
  readTaskDetailProjection,
  readTaskRunResultsPage,
} from "../collaboration-state/index.js";
import type { HostProjectStore } from "../store/index.js";
import { toDomainRunLineage } from "./run-lineage.js";
import type { RunContinuationContext } from "./types.js";
import type { FollowUpCheckWorkflowInput } from "./workflows/index.js";

const CONTINUATION_CLARIFICATION_MESSAGE_LIMIT = 200;

export function readFollowUpCheckInputFromStore(input: {
  db: HostProjectStore["db"];
  workflow_ref: WorkflowInvocationRef;
  task_id: TaskId;
  thread_id: string;
  round_id: ClarificationRoundRef;
}):
  | { kind: "ready"; input: FollowUpCheckWorkflowInput }
  | { kind: "unavailable" }
  | { kind: "invalid"; summary: string } {
  const taskDetail = readTaskDetailProjection(input.db, input.task_id);
  const round = readClarificationRoundProjection(input.db, input.round_id);
  const latestRunResult = readTaskRunResultsPage(input.db, input.task_id, {
    limit: 1,
  })?.items[0];
  if (taskDetail === null || round === null || latestRunResult === undefined) {
    return { kind: "unavailable" };
  }
  if (latestRunResult.result_kind !== "needs_human") {
    return {
      kind: "invalid",
      summary: `Task-bound follow-up requires the latest Run result to be needs_human, but the latest result is ${latestRunResult.result_kind}.`,
    };
  }

  return {
    kind: "ready",
    input: {
      workflow_ref: input.workflow_ref,
      task_id: input.task_id,
      task_detail: taskDetail,
      clarification_thread_ref: input.thread_id as ClarificationThreadRef,
      clarification_round_ref: input.round_id,
      clarification_request_payload: round.request_payload,
      submitted_message_refs: (round.submitted_message_refs ?? []) as MessageId[],
      round_messages: readSubmittedClarificationMessages(input.db, input.round_id),
      latest_run_result: latestRunResult,
      run_lineage: toDomainRunLineage(latestRunResult.run_lineage),
    },
  };
}

export function readRunContinuationContextFromStore(input: {
  db: HostProjectStore["db"];
  task_id: TaskId;
  thread_id: string;
  round_id: ClarificationRoundRef;
  follow_up_check_summary?: string;
}): RunContinuationContext | null {
  const latestRunResult = readTaskRunResultsPage(input.db, input.task_id, {
    limit: 1,
  })?.items[0];
  const currentRound = readClarificationRoundProjection(input.db, input.round_id);
  if (
    latestRunResult === undefined ||
    latestRunResult.result_kind !== "needs_human" ||
    currentRound === null
  ) {
    return null;
  }

  const rounds = readClarificationRoundsForThread(
    input.db,
    input.thread_id as ClarificationThreadRef,
    { throughRoundIndex: currentRound.round_index },
  ).filter((round) => round.status === "sealed");
  if (rounds.length === 0) {
    return null;
  }

  let messagesTruncated = false;
  const resolvedRounds = rounds.map((round) => {
    const submitted = readSubmittedClarificationMessages(
      input.db,
      round.id as ClarificationRoundRef,
    ).filter((message) => clarificationAnswerRole(message) !== null);
    if (submitted.length > CONTINUATION_CLARIFICATION_MESSAGE_LIMIT) messagesTruncated = true;
    const answerMessages = submitted
      .slice(0, CONTINUATION_CLARIFICATION_MESSAGE_LIMIT)
      .map((message) => ({
        author: message.author,
        role: clarificationAnswerRole(message)!,
        text: message.body,
        created_at: message.created_at,
      }));

    return {
      request_payload: round.request_payload,
      answer_messages: answerMessages,
    };
  });

  const firstRequestPayload = resolvedRounds[0]?.request_payload ?? currentRound.request_payload;
  const followUpSummary =
    input.follow_up_check_summary !== undefined && input.follow_up_check_summary.trim() !== ""
      ? input.follow_up_check_summary
      : "Follow-up accepted.";

  return {
    previous_run: {
      summary: latestRunResult.summary,
      clarification_request_payload: firstRequestPayload,
    },
    clarification: {
      resolved_rounds: resolvedRounds,
      messages_truncated: messagesTruncated,
    },
    follow_up_check: {
      decision: "resume",
      summary: followUpSummary,
    },
  };
}
