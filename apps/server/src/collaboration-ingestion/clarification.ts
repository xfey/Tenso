import type { ClarificationRoundRef, IdempotencyKey, MessageId } from "@tutti/shared/ids";
import type {
  MessageProjection,
  SendClarificationRoundMessagePayload,
  SendClarificationRoundMessageResponse,
  SubmitClarificationRoundPayload,
  SubmitClarificationRoundResponse,
} from "@tutti/shared/schemas/api";
import {
  readClarificationRoundProjection,
  readMessageProjectionById,
} from "../collaboration-state/index.js";
import type { Phase5ControlPlane } from "../control-plane/index.js";
import { clarificationInvalidates } from "../control-plane/invalidations.js";
import { executeIdempotentCommand } from "../server-shell/command-idempotency/index.js";
import type { HostProjectStore, SqliteDatabase } from "../store/index.js";
import type { ChatAssistantEnqueuer, TrustedCollaborationAuthor } from "./types.js";

type RoundCommandOptions = {
  store: HostProjectStore;
  controlPlane: Pick<
    Phase5ControlPlane,
    "sendClarificationRoundMessage" | "submitClarificationRound"
  >;
  roundId: ClarificationRoundRef;
  commandId: IdempotencyKey;
  now?: () => Date;
};

/** Browser and trusted platform input share command identity, mutation and write-once effects. */
export function ingestClarificationMessage(
  options: RoundCommandOptions & {
    payload: SendClarificationRoundMessagePayload;
    author: TrustedCollaborationAuthor;
    chatAssistant?: ChatAssistantEnqueuer;
    idempotencyContext?: unknown;
    afterCreate?: (tx: SqliteDatabase, message: MessageProjection) => void;
  },
): SendClarificationRoundMessageResponse {
  const execution = executeIdempotentCommand({
    db: options.store.db,
    command_id: options.commandId,
    command_name: "clarification.message.create",
    target_ref: options.roundId,
    payload: {
      body: options.payload.body,
      author_ref: options.author.account_ref,
      ...(options.author.kind === "development_operator"
        ? { author_kind: "development_operator" }
        : {}),
      ...(options.idempotencyContext === undefined
        ? {}
        : { ingestion_context: options.idempotencyContext }),
    },
    ...(options.now === undefined ? {} : { now: options.now }),
    execute: (tx) => {
      const result = options.controlPlane.sendClarificationRoundMessage(
        options.roundId,
        options.payload,
        options.author,
      );
      if (result.result?.message !== undefined) {
        options.afterCreate?.(tx, result.result.message);
        options.chatAssistant?.register(tx, result.result.message);
      }
      return result;
    },
  });
  const replayedMessage =
    execution.disposition.kind === "created" && execution.disposition.message_id !== undefined
      ? readMessageProjectionById(options.store.db, execution.disposition.message_id as MessageId)
      : null;
  const result =
    execution.result ?? (replayedMessage === null ? undefined : { message: replayedMessage });
  if (!execution.replayed && result?.message !== undefined)
    options.chatAssistant?.enqueue({ message: result.message });
  return {
    command_id: execution.command_id,
    disposition: execution.disposition,
    invalidates: clarificationInvalidates(options.roundId),
    ...(result === undefined ? {} : { result }),
  };
}

export function submitClarificationAnswers(
  options: RoundCommandOptions & {
    payload: SubmitClarificationRoundPayload;
  },
): SubmitClarificationRoundResponse {
  const execution = executeIdempotentCommand({
    db: options.store.db,
    command_id: options.commandId,
    command_name: "clarification.round.submit",
    target_ref: options.roundId,
    payload: options.payload,
    ...(options.now === undefined ? {} : { now: options.now }),
    execute: () =>
      options.controlPlane.submitClarificationRound(
        options.roundId,
        options.payload,
        options.commandId,
      ),
  });
  const round =
    execution.disposition.kind === "accepted" || execution.disposition.kind === "already_submitted"
      ? readClarificationRoundProjection(options.store.db, options.roundId)
      : null;
  const result = execution.result ?? (round === null ? undefined : { round });
  return {
    command_id: execution.command_id,
    disposition: execution.disposition,
    invalidates: clarificationInvalidates(options.roundId),
    ...(result === undefined ? {} : { result }),
  };
}
