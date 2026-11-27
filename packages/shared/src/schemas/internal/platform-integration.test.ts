import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import {
  createIdempotencyKey,
  createMessageId,
  createRelayAccountRef,
  createRelayProjectRef,
  createRelayUploadRef,
} from "../../ids/index.js";
import {
  ConversationIngestionEnvelopeSchema,
  IntegrationConversationBindingRequestSchema,
  IntegrationConversationBindingResponseSchema,
  FeishuSetupProjectionSchema,
  IntegrationConversationSourceDeliveryRequestSchema,
  IntegrationConversationSourceDeliveryResponseSchema,
  IntegrationReferenceAttachmentDeliveryRequestSchema,
  IntegrationReferenceAttachmentStageRequestSchema,
  IntegrationManagedReferenceDeliveryRequestSchema,
  IntegrationManagedReferenceDeliveryResponseSchema,
  IntegrationManagedReferenceStageRequestSchema,
  IntegrationApprovalDecisionDeliveryRequestSchema,
  IntegrationApprovalDecisionDeliveryResponseSchema,
  IntegrationDeliveryTunnelMetadataSchema,
  IntegrationDeliveryDispositionSchema,
  IntegrationOutboundAckRequestSchema,
  IntegrationOutboundClaimResponseSchema,
  PlatformOutboundHandoffResponseSchema,
  PlatformOutboundTextIntentSchema,
  RelayAuthorizedPlatformOutboundTextIntentSchema,
  TrustedConversationSourceIngestionCommandSchema,
  TrustedReferenceAttachmentIngestionCommandSchema,
  TrustedApprovalDecisionCommandSchema,
  TrustedIntegrationActorContextSchema,
  VerifiedAttachmentContentMetadataSchema,
  isConversationIngestionEnvelope,
  isIntegrationConversationBindingRequest,
  isIntegrationConversationBindingResponse,
  isIntegrationConversationSourceDeliveryRequest,
  isIntegrationReferenceAttachmentDeliveryRequest,
  isIntegrationReferenceAttachmentStageRequest,
  isIntegrationManagedReferenceDeliveryRequest,
  isIntegrationManagedReferenceDeliveryResponse,
  isIntegrationManagedReferenceStageRequest,
  isIntegrationApprovalDecisionDeliveryRequest,
  isIntegrationApprovalDecisionDeliveryResponse,
  isIntegrationOutboundAckRequest,
  isIntegrationOutboundClaimResponse,
  isPlatformOutboundHandoffResponse,
  isPlatformOutboundTextIntent,
  isRelayAuthorizedPlatformOutboundTextIntent,
  isTrustedConversationSourceIngestionCommand,
  isTrustedReferenceAttachmentIngestionCommand,
  isTrustedApprovalDecisionCommand,
} from "./index.js";

const installation = {
  platform: "feishu",
  installation_ref: "integration_installation_fixture",
};
const externalSubject = {
  installation,
  subject_kind: "human" as const,
  subject_ref: "open_id_fixture",
};
const locator = {
  conversation: {
    installation,
    conversation_ref: "chat_fixture",
    thread_ref: "thread_fixture",
  },
  message_ref: "message_fixture",
};

function makeSourceEnvelope(platform: "feishu" | "slack") {
  return {
    kind: "conversation_source" as const,
    receipt: {
      receipt_key: `receipt_${platform}`,
      installation: { ...installation, platform },
      external_event_ref: `event_${platform}`,
      event_kind: "conversation_source" as const,
      received_at: "2026-08-25T05:00:01.000Z",
      attempt: 1,
    },
    actor: {
      kind: "system" as const,
      purpose: "live_ingestion" as const,
      installation: { ...installation, platform },
      binding_ref: "binding_fixture",
      verified_at: "2026-08-25T05:00:01.000Z",
    },
    source: {
      locator: {
        ...locator,
        conversation: {
          ...locator.conversation,
          installation: { ...installation, platform },
        },
      },
      revision_ref: "revision_1",
      author: {
        account_ref: createRelayAccountRef(),
        display_name: "Ada",
        external_subject: {
          ...externalSubject,
          installation: { ...installation, platform },
        },
      },
      content: {
        kind: "text" as const,
        text: "Please ship the onboarding flow.",
        mentions: [],
      },
      attachments: [],
      external_created_at: "2026-08-25T05:00:00.000Z",
      observed_at: "2026-08-25T05:00:01.000Z",
      adapter_version: "2026-08-25",
    },
  };
}

