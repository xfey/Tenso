import { createHash } from "node:crypto";

import type { IdempotencyKey } from "@tutti/shared/ids";
import type { UploadReferenceFilePayload } from "@tutti/shared/schemas/api";
import type {
  IntegrationDeliveryDisposition,
  TrustedReferenceAttachmentIngestionCommand,
} from "@tutti/shared/schemas/internal";
import {
  INTEGRATION_REFERENCE_ATTACHMENT_TUNNEL_PATH,
  isTrustedReferenceAttachmentIngestionCommand,
} from "@tutti/shared/schemas/internal";

import type { HostProjectStore } from "../store/index.js";
import type { MessageProjection, ReferenceFileProjection } from "@tutti/shared/schemas/api";
import type { SqliteDatabase } from "../store/index.js";
import {
  decideCommandIdempotencyReplay,
  readCommandIdempotencyRecord,
} from "../server-shell/command-idempotency/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";

import {
  ingestReferenceFile,
  REFERENCE_FILE_INGESTION_COMMAND_NAME,
  REFERENCE_FILE_INGESTION_TARGET_REF,
} from "./reference-files.js";
import type { ReferenceSummaryStarter, ScratchpadSourceNotifier } from "./types.js";

export const TRUSTED_INTEGRATION_REFERENCE_ATTACHMENT_PATH =
  INTEGRATION_REFERENCE_ATTACHMENT_TUNNEL_PATH;

export type ResolvedReferenceAttachmentContent = {
  content: Buffer;
  complete: () => Promise<void>;
  abort: () => Promise<void>;
};

export type IngestTrustedReferenceAttachmentOptions = {
  store: HostProjectStore;
  workspaceRoot: string;
  events: WorkspaceEventBus;
  command: TrustedReferenceAttachmentIngestionCommand;
  resolveContent: () => Promise<ResolvedReferenceAttachmentContent>;
  scratchpadSource?: ScratchpadSourceNotifier;
  referenceSummaries?: ReferenceSummaryStarter;
  now?: () => Date;
};

function referencePayload(
  command: TrustedReferenceAttachmentIngestionCommand,
): UploadReferenceFilePayload {
  return {
    upload_id: command.staged_upload.upload_id,
    file_name: command.staged_upload.file_name,
    size_bytes: command.staged_upload.size_bytes,
    sha256: command.staged_upload.sha256,
    ...(command.staged_upload.media_type === undefined
      ? {}
      : { media_type: command.staged_upload.media_type }),
  };
}

function readExistingAttachmentMessage(
  db: SqliteDatabase,
  command: TrustedReferenceAttachmentIngestionCommand,
): string | null {
  const installation = command.source.locator.conversation.installation;
  return (
    db
      .prepare<[string, string, string], { message_id: string }>(
        `
          SELECT message_id
          FROM external_source_mappings
          WHERE platform = ?
            AND installation_ref = ?
            AND external_message_ref = ?
        `,
      )
      .get(installation.platform, installation.installation_ref, command.source.locator.message_ref)
      ?.message_id ?? null
  );
}

