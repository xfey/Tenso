import { Value } from "@sinclair/typebox/value";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createActivityRef,
  createApprovalRequestId,
  createIdempotencyKey,
  createProjectId,
  createRelayAccountRef,
  createRelayProjectRef,
  createRunResultId,
  createTaskId,
  createWorkflowInvocationRef,
  type ClarificationRoundRef,
} from "@tutti/shared/ids";
import {
  PlatformOutboundContentSchema,
  type TrustedConversationSourceIngestionCommand,
} from "@tutti/shared/schemas/internal";
import { describe, expect, it } from "vitest";

import { ReadOnlyChatAssistant } from "../chat-assistant/index.js";
import {
  compactScratchpadSourceMessages,
  shouldUseMessageAsScratchpadSource,
} from "../control-plane/scratchpad-source-messages.js";
import { materializePromptSourceMessages } from "../control-plane/task-source-context.js";
import { ingestTrustedConversationSource } from "../collaboration-ingestion/index.js";
import {
  createMainChatAgentMessage,
  createMainChatMessage,
  createClarificationRoundMessage,
  openTaskCompileClarificationRound,
  readMainChatMessageWindow,
} from "../collaboration-state/index.js";
import { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import { openHostProjectStore, type HostProjectStore } from "../store/index.js";
import { HostPlatformOutboundCoordinator } from "./coordinator.js";
import {
  initializePlatformOutboundEventCapture,
  createPlatformStatusOutboundIntent,
  materializePlatformStatusOutboundIntents,
  claimDuePlatformOutboundIntent,
  readPlatformOutboundIntent,
  recoverInterruptedPlatformOutboundIntents,
} from "./repository.js";
import type { HostPlatformOutboundLogger, HostPlatformOutboundWorkItem } from "./types.js";
import { HostPlatformOutboundWorker } from "./worker.js";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));
const now = () => new Date("2026-08-27T01:00:00.000Z");
const silentLogger: HostPlatformOutboundLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

