import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import {
  createIdempotencyKey,
  createProjectId,
  createRelayAccountRef,
  createRelayProjectRef,
  createWorkflowInvocationRef,
  type ClarificationRoundRef,
} from "@tutti/shared/ids";
import type { TrustedConversationSourceIngestionCommand } from "@tutti/shared/schemas/internal";

import {
  readMainChatMessageWindow,
  openTaskCompileClarificationRound,
  readClarificationRoundMessagesWindow,
  readActiveClarificationProjection,
} from "../collaboration-state/index.js";
import {
  runSendClarificationRoundMessage,
  runSubmitClarificationRound,
} from "../control-plane/clarification-commands.js";
import { dispatchIntegrationClarification } from "../server-shell/http/integration-clarification-dispatch.js";
import { openHostProjectStore, type HostProjectStore } from "../store/index.js";
import { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";

import { ingestTrustedConversationSource } from "./external-source.js";
import { materializePromptSourceMessages } from "../control-plane/task-source-context.js";
import { compactScratchpadSourceMessages } from "../control-plane/scratchpad-source-messages.js";
import { messageTextForTuttiMention } from "../collaboration-state/message-context.js";
import { externalReferenceMessageContext } from "../reference-access/message-context.js";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));
const acceptedNow = () => new Date("2026-08-25T10:00:02.000Z");

