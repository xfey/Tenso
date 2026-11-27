import type { MessageId } from "@tutti/shared/ids";
import type { MessageProjection } from "@tutti/shared/schemas/api";
import type { TrustedConversationSourceIngestionCommand } from "@tutti/shared/schemas/internal";
import { redactText } from "@tutti/shared/utils";
import { readMessageProjectionById } from "../collaboration-state/index.js";
import { externalReferenceMessageContext } from "../reference-access/message-context.js";
import type { SqliteDatabase } from "../store/index.js";

type ReplyContext = NonNullable<NonNullable<MessageProjection["refs"]>["reply_context"]>;

/** Capture only an already observed direct parent in this exact binding.
 * No root/thread guessing, remote history request, recursive quote or late backfill.
 */
export function captureReplyContext(
  db: SqliteDatabase,
  command: TrustedConversationSourceIngestionCommand,
): ReplyContext | undefined {
  const conversation = command.source.locator.conversation;
  if (conversation.parent_message_ref === undefined) return undefined;
  const row = db
    .prepare<[string, string, string, string, string], { message_id: MessageId }>(
      `
    SELECT message_id FROM external_source_mappings
    WHERE platform = ? AND installation_ref = ? AND conversation_ref = ?
      AND binding_ref = ? AND external_message_ref = ?
  `,
    )
    .get(
      conversation.installation.platform,
      conversation.installation.installation_ref,
      conversation.conversation_ref,
      command.binding_ref,
      conversation.parent_message_ref,
    );
  const parent = row === undefined ? null : readMessageProjectionById(db, row.message_id);
  if (parent === null || parent.scope.kind !== "main_chat")
    return { status: "unavailable", reason_code: "parent_not_observed_in_binding" };
  const text = redactText(parent.body);
  return {
    status: "resolved",
    message_id: parent.id,
    role:
      parent.refs?.development_operator === true
        ? "operator"
        : parent.author.kind === "agent"
          ? "tutti"
          : parent.author.kind,
    text: text.slice(0, 2_000),
    truncated: text.length > 2_000,
    // Do not recursively inherit an ancestor's hints from a reply to another reply.
    external_reference_sources:
      externalReferenceMessageContext({
        ...(parent.refs?.external_references === undefined
          ? {}
          : { external_references: parent.refs.external_references }),
        ...(parent.refs?.external_reference_reads === undefined
          ? {}
          : { external_reference_reads: parent.refs.external_reference_reads }),
      }).external_reference_sources ?? [],
  };
}