async function withStore(
  run: (store: HostProjectStore, root: string) => Promise<void> | void,
): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "tutti-platform-outbound-"));
  const store = openHostProjectStore({
    localStoreRoot: root,
    projectId: createProjectId(),
    migrationsDirectory,
    now,
  });
  try {
    await run(store, root);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

function trustedMention(): TrustedConversationSourceIngestionCommand {
  const installation = { platform: "feishu", installation_ref: "feishu_fixture" };
  const relayProjectRef = createRelayProjectRef();
  const accountRef = createRelayAccountRef();
  const externalSubject = {
    installation,
    subject_kind: "human" as const,
    subject_ref: "open_id:owner",
  };
  return {
    protocol_version: 1,
    command_id: createIdempotencyKey(),
    relay_project_ref: relayProjectRef,
    binding_ref: "binding_fixture",
    receipt: {
      receipt_key: "receipt_fixture",
      installation,
      external_event_ref: "event_fixture",
      event_kind: "conversation_source",
      received_at: "2026-08-27T00:59:59.000Z",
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
      verified_at: "2026-08-27T00:59:59.000Z",
    },
    source: {
      locator: {
        conversation: { installation, conversation_ref: "chat_fixture" },
        message_ref: "message_fixture",
      },
      revision_ref: "revision_fixture",
      author: { account_ref: accountRef, display_name: "Ada", external_subject: externalSubject },
      content: { kind: "text", text: "@Tenso summarize this decision.", mentions: [] },
      attachments: [],
      external_created_at: "2026-08-27T00:59:58.000Z",
      observed_at: "2026-08-27T00:59:59.000Z",
      adapter_version: "feishu-sdk-1.73.0",
    },
  };
}

describe("Host platform outbound", () => {
  it("captures an H5 round @Tenso response even before the opening card has been materialized", async () => {
    await withStore(async (store, root) => {
      const events = new WorkspaceEventBus({ now });
      ingestTrustedConversationSource({ store, events, command: trustedMention(), now });
      const sent: HostPlatformOutboundWorkItem[] = [];
      const worker = new HostPlatformOutboundWorker(
        store,
        {
          deliver: (item) => {
            sent.push(item);
            return Promise.resolve({
              protocol_version: 1,
              disposition: { kind: "accepted", delivery_ref: "delivery_fixture" },
            });
          },
        },
        silentLogger,
        { now },
      );
      const coordinator = new HostPlatformOutboundCoordinator(store, worker, silentLogger, now);
      const round = openTaskCompileClarificationRound(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        request_payload: { summary: "Choose", request: "Blue or green?" },
        now,
      }).round;
      const trigger = createClarificationRoundMessage(store.db, {
        round_id: round.id as ClarificationRoundRef,
        body: "@Tenso explain these choices",
        author: { kind: "human", ref: "member_fixture", display_name: "Ada" },
        now,
      });
      const assistant = new ReadOnlyChatAssistant({
        project: { project_id: createProjectId(), display_name: "Fixture" },
        store,
        events,
        workspaceRoot: root,
        model: { answer: () => Promise.resolve({ answer: "Blue is appropriate." }) },
        onAgentMessageCreated: ({ tx, triggerMessage, responseMessage }) =>
          coordinator.captureAgentResponse(tx, { triggerMessage, responseMessage }),
        now,
      });
      expect(assistant.enqueue({ message: trigger }).triggered).toBe(true);
      await assistant.waitForIdle();
      for (let i = 0; i < 4; i++) await worker.runOnce();
      expect(sent.filter((item) => item.content.kind === "clarification")).toHaveLength(1);
      expect(sent.find((item) => item.content.kind === "text")?.content).toMatchObject({
        kind: "text",
        text: "Blue is appropriate.",
        clarification_round_ref: round.id,
      });
      expect(readMainChatMessageWindow(store.db).items).toHaveLength(2);
    });
  });
  it.each(["human", "bot"] as const)(
    "atomically captures a Feishu %s Chat Assistant response and hands it off once",
    async (actorKind) => {
      await withStore(async (store, root) => {
        const deliveredBodies: string[] = [];
        const logs: Array<{ level: string; fields: Record<string, unknown>; message: string }> = [];
        const logger: HostPlatformOutboundLogger = {
          info: (fields, message) => logs.push({ level: "info", fields, message }),
          warn: (fields, message) => logs.push({ level: "warn", fields, message }),
          error: (fields, message) => logs.push({ level: "error", fields, message }),
        };
        const worker = new HostPlatformOutboundWorker(
          store,
          {
            deliver(item) {
              if (item.content.kind !== "text") {
                throw new Error("expected_text_content");
              }
              expect(Value.Check(PlatformOutboundContentSchema, item.content)).toBe(true);
              deliveredBodies.push(item.content.text, ...(item.content.continuations ?? []));
              return Promise.resolve({
                protocol_version: 1,
                disposition: { kind: "accepted", delivery_ref: "delivery_fixture" },
              });
            },
          },
          logger,
          { now },
        );
        const coordinator = new HostPlatformOutboundCoordinator(store, worker, logger, now);
        const events = new WorkspaceEventBus({ now });
        const fullAnswer = `Summary: ${"🙂文".repeat(2_050)}`;
        const assistant = new ReadOnlyChatAssistant({
          project: { project_id: createProjectId(), display_name: "Fixture" },
          store,
          events,
          workspaceRoot: root,
          model: { answer: () => Promise.resolve({ answer: fullAnswer }) },
          onAgentMessageCreated: ({ tx, triggerMessage, responseMessage }) =>
            coordinator.captureAgentResponse(tx, { triggerMessage, responseMessage }),
          now,
        });
        const command = trustedMention();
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
        const ingestion = ingestTrustedConversationSource({
          store,
          events,
          command,
          chatAssistant: assistant,
          now,
        });
        expect(ingestion.kind).toBe("created");
        await assistant.waitForIdle();

        const messages = readMainChatMessageWindow(store.db).items;
        const trigger = messages.find((message) => message.message_kind === "user_text");
        expect(trigger).toBeDefined();
        if (actorKind === "bot" && trigger !== undefined) {
          expect(trigger).toMatchObject({
            author: { kind: "system" },
            refs: { development_operator: true },
          });
          expect(shouldUseMessageAsScratchpadSource(trigger)).toBe(true);
          expect(compactScratchpadSourceMessages([trigger])[0]?.role).toBe("operator");
          expect(
            materializePromptSourceMessages(store.db, [{ message_id: trigger.id }])[0]?.role,
          ).toBe("operator");
        }
        const answer = messages.find((message) => message.author.kind === "agent");
        expect(answer?.body).toBe(fullAnswer);
        if (answer !== undefined)
          expect(assistant.enqueue({ message: { ...answer, body: "@Tenso do not loop" } })).toEqual(
            { triggered: false },
          );
        expect(
          ingestTrustedConversationSource({
            store,
            events,
            command,
            chatAssistant: assistant,
            now,
          }),
        ).toMatchObject({ kind: "duplicate" });
        const intent = store.db
          .prepare<
            [],
            { intent_ref: string; canonical_message_id: string }
          >("SELECT intent_ref, canonical_message_id FROM platform_outbound_intents")
          .get();
        expect(intent).toMatchObject({ canonical_message_id: answer?.id });

        await expect(worker.runOnce()).resolves.toMatchObject({
          kind: "handed_off",
          intent: { delivery_ref: "delivery_fixture", disposition: "handed_off" },
        });
        expect(deliveredBodies).toHaveLength(3);
        expect(deliveredBodies.every((part) => part.length <= 3_200)).toBe(true);
        expect(deliveredBodies.map((part) => part.replace(/^\[\d+\/\d+\] /u, "")).join("")).toBe(
          fullAnswer,
        );
        await expect(worker.runOnce()).resolves.toEqual({ kind: "idle" });
        expect(readPlatformOutboundIntent(store.db, intent?.intent_ref ?? "")).toMatchObject({
          disposition: "handed_off",
          attempt_count: 1,
        });
        expect(
          logs.some(
            ({ fields }) =>
              fields.outbound_intent_ref === intent?.intent_ref &&
              fields.canonical_message_ref === answer?.id &&
              fields.stage === "platform_outbound_capture" &&
              fields.disposition === "created",
          ),
        ).toBe(true);
        expect(
          logs.some(
            ({ fields }) =>
              fields.outbound_intent_ref === intent?.intent_ref &&
              fields.canonical_message_ref === answer?.id &&
              fields.stage === "platform_outbound_handoff" &&
              fields.disposition === "accepted" &&
              fields.delivery_ref === "delivery_fixture",
          ),
        ).toBe(true);
        const serializedLogs = JSON.stringify(logs);
        expect(serializedLogs).not.toContain("Summary:");
        expect(serializedLogs).not.toContain("chat_fixture");
      });
    },
  );

  it("does not create an outbound intent for a Standalone-only chat message", async () => {
    await withStore(async (store, root) => {
      const trigger = createMainChatMessage(store.db, {
        body: "@Tenso answer locally.",
        author: { kind: "human", display_name: "Ada" },
        now,
      });
      const worker = new HostPlatformOutboundWorker(
        store,
        {
          deliver: () =>
            Promise.resolve({
              protocol_version: 1,
              disposition: { kind: "unavailable", retryable: true, reason_code: "unused" },
            }),
        },
        silentLogger,
        { now },
      );
      const coordinator = new HostPlatformOutboundCoordinator(store, worker, silentLogger, now);
      const assistant = new ReadOnlyChatAssistant({
        project: { project_id: createProjectId(), display_name: "Fixture" },
        store,
        events: new WorkspaceEventBus({ now }),
        workspaceRoot: root,
        model: { answer: () => Promise.resolve({ answer: "Local answer" }) },
        onAgentMessageCreated: ({ tx, triggerMessage, responseMessage }) =>
          coordinator.captureAgentResponse(tx, { triggerMessage, responseMessage }),
        now,
      });
      assistant.enqueue({ message: trigger });
      await assistant.waitForIdle();
      expect(
        store.db
          .prepare<[], { count: number }>("SELECT COUNT(*) AS count FROM platform_outbound_intents")
          .get()?.count,
      ).toBe(0);
    });
  });

  it("recovers an interrupted Host handoff without changing its identity", async () => {
    await withStore(async (store, root) => {
      const worker = new HostPlatformOutboundWorker(
        store,
        {
          deliver: () =>
            Promise.resolve({
              protocol_version: 1,
              disposition: { kind: "unavailable", retryable: true, reason_code: "relay_offline" },
            }),
        },
        silentLogger,
        { now },
      );
      const coordinator = new HostPlatformOutboundCoordinator(store, worker, silentLogger, now);
      const events = new WorkspaceEventBus({ now });
      const assistant = new ReadOnlyChatAssistant({
        project: { project_id: createProjectId(), display_name: "Fixture" },
        store,
        events,
        workspaceRoot: root,
        model: { answer: () => Promise.resolve({ answer: "A recoverable answer" }) },
        onAgentMessageCreated: ({ tx, triggerMessage, responseMessage }) =>
          coordinator.captureAgentResponse(tx, { triggerMessage, responseMessage }),
        now,
      });
      ingestTrustedConversationSource({
        store,
        events,
        command: trustedMention(),
        chatAssistant: assistant,
        now,
      });
      await assistant.waitForIdle();
      const before = store.db
        .prepare<[], { intent_ref: string }>("SELECT intent_ref FROM platform_outbound_intents")
        .get();
      store.db.prepare("UPDATE platform_outbound_intents SET disposition = 'sending'").run();
      expect(recoverInterruptedPlatformOutboundIntents(store.db, now)).toBe(1);
      expect(readPlatformOutboundIntent(store.db, before?.intent_ref ?? "")).toMatchObject({
        intent_ref: before?.intent_ref,
        disposition: "retry_wait",
        error_code: "worker_interrupted",
      });
    });
  });

  it("materializes high-value canonical status events once without backfilling older messages", async () => {
    await withStore(async (store) => {
      ingestTrustedConversationSource({
        store,
        events: new WorkspaceEventBus({ now }),
        command: trustedMention(),
        now,
      });
      const oldMessage = createMainChatAgentMessage(store.db, {
        body: "Old completed task",
        refs: {
          scratchpad_source: "exclude",
          task_id: createTaskId(),
          task_result: {
            kind: "task_result",
            status: "completed",
            title: "Task completed",
            task_id: createTaskId(),
            task_title: "Old task",
            result_key: "task-result:old",
            summary: "Old result",
            latest_run_result_id: createRunResultId(),
          },
        },
        now: () => new Date("2026-08-27T00:59:59.000Z"),
      });
      initializePlatformOutboundEventCapture(store.db, now);
      const clarification = openTaskCompileClarificationRound(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        activity_ref: createActivityRef(),
        request_payload: {
          title: "Choose scope",
          summary: "The task scope needs a decision.",
          request: "Which scope should Tenso use?",
        },
        now,
      });
      const completedTaskId = createTaskId();
      const completed = createMainChatAgentMessage(store.db, {
        body: `Task completed\n\n${"x".repeat(4_500)}`,
        refs: {
          scratchpad_source: "exclude",
          task_id: completedTaskId,
          task_result: {
            kind: "task_result",
            status: "completed",
            title: "Task completed",
            task_id: completedTaskId,
            task_title: "Compile the release notes",
            result_key: "task-result:completed:fixture",
            summary: "Release notes are ready.",
            latest_run_result_id: createRunResultId(),
          },
        },
        now,
      });
      const failedTaskId = createTaskId();
      const failed = createMainChatAgentMessage(store.db, {
        body: "Task failed\n\nPublish the release.",
        refs: {
          scratchpad_source: "exclude",
          task_id: failedTaskId,
          task_result: {
            kind: "task_result",
            status: "failed",
            title: "Task failed",
            task_id: failedTaskId,
            task_title: "Publish the release",
            result_key: "task-result:failed:fixture",
            summary: "Publishing did not complete.",
            latest_run_result_id: createRunResultId(),
          },
        },
        now,
      });
      const delivered: Array<{
        kind: string;
        target: string;
        canonical: string | null;
        body: string;
      }> = [];
      const worker = new HostPlatformOutboundWorker(
        store,
        {
          deliver(item) {
            if (item.content.kind === "approval_request") {
              throw new Error("expected_text_content");
            }
            delivered.push({
              kind: item.intent.event_kind,
              target: item.intent.target_kind,
              canonical: item.intent.canonical_message_id,
              body: item.content.kind === "text" ? item.content.text : item.content.request,
            });
            return Promise.resolve({
              protocol_version: 1,
              disposition: {
                kind: "accepted",
                delivery_ref: `delivery_${delivered.length}`,
              },
            });
          },
        },
        silentLogger,
        { now },
      );

      await worker.runOnce();
      await worker.runOnce();
      await worker.runOnce();
      await expect(worker.runOnce()).resolves.toEqual({ kind: "idle" });

      expect(delivered).toHaveLength(3);
      expect(delivered).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "needs_input",
            target: "project",
            canonical: clarification.card_message.id,
            body: "Which scope should Tenso use?",
          }),
          expect.objectContaining({
            kind: "task_completed",
            target: "work",
            canonical: completed.id,
            body: "Task completed\n\nCompile the release notes\n\nRelease notes are ready.",
          }),
          expect.objectContaining({
            kind: "task_failed",
            target: "work",
            canonical: failed.id,
            body: "Task failed\n\nPublish the release\n\nPublishing did not complete.",
          }),
        ]),
      );
      const saved = readMainChatMessageWindow(store.db).items.find(
        (message) => message.id === completed.id,
      )!;
      expect(saved.body).toBe(`Task completed\n\n${"x".repeat(4_500)}`);
      expect(saved.refs?.task_result?.summary).toBe("Release notes are ready.");
      expect(shouldUseMessageAsScratchpadSource(saved)).toBe(false);
      expect(delivered.some((item) => item.canonical === oldMessage.id)).toBe(false);
      expect(
        store.db
          .prepare<
            [],
            { count: number }
          >("SELECT COUNT(*) AS count FROM platform_outbound_intents WHERE event_kind != 'chat_response'")
          .get()?.count,
      ).toBe(3);
    });
  });

  it.each([false, true])(
    "preserves captured task result bytes on restart (legacy: %s)",
    async (legacy) => {
      await withStore((store) => {
        ingestTrustedConversationSource({
          store,
          events: new WorkspaceEventBus({ now }),
          command: trustedMention(),
          now,
        });
        initializePlatformOutboundEventCapture(store.db, now);
        const taskId = createTaskId();
        const message = createMainChatAgentMessage(store.db, {
          body: "Original fallback body and full audit context.",
          refs: {
            scratchpad_source: "exclude",
            task_id: taskId,
            task_result: {
              kind: "task_result",
              status: "completed",
              title: "Task completed",
              task_id: taskId,
              task_title: "Registration page",
              result_key: "task-result:restart",
              summary: "Technical details.",
              final_note: "The form is ready. Email still needs setup.",
            },
          },
          now,
        });
        if (legacy)
          createPlatformStatusOutboundIntent(store.db, {
            eventKind: "task_completed",
            eventKey: "task_result:task-result:restart",
            subjectKind: "task_result",
            subjectRef: "task-result:restart",
            targetKind: "work",
            canonicalMessageId: message.id,
            now,
          });
        materializePlatformStatusOutboundIntents(store.db, now);
        const first = claimDuePlatformOutboundIntent(store.db, now)!;
        expect(first.content).toEqual({
          kind: "text",
          text: legacy
            ? message.body
            : "Task completed\n\nRegistration page\n\nThe form is ready. Email still needs setup.",
        });
        expect(first.intent.content_text).toBe(
          legacy ? null : first.content.kind === "text" ? first.content.text : undefined,
        );
        recoverInterruptedPlatformOutboundIntents(store.db, now);
        expect(materializePlatformStatusOutboundIntents(store.db, now)).toEqual([]);
        const replay = claimDuePlatformOutboundIntent(store.db, now)!;
        expect(replay.content).toEqual(first.content);
        expect(replay.intent.intent_ref).toBe(first.intent.intent_ref);
        expect(
          readMainChatMessageWindow(store.db).items.find((item) => item.id === message.id),
        ).toEqual(message);
      });
    },
  );

  it("captures an approval request as a durable status intent without message truth", async () => {
    await withStore(async (store) => {
      ingestTrustedConversationSource({
        store,
        events: new WorkspaceEventBus({ now }),
        command: trustedMention(),
        now,
      });
      let deliveredEvent:
        | {
            kind: string;
            canonical: string | null;
            content: HostPlatformOutboundWorkItem["content"];
          }
        | undefined;
      const worker = new HostPlatformOutboundWorker(
        store,
        {
          deliver(item) {
            deliveredEvent = {
              kind: item.intent.event_kind,
              canonical: item.intent.canonical_message_id,
              content: item.content,
            };
            return Promise.resolve({
              protocol_version: 1,
              disposition: { kind: "accepted", delivery_ref: "delivery_approval" },
            });
          },
        },
        silentLogger,
        { now },
      );
      const coordinator = new HostPlatformOutboundCoordinator(store, worker, silentLogger, now);
      const approvalId = createApprovalRequestId();
      coordinator.captureApprovalRequest({
        approval_id: approvalId,
        request_kind: "command_execution",
        title: "Approve command",
        summary: "Codex wants to publish the release.",
        requested_at: now().toISOString(),
        decisions: [
          {
            decision_id: "allow_once",
            kind: "allow_once",
            label: "Allow once",
            tone: "primary",
          },
          { decision_id: "deny", kind: "deny", label: "Deny", tone: "danger" },
        ],
      });

      await expect(worker.runOnce()).resolves.toMatchObject({ kind: "handed_off" });
      expect(deliveredEvent).toEqual({
        kind: "needs_input",
        canonical: null,
        content: {
          kind: "approval_request",
          approval_id: approvalId,
          title: "Approve command",
          summary: "Codex wants to publish the release.",
          requested_at: now().toISOString(),
          decisions: [
            {
              decision_id: "allow_once",
              kind: "allow_once",
              label: "Allow once",
              tone: "primary",
            },
            { decision_id: "deny", kind: "deny", label: "Deny", tone: "danger" },
          ],
          card_revision: expect.stringMatching(/^cardrev_[0-9a-f]{32}$/u) as string,
        },
      });
      expect(
        store.db
          .prepare<
            [],
            { subject_ref: string; event_key: string }
          >("SELECT subject_ref, event_key FROM platform_outbound_intents WHERE subject_kind = 'approval_request'")
          .get(),
      ).toEqual({
        subject_ref: approvalId,
        event_key: `approval_request:${approvalId}:opened`,
      });
    });
  });

  it("does not create a second canonical answer when post-commit logging is unavailable", async () => {
    await withStore(async (store, root) => {
      const worker = new HostPlatformOutboundWorker(
        store,
        {
          deliver: () =>
            Promise.resolve({
              protocol_version: 1,
              disposition: { kind: "unavailable", retryable: true, reason_code: "unused" },
            }),
        },
        silentLogger,
        { now },
      );
      const coordinator = new HostPlatformOutboundCoordinator(
        store,
        worker,
        {
          info: () => {
            throw new Error("log sink unavailable");
          },
          warn: () => undefined,
          error: () => undefined,
        },
        now,
      );
      const assistant = new ReadOnlyChatAssistant({
        project: { project_id: createProjectId(), display_name: "Fixture" },
        store,
        events: new WorkspaceEventBus({ now }),
        workspaceRoot: root,
        model: { answer: () => Promise.resolve({ answer: "One canonical answer" }) },
        onAgentMessageCreated: ({ tx, triggerMessage, responseMessage }) =>
          coordinator.captureAgentResponse(tx, { triggerMessage, responseMessage }),
        now,
      });
      ingestTrustedConversationSource({
        store,
        events: new WorkspaceEventBus({ now }),
        command: trustedMention(),
        chatAssistant: assistant,
        now,
      });
      await assistant.waitForIdle();

      expect(
        readMainChatMessageWindow(store.db).items.filter(
          (message) => message.author.kind === "agent",
        ),
      ).toHaveLength(1);
      expect(
        store.db
          .prepare<[], { count: number }>("SELECT COUNT(*) AS count FROM platform_outbound_intents")
          .get()?.count,
      ).toBe(1);
    });
  });
});
