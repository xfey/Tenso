import { createHash } from "node:crypto";

import type { ClarificationRoundRef, IdempotencyKey, MessageId } from "@tutti/shared/ids";
import type { MessageProjection } from "@tutti/shared/schemas/api";
import type {
  IntegrationDeliveryDisposition,
  TrustedConversationSourceIngestionCommand,
} from "@tutti/shared/schemas/internal";
import {
  INTEGRATION_CONVERSATION_SOURCE_TUNNEL_PATH,
  isTrustedConversationSourceIngestionCommand,
} from "@tutti/shared/schemas/internal";

import type { HostProjectStore, SqliteDatabase } from "../store/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";

import { ingestMainChatMessage } from "./main-chat.js";
import { ingestClarificationMessage } from "./clarification.js";
import type { Phase5ControlPlane } from "../control-plane/index.js";
import type { ChatAssistantEnqueuer, ScratchpadSourceNotifier } from "./types.js";
import { captureReplyContext } from "./reply-context.js";

export const TRUSTED_INTEGRATION_INGESTION_PATH = INTEGRATION_CONVERSATION_SOURCE_TUNNEL_PATH;

type ExternalSourceMappingRow = {
  message_id: MessageId;
};

export type IngestTrustedConversationSourceOptions = {
  store: HostProjectStore;
  events: WorkspaceEventBus;
  command: TrustedConversationSourceIngestionCommand;
  controlPlane?: Pick<
    Phase5ControlPlane,
    "sendClarificationRoundMessage" | "submitClarificationRound"
  >;
  scratchpadSource?: ScratchpadSourceNotifier;
  chatAssistant?: ChatAssistantEnqueuer;
  now?: () => Date;
  logger?: { info: (fields: Record<string, unknown>, message: string) => void };
};

function sha256Text(value: string): string {
  return `sha256:${createHash("sha256").update(value, "utf8").digest("hex")}`;
}

function readExternalSourceMapping(
  db: SqliteDatabase,
  command: TrustedConversationSourceIngestionCommand,
): ExternalSourceMappingRow | null {
  const installation = command.source.locator.conversation.installation;
  return (
    db
      .prepare<[string, string, string], ExternalSourceMappingRow>(
        `
          SELECT message_id
          FROM external_source_mappings
          WHERE platform = ?
            AND installation_ref = ?
            AND external_message_ref = ?
        `,
      )
      .get(
        installation.platform,
        installation.installation_ref,
        command.source.locator.message_ref,
      ) ?? null
  );
}

