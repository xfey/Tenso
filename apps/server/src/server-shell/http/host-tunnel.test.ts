import { describe, expect, it } from "vitest";

import {
  createIdempotencyKey,
  createProjectId,
  createRelayAccountRef,
  createRelayClientSessionId,
  createRelayPlatformSessionRef,
  createRelayProjectRef,
  createRelayUploadRef,
} from "@tutti/shared/ids";
import type {
  TrustedApprovalDecisionCommand,
  TrustedConversationSourceIngestionCommand,
  TrustedManagedReferenceIngestionCommand,
  TrustedReferenceAttachmentIngestionCommand,
} from "@tutti/shared/schemas/internal";

import { createHostServer } from "./create-server.js";
import {
  createHostProjectApiTunnelRequestHandler,
  createHostProjectApiTunnelStreamRequestHandler,
} from "./host-tunnel.js";
import { HOST_MAINLINE_BRANCH } from "./routes/project-api.js";
import {
  createTrustedRelaySessionMetadataStore,
  TRUSTED_RELAY_METADATA_REQUEST_HEADER,
} from "../session/relay-session-context.js";

describe("host project API tunnel dispatch", () => {
  function feishuPlatformContext(relayProjectRef = createRelayProjectRef()) {
    return {
      platform_session_ref: createRelayPlatformSessionRef(),
      account_ref: createRelayAccountRef(),
      display_name: "Ada",
      avatar: { kind: "initials" as const, initials: "AD", color: "green" as const },
      membership: {
        label: "member" as const,
        relay_project_ref: relayProjectRef,
        joined_at: "2026-08-26T12:00:00.000Z",
      },
      binding_ref: "binding_fixture",
      installation_ref: "installation_fixture",
      external_subject_ref: "open_id:member_fixture",
      platform_session_created_at: "2026-08-26T12:00:01.000Z",
      platform_session_expires_at: "2026-08-27T00:00:01.000Z",
    };
  }

  function fetchInputUrl(input: Parameters<typeof fetch>[0]): string {
    if (typeof input === "string") {
      return input;
    }
    if (input instanceof URL) {
      return input.toString();
    }

    return input.url;
  }

  it("passes Relay tunnel metadata to Host Project API without trusting browser identity headers", async () => {
    const relayProjectRef = createRelayProjectRef();
    const trustedMetadataStore = createTrustedRelaySessionMetadataStore();
    const app = createHostServer({
      logger: false,
      projectApi: {
        project: {
          project_id: createProjectId(),
          display_name: "Example",
          identity_source: "git_config",
        },
        server: {
          version: "0.0.0",
          started_at: "2026-05-12T00:00:00.000Z",
          mode: "development",
        },
        relay: {
          getState: () => ({
            status: "connected",
            relay_url: "http://127.0.0.1:4370",
            relay_project_ref: relayProjectRef,
            join_token_reusable: true,
          }),
        },
        trustedMetadataStore,
        getRepo: () => ({
          mainline_branch: HOST_MAINLINE_BRANCH,
          mainline_timeline: { entries: [] },
          mainline_clean: true,
        }),
        now: () => new Date("2026-05-13T00:00:00.000Z"),
      },
    });
    const trustedAccountRef = createRelayAccountRef();
    const forgedAccountRef = createRelayAccountRef();
    const handler = createHostProjectApiTunnelRequestHandler({
      app,
      trustedMetadataStore,
    });

    const response = await handler({
      request_id: "request-1",
      method: "GET",
      path: "/api/v1/session",
      headers: {
        "x-tutti-account-ref": forgedAccountRef,
        [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: "forged-internal-id",
      },
      metadata: {
        relay_session_context: {
          account_ref: trustedAccountRef,
          display_name: "Ada",
          avatar: { kind: "initials", initials: "AD", color: "green" },
          membership: {
            label: "member",
            relay_project_ref: relayProjectRef,
            joined_at: "2026-05-12T11:30:00.000Z",
          },
          client_session_id: createRelayClientSessionId(),
          client_session_created_at: "2026-05-12T12:00:00.000Z",
        },
      },
    });
    await app.close();

    const body = JSON.parse(Buffer.from(response.body_base64 ?? "", "base64").toString("utf8")) as {
      account: {
        account_ref: string;
      };
    };
    expect(response.status_code).toBe(200);
    expect(body.account.account_ref).toBe(trustedAccountRef);
    expect(JSON.stringify(body)).not.toContain(forgedAccountRef);
  });

  it("projects a trusted Feishu platform session through the Feishu Host bootstrap", async () => {
    const relayProjectRef = createRelayProjectRef();
    const trustedMetadataStore = createTrustedRelaySessionMetadataStore();
    const context = feishuPlatformContext(relayProjectRef);
    const app = createHostServer({
      logger: false,
      projectApi: {
        surfaceProfile: { kind: "feishu", version: 1 },
        project: {
          project_id: createProjectId(),
          display_name: "Example",
          identity_source: "git_config",
        },
        server: {
          version: "0.0.0",
          started_at: "2026-08-26T12:00:00.000Z",
          mode: "development",
        },
        relay: {
          getState: () => ({
            status: "connected",
            relay_url: "http://127.0.0.1:4370",
            relay_project_ref: relayProjectRef,
            join_token_reusable: false,
          }),
        },
        trustedMetadataStore,
        getRepo: () => ({
          mainline_branch: HOST_MAINLINE_BRANCH,
          mainline_timeline: { entries: [] },
          mainline_clean: true,
        }),
        now: () => new Date("2026-08-26T12:00:02.000Z"),
      },
    });
    const handler = createHostProjectApiTunnelRequestHandler({
      app,
      projectSurface: "feishu",
      trustedMetadataStore,
    });

    try {
      const response = await handler({
        request_id: "feishu-bootstrap",
        method: "GET",
        path: "/api/v1/bootstrap",
        headers: {},
        metadata: { feishu_platform_session_context: context },
      });
      const body = JSON.parse(
        Buffer.from(response.body_base64 ?? "", "base64").toString("utf8"),
      ) as { session: { client_session: Record<string, unknown> } };

      expect(response.status_code).toBe(200);
      expect(body.session.client_session).toEqual({
        client_session_id: context.platform_session_ref,
        transport: "feishu_platform_session",
        connected_at: context.platform_session_created_at,
      });
    } finally {
      await app.close();
    }
  });

  it("rejects browser tunnel metadata from the opposite project surface", async () => {
    const relayProjectRef = createRelayProjectRef();
    const app = createHostServer({ logger: false });
    let called = 0;
    app.get("/surface-test", () => {
      called += 1;
      return { ok: true };
    });
    const standaloneHandler = createHostProjectApiTunnelRequestHandler({
      app,
      projectSurface: "standalone",
      trustedMetadataStore: createTrustedRelaySessionMetadataStore(),
    });
    const feishuHandler = createHostProjectApiTunnelRequestHandler({
      app,
      projectSurface: "feishu",
      trustedMetadataStore: createTrustedRelaySessionMetadataStore(),
    });

    try {
      const platformToStandalone = await standaloneHandler({
        request_id: "platform-to-standalone",
        method: "GET",
        path: "/surface-test",
        headers: {},
        metadata: { feishu_platform_session_context: feishuPlatformContext(relayProjectRef) },
      });
      const relayToFeishu = await feishuHandler({
        request_id: "relay-to-feishu",
        method: "GET",
        path: "/surface-test",
        headers: {},
        metadata: {
          relay_session_context: {
            account_ref: createRelayAccountRef(),
            display_name: "Ada",
            avatar: { kind: "initials", initials: "AD", color: "green" },
            membership: {
              label: "member",
              relay_project_ref: relayProjectRef,
              joined_at: "2026-08-26T12:00:00.000Z",
            },
            client_session_id: createRelayClientSessionId(),
            client_session_created_at: "2026-08-26T12:00:01.000Z",
          },
        },
      });

      expect(platformToStandalone.status_code).toBe(403);
      expect(relayToFeishu.status_code).toBe(403);
      expect(called).toBe(0);
    } finally {
      await app.close();
    }
  });

  it("rejects Integration delivery before ingestion for a Standalone project surface", async () => {
    const app = createHostServer({ logger: false });
    let called = false;
    const handler = createHostProjectApiTunnelRequestHandler({
      app,
      projectSurface: "standalone",
      trustedMetadataStore: createTrustedRelaySessionMetadataStore(),
      integrationDelivery: () => {
        called = true;
        return { kind: "created", message_id: "msg_fixture" };
      },
    });

    try {
      const response = await handler({
        request_id: "surface-mismatch",
        method: "POST",
        path: "/internal/integration/v1/conversation-sources",
        headers: {},
        body_base64: Buffer.from("{}", "utf8").toString("base64"),
        metadata: {
          integration_delivery: {
            protocol_version: 1,
            relay_project_ref: createRelayProjectRef(),
            installation: { platform: "feishu", installation_ref: "fixture" },
            binding_ref: "binding_fixture",
            receipt_key: "receipt_fixture",
            verified_at: "2026-08-25T12:00:02.000Z",
          },
        },
      });
      expect(called).toBe(false);
      expect(
        JSON.parse(Buffer.from(response.body_base64 ?? "", "base64").toString("utf8")),
      ).toEqual({
        protocol_version: 1,
        disposition: { kind: "unsupported", reason_code: "project_surface_mismatch" },
      });
    } finally {
      await app.close();
    }
  });

  it("dispatches trusted Integration metadata only to the internal ingestion handler", async () => {
    const relayProjectRef = createRelayProjectRef();
    const accountRef = createRelayAccountRef();
    const installation = {
      platform: "feishu",
      installation_ref: "installation_fixture",
    };
    const externalSubject = {
      installation,
      subject_kind: "human" as const,
      subject_ref: "open_id:owner_fixture",
    };
    const command: TrustedConversationSourceIngestionCommand = {
      protocol_version: 1,
      command_id: createIdempotencyKey(),
      relay_project_ref: relayProjectRef,
      binding_ref: "binding_fixture",
      receipt: {
        receipt_key: "receipt_fixture",
        installation,
        external_event_ref: "event_fixture",
        event_kind: "conversation_source",
        received_at: "2026-08-25T12:00:01.000Z",
        attempt: 1,
      },
      actor: {
        kind: "human",
        account_ref: accountRef,
        display_name: "Ada",
        membership: { relay_project_ref: relayProjectRef, label: "owner" },
        channel: "platform_chat",
        external_subject: externalSubject,
        binding_ref: "binding_fixture",
        verified_at: "2026-08-25T12:00:02.000Z",
      },
      source: {
        locator: {
          conversation: { installation, conversation_ref: "chat_fixture" },
          message_ref: "message_fixture",
        },
        revision_ref: "revision_fixture",
        author: {
          account_ref: accountRef,
          display_name: "Ada",
          external_subject: externalSubject,
        },
        content: { kind: "text", text: "Ship the onboarding flow.", mentions: [] },
        attachments: [],
        external_created_at: "2026-08-25T12:00:00.000Z",
        observed_at: "2026-08-25T12:00:01.000Z",
        adapter_version: "feishu-sdk-1.73.0",
      },
    };
    const app = createHostServer({ logger: false });
    let received: TrustedConversationSourceIngestionCommand | undefined;
    app.post("/internal/integration/v1/conversation-sources", () => {
      throw new Error("internal Integration delivery must not use a Fastify route");
    });
    const handler = createHostProjectApiTunnelRequestHandler({
      app,
      projectSurface: "feishu",
      trustedMetadataStore: createTrustedRelaySessionMetadataStore(),
      integrationDelivery: (input) => {
        received = input;
        return { kind: "created", message_id: "msg_fixture" };
      },
    });

    try {
      const response = await handler({
        request_id: "integration-1",
        method: "POST",
        path: "/internal/integration/v1/conversation-sources",
        headers: {},
        body_base64: Buffer.from(JSON.stringify(command), "utf8").toString("base64"),
        metadata: {
          integration_delivery: {
            protocol_version: 1,
            relay_project_ref: relayProjectRef,
            installation,
            binding_ref: "binding_fixture",
            receipt_key: "receipt_fixture",
            verified_at: "2026-08-25T12:00:02.000Z",
          },
        },
      });
      expect(received).toEqual(command);
      expect(
        JSON.parse(Buffer.from(response.body_base64 ?? "", "base64").toString("utf8")),
      ).toEqual({
        protocol_version: 1,
        disposition: { kind: "created", message_id: "msg_fixture" },
      });

      received = undefined;
      const mismatch = await handler({
        request_id: "integration-2",
        method: "POST",
        path: "/internal/integration/v1/conversation-sources",
        headers: {},
        body_base64: Buffer.from(JSON.stringify(command), "utf8").toString("base64"),
        metadata: {
          integration_delivery: {
            protocol_version: 1,
            relay_project_ref: relayProjectRef,
            installation,
            binding_ref: "binding_fixture",
            receipt_key: "receipt_fixture",
            verified_at: "2026-08-25T12:00:03.000Z",
          },
        },
      });
      expect(received).toBeUndefined();
      expect(
        JSON.parse(Buffer.from(mismatch.body_base64 ?? "", "base64").toString("utf8")),
      ).toEqual({
        protocol_version: 1,
        disposition: { kind: "invalid", reason_code: "trusted_metadata_mismatch" },
      });
    } finally {
      await app.close();
    }
  });

  it("dispatches a trusted Reference attachment only to its async internal handler", async () => {
    const relayProjectRef = createRelayProjectRef();
    const accountRef = createRelayAccountRef();
    const installation = { platform: "feishu", installation_ref: "installation_fixture" };
    const externalSubject = {
      installation,
      subject_kind: "human" as const,
      subject_ref: "open_id:owner_fixture",
    };
    const command: TrustedReferenceAttachmentIngestionCommand = {
      protocol_version: 1,
      command_id: createIdempotencyKey(),
      relay_project_ref: relayProjectRef,
      binding_ref: "binding_fixture",
      receipt: {
        receipt_key: "attachment_receipt_fixture",
        installation,
        external_event_ref: "attachment_event_fixture",
        event_kind: "attachment",
        received_at: "2026-09-01T04:00:01.000Z",
        attempt: 1,
      },
      actor: {
        kind: "human",
        account_ref: accountRef,
        display_name: "Ada",
        membership: { relay_project_ref: relayProjectRef, label: "owner" },
        channel: "platform_chat",
        external_subject: externalSubject,
        binding_ref: "binding_fixture",
        verified_at: "2026-09-01T04:00:02.000Z",
      },
      source: {
        locator: {
          conversation: { installation, conversation_ref: "chat_fixture" },
          message_ref: "attachment_message_fixture",
        },
        author: { external_subject: externalSubject },
        attachment: {
          attachment_ref: `attachment:${"a".repeat(64)}`,
          attachment_kind: "file",
          file_name: "brief.txt",
          media_type: "text/plain",
          declared_size_bytes: 5,
        },
        external_created_at: "2026-09-01T04:00:00.000Z",
        observed_at: "2026-09-01T04:00:01.000Z",
        adapter_version: "feishu-sdk-1.73.0",
      },
      staged_upload: {
        upload_id: createRelayUploadRef(),
        file_name: "brief.txt",
        size_bytes: 5,
        sha256: "sha256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
        media_type: "text/plain",
      },
    };
    const app = createHostServer({ logger: false });
    let received: TrustedReferenceAttachmentIngestionCommand | undefined;
    const handler = createHostProjectApiTunnelRequestHandler({
      app,
      projectSurface: "feishu",
      trustedMetadataStore: createTrustedRelaySessionMetadataStore(),
      integrationReferenceAttachment: (input) => {
        received = input;
        return Promise.resolve({ kind: "created", message_id: "msg_attachment_fixture" });
      },
    });
    try {
      const response = await handler({
        request_id: "integration-attachment",
        method: "POST",
        path: "/internal/integration/v1/reference-attachments",
        headers: {},
        body_base64: Buffer.from(JSON.stringify(command), "utf8").toString("base64"),
        metadata: {
          integration_delivery: {
            protocol_version: 1,
            relay_project_ref: relayProjectRef,
            installation,
            binding_ref: "binding_fixture",
            receipt_key: "attachment_receipt_fixture",
            verified_at: "2026-09-01T04:00:02.000Z",
          },
        },
      });
      expect(received).toEqual(command);
      expect(
        JSON.parse(Buffer.from(response.body_base64 ?? "", "base64").toString("utf8")),
      ).toEqual({
        protocol_version: 1,
        disposition: { kind: "created", message_id: "msg_attachment_fixture" },
      });
    } finally {
      await app.close();
    }
  });

  it("dispatches a trusted approval callback only to the dedicated internal handler", async () => {
    const relayProjectRef = createRelayProjectRef();
    const accountRef = createRelayAccountRef();
    const installation = { platform: "feishu", installation_ref: "installation_fixture" };
    const command: TrustedApprovalDecisionCommand = {
      protocol_version: 1,
      command_id: createIdempotencyKey(),
      relay_project_ref: relayProjectRef,
      binding_ref: "binding_fixture",
      receipt: {
        receipt_key: "callback_receipt_fixture",
        installation,
        external_event_ref: "callback_event_fixture",
        event_kind: "card_action",
        received_at: "2026-08-25T12:00:01.000Z",
        attempt: 1,
      },
      actor: {
        kind: "human",
        account_ref: accountRef,
        display_name: "Ada",
        membership: { relay_project_ref: relayProjectRef, label: "member" },
        channel: "platform_card_callback",
        external_subject: {
          installation,
          subject_kind: "human",
          subject_ref: "open_id:member_fixture",
        },
        binding_ref: "binding_fixture",
        verified_at: "2026-08-25T12:00:02.000Z",
      },
      callback: {
        message_ref: "message_card_fixture",
        action_ref: `action_${"a".repeat(32)}`,
        card_revision: `cardrev_${"b".repeat(32)}`,
      },
      approval_id: "approval_fixture",
      decision_id: "allow_once",
    };
    const app = createHostServer({ logger: false });
    let received: TrustedApprovalDecisionCommand | undefined;
    const handler = createHostProjectApiTunnelRequestHandler({
      app,
      projectSurface: "feishu",
      trustedMetadataStore: createTrustedRelaySessionMetadataStore(),
      integrationApprovalDecision: (input) => {
        received = input;
        return { kind: "accepted" };
      },
    });
    try {
      const response = await handler({
        request_id: "approval-callback-1",
        method: "POST",
        path: "/internal/integration/v1/approval-decisions",
        headers: {},
        body_base64: Buffer.from(JSON.stringify(command), "utf8").toString("base64"),
        metadata: {
          integration_delivery: {
            protocol_version: 1,
            relay_project_ref: relayProjectRef,
            installation,
            binding_ref: "binding_fixture",
            receipt_key: "callback_receipt_fixture",
            verified_at: "2026-08-25T12:00:02.000Z",
          },
        },
      });
      expect(received).toEqual(command);
      expect(
        JSON.parse(Buffer.from(response.body_base64 ?? "", "base64").toString("utf8")),
      ).toEqual({ protocol_version: 1, disposition: { kind: "accepted" } });

      received = undefined;
      const mismatch = await handler({
        request_id: "approval-callback-2",
        method: "POST",
        path: "/internal/integration/v1/approval-decisions",
        headers: {},
        body_base64: Buffer.from(JSON.stringify(command), "utf8").toString("base64"),
        metadata: {
          integration_delivery: {
            protocol_version: 1,
            relay_project_ref: relayProjectRef,
            installation,
            binding_ref: "binding_fixture",
            receipt_key: "different_receipt",
            verified_at: "2026-08-25T12:00:02.000Z",
          },
        },
      });
      expect(received).toBeUndefined();
      expect(
        JSON.parse(Buffer.from(mismatch.body_base64 ?? "", "base64").toString("utf8")),
      ).toEqual({
        protocol_version: 1,
        disposition: { kind: "invalid", reason_code: "trusted_metadata_mismatch" },
      });
    } finally {
      await app.close();
    }
  });

  it("dispatches a managed Reference operation only with matching operation metadata", async () => {
    const relayProjectRef = createRelayProjectRef();
    const installation = { platform: "feishu", installation_ref: "installation_fixture" };
    const externalSubject = {
      installation,
      subject_kind: "human" as const,
      subject_ref: "open_id:owner_fixture",
    };
    const command: TrustedManagedReferenceIngestionCommand = {
      protocol_version: 1,
      command_id: createIdempotencyKey(),
      operation_ref: "managed_sync_fixture",
      relay_project_ref: relayProjectRef,
      binding_ref: "binding_fixture",
      source: {
        source_ref: "managed_ref_fixture",
        adapter_key: "feishu_docx",
        installation,
        external_subject: externalSubject,
        reference_path: "docs/reference/feishu-docx-fixture.txt",
      },
      remote_revision_ref: "3",
      content: {
        size_bytes: 5,
        sha256: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        media_type: "text/plain; charset=utf-8",
      },
      staged_upload: {
        upload_id: createRelayUploadRef(),
        file_name: "feishu-docx-fixture.txt",
        size_bytes: 5,
        sha256: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        media_type: "text/plain; charset=utf-8",
      },
      actor: {
        kind: "human",
        account_ref: createRelayAccountRef(),
        display_name: "Ada",
        membership: { relay_project_ref: relayProjectRef, label: "owner" },
        channel: "platform_document_sync",
        external_subject: externalSubject,
        binding_ref: "binding_fixture",
        verified_at: "2026-09-07T00:00:00.000Z",
      },
    };
    const app = createHostServer({ logger: false });
    let received: TrustedManagedReferenceIngestionCommand | undefined;
    const handler = createHostProjectApiTunnelRequestHandler({
      app,
      projectSurface: "feishu",
      trustedMetadataStore: createTrustedRelaySessionMetadataStore(),
      integrationManagedReference: (input) => {
        received = input;
        return Promise.resolve({ kind: "updated", current_blob_oid: "a".repeat(40) });
      },
    });
    try {
      const metadata = {
        protocol_version: 1 as const,
        relay_project_ref: relayProjectRef,
        installation,
        binding_ref: "binding_fixture",
        operation_ref: "managed_sync_fixture",
        verified_at: "2026-09-07T00:00:00.000Z",
      };
      const response = await handler({
        request_id: "managed-reference-1",
        method: "POST",
        path: "/internal/integration/v1/managed-references",
        headers: {},
        body_base64: Buffer.from(JSON.stringify(command), "utf8").toString("base64"),
        metadata: { integration_delivery: metadata },
      });
      expect(received).toEqual(command);
      expect(
        JSON.parse(Buffer.from(response.body_base64 ?? "", "base64").toString("utf8")),
      ).toEqual({
        protocol_version: 1,
        disposition: { kind: "updated", current_blob_oid: "a".repeat(40) },
      });

      const rejected = await handler({
        request_id: "managed-reference-2",
        method: "POST",
        path: "/internal/integration/v1/managed-references",
        headers: {},
        body_base64: Buffer.from(JSON.stringify(command), "utf8").toString("base64"),
        metadata: {
          integration_delivery: { ...metadata, operation_ref: "managed_sync_other" },
        },
      });
      expect(
        JSON.parse(Buffer.from(rejected.body_base64 ?? "", "base64").toString("utf8")),
      ).toMatchObject({
        disposition: { kind: "invalid", reason_code: "trusted_metadata_mismatch" },
      });
    } finally {
      await app.close();
    }
  });

  it("preserves binary Host Project API responses in non-stream tunnel dispatch", async () => {
    const relayProjectRef = createRelayProjectRef();
    const trustedMetadataStore = createTrustedRelaySessionMetadataStore();
    const binaryPayload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff]);
    const app = createHostServer({
      logger: false,
      projectApi: {
        project: {
          project_id: createProjectId(),
          display_name: "Example",
          identity_source: "git_config",
        },
        server: {
          version: "0.0.0",
          started_at: "2026-05-12T00:00:00.000Z",
          mode: "development",
        },
        relay: {
          getState: () => ({
            status: "connected",
            relay_url: "http://127.0.0.1:4370",
            relay_project_ref: relayProjectRef,
            join_token_reusable: true,
          }),
        },
        trustedMetadataStore,
        getRepo: () => ({
          mainline_branch: HOST_MAINLINE_BRANCH,
          mainline_timeline: { entries: [] },
          mainline_clean: true,
        }),
        now: () => new Date("2026-05-13T00:00:00.000Z"),
      },
    });
    app.get("/api/v1/binary-test", async (_request, reply) =>
      reply.header("content-type", "image/png").send(binaryPayload),
    );
    const handler = createHostProjectApiTunnelRequestHandler({
      app,
      trustedMetadataStore,
    });

    try {
      const response = await handler({
        request_id: "binary-1",
        method: "GET",
        path: "/api/v1/binary-test",
        headers: {},
        metadata: {
          relay_session_context: {
            account_ref: createRelayAccountRef(),
            display_name: "Ada",
            avatar: { kind: "initials", initials: "AD", color: "green" },
            membership: {
              label: "member",
              relay_project_ref: relayProjectRef,
              joined_at: "2026-05-12T11:30:00.000Z",
            },
            client_session_id: createRelayClientSessionId(),
            client_session_created_at: "2026-05-12T12:00:00.000Z",
          },
        },
      });

      expect(response.status_code).toBe(200);
      expect(response.headers?.["content-type"]).toBe("image/png");
      expect(Buffer.from(response.body_base64 ?? "", "base64").equals(binaryPayload)).toBe(true);
    } finally {
      await app.close();
    }
  });

  it("preserves disallowed HTTP methods so the Host route can reject them", async () => {
    const trustedMetadataStore = createTrustedRelaySessionMetadataStore();
    const app = createHostServer({ logger: false });
    app.route({
      method: "TRACE",
      url: "/method-test",
      handler: (request, reply) => reply.send(request.method),
    });
    const handler = createHostProjectApiTunnelRequestHandler({ app, trustedMetadataStore });

    try {
      const response = await handler({
        request_id: "method-1",
        method: "TRACE",
        path: "/method-test",
        headers: {},
        metadata: {
          relay_session_context: {
            account_ref: createRelayAccountRef(),
            display_name: "Ada",
            avatar: { kind: "initials", initials: "AD", color: "green" },
            membership: {
              label: "member",
              relay_project_ref: createRelayProjectRef(),
              joined_at: "2026-05-12T11:30:00.000Z",
            },
            client_session_id: createRelayClientSessionId(),
            client_session_created_at: "2026-05-12T12:00:00.000Z",
          },
        },
      });

      expect(response.status_code).toBe(200);
      expect(Buffer.from(response.body_base64 ?? "", "base64").toString("utf8")).toBe("TRACE");
    } finally {
      await app.close();
    }
  });

  it("streams Host Project API responses through loopback fetch with trusted metadata", async () => {
    const relayProjectRef = createRelayProjectRef();
    const trustedMetadataStore = createTrustedRelaySessionMetadataStore();
    const trustedAccountRef = createRelayAccountRef();
    const starts: unknown[] = [];
    const chunks: string[] = [];
    const handler = createHostProjectApiTunnelStreamRequestHandler({
      baseUrl: "http://127.0.0.1:4371",
      trustedMetadataStore,
      fetch: (input, init) => {
        expect(fetchInputUrl(input)).toBe("http://127.0.0.1:4371/api/v1/events?after=cursor-0");
        const headers = init?.headers as Record<string, string>;
        const metadata = trustedMetadataStore.consume(
          headers[TRUSTED_RELAY_METADATA_REQUEST_HEADER] ?? "",
        );
        expect(metadata).toMatchObject({
          relay_session_context: {
            account_ref: trustedAccountRef,
          },
        });

        return Promise.resolve(
          new Response("event: connection.ready\n\n", {
            status: 200,
            headers: {
              "content-type": "text/event-stream; charset=utf-8",
            },
          }),
        );
      },
    });

    await handler(
      {
        request_id: "stream-1",
        method: "GET",
        path: "/api/v1/events?after=cursor-0",
        headers: {},
        metadata: {
          relay_session_context: {
            account_ref: trustedAccountRef,
            display_name: "Ada",
            avatar: { kind: "initials", initials: "AD", color: "green" },
            membership: {
              label: "member",
              relay_project_ref: relayProjectRef,
              joined_at: "2026-05-12T11:30:00.000Z",
            },
            client_session_id: createRelayClientSessionId(),
            client_session_created_at: "2026-05-12T12:00:00.000Z",
          },
        },
      },
      {
        signal: new AbortController().signal,
        start: (response) => {
          starts.push(response);
        },
        write: (chunk) => {
          chunks.push(Buffer.from(chunk).toString("utf8"));
        },
        end: () => {},
        error: () => {
          throw new Error("unexpected stream error");
        },
      },
    );

    expect(starts).toEqual([
      {
        status_code: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
        },
      },
    ]);
    expect(chunks.join("")).toBe("event: connection.ready\n\n");
  });
});