function withFixture(
  run: (fixture: { store: HostProjectStore; events: WorkspaceEventBus }) => void,
): void {
  const root = mkdtempSync(join(tmpdir(), "tutti-external-ingestion-"));
  const store = openHostProjectStore({
    localStoreRoot: root,
    projectId: createProjectId(),
    migrationsDirectory,
    now: acceptedNow,
  });
  try {
    run({ store, events: new WorkspaceEventBus({ now: acceptedNow }) });
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

function makeCommand(
  overrides: {
    commandId?: ReturnType<typeof createIdempotencyKey>;
    messageRef?: string;
    text?: string;
    attachments?: TrustedConversationSourceIngestionCommand["source"]["attachments"];
  } = {},
): TrustedConversationSourceIngestionCommand {
  const installation = {
    platform: "feishu",
    installation_ref: "installation_fixture",
  };
  const externalSubject = {
    installation,
    subject_kind: "human" as const,
    subject_ref: "open_id:owner_fixture",
  };
  const relayProjectRef = createRelayProjectRef();
  const accountRef = createRelayAccountRef();
  return {
    protocol_version: 1,
    command_id: overrides.commandId ?? createIdempotencyKey(),
    relay_project_ref: relayProjectRef,
    binding_ref: "binding_fixture",
    receipt: {
      receipt_key: `receipt_${overrides.messageRef ?? "fixture"}`,
      installation,
      external_event_ref: "event_fixture",
      event_kind: "conversation_source",
      received_at: "2026-08-25T10:00:01.000Z",
      attempt: 1,
    },
    actor: {
      kind: "human",
      account_ref: accountRef,
      display_name: "Ada",
      membership: { relay_project_ref: relayProjectRef, label: "owner" },
      channel: "platform_h5",
      external_subject: externalSubject,
      binding_ref: "binding_fixture",
      verified_at: "2026-08-25T10:00:01.000Z",
    },
    source: {
      locator: {
        conversation: {
          installation,
          conversation_ref: "chat_fixture",
        },
        message_ref: overrides.messageRef ?? "message_fixture",
      },
      revision_ref: "revision_fixture",
      author: {
        account_ref: accountRef,
        display_name: "Ada",
        external_subject: externalSubject,
      },
      content: {
        kind: "text",
        text: overrides.text ?? "Please ship the onboarding flow.",
        mentions: [],
      },
      attachments: overrides.attachments ?? [],
      external_created_at: "2026-08-25T10:00:00.000Z",
      observed_at: "2026-08-25T10:00:01.000Z",
      adapter_version: "feishu-sdk-1.73.0",
    },
  };
}

describe("trusted external conversation source ingestion", () => {
  it("pins a direct parent once, reuses its bounded context and hints without a second source", () => {
    withFixture(({ store, events }) => {
      const sourceRef = `external_ref_${"a".repeat(32)}`;
      const parent = makeCommand({ messageRef: "om_parent", text: "@tenso Review this image." });
      parent.source.external_references = [
        {
          source_ref: sourceRef,
          kind: "feishu_image",
          name: "Shared image 1",
          created_at: acceptedNow().toISOString(),
        },
      ];
      ingestTrustedConversationSource({ store, events, command: parent });
      const command = makeCommand({
        messageRef: "om_reply",
        text: "Please use the second layout.",
      });
      command.source.locator.conversation.parent_message_ref = "om_parent";
      const info = vi.fn();
      const notify = vi.fn();
      const result = ingestTrustedConversationSource({
        store,
        events,
        command,
        logger: { info },
        scratchpadSource: { notify },
      });
      expect(result.kind).toBe("created");
      const messages = readMainChatMessageWindow(store.db).items;
      const reply = messages.find((message) => message.body === command.source.content.text)!;
      expect(reply.refs?.reply_context).toMatchObject({
        status: "resolved",
        role: "human",
        text: parent.source.content.text,
        truncated: false,
        external_reference_sources: [sourceRef],
      });
      expect(messageTextForTuttiMention(reply)).toBe(command.source.content.text);
      expect(externalReferenceMessageContext(reply.refs)).toEqual({
        external_reference_sources: [sourceRef],
      });
      const sources = [{ message_id: reply.id }];
      const compiled = materializePromptSourceMessages(store.db, sources);
      expect(compiled).toHaveLength(1);
      expect(compiled[0]?.text).toContain("quoted earlier message");
      expect(compiled[0]?.text).toContain(sourceRef);
      expect(compactScratchpadSourceMessages([reply])[0]?.text).toContain("Review this image.");
      expect(info).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: "integration_source_accepted",
          reply_resolution: "resolved",
          message_id: reply.id,
        }),
        expect.any(String),
      );
      expect(JSON.stringify(info.mock.calls)).not.toContain("second layout");
      expect(JSON.stringify(info.mock.calls)).not.toContain("Review this image");
      expect(
        ingestTrustedConversationSource({
          store,
          events,
          command: { ...command, command_id: createIdempotencyKey() },
          scratchpadSource: { notify },
        }).kind,
      ).toBe("duplicate");
      expect(notify).toHaveBeenCalledTimes(1);
      expect(() =>
        store.db.prepare("UPDATE messages SET refs_json = '{}' WHERE id = ?").run(reply.id),
      ).toThrow(/immutable/iu);
    });
  });

  it("does not backfill a late parent on retry or treat root/thread as a direct parent", () => {
    withFixture(({ store, events }) => {
      const command = makeCommand({ messageRef: "om_reply", text: "Late parent reply" });
      command.source.locator.conversation.parent_message_ref = "om_late";
      ingestTrustedConversationSource({ store, events, command });
      ingestTrustedConversationSource({
        store,
        events,
        command: makeCommand({ messageRef: "om_late" }),
      });
      expect(ingestTrustedConversationSource({ store, events, command }).kind).toBe("duplicate");
      expect(
        readMainChatMessageWindow(store.db).items.find(
          (message) => message.body === "Late parent reply",
        )?.refs?.reply_context,
      ).toEqual({
        status: "unavailable",
        reason_code: "parent_not_observed_in_binding",
      });
      const rootOnly = makeCommand({ messageRef: "om_root_only", text: "No direct parent" });
      rootOnly.source.locator.conversation.root_message_ref = "om_late";
      rootOnly.source.locator.conversation.thread_ref = "omt_fixture";
      ingestTrustedConversationSource({ store, events, command: rootOnly });
      expect(
        readMainChatMessageWindow(store.db).items.find((item) => item.body === "No direct parent")
          ?.refs?.reply_context,
      ).toBeUndefined();
    });
  });

  it.each(["installation", "conversation", "binding", "self"] as const)(
    "does not resolve a parent from another %s scope",
    (scope) => {
      withFixture(({ store, events }) => {
        const parent = makeCommand({ messageRef: "om_parent" });
        ingestTrustedConversationSource({ store, events, command: parent });
        const command = makeCommand({ messageRef: "om_reply", text: "Reply" });
        const conversation = command.source.locator.conversation;
        conversation.parent_message_ref = scope === "self" ? "om_reply" : "om_parent";
        if (scope === "installation")
          conversation.installation.installation_ref = "other_installation";
        if (scope === "conversation") conversation.conversation_ref = "other_chat";
        if (scope === "binding") {
          command.binding_ref = "other_binding";
          command.actor.binding_ref = "other_binding";
        }
        expect(ingestTrustedConversationSource({ store, events, command }).kind).toBe("created");
        expect(
          readMainChatMessageWindow(store.db).items.find((item) => item.body === "Reply")?.refs
            ?.reply_context,
        ).toMatchObject({ status: "unavailable" });
      });
    },
  );

  it("redacts before truncation and never lets a diagnostic failure reject committed input", () => {
    withFixture(({ store, events }) => {
      const parent = makeCommand({
        messageRef: "om_parent",
        text: `sk-proj-example-secret ${"x".repeat(2500)}`,
      });
      ingestTrustedConversationSource({ store, events, command: parent });
      const command = makeCommand({ messageRef: "om_reply", text: "Reply" });
      command.source.locator.conversation.parent_message_ref = "om_parent";
      expect(
        ingestTrustedConversationSource({
          store,
          events,
          command,
          logger: {
            info: () => {
              throw new Error("sink unavailable");
            },
          },
        }).kind,
      ).toBe("created");
      const reply = readMainChatMessageWindow(store.db).items.find((item) => item.body === "Reply")
        ?.refs?.reply_context;
      expect(reply).toMatchObject({ status: "resolved", truncated: true });
      if (reply?.status !== "resolved") throw new Error("Expected resolved quote");
      expect(reply.text).toHaveLength(2000);
      expect(reply.text).toContain("[REDACTED:provider_api_key]");
      expect(reply.text).not.toContain("sk-proj-example-secret");
    });
  });

  it("does not recursively copy ancestor context or attach round answers to ordinary chat", () => {
    withFixture(({ store, events }) => {
      const parent = makeCommand({ messageRef: "om_origin", text: "Original" });
      parent.source.external_references = [
        {
          source_ref: `external_ref_${"b".repeat(32)}`,
          kind: "feishu_image",
          name: "Image",
          created_at: acceptedNow().toISOString(),
        },
      ];
      ingestTrustedConversationSource({ store, events, command: parent });
      const middle = makeCommand({ messageRef: "om_middle", text: "Middle" });
      middle.source.locator.conversation.parent_message_ref = "om_origin";
      ingestTrustedConversationSource({ store, events, command: middle });
      const last = makeCommand({ messageRef: "om_last", text: "Last" });
      last.source.locator.conversation.parent_message_ref = "om_middle";
      ingestTrustedConversationSource({ store, events, command: last });
      expect(
        readMainChatMessageWindow(store.db).items.find((m) => m.body === "Last")?.refs
          ?.reply_context,
      ).toMatchObject({ status: "resolved", text: "Middle", external_reference_sources: [] });
      const round = openTaskCompileClarificationRound(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        request_payload: { summary: "Choose", request: "Blue?" },
        now: acceptedNow,
      }).round;
      const answer = makeCommand({ messageRef: "om_answer", text: "Yes" });
      answer.clarification_round_ref = round.id;
      ingestTrustedConversationSource({
        store,
        events,
        command: answer,
        controlPlane: {
          sendClarificationRoundMessage: (roundId, payload, author) =>
            runSendClarificationRoundMessage({
              store,
              events,
              roundId,
              payload,
              author,
              now: acceptedNow,
            }),
          submitClarificationRound: vi.fn(),
        },
      });
      const ordinary = makeCommand({ messageRef: "om_ordinary", text: "Ordinary" });
      ordinary.source.locator.conversation.parent_message_ref = "om_answer";
      ingestTrustedConversationSource({ store, events, command: ordinary });
      expect(
        readMainChatMessageWindow(store.db).items.find((m) => m.body === "Ordinary")?.refs
          ?.reply_context,
      ).toMatchObject({ status: "unavailable" });
    });
  });

  it.each(["human", "bot"] as const)(
    "records a %s Feishu round reply with @tenso without enqueuing a read-only answer",
    (actorKind) => {
      withFixture(({ store, events }) => {
        const round = openTaskCompileClarificationRound(store.db, {
          workflow_ref: createWorkflowInvocationRef(),
          request_payload: { summary: "Choose", request: "Blue or green?" },
          now: acceptedNow,
        }).round;
        const command = makeCommand({ text: "@tenso Use blue." });
        command.clarification_round_ref = round.id;
        command.source.locator.conversation.parent_message_ref = "om_card";
        if (actorKind === "bot") {
          const subject = { ...command.actor.external_subject, subject_kind: "bot" as const };
          command.actor = {
            ...command.actor,
            kind: "bot",
            purpose: "development_operator",
            channel: "platform_chat",
            membership: { ...command.actor.membership, label: "member" },
            external_subject: subject,
          };
          command.source.author.external_subject = subject;
        }
        const enqueue = vi.fn();
        const register = vi.fn();
        const notify = vi.fn();
        const submit = vi.fn(() => {
          throw new Error("Reply must not submit the round");
        });
        const options = {
          store,
          events,
          command,
          now: acceptedNow,
          chatAssistant: { register, enqueue },
          scratchpadSource: { notify },
          controlPlane: {
            sendClarificationRoundMessage: (
              roundId: ClarificationRoundRef,
              payload: { body: string },
              author: Parameters<typeof runSendClarificationRoundMessage>[0]["author"],
            ) =>
              runSendClarificationRoundMessage({
                store,
                events,
                roundId,
                payload,
                author,
                now: acceptedNow,
              }),
            submitClarificationRound: submit,
          },
        };
        const created = ingestTrustedConversationSource(options);
        expect(created.kind).toBe("created");
        for (const commandId of [command.command_id, createIdempotencyKey()]) {
          expect(
            ingestTrustedConversationSource({
              ...options,
              command: { ...command, command_id: commandId },
            }),
          ).toEqual({
            kind: "duplicate",
            message_id: created.kind === "created" ? created.message_id : "unreachable",
          });
        }
        const messages = readClarificationRoundMessagesWindow(
          store.db,
          round.id as ClarificationRoundRef,
        )?.items;
        expect(messages).toHaveLength(2);
        // This fixture gives the request and reply the same timestamp. Inspect the
        // exact accepted message, not the random-ID tie-break order of that window.
        expect(
          messages?.find(
            (message) => created.kind === "created" && message.id === created.message_id,
          ),
        ).toMatchObject({
          body: command.source.content.text,
          message_kind: "user_text",
          author: { kind: actorKind === "bot" ? "system" : "human" },
          ...(actorKind === "bot" ? { refs: { development_operator: true } } : {}),
        });
        expect(readActiveClarificationProjection(store.db)).toMatchObject({
          state: "active",
          round: { status: "writable", answer_revision: 1, successor_status: "not_materialized" },
        });
        expect(readMainChatMessageWindow(store.db).items).toHaveLength(1); // Opening card only.
        expect(
          store.db.prepare("SELECT COUNT(*) AS count FROM external_source_mappings").get(),
        ).toEqual({ count: 1 });
        expect(
          store.db.prepare("SELECT COUNT(*) AS count FROM control_plane_intents").get(),
        ).toEqual({ count: 0 });
        expect(enqueue).not.toHaveBeenCalled();
        expect(register).not.toHaveBeenCalled();
        expect(notify).not.toHaveBeenCalled();
        expect(submit).not.toHaveBeenCalled();
      });
    },
  );

  it("writes a directed source only to its round, preserving atomic external evidence and duplicate replay", () => {
    withFixture(({ store, events }) => {
      const round = openTaskCompileClarificationRound(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        request_payload: { summary: "Choose", request: "Blue or green?" },
        now: acceptedNow,
      }).round;
      const controlPlane = {
        sendClarificationRoundMessage: (
          roundId: Parameters<typeof runSendClarificationRoundMessage>[0]["roundId"],
          payload: { body: string },
          author: Parameters<typeof runSendClarificationRoundMessage>[0]["author"],
        ) =>
          runSendClarificationRoundMessage({
            store,
            events,
            roundId,
            payload,
            author,
            now: acceptedNow,
          }),
        submitClarificationRound: (
          roundId: Parameters<typeof runSubmitClarificationRound>[0]["roundId"],
          payload: Parameters<typeof runSubmitClarificationRound>[0]["payload"],
          commandId: ReturnType<typeof createIdempotencyKey>,
        ) =>
          runSubmitClarificationRound({
            store,
            events,
            roundId,
            payload,
            commandId,
            now: acceptedNow,
            wakeIntentDispatcher: () => {},
          }),
      };
      const command = makeCommand();
      command.clarification_round_ref = round.id;
      command.source.locator.conversation.parent_message_ref = "om_card";
      const scratchpad: string[] = [];
      const options = {
        store,
        events,
        controlPlane,
        command,
        now: acceptedNow,
        scratchpadSource: { notify: (message: { id: string }) => scratchpad.push(message.id) },
      };
      expect(ingestTrustedConversationSource(options).kind).toBe("created");
      expect(
        ingestTrustedConversationSource({
          ...options,
          command: { ...command, command_id: createIdempotencyKey() },
        }).kind,
      ).toBe("duplicate");
      expect(scratchpad).toEqual([]);
      expect(readMainChatMessageWindow(store.db).items).toHaveLength(1);
      expect(
        readClarificationRoundMessagesWindow(store.db, round.id as ClarificationRoundRef)?.items,
      ).toHaveLength(2);
      expect(store.db.prepare("SELECT COUNT(*) AS n FROM external_source_mappings").get()).toEqual({
        n: 1,
      });

      const { actor, source } = command;
      const trusted = {
        protocol_version: 1 as const,
        command_id: createIdempotencyKey(),
        operation_ref: "callback_fixture",
        relay_project_ref: command.relay_project_ref,
        binding_ref: command.binding_ref,
        conversation: source.locator.conversation,
        external_subject: source.author.external_subject,
        origin: {
          kind: "card_callback" as const,
          message_ref: "om_card",
          action_ref: "action_fixture",
        },
        operation: { kind: "submit" as const, round_id: round.id, expected_answer_revision: 1 },
        actor: { ...actor, channel: "platform_card_callback" as const },
      };
      let called = 0;
      const request = {
        request_id: "request_fixture",
        method: "POST",
        path: "/internal/integration/v1/clarification",
        headers: {},
        body_base64: Buffer.from(JSON.stringify(trusted)).toString("base64"),
        metadata: {
          integration_delivery: {
            protocol_version: 1 as const,
            installation: source.locator.conversation.installation,
            relay_project_ref: command.relay_project_ref,
            binding_ref: command.binding_ref,
            operation_ref: trusted.operation_ref,
            verified_at: actor.verified_at,
          },
        },
      };
      const handler = {
        integrationClarification: () => {
          called++;
          return {
            protocol_version: 1 as const,
            disposition: { kind: "queried" as const, active: { state: "none" as const } },
          };
        },
      };
      dispatchIntegrationClarification(handler, request);
      expect(called).toBe(1);
      request.metadata.integration_delivery.operation_ref = "callback_other";
      const rejected = dispatchIntegrationClarification(handler, request);
      expect(Buffer.from(rejected.body_base64!, "base64").toString("utf8")).toContain(
        "trusted_metadata_mismatch",
      );
      expect(called).toBe(1);
    });
  });
  it("creates one canonical message and maps response-loss retry with a new command as duplicate", () => {
    withFixture(({ store, events }) => {
      const frames: string[] = [];
      const scratchpad: string[] = [];
      events.subscribe((frame) => frames.push(frame));
      const firstCommand = makeCommand();

      const created = ingestTrustedConversationSource({
        store,
        events,
        command: firstCommand,
        scratchpadSource: { notify: (message) => scratchpad.push(message.id) },
        now: acceptedNow,
      });
      const duplicate = ingestTrustedConversationSource({
        store,
        events,
        command: { ...firstCommand, command_id: createIdempotencyKey() },
        scratchpadSource: { notify: (message) => scratchpad.push(message.id) },
        now: acceptedNow,
      });

      expect(created).toMatchObject({ kind: "created" });
      expect(duplicate).toEqual({
        kind: "duplicate",
        message_id: created.kind === "created" ? created.message_id : "unreachable",
      });
      expect(readMainChatMessageWindow(store.db, { limit: 10 }).items).toHaveLength(1);
      expect(frames).toHaveLength(1);
      expect(scratchpad).toHaveLength(1);
      expect(
        store.db
          .prepare<[], { count: number }>("SELECT COUNT(*) AS count FROM external_source_mappings")
          .get()?.count,
      ).toBe(1);
      expect(
        store.db
          .prepare<
            [],
            { count: number }
          >("SELECT COUNT(*) AS count FROM external_source_revision_observations")
          .get()?.count,
      ).toBe(1);
    });
  });

  it("replays the same Host command without repeating side effects", () => {
    withFixture(({ store, events }) => {
      const command = makeCommand();
      const first = ingestTrustedConversationSource({ store, events, command, now: acceptedNow });
      const replay = ingestTrustedConversationSource({ store, events, command, now: acceptedNow });

      expect(first).toMatchObject({ kind: "created" });
      expect(replay).toEqual({
        kind: "duplicate",
        message_id: first.kind === "created" ? first.message_id : "unreachable",
      });
      expect(readMainChatMessageWindow(store.db, { limit: 10 }).items).toHaveLength(1);
    });
  });

  it("rejects unsupported attachment and oversized text before canonical writes", () => {
    withFixture(({ store, events }) => {
      const attachment = ingestTrustedConversationSource({
        store,
        events,
        command: makeCommand({
          attachments: [{ attachment_ref: "file_fixture", attachment_kind: "file" }],
        }),
        now: acceptedNow,
      });
      const oversized = ingestTrustedConversationSource({
        store,
        events,
        command: makeCommand({
          messageRef: "message_oversized",
          text: "x".repeat(100_001),
        }),
        now: acceptedNow,
      });

      expect(attachment).toEqual({ kind: "unsupported", reason_code: "attachments_unsupported" });
      expect(oversized).toEqual({ kind: "invalid", reason_code: "trusted_command_invalid" });
      expect(readMainChatMessageWindow(store.db, { limit: 10 }).items).toEqual([]);
    });
  });

  it("keeps mapped canonical evidence and revision observations immutable", () => {
    withFixture(({ store, events }) => {
      const result = ingestTrustedConversationSource({
        store,
        events,
        command: makeCommand(),
        now: acceptedNow,
      });
      if (result.kind !== "created") {
        throw new Error("expected created source");
      }

      expect(() =>
        store.db
          .prepare<[string, string]>("UPDATE messages SET body = ? WHERE id = ?")
          .run("mutated", result.message_id),
      ).toThrow(/evidence is immutable/iu);
      expect(() =>
        store.db.prepare<[]>("DELETE FROM external_source_revision_observations").run(),
      ).toThrow(/append-only/iu);
      expect(() =>
        store.db.prepare<[string]>("DELETE FROM messages WHERE id = ?").run(result.message_id),
      ).toThrow(/FOREIGN KEY constraint failed/iu);
    });
  });
});