function insertExternalSourceEvidence(
  tx: SqliteDatabase,
  command: TrustedConversationSourceIngestionCommand,
  message: MessageProjection,
): void {
  const source = command.source;
  const installation = source.locator.conversation.installation;
  const acceptedAt = message.created_at;
  const contentSha256 = sha256Text(source.content.text);
  tx.prepare<
    [
      string,
      string,
      string,
      string | null,
      string | null,
      string,
      MessageId,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
    ]
  >(
    `
      INSERT INTO external_source_mappings (
        platform,
        installation_ref,
        conversation_ref,
        thread_ref,
        parent_message_ref,
        external_message_ref,
        message_id,
        binding_ref,
        receipt_key,
        external_subject_ref,
        author_account_ref,
        author_display_name,
        external_created_at,
        accepted_at,
        initial_revision_ref,
        initial_observed_at,
        content_sha256,
        adapter_version,
        latest_revision_ref,
        latest_external_updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
  ).run(
    installation.platform,
    installation.installation_ref,
    source.locator.conversation.conversation_ref,
    source.locator.conversation.thread_ref ?? null,
    source.locator.conversation.parent_message_ref ?? null,
    source.locator.message_ref,
    message.id as MessageId,
    command.binding_ref,
    command.receipt.receipt_key,
    source.author.external_subject.subject_ref,
    source.author.account_ref,
    source.author.display_name,
    source.external_created_at,
    acceptedAt,
    source.revision_ref,
    source.observed_at,
    contentSha256,
    source.adapter_version,
    source.revision_ref,
    source.external_created_at,
  );
  tx.prepare<[string, string, string, string, string, string, string, string]>(
    `
      INSERT INTO external_source_revision_observations (
        platform,
        installation_ref,
        external_message_ref,
        revision_ref,
        observation_kind,
        content_sha256,
        external_updated_at,
        observed_at,
        adapter_version
      )
      VALUES (?, ?, ?, ?, 'created', ?, ?, ?, ?)
    `,
  ).run(
    installation.platform,
    installation.installation_ref,
    source.locator.message_ref,
    source.revision_ref,
    contentSha256,
    source.external_created_at,
    source.observed_at,
    source.adapter_version,
  );
}

export function ingestTrustedConversationSource(
  options: IngestTrustedConversationSourceOptions,
): IntegrationDeliveryDisposition {
  if (!isTrustedConversationSourceIngestionCommand(options.command)) {
    return { kind: "invalid", reason_code: "trusted_command_invalid" };
  }

  const existing = readExternalSourceMapping(options.store.db, options.command);
  if (existing !== null) {
    return { kind: "duplicate", message_id: existing.message_id };
  }

  const source = options.command.source;
  if (source.attachments.length > 0) {
    return { kind: "unsupported", reason_code: "attachments_unsupported" };
  }
  if (source.content.text.length > 100_000) {
    return { kind: "unsupported", reason_code: "message_too_long" };
  }

  if (options.command.clarification_round_ref !== undefined) {
    if (options.controlPlane === undefined)
      return {
        kind: "host_incompatible",
        retryable: true,
        reason_code: "integration_clarification_unsupported",
      };
    // Feishu replies may automatically mention Tenso. Directed round input is an
    // answer, not an implicit Q&A request; retain its text but omit the assistant.
    // Browser round composers and ordinary main-chat mentions keep their own path.
    const response = ingestClarificationMessage({
      store: options.store,
      controlPlane: options.controlPlane,
      commandId: options.command.command_id as IdempotencyKey,
      roundId: options.command.clarification_round_ref as ClarificationRoundRef,
      payload: { body: source.content.text },
      author: {
        ...(options.command.actor.kind === "bot" ? { kind: "development_operator" as const } : {}),
        account_ref: options.command.actor.account_ref,
        display_name: options.command.actor.display_name,
      },
      idempotencyContext: {
        binding_ref: options.command.binding_ref,
        external_message_ref: source.locator.message_ref,
      },
      afterCreate: (tx, message) => insertExternalSourceEvidence(tx, options.command, message),
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    if (response.disposition.kind === "created" && response.result?.message !== undefined)
      return { kind: "created", message_id: response.result.message.id };
    if (response.disposition.kind === "interrupted")
      return { kind: "host_unavailable", retryable: true, reason_code: "command_interrupted" };
    return { kind: "invalid", reason_code: `clarification_${response.disposition.kind}` };
  }

  const response = ingestMainChatMessage({
    store: options.store,
    events: options.events,
    commandId: options.command.command_id as IdempotencyKey,
    payload: { body: source.content.text },
    author: {
      ...(options.command.actor.kind === "bot" ? { kind: "development_operator" as const } : {}),
      account_ref: options.command.actor.account_ref,
      display_name: options.command.actor.display_name,
    },
    materialize: () => {
      const reply = captureReplyContext(options.store.db, options.command);
      return {
        kind: "message",
        body: source.content.text,
        ...(source.external_references === undefined && reply === undefined
          ? {}
          : {
              refs: {
                ...(source.external_references === undefined
                  ? {}
                  : { external_references: source.external_references }),
                ...(reply === undefined ? {} : { reply_context: reply }),
              },
            }),
      };
    },
    idempotencyContext: {
      kind: "external_conversation_source",
      platform: source.locator.conversation.installation.platform,
      installation_ref: source.locator.conversation.installation.installation_ref,
      external_message_ref: source.locator.message_ref,
      binding_ref: options.command.binding_ref,
      receipt_key: options.command.receipt.receipt_key,
      ...(options.command.actor.kind === "bot" ? { actor_kind: "bot" } : {}),
      ...(source.external_references === undefined
        ? {}
        : { external_references: source.external_references }),
    },
    afterCreate: (tx, message) => insertExternalSourceEvidence(tx, options.command, message),
    ...(options.scratchpadSource === undefined
      ? {}
      : { scratchpadSource: options.scratchpadSource }),
    ...(options.chatAssistant === undefined ? {} : { chatAssistant: options.chatAssistant }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  if (response.disposition.kind === "interrupted") {
    return {
      kind: "host_unavailable",
      retryable: true,
      reason_code: "command_interrupted",
    };
  }
  if (response.disposition.kind !== "created") {
    return { kind: "invalid", reason_code: "main_chat_ingestion_rejected" };
  }
  const messageId = response.disposition.message_id ?? response.result?.message.id;
  try {
    options.logger?.info(
      {
        stage: "integration_source_accepted",
        command_id: options.command.command_id,
        receipt_key: options.command.receipt.receipt_key,
        binding_ref: options.command.binding_ref,
        message_id: messageId,
        adapter_version: source.adapter_version,
        reply_resolution: response.result?.message.refs?.reply_context?.status ?? "none",
        reference_count: source.external_references?.length ?? 0,
      },
      "Integration conversation source accepted",
    );
  } catch {
    /* Logging must not turn a committed source into a failed delivery. */
  }
  return messageId === undefined
    ? { kind: "invalid", reason_code: "message_identity_missing" }
    : { kind: "created", message_id: messageId };
}
