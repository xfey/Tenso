import type { ClarificationRoundRef, IdempotencyKey } from "@tutti/shared/ids";
import type {
  ClarificationChangedEventPayload,
  MessageCreatedEventPayload,
  SendClarificationRoundMessageDisposition,
  SendClarificationRoundMessagePayload,
  SendClarificationRoundMessageResult,
  SubmitClarificationRoundDisposition,
  SubmitClarificationRoundPayload,
  SubmitClarificationRoundResult,
} from "@tutti/shared/schemas/api";

import {
  createClarificationRoundMessage,
  readActiveClarificationProjection,
  readClarificationAnswerRevision,
  submitClarificationRound,
} from "../collaboration-state/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import { withHostStoreTransaction, type HostProjectStore } from "../store/index.js";
import { enqueueControlPlaneIntent } from "./dispatch-intents.js";
import { clarificationInvalidates } from "./invalidations.js";
import type { ControlPlaneCommandResult } from "./types.js";
import type { TrustedCollaborationAuthor } from "../collaboration-ingestion/types.js";

export function runSendClarificationRoundMessage(options: {
  store: HostProjectStore;
  events: WorkspaceEventBus;
  roundId: ClarificationRoundRef;
  payload: SendClarificationRoundMessagePayload;
  author: TrustedCollaborationAuthor;
  now: () => Date;
}): ControlPlaneCommandResult<
  SendClarificationRoundMessageDisposition,
  SendClarificationRoundMessageResult
> {
  const active = readActiveClarificationProjection(options.store.db);
  if (active.state === "none") {
    return { disposition: { kind: "chain_closed" } };
  }
  if (active.round.id !== options.roundId || active.round.status !== "writable") {
    return {
      disposition: {
        kind: "stale_round",
        current_round_id: active.round.id,
      },
    };
  }

  const message = createClarificationRoundMessage(options.store.db, {
    round_id: options.roundId,
    body: options.payload.body,
    author: {
      kind: options.author.kind === "development_operator" ? "system" : "human",
      ref: options.author.account_ref,
      display_name: options.author.display_name,
      ...(options.author.avatar === undefined ? {} : { avatar: options.author.avatar }),
    },
    ...(options.author.kind === "development_operator"
      ? { refs: { development_operator: true as const } }
      : {}),
    now: options.now,
  });
  options.events.publish<MessageCreatedEventPayload>({
    event_type: "message.created",
    payload: { message },
    invalidates: clarificationInvalidates(options.roundId, active.thread.id),
  });
  options.events.publish<ClarificationChangedEventPayload>({
    event_type: "clarification.changed",
    payload: {
      reason: "round_message_created",
      thread_id: active.thread.id,
      round_id: options.roundId,
    },
    invalidates: clarificationInvalidates(options.roundId, active.thread.id),
  });

  return {
    disposition: { kind: "created", message_id: message.id },
    result: { message },
  };
}

export function runSubmitClarificationRound(options: {
  store: HostProjectStore;
  events: WorkspaceEventBus;
  roundId: ClarificationRoundRef;
  payload: SubmitClarificationRoundPayload;
  commandId: IdempotencyKey;
  now: () => Date;
  wakeIntentDispatcher: () => void;
}): ControlPlaneCommandResult<SubmitClarificationRoundDisposition, SubmitClarificationRoundResult> {
  const active = readActiveClarificationProjection(options.store.db);
  if (active.state === "none") {
    return { disposition: { kind: "chain_closed" } };
  }
  if (active.round.id !== options.roundId) {
    return {
      disposition: {
        kind: "stale_round",
        current_round_id: active.round.id,
      },
    };
  }
  if (active.round.status === "sealed") {
    return {
      disposition: {
        kind: "already_submitted",
        successor_status: active.round.successor_status,
        ...(active.round.successor_ref === undefined
          ? {}
          : { successor_ref: active.round.successor_ref }),
      },
      result: { round: active.round },
    };
  }

  const answerRevision = readClarificationAnswerRevision(options.store.db, options.roundId);
  if (
    options.payload.expected_answer_revision !== undefined &&
    options.payload.expected_answer_revision !== answerRevision
  ) {
    return { disposition: { kind: "answers_changed", current_answer_revision: answerRevision } };
  }
  if (answerRevision === 0) return { disposition: { kind: "no_answers" } };

  const sealed = withHostStoreTransaction(options.store.db, (tx) => {
    const submitted = submitClarificationRound(tx, {
      round_id: options.roundId,
      accepted_command_id: options.commandId,
      now: options.now,
    });
    if (submitted !== null) {
      enqueueClarificationSuccessorIntent(tx, {
        owner: active.thread.owner,
        roundId: options.roundId,
        now: options.now,
      });
    }
    return submitted;
  });
  if (sealed === null) {
    return { disposition: { kind: "chain_closed" } };
  }
  options.events.publish<ClarificationChangedEventPayload>({
    event_type: "clarification.changed",
    payload: {
      reason: "round_submitted",
      thread_id: active.thread.id,
      round_id: options.roundId,
    },
    invalidates: clarificationInvalidates(options.roundId, active.thread.id),
  });

  options.wakeIntentDispatcher();

  return {
    disposition: { kind: "accepted" },
    result: {
      round: sealed,
      materialization: {
        status: "queued",
      },
    },
  };
}

export function enqueueClarificationSuccessorIntent(
  db: HostProjectStore["db"],
  input: {
    owner: { kind: "task_compile"; workflow_ref: string } | { kind: "task"; task_id: string };
    roundId: ClarificationRoundRef;
    now: () => Date;
  },
) {
  const kind =
    input.owner.kind === "task_compile" ? "task_compile_continuation" : "task_bound_follow_up";
  return enqueueControlPlaneIntent(db, {
    kind,
    ownerKind: "clarification_round",
    ownerRef: input.roundId,
    dedupeKey: `${kind}:${input.roundId}`,
    lane: "foreground",
    priority: 20,
    now: input.now,
  });
}
