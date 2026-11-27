import type { IdempotencyKey, MessageId } from "@tutti/shared/ids";
import type {
  MessageCreatedEventPayload,
  MessageProjection,
  SendMainChatMessageDisposition,
  SendMainChatMessagePayload,
  SendMainChatMessageResponse,
  SendMainChatMessageResult,
} from "@tutti/shared/schemas/api";

import { createMainChatMessage, readMessageProjectionById } from "../collaboration-state/index.js";
import type { HostProjectStore } from "../store/index.js";
import type { SqliteDatabase } from "../store/index.js";
import { executeIdempotentCommand } from "../server-shell/command-idempotency/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";

import { mainChatIngestionInvalidates } from "./invalidations.js";
import type {
  ChatAssistantEnqueuer,
  ScratchpadSourceNotifier,
  TrustedCollaborationAuthor,
} from "./types.js";

export type MainChatMessageMaterialization =
  | {
      kind: "message";
      body: string;
      refs?: MessageProjection["refs"];
    }
  | {
      kind: "rejected";
      disposition: { kind: "artifact_changed" } | { kind: "artifact_unavailable" };
    };

export type IngestMainChatMessageOptions = {
  store: HostProjectStore;
  events: WorkspaceEventBus;
  commandId: IdempotencyKey;
  payload: SendMainChatMessagePayload;
  author: TrustedCollaborationAuthor;
  materialize: () => MainChatMessageMaterialization;
  scratchpadSource?: ScratchpadSourceNotifier;
  chatAssistant?: ChatAssistantEnqueuer;
  idempotencyContext?: unknown;
  afterCreate?: (tx: SqliteDatabase, message: MessageProjection) => void;
  now?: () => Date;
};

export function ingestMainChatMessage(
  options: IngestMainChatMessageOptions,
): SendMainChatMessageResponse {
  const execution = executeIdempotentCommand<
    SendMainChatMessageDisposition,
    SendMainChatMessageResult
  >({
    db: options.store.db,
    command_id: options.commandId,
    command_name: "messages.create",
    target_ref: "main_chat",
    payload: {
      ...options.payload,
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
      const materialized = options.materialize();
      if (materialized.kind === "rejected") {
        return { disposition: materialized.disposition };
      }
      const message = createMainChatMessage(tx, {
        body: materialized.body,
        author: {
          kind: options.author.kind === "development_operator" ? "system" : "human",
          ref: options.author.account_ref,
          display_name: options.author.display_name,
          ...(options.author.avatar === undefined ? {} : { avatar: options.author.avatar }),
        },
        ...(options.author.kind === "development_operator"
          ? { refs: { ...materialized.refs, development_operator: true as const } }
          : materialized.refs === undefined
            ? {}
            : { refs: materialized.refs }),
        ...(options.now === undefined ? {} : { now: options.now }),
      });
      options.afterCreate?.(tx, message);
      options.chatAssistant?.register(tx, message);
      return {
        disposition: { kind: "created", message_id: message.id },
        result: { message },
      };
    },
  });
  const replayedMessage =
    execution.result === undefined &&
    execution.disposition.kind === "created" &&
    execution.disposition.message_id !== undefined
      ? readMessageProjectionById(options.store.db, execution.disposition.message_id as MessageId)
      : null;
  const result =
    execution.result ?? (replayedMessage === null ? undefined : { message: replayedMessage });
  const invalidates = mainChatIngestionInvalidates();
  const response: SendMainChatMessageResponse = {
    command_id: execution.command_id,
    disposition: execution.disposition,
    ...(execution.disposition.kind === "created" ? { invalidates } : {}),
  };
  if (result !== undefined) {
    response.result = result;
  }
  if (!execution.replayed && result !== undefined) {
    options.events.publish<MessageCreatedEventPayload>({
      event_type: "message.created",
      payload: { message: result.message },
      invalidates,
    });
    options.scratchpadSource?.notify(result.message);
    options.chatAssistant?.enqueue({ message: result.message });
  }

  return response;
}