function insertAttachmentEvidence(
  tx: SqliteDatabase,
  command: TrustedReferenceAttachmentIngestionCommand,
  _file: ReferenceFileProjection,
  message: MessageProjection,
): void {
  const source = command.source;
  const installation = source.locator.conversation.installation;
  const contentSha256 = `sha256:${createHash("sha256")
    .update(source.attachment.attachment_ref, "utf8")
    .digest("hex")}`;
  tx.prepare<
    [
      string,
      string,
      string,
      string | null,
      string | null,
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
      string,
      string,
    ]
  >(
    `
      INSERT INTO external_source_mappings (
        platform, installation_ref, conversation_ref, thread_ref, parent_message_ref,
        external_message_ref, message_id, binding_ref, receipt_key, external_subject_ref,
        author_account_ref, author_display_name, external_created_at, accepted_at,
        initial_revision_ref, initial_observed_at, content_sha256, adapter_version,
        latest_revision_ref, latest_external_updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
  ).run(
    installation.platform,
    installation.installation_ref,
    source.locator.conversation.conversation_ref,
    source.locator.conversation.thread_ref ?? null,
    source.locator.conversation.parent_message_ref ?? null,
    source.locator.message_ref,
    message.id,
    command.binding_ref,
    command.receipt.receipt_key,
    source.author.external_subject.subject_ref,
    command.actor.account_ref,
    command.actor.display_name,
    source.external_created_at,
    message.created_at,
    command.receipt.external_event_ref,
    source.observed_at,
    contentSha256,
    source.adapter_version,
    command.receipt.external_event_ref,
    source.external_created_at,
  );
  tx.prepare<[string, string, string, string, string, string, string, string]>(
    `
      INSERT INTO external_source_revision_observations (
        platform, installation_ref, external_message_ref, revision_ref, observation_kind,
        content_sha256, external_updated_at, observed_at, adapter_version
      ) VALUES (?, ?, ?, ?, 'created', ?, ?, ?, ?)
    `,
  ).run(
    installation.platform,
    installation.installation_ref,
    source.locator.message_ref,
    command.receipt.external_event_ref,
    contentSha256,
    source.external_created_at,
    source.observed_at,
    source.adapter_version,
  );
}

export async function ingestTrustedReferenceAttachment(
  options: IngestTrustedReferenceAttachmentOptions,
): Promise<IntegrationDeliveryDisposition> {
  if (!isTrustedReferenceAttachmentIngestionCommand(options.command)) {
    return { kind: "invalid", reason_code: "trusted_attachment_command_invalid" };
  }
  const existingMessageId = readExistingAttachmentMessage(options.store.db, options.command);
  if (existingMessageId !== null) {
    return { kind: "duplicate", message_id: existingMessageId };
  }
  const commandId = options.command.command_id as IdempotencyKey;
  const payload = referencePayload(options.command);
  const replay = decideCommandIdempotencyReplay(
    readCommandIdempotencyRecord(options.store.db, commandId),
    {
      command_name: REFERENCE_FILE_INGESTION_COMMAND_NAME,
      target_ref: REFERENCE_FILE_INGESTION_TARGET_REF,
      payload,
    },
  );
  if (replay.kind === "mismatch") {
    return { kind: "invalid", reason_code: "attachment_command_replay_mismatch" };
  }

  let staged: ResolvedReferenceAttachmentContent | undefined;
  try {
    if (replay.kind === "start") {
      try {
        staged = await options.resolveContent();
      } catch {
        return {
          kind: "host_unavailable",
          retryable: true,
          reason_code: "attachment_stage_unavailable",
        };
      }
    }
    const response = await ingestReferenceFile({
      store: options.store,
      workspaceRoot: options.workspaceRoot,
      events: options.events,
      commandId,
      payload,
      content: staged?.content,
      author: {
        account_ref: options.command.actor.account_ref,
        display_name: options.command.actor.display_name,
      },
      afterCreate: (tx, file, message) =>
        insertAttachmentEvidence(tx, options.command, file, message),
      ...(options.now === undefined ? {} : { now: options.now }),
      afterCommit: async () => {
        if (staged !== undefined) {
          await staged.complete();
          staged = undefined;
        }
      },
      ...(options.scratchpadSource === undefined
        ? {}
        : { scratchpadSource: options.scratchpadSource }),
      ...(options.referenceSummaries === undefined
        ? {}
        : { referenceSummaries: options.referenceSummaries }),
    });
    if (response.disposition.kind === "interrupted") {
      return {
        kind: "host_unavailable",
        retryable: true,
        reason_code: "command_interrupted",
      };
    }
    const messageId = response.result?.message.id;
    if (messageId === undefined) {
      return { kind: "invalid", reason_code: "attachment_message_identity_missing" };
    }
    return replay.kind === "start"
      ? { kind: "created", message_id: messageId }
      : { kind: "duplicate", message_id: messageId };
  } catch {
    if (staged !== undefined) {
      await staged.abort();
    }
    return { kind: "invalid", reason_code: "reference_attachment_rejected" };
  }
}
