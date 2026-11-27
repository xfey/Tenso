import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createProjectId,
  createWorkflowInvocationRef,
  type ClarificationRoundRef,
} from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  createClarificationRoundMessage,
  createMainChatAgentMessage,
  createMainChatMessage,
  openTaskCompileClarificationRound,
  readClarificationRoundMessagesWindow,
  readMainChatMessageWindow,
} from "../collaboration-state/index.js";
import { openHostProjectStore, type HostProjectStore } from "../store/index.js";
import {
  readCommunicationLanguage,
  writeCommunicationLanguage,
} from "../collaboration-state/communication-language.js";
import { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import { chatLanguageContext } from "./language-context.js";
import { chatRequestStatus, readChatRequest } from "./requests.js";
import {
  containsTuttiMention,
  ReadOnlyChatAssistant,
  type ReadOnlyChatAssistantModel,
} from "./index.js";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function withTempStore<T>(fn: (store: HostProjectStore) => Promise<T>): Promise<T> {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-chat-assistant-store-"));
  const store = openHostProjectStore({
    localStoreRoot: join(tempDir, "store"),
    projectId: createProjectId(),
    migrationsDirectory,
    now: () => new Date("2026-05-23T00:00:00.000Z"),
  });

  return fn(store).finally(() => {
    store.close();
    rmSync(tempDir, { recursive: true, force: true });
  });
}

describe("read-only chat assistant", () => {
  it("persists a long answer completely, including the requirement in its middle", async () => {
    await withTempStore(async (store) => {
      const answer = "开始" + "答".repeat(10_000) + "中间约束" + "复".repeat(10_000) + "结束";
      const trigger = createMainChatMessage(store.db, { body: "@tenso 请解释", author: { kind: "human" } });
      const assistant = new ReadOnlyChatAssistant({
        project: { project_id: createProjectId(), display_name: "Long answer" },
        store, events: new WorkspaceEventBus(), workspaceRoot: "/unused",
        model: { answer: () => Promise.resolve({ answer }) },
      });
      assistant.enqueue({ message: trigger });
      await assistant.waitForIdle();
      expect(readMainChatMessageWindow(store.db).items.find((item) => item.author.kind === "agent")?.body).toBe(answer);
      assistant.stopAccepting();
    });
  });

  it("keeps the current language trigger last without learning from a reply or later chat", async () => {
    await withTempStore((store) => {
      const now = () => new Date("2026-09-16T10:00:00.000Z");
      writeCommunicationLanguage(store.db, {
        owner: { kind: "project", ref: "current" },
        language: { locale: "zh-Hans", preference: "fixed", basis: "explicit" },
        now,
      });
      createMainChatMessage(store.db, {
        body: "先讨论中文方案。",
        author: { kind: "human" },
        now,
      });
      const trigger = createMainChatMessage(store.db, {
        body: "@tenso Please explain the current plan in English.",
        author: { kind: "human" },
        now: () => new Date("2026-09-16T10:01:00.000Z"),
      });
      createMainChatMessage(store.db, {
        body: "这条后续消息不属于问题提出时的上下文。",
        author: { kind: "human" },
        now: () => new Date("2026-09-16T10:02:00.000Z"),
      });
      const context = chatLanguageContext(store.db, trigger, { mainChat: 3, round: 50 });
      expect(context).toMatchObject({
        scope: "reply",
        inherited: { locale: "zh-Hans", preference: "fixed" },
        evidence: [
          { role: "human", text: "先讨论中文方案。" },
          { role: "human", text: "Please explain the current plan in English." },
        ],
      });
      expect(
        chatLanguageContext(
          store.db,
          { ...trigger, author: { kind: "system" }, refs: { development_operator: true } },
          { mainChat: 3, round: 50 },
        ).evidence.at(-1)?.role,
      ).toBe("operator");
      expect(readCommunicationLanguage(store.db)).toMatchObject({
        locale: "zh-Hans",
        preference: "fixed",
      });
      return Promise.resolve();
    });
  });

  it("correlates safe queue, provider and reply stages without logging content", async () => {
    await withTempStore(async (store) => {
      const logs: Record<string, unknown>[] = [];
      const assistant = new ReadOnlyChatAssistant({
        project: { project_id: createProjectId(), display_name: "private-project-name" },
        store,
        events: new WorkspaceEventBus(),
        workspaceRoot: "/private/project/path",
        logger: { info: (fields) => logs.push(fields), warn: (fields) => logs.push(fields) },
        model: {
          answer: (input) => {
            input.onProgress?.({ stage: "provider_queued" });
            input.onProgress?.({ stage: "provider_started" });
            input.onProgress?.({ stage: "context_ready", invocation_ref: "event_fixture" });
            input.onProgress?.({ stage: "skills_ready", skill_count: 6 });
            input.onProgress?.({ stage: "turn_started" });
            input.onProgress?.({ stage: "turn_completed", completed_tool_count: 2 });
            return Promise.resolve({ answer: "private-answer-body" });
          },
        },
      });
      const message = createMainChatMessage(store.db, {
        body: "@tenso private-trigger-body",
        author: { kind: "human" },
      });
      assistant.enqueue({ message });
      await assistant.waitForIdle();
      expect(logs.map((log) => log.stage)).toEqual([
        "queued",
        "inspection_wait",
        "language_context",
        "model_requested",
        "provider_queued",
        "provider_started",
        "context_ready",
        "skills_ready",
        "turn_started",
        "turn_completed",
        "reply_persisted",
      ]);
      expect(new Set(logs.map((log) => log.chat_request_ref)).size).toBe(1);
      expect(
        logs.every(
          (log) => log.trigger_message_ref === message.id && typeof log.elapsed_ms === "number",
        ),
      ).toBe(true);
      expect(JSON.stringify(logs)).not.toContain("private-");
      expect(JSON.stringify(logs)).not.toContain("/private/project");
    });
  });

  it("records provider failure codes without projecting errors into logs or replies", async () => {
    await withTempStore(async (store) => {
      const logs: Record<string, unknown>[] = [];
      const assistant = new ReadOnlyChatAssistant({
        project: { project_id: createProjectId(), display_name: "Example" },
        store,
        events: new WorkspaceEventBus(),
        workspaceRoot: "/tmp/fixture",
        logger: { info: (fields) => logs.push(fields), warn: (fields) => logs.push(fields) },
        model: {
          answer: (input) => {
            input.onProgress?.({ stage: "provider_failed", reason_code: "skill_selection_failed" });
            return Promise.reject(new Error("private-token-and-provider-output"));
          },
        },
      });
      assistant.enqueue({
        message: createMainChatMessage(store.db, {
          body: "@tenso test",
          author: { kind: "human" },
        }),
      });
      await assistant.waitForIdle();
      expect(logs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            stage: "provider_failed",
            reason_code: "skill_selection_failed",
          }),
          expect.objectContaining({ stage: "failed", reason_code: "answer_failed" }),
          expect.objectContaining({ stage: "reply_persisted" }),
        ]),
      );
      const messages = readMainChatMessageWindow(store.db).items;
      expect(messages).toHaveLength(2);
      expect(JSON.stringify({ logs, messages })).not.toContain("private-token-and-provider-output");
    });
  });

  it("does not create a second reply after a post-commit callback fails", async () => {
    await withTempStore(async (store) => {
      const logs: Record<string, unknown>[] = [];
      const assistant = new ReadOnlyChatAssistant({
        project: { project_id: createProjectId(), display_name: "Example" },
        store,
        events: new WorkspaceEventBus(),
        workspaceRoot: "/tmp/fixture",
        logger: { info: (fields) => logs.push(fields), warn: (fields) => logs.push(fields) },
        model: { answer: () => Promise.resolve({ answer: "Answer persisted" }) },
        onScratchpadSourceChanged: () => {
          throw new Error("private-callback-failure");
        },
      });
      assistant.enqueue({
        message: createMainChatMessage(store.db, {
          body: "@tenso test",
          author: { kind: "human" },
        }),
      });
      await assistant.waitForIdle();
      expect(readMainChatMessageWindow(store.db).items).toHaveLength(2);
      expect(logs.at(-1)).toMatchObject({
        stage: "notification_failed",
        reason_code: "reply_failed",
      });
      expect(JSON.stringify(logs)).not.toContain("private-callback-failure");
    });
  });

  it("keeps answers working when the diagnostic sink fails", async () => {
    await withTempStore(async (store) => {
      const broken = () => {
        throw new Error("log write failed");
      };
      const assistant = new ReadOnlyChatAssistant({
        project: { project_id: createProjectId(), display_name: "Example" },
        store,
        events: new WorkspaceEventBus(),
        workspaceRoot: "/tmp/fixture",
        logger: { info: broken, warn: broken },
        model: { answer: () => Promise.resolve({ answer: "Normal answer" }) },
      });
      assistant.enqueue({
        message: createMainChatMessage(store.db, {
          body: "@tenso test",
          author: { kind: "human" },
        }),
      });
      await assistant.waitForIdle();
      expect(
        readMainChatMessageWindow(store.db).items.some(
          (message) => message.body === "Normal answer",
        ),
      ).toBe(true);
    });
  });

  it("detects explicit @tenso mentions only", () => {
    expect(containsTuttiMention("@tenso 这个项目入口在哪里？")).toBe(true);
    expect(containsTuttiMention("Hi @TENSO, check this")).toBe(true);
    expect(containsTuttiMention("(@tenso)")).toBe(true);
    expect(containsTuttiMention("tenso 这个项目入口在哪里？")).toBe(false);
    expect(containsTuttiMention("email@tenso.example")).toBe(false);
    for (const text of ["@tensos", "@tenso_bot", "@tenso-bot", "中文@tenso", "@tutti", "@TUTTI"]) {
      expect(containsTuttiMention(text)).toBe(false);
    }
  });

  it("ignores @tenso found only in Artifact page semantics", async () => {
    await withTempStore(async (store) => {
      let answers = 0;
      const assistant = new ReadOnlyChatAssistant({
        project: { project_id: createProjectId(), display_name: "Example" },
        store,
        events: new WorkspaceEventBus(),
        workspaceRoot: "/tmp/tutti-chat-assistant-workspace",
        model: {
          answer() {
            answers += 1;
            return Promise.resolve({ answer: "Unexpected answer" });
          },
        },
      });
      const message = createMainChatMessage(store.db, {
        body: "Artifact feedback: @tenso settings\n1. Target: button @tenso invite",
        author: { kind: "human", display_name: "Ada" },
        refs: {
          artifact_feedback: {
            kind: "artifact_feedback",
            version: 1,
            preview_generation: "generation-one",
            artifact_title: "@tenso settings",
            inspector_version: 1,
            annotations: [
              {
                document_url: "/@tenso",
                comment: "Increase the contrast.",
                target: {
                  snapshot: {
                    element_kind: "control",
                    tag_name: "button",
                    accessible_name: "@tenso invite",
                    context: [],
                  },
                  anchor: {
                    version: 1,
                    semantic_path: [],
                    selector_path: [{ root: "document", selector: "button" }],
                  },
                },
              },
            ],
          },
        },
      });

      expect(assistant.enqueue({ message })).toEqual({ triggered: false });
      await assistant.waitForIdle();
      expect(answers).toBe(0);
      expect(readMainChatMessageWindow(store.db).items).toHaveLength(1);
    });
  });

  it("writes a normal main-chat agent message for an answer", async () => {
    await withTempStore(async (store) => {
      let observedPrompt = "";
      const model: ReadOnlyChatAssistantModel = {
        answer(input) {
          observedPrompt = input.prompt;
          return Promise.resolve({
            answer: "入口信息在 `README.md`，它提到 server entry 是 `src/server.ts`。",
          });
        },
      };
      const events = new WorkspaceEventBus({
        now: () => new Date("2026-05-23T00:00:00.000Z"),
      });
      let scratchpadSourceChanged = 0;
      const assistant = new ReadOnlyChatAssistant({
        project: {
          project_id: createProjectId(),
          display_name: "Example",
        },
        store,
        events,
        workspaceRoot: "/tmp/tutti-chat-assistant-workspace",
        model,
        onScratchpadSourceChanged: () => {
          scratchpadSourceChanged += 1;
        },
        now: () => new Date("2026-05-23T00:00:00.000Z"),
      });
      createMainChatMessage(store.db, {
        body: "older context should not be directly included",
        author: { kind: "human", ref: "relay_account_test", display_name: "Ada" },
        now: () => new Date("2026-05-22T23:57:00.000Z"),
      });
      for (let index = 0; index < 27; index++)
        createMainChatMessage(store.db, {
          body: `retained context ${index}`,
          author: { kind: "human", ref: "relay_account_test", display_name: "Ada" },
          now: () => new Date(Date.parse("2026-05-22T23:57:01.000Z") + index * 1000),
        });
      createMainChatMessage(store.db, {
        body: "recent context one",
        author: { kind: "human", ref: "relay_account_test", display_name: "Ada" },
        now: () => new Date("2026-05-22T23:58:00.000Z"),
      });
      createMainChatAgentMessage(store.db, {
        body: "recent context two",
        now: () => new Date("2026-05-22T23:59:00.000Z"),
      });
      const message = createMainChatMessage(store.db, {
        body: "@tenso 这个项目入口在哪里？",
        author: { kind: "human", ref: "relay_account_test", display_name: "Ada" },
        now: () => new Date("2026-05-23T00:00:00.000Z"),
      });

      expect(assistant.enqueue({ message })).toEqual({ triggered: true });
      await assistant.waitForIdle();

      const messages = readMainChatMessageWindow(store.db).items;
      expect(messages).toHaveLength(32);
      const assistantMessage = messages.find((item) => item.author.kind === "agent" && item.body !== "recent context two");
      expect(assistantMessage).toMatchObject({
        author: { kind: "agent", ref: "tutti", display_name: "Tenso" },
        message_kind: "agent_text",
        body: "入口信息在 `README.md`，它提到 server entry 是 `src/server.ts`。",
      });
      expect(observedPrompt).toContain('"display_name": "Example"');
      expect(observedPrompt).toContain('"author_display_name": "Ada"');
      expect(observedPrompt).toContain('"author_display_name": "Tenso"');
      expect(observedPrompt).not.toContain('"author_display_name": "Tutti"');
      expect(observedPrompt).toContain("Context can be sufficient for ordinary questions");
      expect(observedPrompt).toContain("Project Docs");
      expect(observedPrompt).toContain("Scratchpad");
      expect(observedPrompt).toContain("Worklist/task detail");
      expect(observedPrompt).toContain("requires verification in this invocation");
      expect(observedPrompt).toContain("@tenso 这个项目入口在哪里？");
      expect(observedPrompt).toContain("retained context 0");
      expect(observedPrompt).toContain("recent context one");
      expect(observedPrompt).toContain("recent context two");
      expect(observedPrompt).not.toContain("repo_context");
      expect(observedPrompt).not.toContain("older context should not be directly included");
      expect(observedPrompt).toContain("read-main-chat");
      expect(observedPrompt).not.toContain("read-scratchpad");
      expect(observedPrompt).not.toContain("read-worklist");
      expect(observedPrompt).toContain("read-references");
      expect(observedPrompt).not.toContain("product.md");
      expect(observedPrompt).not.toContain("docs/reference/files");
      expect(observedPrompt).not.toContain("project_id");
      expect(observedPrompt).not.toContain("message_id");
      expect(observedPrompt).not.toContain("message_kind");
      expect(observedPrompt).not.toContain("created_at");
      expect(observedPrompt).not.toContain("relay_account_test");
      expect(observedPrompt).not.toContain("context_sources");
      expect(observedPrompt).not.toContain("safety");
      expect(scratchpadSourceChanged).toBe(1);
    });
  });

  it("writes a bounded failure message when the model fails", async () => {
    await withTempStore(async (store) => {
      const model: ReadOnlyChatAssistantModel = {
        answer() {
          return Promise.reject(new Error("raw provider failure with sk-test-secret-value"));
        },
      };
      let scratchpadSourceChanged = 0;
      const assistant = new ReadOnlyChatAssistant({
        project: {
          project_id: createProjectId(),
          display_name: "Example",
        },
        store,
        events: new WorkspaceEventBus(),
        workspaceRoot: "/tmp/tutti-chat-assistant-workspace",
        model,
        onScratchpadSourceChanged: () => {
          scratchpadSourceChanged += 1;
        },
      });
      const message = createMainChatMessage(store.db, {
        body: "@tenso 现在可以帮我看一下吗？",
        author: { kind: "human", ref: "relay_account_test", display_name: "Ada" },
      });

      assistant.enqueue({ message });
      await assistant.waitForIdle();

      const assistantMessage = readMainChatMessageWindow(store.db).items.find(
        (item) => item.author.kind === "agent",
      );
      expect(assistantMessage).toMatchObject({
        author: { kind: "agent", ref: "tutti", display_name: "Tenso" },
        message_kind: "agent_text",
        refs: { scratchpad_source: "exclude" },
      });
      expect(assistantMessage?.body).toContain("Tenso could not finish this answer");
      expect(assistantMessage?.body).toContain("Send your question again later");
      expect(assistantMessage?.body).not.toContain("sk-test-secret-value");
      expect(scratchpadSourceChanged).toBe(0);
    });
  });

  it("serializes mentions and waits for repo inspection availability", async () => {
    await withTempStore(async (store) => {
      const inspectionAvailable = deferred<void>();
      const firstAnswer = deferred<{ answer: string }>();
      let activeAnswers = 0;
      let maxActiveAnswers = 0;
      const observedPrompts: string[] = [];
      const assistant = new ReadOnlyChatAssistant({
        project: { project_id: createProjectId(), display_name: "Example" },
        store,
        events: new WorkspaceEventBus(),
        workspaceRoot: "/tmp/tutti-chat-assistant-workspace",
        waitForInspectionAvailability: () => inspectionAvailable.promise,
        model: {
          async answer(input) {
            observedPrompts.push(input.prompt);
            activeAnswers += 1;
            maxActiveAnswers = Math.max(maxActiveAnswers, activeAnswers);
            try {
              if (observedPrompts.length === 1) {
                return await firstAnswer.promise;
              }
              return { answer: "second answer" };
            } finally {
              activeAnswers -= 1;
            }
          },
        },
      });
      const first = createMainChatMessage(store.db, {
        body: "@tenso first question",
        author: { kind: "human", display_name: "Ada" },
      });
      const second = createMainChatMessage(store.db, {
        body: "@tenso second question",
        author: { kind: "human", display_name: "Ada" },
      });

      assistant.enqueue({ message: first });
      assistant.enqueue({ message: second });
      await Promise.resolve();
      expect(observedPrompts).toHaveLength(0);

      inspectionAvailable.resolve();
      await Promise.resolve();
      expect(observedPrompts).toHaveLength(1);
      firstAnswer.resolve({ answer: "first answer" });
      await assistant.waitForIdle();

      expect(maxActiveAnswers).toBe(1);
      expect(observedPrompts).toHaveLength(2);
      expect(
        readMainChatMessageWindow(store.db)
          .items.filter((message) => message.author.kind === "agent")
          .map((message) => message.body)
          .sort(),
      ).toEqual(["first answer", "second answer"]);
    });
  });

  it("bounds the pending mention queue", async () => {
    await withTempStore(async (store) => {
      const firstAnswer = deferred<{ answer: string }>();
      let answerCalls = 0;
      const assistant = new ReadOnlyChatAssistant({
        project: { project_id: createProjectId(), display_name: "Example" },
        store,
        events: new WorkspaceEventBus(),
        workspaceRoot: "/tmp/tutti-chat-assistant-workspace",
        maxQueuedMentions: 1,
        model: {
          answer() {
            answerCalls += 1;
            return answerCalls === 1
              ? firstAnswer.promise
              : Promise.resolve({ answer: "queued answer" });
          },
        },
      });
      const messages = ["first", "second", "overflow"].map((label) =>
        createMainChatMessage(store.db, {
          body: `@tenso ${label}`,
          author: { kind: "human", display_name: "Ada" },
        }),
      );

      for (const message of messages) {
        assistant.enqueue({ message });
      }
      expect(
        readMainChatMessageWindow(store.db).items.some((message) =>
          message.body.includes("busy answering other questions"),
        ),
      ).toBe(true);

      firstAnswer.resolve({ answer: "first answer" });
      await assistant.waitForIdle();
      expect(answerCalls).toBe(2);
    });
  });

  it("retains unstarted mentions when admission stops without starting another model call", async () => {
    await withTempStore(async (store) => {
      const activeAnswer = deferred<{ answer: string }>();
      let answerCalls = 0;
      const assistant = new ReadOnlyChatAssistant({
        project: { project_id: createProjectId(), display_name: "Example" },
        store,
        events: new WorkspaceEventBus(),
        workspaceRoot: "/tmp/tutti-chat-assistant-workspace",
        model: {
          answer() {
            answerCalls += 1;
            return activeAnswer.promise;
          },
        },
      });
      const first = createMainChatMessage(store.db, {
        body: "@tenso first",
        author: { kind: "human", display_name: "Ada" },
      });
      const queued = createMainChatMessage(store.db, {
        body: "@tenso queued",
        author: { kind: "human", display_name: "Ada" },
      });
      const rejected = createMainChatMessage(store.db, {
        body: "@tenso after stop",
        author: { kind: "human", display_name: "Ada" },
      });

      assistant.enqueue({ message: first });
      assistant.enqueue({ message: queued });
      await Promise.resolve();
      assistant.stopAccepting();
      expect(assistant.enqueue({ message: rejected })).toEqual({ triggered: false });
      activeAnswer.resolve({ answer: "active answer" });
      await assistant.waitForIdle();

      expect(answerCalls).toBe(1);
      const agentBodies = readMainChatMessageWindow(store.db)
        .items.filter((message) => message.author.kind === "agent")
        .map((message) => message.body);
      expect(agentBodies).toEqual(["active answer"]);
      expect(chatRequestStatus(readChatRequest(store.db, queued.id)!)).toMatchObject({
        status: "queued",
      });
    });
  });

  it("writes a clarification-round agent message with round-centered context", async () => {
    await withTempStore(async (store) => {
      let observedPrompt = "";
      const model: ReadOnlyChatAssistantModel = {
        answer(input) {
          observedPrompt = input.prompt;
          return Promise.resolve({
            answer: "建议先确认登录方式；如果暂时无法决定，可以把邮箱登录作为 MVP 默认。",
          });
        },
      };
      const assistant = new ReadOnlyChatAssistant({
        project: {
          project_id: createProjectId(),
          display_name: "Example",
        },
        store,
        events: new WorkspaceEventBus({
          now: () => new Date("2026-05-23T00:06:00.000Z"),
        }),
        workspaceRoot: "/tmp/tutti-chat-assistant-workspace",
        model,
        now: () => new Date("2026-05-23T00:06:00.000Z"),
      });
      createMainChatMessage(store.db, {
        body: "main chat before round",
        author: { kind: "human", ref: "relay_account_test", display_name: "Ada" },
        now: () => new Date("2026-05-23T00:01:00.000Z"),
      });
      const workflowRef = createWorkflowInvocationRef();
      writeCommunicationLanguage(store.db, {
        owner: { kind: "workflow", ref: workflowRef },
        language: { locale: "zh-Hans", preference: "auto", basis: "discussion" },
        now: () => new Date("2026-05-23T00:02:00.000Z"),
      });
      const opened = openTaskCompileClarificationRound(store.db, {
        workflow_ref: workflowRef,
        request_payload: {
          title: "Login decision",
          summary: "Need to choose the MVP login path.",
          request: "Which login path should we use first?",
        },
        now: () => new Date("2026-05-23T00:02:00.000Z"),
      });
      const roundId = opened.round.id as ClarificationRoundRef;
      writeCommunicationLanguage(store.db, {
        owner: { kind: "project", ref: "current" },
        language: { locale: "fr", preference: "fixed", basis: "explicit" },
        now: () => new Date("2026-05-23T00:03:00.000Z"),
      });
      createMainChatMessage(store.db, {
        body: "main chat after round should stay out of direct round context",
        author: { kind: "human", ref: "relay_account_test", display_name: "Ada" },
        now: () => new Date("2026-05-23T00:03:00.000Z"),
      });
      createClarificationRoundMessage(store.db, {
        round_id: roundId,
        body: "I lean toward email login.",
        author: { kind: "human", ref: "relay_account_test", display_name: "Ada" },
        now: () => new Date("2026-05-23T00:04:00.000Z"),
      });
      const trigger = createClarificationRoundMessage(store.db, {
        round_id: roundId,
        body: "@tenso 这里还需要确认什么？",
        author: { kind: "human", ref: "relay_account_test", display_name: "Ada" },
        now: () => new Date("2026-05-23T00:05:00.000Z"),
      });
      expect(chatLanguageContext(store.db, trigger, { mainChat: 3, round: 50 })).toMatchObject({
        inherited: { locale: "zh-Hans", preference: "auto" },
        evidence: [
          { role: "human", text: "I lean toward email login." },
          { role: "human", text: "这里还需要确认什么？" },
        ],
      });

      expect(assistant.enqueue({ message: trigger })).toEqual({ triggered: true });
      await assistant.waitForIdle();

      const roundMessages = readClarificationRoundMessagesWindow(store.db, roundId)?.items;
      expect(readChatRequest(store.db, trigger.id)?.notice_locale).toBe("zh-Hans");
      expect(roundMessages?.at(-1)).toMatchObject({
        scope: {
          kind: "clarification_round",
          clarification_round_ref: roundId,
        },
        author: { kind: "agent" },
        message_kind: "agent_text",
        body: "建议先确认登录方式；如果暂时无法决定，可以把邮箱登录作为 MVP 默认。",
      });
      expect(readMainChatMessageWindow(store.db).items).toEqual([
        expect.objectContaining({ body: "main chat before round" }),
        expect.objectContaining({ message_kind: "clarification_card" }),
        expect.objectContaining({
          body: "main chat after round should stay out of direct round context",
        }),
      ]);
      expect(observedPrompt).toContain('"mode": "clarification_round"');
      expect(observedPrompt).toContain('"title": "Login decision"');
      expect(observedPrompt).toContain("Which login path should we use first?");
      expect(observedPrompt).toContain("I lean toward email login.");
      expect(observedPrompt).toContain("@tenso 这里还需要确认什么？");
      expect(observedPrompt).toContain("main chat before round");
      expect(observedPrompt).not.toContain("main chat after round should stay out");
    });
  });

  it("does not enqueue ordinary chat messages", async () => {
    await withTempStore(async (store) => {
      let called = false;
      const assistant = new ReadOnlyChatAssistant({
        project: {
          project_id: createProjectId(),
          display_name: "Example",
        },
        store,
        events: new WorkspaceEventBus(),
        workspaceRoot: "/tmp/tutti-chat-assistant-workspace",
        model: {
          answer() {
            called = true;
            return Promise.resolve({ answer: "unused" });
          },
        },
      });
      const message = createMainChatMessage(store.db, {
        body: "我们先讨论实现方案。",
        author: { kind: "human", ref: "relay_account_test", display_name: "Ada" },
      });

      expect(assistant.enqueue({ message })).toEqual({ triggered: false });
      await assistant.waitForIdle();

      expect(called).toBe(false);
      expect(readMainChatMessageWindow(store.db).items).toHaveLength(1);
    });
  });
});