function makeDeliveryRequest() {
  const sourceEnvelope = makeSourceEnvelope("feishu");
  return {
    protocol_version: 2 as const,
    command_id: createIdempotencyKey(),
    relay_project_ref: createRelayProjectRef(),
    binding_ref: "binding_fixture",
    receipt: sourceEnvelope.receipt,
    source: {
      ...sourceEnvelope.source,
      author: {
        external_subject: sourceEnvelope.source.author.external_subject,
      },
    },
  };
}

describe("platform-neutral internal integration schemas", () => {
  it("validates managed Reference staging, delivery, and operation tunnel metadata", () => {
    const relayProjectRef = createRelayProjectRef();
    const source = {
      source_ref: "managed_ref_fixture",
      adapter_key: "feishu_docx" as const,
      installation,
      external_subject: externalSubject,
      reference_path: "docs/reference/feishu-docx-fixture.txt",
    };
    const content = {
      size_bytes: 5,
      sha256: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      media_type: "text/plain; charset=utf-8" as const,
    };
    const stage = {
      protocol_version: 1 as const,
      command_id: createIdempotencyKey(),
      operation_ref: "managed_sync_fixture",
      relay_project_ref: relayProjectRef,
      binding_ref: "binding_fixture",
      source,
      remote_revision_ref: "42",
      content,
    };
    expect(Value.Check(IntegrationManagedReferenceStageRequestSchema, stage)).toBe(true);
    expect(isIntegrationManagedReferenceStageRequest(stage)).toBe(true);
    const delivery = {
      ...stage,
      command_id: createIdempotencyKey(),
      staged_upload: {
        upload_id: createRelayUploadRef(),
        file_name: "feishu-docx-fixture.txt",
        size_bytes: content.size_bytes,
        sha256: content.sha256,
        media_type: content.media_type,
      },
    };
    expect(Value.Check(IntegrationManagedReferenceDeliveryRequestSchema, delivery)).toBe(true);
    expect(isIntegrationManagedReferenceDeliveryRequest(delivery)).toBe(true);
    expect(
      isIntegrationManagedReferenceDeliveryResponse({
        protocol_version: 1,
        disposition: { kind: "updated", current_blob_oid: "a".repeat(40) },
      }),
    ).toBe(true);
    expect(
      Value.Check(IntegrationManagedReferenceDeliveryResponseSchema, {
        protocol_version: 1,
        disposition: {
          kind: "duplicate",
          outcome: "updated",
          current_blob_oid: "b".repeat(40),
        },
      }),
    ).toBe(true);
    expect(
      Value.Check(IntegrationDeliveryTunnelMetadataSchema, {
        protocol_version: 1,
        relay_project_ref: relayProjectRef,
        installation,
        binding_ref: "binding_fixture",
        operation_ref: "managed_sync_fixture",
        verified_at: "2026-09-07T00:00:00.000Z",
      }),
    ).toBe(true);
    expect(
      isIntegrationManagedReferenceDeliveryRequest({
        ...delivery,
        document_id: "PRIVATE_DOCUMENT_ID",
      }),
    ).toBe(false);
    expect(
      isIntegrationManagedReferenceDeliveryRequest({
        ...delivery,
        staged_upload: { ...delivery.staged_upload, file_name: "other.txt" },
      }),
    ).toBe(false);
  });
  it("validates the bounded Host outbound claim and acknowledgement contract", () => {
    const intent = {
      protocol_version: 1 as const,
      intent_ref: createIdempotencyKey(),
      relay_project_ref: createRelayProjectRef(),
      installation,
      binding_ref: "binding_fixture",
      canonical_message_ref: createMessageId(),
      trigger_message_ref: createMessageId(),
      content: { kind: "text" as const, text: "A bounded Tenso answer." },
      created_at: "2026-08-27T01:00:00.000Z",
      attempt: 1,
    };
    expect(Value.Check(PlatformOutboundTextIntentSchema, intent)).toBe(true);
    expect(isPlatformOutboundTextIntent(intent)).toBe(true);
    const authorized = { ...intent, conversation_ref: "chat_fixture" };
    expect(Value.Check(RelayAuthorizedPlatformOutboundTextIntentSchema, authorized)).toBe(true);
    expect(isRelayAuthorizedPlatformOutboundTextIntent(authorized)).toBe(true);
    const statusIntent = {
      protocol_version: 1 as const,
      intent_ref: createIdempotencyKey(),
      relay_project_ref: createRelayProjectRef(),
      installation,
      binding_ref: "binding_fixture",
      content: { kind: "text" as const, text: "Task completed." },
      event: {
        kind: "task_completed" as const,
        event_key: "task_result:fixture",
        subject: { kind: "task_result" as const, ref: "task-result:fixture" },
        target: { kind: "work" as const },
      },
      created_at: "2026-08-27T01:00:00.000Z",
      attempt: 1,
    };
    expect(Value.Check(PlatformOutboundTextIntentSchema, statusIntent)).toBe(true);
    expect(isPlatformOutboundTextIntent(statusIntent)).toBe(true);
    const claim = {
      protocol_version: 1 as const,
      disposition: {
        kind: "claimed" as const,
        claim_ref: "claim_fixture",
        claim_expires_at: "2026-08-27T01:00:05.000Z",
        intent: authorized,
      },
    };
    expect(Value.Check(IntegrationOutboundClaimResponseSchema, claim)).toBe(true);
    expect(isIntegrationOutboundClaimResponse(claim)).toBe(true);
    const acknowledgement = {
      protocol_version: 1 as const,
      installation,
      claim_ref: "claim_fixture",
      intent_ref: intent.intent_ref,
      disposition: { kind: "accepted" as const, delivery_ref: "delivery_fixture" },
    };
    expect(Value.Check(IntegrationOutboundAckRequestSchema, acknowledgement)).toBe(true);
    expect(isIntegrationOutboundAckRequest(acknowledgement)).toBe(true);
    const handoff = {
      protocol_version: 1 as const,
      disposition: { kind: "duplicate" as const, delivery_ref: "delivery_fixture" },
    };
    expect(Value.Check(PlatformOutboundHandoffResponseSchema, handoff)).toBe(true);
    expect(isPlatformOutboundHandoffResponse(handoff)).toBe(true);
  });

  it("rejects outbound credentials, conversation self-routing, and oversized text", () => {
    const intent = {
      protocol_version: 1 as const,
      intent_ref: createIdempotencyKey(),
      relay_project_ref: createRelayProjectRef(),
      installation,
      binding_ref: "binding_fixture",
      canonical_message_ref: createMessageId(),
      trigger_message_ref: createMessageId(),
      content: { kind: "text" as const, text: "A bounded Tenso answer." },
      created_at: "2026-08-27T01:00:00.000Z",
      attempt: 1,
    };
    expect(
      Value.Check(PlatformOutboundTextIntentSchema, {
        ...intent,
        conversation_ref: "host_must_not_self_route",
      }),
    ).toBe(false);
    expect(
      Value.Check(PlatformOutboundTextIntentSchema, {
        ...intent,
        event: {
          kind: "task_completed",
          event_key: "task_result:fixture",
          subject: { kind: "task_result", ref: "task-result:fixture" },
          target: { kind: "timeline" },
        },
      }),
    ).toBe(false);
    expect(
      Value.Check(PlatformOutboundTextIntentSchema, {
        ...intent,
        access_token: "secret",
      }),
    ).toBe(false);
    expect(
      Value.Check(PlatformOutboundTextIntentSchema, {
        ...intent,
        content: { kind: "text", text: "x".repeat(4_001) },
      }),
    ).toBe(false);
  });

  it("validates structured approval cards and trusted callback delivery without self-routing authority", () => {
    const relayProjectRef = createRelayProjectRef();
    const commandId = createIdempotencyKey();
    const approvalIntent = {
      protocol_version: 1 as const,
      intent_ref: createIdempotencyKey(),
      relay_project_ref: relayProjectRef,
      installation,
      binding_ref: "binding_fixture",
      content: {
        kind: "approval_request" as const,
        approval_id: "approval_fixture",
        card_revision: `cardrev_${"a".repeat(32)}`,
        title: "Approve command",
        summary: "Tenso needs a decision.",
        requested_at: "2026-08-27T01:00:00.000Z",
        decisions: [
          {
            decision_id: "allow_once",
            kind: "allow_once" as const,
            label: "Allow once",
            tone: "primary" as const,
          },
        ],
      },
      event: {
        kind: "needs_input" as const,
        event_key: "approval:fixture",
        subject: { kind: "approval_request" as const, ref: "approval_fixture" },
        target: { kind: "project" as const },
      },
      created_at: "2026-08-27T01:00:00.000Z",
      attempt: 1,
    };
    expect(Value.Check(PlatformOutboundTextIntentSchema, approvalIntent)).toBe(true);

    const delivery = {
      protocol_version: 1 as const,
      command_id: commandId,
      relay_project_ref: relayProjectRef,
      binding_ref: "binding_fixture",
      receipt: {
        receipt_key: "callback_receipt_fixture",
        installation,
        external_event_ref: "callback_event_fixture",
        event_kind: "card_action" as const,
        received_at: "2026-08-27T01:00:01.000Z",
        attempt: 1,
      },
      callback: {
        conversation_ref: "chat_fixture",
        message_ref: "message_fixture",
        action_ref: `action_${"b".repeat(32)}`,
        card_revision: `cardrev_${"a".repeat(32)}`,
        external_subject: externalSubject,
      },
      approval_id: "approval_fixture",
      decision_id: "allow_once",
    };
    expect(Value.Check(IntegrationApprovalDecisionDeliveryRequestSchema, delivery)).toBe(true);
    expect(isIntegrationApprovalDecisionDeliveryRequest(delivery)).toBe(true);

    const trusted = {
      ...delivery,
      actor: {
        kind: "human" as const,
        account_ref: createRelayAccountRef(),
        display_name: "Ada",
        membership: { relay_project_ref: relayProjectRef, label: "member" as const },
        channel: "platform_card_callback" as const,
        external_subject: externalSubject,
        binding_ref: "binding_fixture",
        verified_at: "2026-08-27T01:00:02.000Z",
      },
      callback: {
        message_ref: delivery.callback.message_ref,
        action_ref: delivery.callback.action_ref,
        card_revision: delivery.callback.card_revision,
      },
    };
    expect(Value.Check(TrustedApprovalDecisionCommandSchema, trusted)).toBe(true);
    expect(isTrustedApprovalDecisionCommand(trusted)).toBe(true);
    expect(
      isTrustedApprovalDecisionCommand({
        ...trusted,
        actor: {
          ...trusted.actor,
          external_subject: {
            ...externalSubject,
            installation: { ...installation, installation_ref: "other_installation" },
          },
        },
      }),
    ).toBe(false);
    const response = { protocol_version: 1 as const, disposition: { kind: "accepted" as const } };
    expect(Value.Check(IntegrationApprovalDecisionDeliveryResponseSchema, response)).toBe(true);
    expect(isIntegrationApprovalDecisionDeliveryResponse(response)).toBe(true);
  });

  it("accepts the same normalized source shape for multiple platform adapters", () => {
    expect(isConversationIngestionEnvelope(makeSourceEnvelope("feishu"))).toBe(true);
    expect(isConversationIngestionEnvelope(makeSourceEnvelope("slack"))).toBe(true);
  });

  it("requires receipt, actor, and source to resolve to the same installation", () => {
    const mismatched = makeSourceEnvelope("feishu");
    mismatched.actor.installation.installation_ref = "integration_installation_other";

    expect(Value.Check(ConversationIngestionEnvelopeSchema, mismatched)).toBe(true);
    expect(isConversationIngestionEnvelope(mismatched)).toBe(false);
  });

  it("rejects raw platform payloads, credentials, download URLs, and workspace paths", () => {
    expect(
      Value.Check(ConversationIngestionEnvelopeSchema, {
        ...makeSourceEnvelope("feishu"),
        raw_event: { schema: "feishu.im.message.receive_v1" },
      }),
    ).toBe(false);
    const validAttachment = {
      attachment: {
        attachment_ref: "file_key_fixture",
        attachment_kind: "file" as const,
        file_name: "brief.md",
        media_type: "text/markdown",
        declared_size_bytes: 42,
      },
      size_bytes: 42,
      sha256: `sha256:${"a".repeat(64)}`,
      media_type: "text/markdown",
      verified_at: "2026-08-25T05:00:02.000Z",
    };
    expect(Value.Check(VerifiedAttachmentContentMetadataSchema, validAttachment)).toBe(true);
    expect(
      Value.Check(VerifiedAttachmentContentMetadataSchema, {
        ...validAttachment,
        access_token: "secret",
      }),
    ).toBe(false);
    expect(
      Value.Check(VerifiedAttachmentContentMetadataSchema, {
        ...validAttachment,
        download_url: "https://platform.example/temporary-secret",
      }),
    ).toBe(false);
    expect(
      Value.Check(VerifiedAttachmentContentMetadataSchema, {
        ...validAttachment,
        workspace_path: "/Users/ada/project",
      }),
    ).toBe(false);
  });

  it("keeps human membership in a server-trusted actor context and system work separate", () => {
    const humanActor = {
      kind: "human" as const,
      account_ref: createRelayAccountRef(),
      display_name: "Ada",
      membership: {
        relay_project_ref: createRelayProjectRef(),
        label: "member" as const,
      },
      channel: "platform_card_callback" as const,
      external_subject: externalSubject,
      binding_ref: "binding_fixture",
      verified_at: "2026-08-25T05:00:02.000Z",
    };
    expect(Value.Check(TrustedIntegrationActorContextSchema, humanActor)).toBe(true);
    expect(
      Value.Check(TrustedIntegrationActorContextSchema, {
        ...humanActor,
        role: "owner",
      }),
    ).toBe(false);
    expect(
      Value.Check(TrustedIntegrationActorContextSchema, {
        kind: "system",
        purpose: "history_backfill",
        installation,
        verified_at: "2026-08-25T05:00:02.000Z",
        account_ref: humanActor.account_ref,
      }),
    ).toBe(false);
  });

  it("validates stable created, duplicate, stale, unsupported, and offline dispositions", () => {
    const messageId = createMessageId();
    const dispositions = [
      { kind: "created", message_id: messageId },
      { kind: "duplicate", message_id: messageId },
      { kind: "stale_revision", message_id: messageId, revision_ref: "revision_1" },
      { kind: "unsupported", reason_code: "message_kind" },
      { kind: "unauthorized" },
      { kind: "binding_missing" },
      { kind: "host_unavailable", retryable: true },
      {
        kind: "host_incompatible",
        retryable: true,
        reason_code: "integration_source_ingestion_unsupported",
      },
    ];

    for (const disposition of dispositions) {
      expect(Value.Check(IntegrationDeliveryDispositionSchema, disposition)).toBe(true);
    }
    expect(
      Value.Check(IntegrationDeliveryDispositionSchema, {
        kind: "host_unavailable",
        retryable: false,
      }),
    ).toBe(false);
  });

  it("keeps pre-identity delivery separate from Relay-trusted Host ingestion", () => {
    const delivery = makeDeliveryRequest();
    expect(Value.Check(IntegrationConversationSourceDeliveryRequestSchema, delivery)).toBe(true);
    expect(isIntegrationConversationSourceDeliveryRequest(delivery)).toBe(true);

    const mismatchedSubjectInstallation = {
      ...delivery,
      source: {
        ...delivery.source,
        author: {
          external_subject: {
            ...delivery.source.author.external_subject,
            installation: {
              ...delivery.source.author.external_subject.installation,
              installation_ref: "integration_installation_other",
            },
          },
        },
      },
    };
    expect(
      Value.Check(
        IntegrationConversationSourceDeliveryRequestSchema,
        mismatchedSubjectInstallation,
      ),
    ).toBe(true);
    expect(isIntegrationConversationSourceDeliveryRequest(mismatchedSubjectInstallation)).toBe(
      false,
    );

    expect(
      Value.Check(IntegrationConversationSourceDeliveryRequestSchema, {
        ...delivery,
        access_token: "secret",
      }),
    ).toBe(false);
  });

  it("keeps Reference attachment staging and trusted ingestion authority aligned", () => {
    const relayProjectRef = createRelayProjectRef();
    const accountRef = createRelayAccountRef();
    const attachment = {
      attachment_ref: `attachment:${"a".repeat(64)}`,
      attachment_kind: "file" as const,
      file_name: "brief.txt",
      media_type: "text/plain",
      declared_size_bytes: 5,
    };
    const receipt = {
      receipt_key: "attachment_receipt_fixture",
      installation,
      external_event_ref: "attachment_event_fixture",
      event_kind: "attachment" as const,
      received_at: "2026-08-25T05:00:01.000Z",
      attempt: 1,
    };
    const source = {
      locator,
      author: { external_subject: externalSubject },
      attachment,
      external_created_at: "2026-08-25T05:00:00.000Z",
      observed_at: "2026-08-25T05:00:01.000Z",
      adapter_version: "feishu-sdk-1.73.0",
    };
    const stage = {
      protocol_version: 1 as const,
      command_id: createIdempotencyKey(),
      relay_project_ref: relayProjectRef,
      binding_ref: "binding_fixture",
      receipt,
      source,
      content: {
        attachment,
        size_bytes: 5,
        sha256: "sha256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
        media_type: "text/plain",
        verified_at: "2026-08-25T05:00:01.000Z",
      },
    };
    expect(Value.Check(IntegrationReferenceAttachmentStageRequestSchema, stage)).toBe(true);
    expect(isIntegrationReferenceAttachmentStageRequest(stage)).toBe(true);
    expect(
      isIntegrationReferenceAttachmentStageRequest({
        ...stage,
        content: {
          ...stage.content,
          attachment: { ...attachment, file_name: "different.txt" },
        },
      }),
    ).toBe(false);

    const delivery = {
      protocol_version: 1 as const,
      command_id: createIdempotencyKey(),
      relay_project_ref: relayProjectRef,
      binding_ref: "binding_fixture",
      receipt,
      source,
      staged_upload: {
        upload_id: createRelayUploadRef(),
        file_name: "brief.txt",
        size_bytes: 5,
        sha256: stage.content.sha256,
        media_type: "text/plain",
      },
    };
    expect(Value.Check(IntegrationReferenceAttachmentDeliveryRequestSchema, delivery)).toBe(true);
    expect(isIntegrationReferenceAttachmentDeliveryRequest(delivery)).toBe(true);

    const trusted = {
      ...delivery,
      actor: {
        kind: "human" as const,
        account_ref: accountRef,
        display_name: "Ada",
        membership: { relay_project_ref: relayProjectRef, label: "owner" as const },
        channel: "platform_chat" as const,
        external_subject: externalSubject,
        binding_ref: "binding_fixture",
        verified_at: "2026-08-25T05:00:02.000Z",
      },
    };
    expect(Value.Check(TrustedReferenceAttachmentIngestionCommandSchema, trusted)).toBe(true);
    expect(isTrustedReferenceAttachmentIngestionCommand(trusted)).toBe(true);
    expect(
      isTrustedReferenceAttachmentIngestionCommand({
        ...trusted,
        actor: { ...trusted.actor, binding_ref: "binding_other" },
      }),
    ).toBe(false);
  });

  it("validates a bounded Feishu Owner conversation binding capability exchange", () => {
    const request = {
      protocol_version: 1 as const,
      pairing_code: "ABCDEFGHJKLMNPQRSTUV",
      binding_ref: "binding_fixture",
      installation,
      conversation_ref: "chat_fixture",
      external_subject: externalSubject,
      observed_at: "2026-08-25T05:00:02.000Z",
    };

    expect(Value.Check(IntegrationConversationBindingRequestSchema, request)).toBe(true);
    expect(
      Value.Check(FeishuSetupProjectionSchema, {
        state: "pairing_required",
        expires_at: "2026-08-25T05:10:02.000Z",
        visibility: "not_recoverable",
      }),
    ).toBe(true);
    expect(isIntegrationConversationBindingRequest(request)).toBe(true);
    expect(
      isIntegrationConversationBindingRequest({
        ...request,
        external_subject: {
          ...request.external_subject,
          installation: { ...installation, installation_ref: "other" },
        },
      }),
    ).toBe(false);
    expect(
      Value.Check(IntegrationConversationBindingRequestSchema, {
        ...request,
        pairing_code: "TOO-SHORT",
      }),
    ).toBe(false);

    const response = {
      protocol_version: 1 as const,
      disposition: {
        kind: "bound" as const,
        relay_project_ref: createRelayProjectRef(),
        project_display_name: "Tenso",
      },
    };
    expect(Value.Check(IntegrationConversationBindingResponseSchema, response)).toBe(true);
    expect(isIntegrationConversationBindingResponse(response)).toBe(true);
    expect(
      isIntegrationConversationBindingResponse({
        ...response,
        disposition: { kind: "invalid", reason_code: "pairing_code_invalid_or_expired" },
      }),
    ).toBe(true);
  });

  it("requires Relay identity, membership, binding, and source author to agree", () => {
    const delivery = makeDeliveryRequest();
    const accountRef = createRelayAccountRef();
    const command = {
      protocol_version: 1 as const,
      command_id: createIdempotencyKey(),
      relay_project_ref: delivery.relay_project_ref,
      binding_ref: delivery.binding_ref,
      receipt: delivery.receipt,
      actor: {
        kind: "human" as const,
        account_ref: accountRef,
        display_name: "Ada",
        membership: {
          relay_project_ref: delivery.relay_project_ref,
          label: "owner" as const,
        },
        channel: "platform_h5" as const,
        external_subject: delivery.source.author.external_subject,
        binding_ref: delivery.binding_ref,
        verified_at: "2026-08-25T05:00:02.000Z",
      },
      source: {
        ...delivery.source,
        author: {
          account_ref: accountRef,
          display_name: "Ada",
          external_subject: delivery.source.author.external_subject,
        },
      },
    };

    expect(Value.Check(TrustedConversationSourceIngestionCommandSchema, command)).toBe(true);
    expect(isTrustedConversationSourceIngestionCommand(command)).toBe(true);
    const botSubject = { ...command.actor.external_subject, subject_kind: "bot" as const };
    const botCommand = {
      ...command,
      actor: {
        ...command.actor,
        kind: "bot",
        purpose: "development_operator",
        channel: "platform_chat",
        external_subject: botSubject,
        membership: { ...command.actor.membership, label: "member" },
      },
      source: {
        ...command.source,
        author: { ...command.source.author, external_subject: botSubject },
      },
    };
    expect(isTrustedConversationSourceIngestionCommand(botCommand)).toBe(true);
    expect(
      isTrustedConversationSourceIngestionCommand({
        ...botCommand,
        actor: { ...botCommand.actor, kind: "human" },
      }),
    ).toBe(false);
    expect(
      isTrustedConversationSourceIngestionCommand({
        ...botCommand,
        actor: {
          ...botCommand.actor,
          membership: { ...botCommand.actor.membership, label: "owner" },
        },
      }),
    ).toBe(false);
    expect(
      isTrustedConversationSourceIngestionCommand({
        ...botCommand,
        actor: { ...botCommand.actor, channel: "platform_h5" },
      }),
    ).toBe(false);
    expect(
      isTrustedConversationSourceIngestionCommand({ ...botCommand, source: command.source }),
    ).toBe(false);
    expect(
      isTrustedConversationSourceIngestionCommand({
        ...command,
        actor: { ...command.actor, display_name: "Different" },
      }),
    ).toBe(false);
  });

  it("validates the trusted tunnel metadata and bounded delivery response", () => {
    const delivery = makeDeliveryRequest();
    expect(
      Value.Check(IntegrationDeliveryTunnelMetadataSchema, {
        protocol_version: 1,
        relay_project_ref: delivery.relay_project_ref,
        installation,
        binding_ref: delivery.binding_ref,
        receipt_key: delivery.receipt.receipt_key,
        verified_at: "2026-08-25T05:00:02.000Z",
      }),
    ).toBe(true);
    expect(
      Value.Check(IntegrationConversationSourceDeliveryResponseSchema, {
        protocol_version: 1,
        disposition: { kind: "host_unavailable", retryable: true },
      }),
    ).toBe(true);
  });
});
