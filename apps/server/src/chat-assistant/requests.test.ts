import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { createEventRef, createIdempotencyKey, createProjectId } from "@tutti/shared/ids";
import { createMainChatMessage, readMainChatMessageWindow } from "../collaboration-state/index.js";
import { ingestMainChatMessage } from "../collaboration-ingestion/main-chat.js";
import { openHostProjectStore } from "../store/index.js";
import { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import { ReadOnlyChatAssistant, type ReadOnlyChatAssistantOptions } from "./index.js";
import { chatRequestStatus, readChatRequest, updateChatRequest } from "./requests.js";
import { chatFailure, classifyChatFailure } from "./failures.js";
import { recordExternalReferenceAccessRequirement } from "../reference-access/read-evidence.js";
import { ReferenceAuthorizationRequiredError } from "../reference-access/service.js";
import { writeCommunicationLanguage } from "../collaboration-state/communication-language.js";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "tutti-chat-requests-"));
  const projectId = createProjectId();
  const open = () =>
    openHostProjectStore({
      localStoreRoot: root,
      projectId,
      migrationsDirectory: fileURLToPath(new URL("../../migrations", import.meta.url)),
    });
  let store = open();
  const events = new WorkspaceEventBus();
  const assistants: ReadOnlyChatAssistant[] = [];
  const answer = vi.fn(() => Promise.resolve({ answer: "A saved answer" }));
  const make = (extra: Partial<ReadOnlyChatAssistantOptions> = {}) => {
    const assistant = new ReadOnlyChatAssistant({
      store,
      events,
      project: { project_id: projectId, display_name: "Fixture" },
      workspaceRoot: root,
      model: { answer },
      ...extra,
    });
    assistants.push(assistant);
    return assistant;
  };
  return {
    get store() {
      return store;
    },
    events,
    make,
    answer,
    message: (body = "@tenso explain") =>
      createMainChatMessage(store.db, { body, author: { kind: "human" } }),
    reopen: () => {
      store.close();
      store = open();
    },
    close: async () => {
      for (const assistant of assistants) assistant.stopAccepting();
      await Promise.all(assistants.map((assistant) => assistant.waitForIdle()));
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

describe("durable Chat requests", () => {
  it("keeps a committed answer when the maintenance notification fails", async () => {
    const f = fixture();
    try {
      const warn = vi.fn();
      const assistant = f.make({
        logger: { info: vi.fn(), warn },
        onRequestsChanged: () => {
          throw new Error("private notification failure");
        },
      });
      const message = f.message();
      assistant.enqueue({ message });
      await assistant.waitForIdle();
      expect(readChatRequest(f.store.db, message.id)?.status).toBe("succeeded");
      expect(f.answer).toHaveBeenCalledTimes(1);
      expect(
        readMainChatMessageWindow(f.store.db).items.filter((m) => m.body === "A saved answer"),
      ).toHaveLength(1);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ stage: "maintenance_notification_failed" }),
        "Chat maintenance notification failed",
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain("private notification failure");
    } finally {
      await f.close();
    }
  });

  it("captures notice language at registration and retains it across queueing and reopen", async () => {
    const f = fixture();
    try {
      writeCommunicationLanguage(f.store.db, {
        owner: { kind: "project", ref: "current" },
        language: { locale: "zh-Hans", preference: "auto", basis: "discussion" },
        now: () => new Date(),
      });
      const assistant = f.make();
      const message = f.message("@tenso 请检查任务");
      assistant.register(f.store.db, message);
      expect(readChatRequest(f.store.db, message.id)?.notice_locale).toBe("zh-Hans");
      writeCommunicationLanguage(f.store.db, {
        owner: { kind: "project", ref: "current" },
        language: { locale: "en", preference: "auto", basis: "discussion" },
        now: () => new Date(),
      });
      f.reopen();
      const answer = vi.fn(() =>
        Promise.reject(Object.assign(new Error("Fixture timeout"), { code: "turn_timeout" })),
      );
      const resumed = f.make({ model: { answer } });
      resumed.start();
      await resumed.waitForIdle();
      const state = readChatRequest(f.store.db, message.id)!;
      expect(chatRequestStatus(state)).toMatchObject({
        status: "failed",
        failure: { code: "provider_timeout" },
      });
      expect(chatRequestStatus(state)).not.toHaveProperty("notice_locale");
      const reply = readMainChatMessageWindow(f.store.db).items.find(
        (m) => m.id === state.response_message_id,
      )!;
      expect(reply.body).toContain("这次回答超时了");
      expect(reply.refs?.scratchpad_source).toBe("exclude");
      resumed.enqueue({ message });
      await resumed.waitForIdle();
      expect(answer).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  });

  it("uses the captured traditional-Chinese notice on interrupted-answer recovery", async () => {
    const f = fixture();
    try {
      writeCommunicationLanguage(f.store.db, {
        owner: { kind: "project", ref: "current" },
        language: { locale: "zh-TW", preference: "fixed", basis: "explicit" },
        now: () => new Date(),
      });
      const assistant = f.make();
      const message = f.message();
      assistant.register(f.store.db, message);
      updateChatRequest(
        f.store.db,
        readChatRequest(f.store.db, message.id)!,
        { status: "running", phase: "answer", attemptRef: createEventRef() },
        new Date().toISOString(),
      );
      f.reopen();
      const resumed = f.make();
      resumed.start();
      await resumed.waitForIdle();
      expect(f.answer).not.toHaveBeenCalled();
      const request = readChatRequest(f.store.db, message.id)!;
      expect(request.notice_locale).toBe("zh-Hant");
      expect(
        readMainChatMessageWindow(f.store.db).items.find(
          (m) => m.id === request.response_message_id,
        )?.body,
      ).toContain("請重新傳送問題");
    } finally {
      await f.close();
    }
  });
  it("correlates multiple attempts to shared authorization without restarting them", async () => {
    const f = fixture();
    const authorization = {
      authorization_ref: `ref_auth_${"a".repeat(32)}`,
      profile: "docx" as const,
      status: "pending" as const,
      expires_at: "2026-09-18T00:00:00.000Z",
    };
    const invocations: string[] = [];
    try {
      const answer = vi.fn<NonNullable<ReadOnlyChatAssistantOptions["model"]>["answer"]>(
        ({ onProgress }) => {
          const invocation = {
            reference_invocation_ref: createEventRef(),
            expires_at: authorization.expires_at,
          };
          invocations.push(invocation.reference_invocation_ref);
          onProgress?.({
            stage: "context_ready",
            invocation_ref: invocation.reference_invocation_ref,
          });
          const requestRef = createEventRef();
          recordExternalReferenceAccessRequirement(
            f.store.db,
            invocation,
            requestRef,
            authorization,
          );
          recordExternalReferenceAccessRequirement(
            f.store.db,
            invocation,
            requestRef,
            authorization,
          );
          return Promise.reject(
            new ReferenceAuthorizationRequiredError({
              kind: "authorization_required",
              authorization,
            }),
          );
        },
      );
      const assistant = f.make({ model: { answer } });
      const messages = [f.message(), f.message()];
      for (const message of messages) assistant.register(f.store.db, message);
      assistant.start();
      await assistant.waitForIdle();
      assistant.stopAccepting();
      expect(answer).toHaveBeenCalledTimes(2);
      for (const message of messages)
        expect(chatRequestStatus(readChatRequest(f.store.db, message.id)!)).toMatchObject({
          status: "failed",
          failure: { code: "reference_authorization_required", recovery: "none" },
        });
      f.reopen();
      const rows = f.store.db
        .prepare(
          `SELECT c.invocation_ref, a.authorization_ref FROM chat_request_invocations c JOIN external_reference_access_requirements a ON a.invocation_ref = c.invocation_ref`,
        )
        .all();
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(
        expect.arrayContaining(
          invocations.map((invocation_ref) => ({
            invocation_ref,
            authorization_ref: authorization.authorization_ref,
          })),
        ),
      );
      const restarted = f.make();
      restarted.start();
      await restarted.waitForIdle();
      expect(f.answer).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });
  it("keeps queue overflow terminal even if the failure notice cannot be written", async () => {
    const f = fixture();
    try {
      const assistant = f.make({
        maxQueuedMentions: 1,
        onAgentMessageCreated: () => {
          throw new Error("notice unavailable");
        },
      });
      assistant.register(f.store.db, f.message("@tenso first"));
      const rejected = f.message("@tenso overflow");
      expect(() => assistant.enqueue({ message: rejected })).not.toThrow();
      expect(chatRequestStatus(readChatRequest(f.store.db, rejected.id)!)).toMatchObject({
        status: "failed",
        failure: { code: "chat_queue_full" },
      });
      expect(f.answer).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it("recovers a committed request after reopen even when the post-commit wake was lost", async () => {
    const f = fixture();
    try {
      const assistant = f.make();
      const wake = vi.fn(); // Simulate process exit after commit, before enqueue.
      const options = {
        store: f.store,
        events: f.events,
        commandId: createIdempotencyKey(),
        payload: { body: "@tenso explain" },
        author: { account_ref: "actor", display_name: "Ada" },
        materialize: () => ({ kind: "message" as const, body: "@tenso explain" }),
        chatAssistant: { register: assistant.register.bind(assistant), enqueue: wake },
      };
      const accepted = ingestMainChatMessage(options);
      const id = accepted.result!.message.id;
      expect(readChatRequest(f.store.db, id)?.status).toBe("queued");
      expect(ingestMainChatMessage(options).result!.message.id).toBe(id);
      expect(wake).toHaveBeenCalledTimes(1);
      f.reopen();
      const recovered = f.make();
      recovered.start();
      await recovered.waitForIdle();
      const status = chatRequestStatus(readChatRequest(f.store.db, id)!);
      expect(status).toMatchObject({ status: "succeeded", operation: { ref: id } });
      expect(f.answer).toHaveBeenCalledTimes(1);
      const message = readMainChatMessageWindow(f.store.db).items.find((item) => item.id === id)!;
      recovered.enqueue({ message });
      await recovered.waitForIdle();
      expect(f.answer).toHaveBeenCalledTimes(1);
      expect(readMainChatMessageWindow(f.store.db).items).toHaveLength(2);
    } finally {
      await f.close();
    }
  });

  it("rolls back the original message if atomic request registration fails", async () => {
    const f = fixture();
    try {
      expect(() =>
        ingestMainChatMessage({
          store: f.store,
          events: f.events,
          commandId: createIdempotencyKey(),
          payload: { body: "@tenso explain" },
          author: { account_ref: "actor", display_name: "Ada" },
          materialize: () => ({ kind: "message", body: "@tenso explain" }),
          chatAssistant: {
            register: () => {
              throw new Error("disk failure");
            },
            enqueue: vi.fn(),
          },
        }),
      ).toThrow();
      expect(readMainChatMessageWindow(f.store.db).items).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  it.each(["workspace_wait", "answer"] as const)(
    "recovers %s without blindly replaying started work",
    async (phase) => {
      const f = fixture();
      try {
        const message = f.message();
        f.make().register(f.store.db, message);
        updateChatRequest(
          f.store.db,
          readChatRequest(f.store.db, message.id)!,
          {
            status: "running",
            phase,
            attemptRef: createEventRef(),
          },
          new Date().toISOString(),
        );
        f.reopen();
        const assistant = f.make();
        assistant.start();
        await assistant.waitForIdle();
        const result = chatRequestStatus(readChatRequest(f.store.db, message.id)!);
        expect(result.status).toBe(phase === "answer" ? "failed" : "succeeded");
        expect(f.answer).toHaveBeenCalledTimes(phase === "answer" ? 0 : 1);
        if (phase === "answer")
          expect(result).toMatchObject({ failure: { code: "host_restarted" } });
        assistant.start();
        expect(readMainChatMessageWindow(f.store.db).items).toHaveLength(2);
      } finally {
        await f.close();
      }
    },
  );

  it("preserves FIFO for registrations with identical timestamps", async () => {
    const f = fixture();
    try {
      const prompts: string[] = [];
      const started: string[] = [];
      const assistant = f.make({
        now: () => new Date("2026-09-17T00:00:00Z"),
        logger: {
          info: (fields) => {
            if (fields.stage === "model_requested")
              started.push(String(fields.trigger_message_ref));
          },
          warn() {},
        },
        model: {
          answer: (input) => {
            prompts.push(input.prompt);
            return Promise.resolve({ answer: "OK" });
          },
        },
      });
      const first = f.message("@tenso first question");
      const second = f.message("@tenso second question");
      assistant.register(f.store.db, first);
      assistant.register(f.store.db, second);
      assistant.start();
      await assistant.waitForIdle();
      expect(prompts).toHaveLength(2);
      expect(started).toEqual([first.id, second.id]);
      const rows = f.store.db
        .prepare("SELECT trigger_message_id FROM chat_requests ORDER BY enqueue_order")
        .all();
      expect(rows).toEqual([{ trigger_message_id: first.id }, { trigger_message_id: second.id }]);
    } finally {
      await f.close();
    }
  });

  it("saves a typed safe failure and does not retry the model automatically", async () => {
    const f = fixture();
    try {
      const logs: Record<string, unknown>[] = [];
      const answer = vi.fn(() => {
        return Promise.reject(
          Object.assign(new Error("private-token-body"), { code: "auth_failed" }),
        );
      });
      const assistant = f.make({
        model: { answer },
        logger: { info: (fields) => logs.push(fields), warn: (fields) => logs.push(fields) },
      });
      const message = f.message();
      assistant.enqueue({ message });
      await assistant.waitForIdle();
      const result = chatRequestStatus(readChatRequest(f.store.db, message.id)!);
      expect(result).toMatchObject({
        status: "failed",
        failure: { code: "provider_auth_invalid", recovery: "check_provider" },
      });
      expect(answer).toHaveBeenCalledTimes(1);
      expect(
        JSON.stringify({ result, logs, messages: readMainChatMessageWindow(f.store.db) }),
      ).not.toContain("private-token-body");
      if (result.status === "failed")
        expect(logs.some((log) => log.diagnostic_id === result.failure.diagnostic_id)).toBe(true);
    } finally {
      await f.close();
    }
  });

  it("keeps terminal status and answer atomic when the outbound transaction hook fails", async () => {
    const f = fixture();
    try {
      const assistant = f.make({
        onAgentMessageCreated: () => {
          throw new Error("outbound failed");
        },
      });
      const message = f.message();
      assistant.enqueue({ message });
      await assistant.waitForIdle();
      expect(chatRequestStatus(readChatRequest(f.store.db, message.id)!)).toMatchObject({
        status: "failed",
        failure: { code: "chat_reply_persistence_failed" },
      });
      expect(readMainChatMessageWindow(f.store.db).items).toHaveLength(1);
      expect(f.answer).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  });

  it("does not turn a saved answer into failure after a post-commit notification error", async () => {
    const f = fixture();
    try {
      const assistant = f.make({
        onScratchpadSourceChanged: () => {
          throw new Error("notify failed");
        },
      });
      const message = f.message();
      assistant.enqueue({ message });
      await assistant.waitForIdle();
      expect(readChatRequest(f.store.db, message.id)?.status).toBe("succeeded");
      assistant.enqueue({ message });
      await assistant.waitForIdle();
      expect(readMainChatMessageWindow(f.store.db).items).toHaveLength(2);
      expect(f.answer).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  });

  it("fails unknown errors closed without echoing arbitrary codes or messages", () => {
    const failure = classifyChatFailure({ code: "__proto__", message: "secret" }, "evt_test");
    expect(failure).toMatchObject({ code: "internal_error", recovery: "contact_support" });
    expect(JSON.stringify(failure)).not.toContain("secret");
  });

  it("uses its recovery tick to pick up a lost wake in the current process", async () => {
    const f = fixture();
    vi.useFakeTimers();
    try {
      const assistant = f.make();
      assistant.start();
      const message = f.message();
      assistant.register(f.store.db, message);
      expect(f.answer).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);
      await assistant.waitForIdle();
      expect(readChatRequest(f.store.db, message.id)?.status).toBe("succeeded");
      expect(f.answer).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
      vi.useRealTimers();
    }
  });

  it("fences a late answer after its attempt has been settled by recovery", async () => {
    const f = fixture();
    let complete!: (result: { answer: string }) => void;
    try {
      const assistant = f.make({
        model: {
          answer: () =>
            new Promise((resolve) => {
              complete = resolve;
            }),
        },
      });
      const message = f.message();
      assistant.enqueue({ message });
      await vi.waitFor(() => expect(complete).toBeTypeOf("function"));
      const started = readChatRequest(f.store.db, message.id)!;
      updateChatRequest(
        f.store.db,
        started,
        {
          status: "failed",
          phase: "settled",
          failure: chatFailure("host_restarted"),
        },
        new Date().toISOString(),
      );
      complete({ answer: "late answer" });
      await assistant.waitForIdle();
      expect(chatRequestStatus(readChatRequest(f.store.db, message.id)!)).toMatchObject({
        status: "failed",
        failure: { code: "host_restarted" },
      });
      expect(readMainChatMessageWindow(f.store.db).items).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  it("returns an inspection waiter to the queue on shutdown and resumes it on reopen", async () => {
    const f = fixture();
    let release!: () => void;
    try {
      const assistant = f.make({
        waitForInspectionAvailability: () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      });
      const message = f.message();
      assistant.enqueue({ message });
      assistant.stopAccepting();
      release();
      await assistant.waitForIdle();
      expect(readChatRequest(f.store.db, message.id)?.status).toBe("queued");
      expect(f.answer).not.toHaveBeenCalled();
      f.reopen();
      const resumed = f.make();
      resumed.start();
      await resumed.waitForIdle();
      expect(f.answer).toHaveBeenCalledTimes(1);
      expect(readChatRequest(f.store.db, message.id)?.status).toBe("succeeded");
    } finally {
      await f.close();
    }
  });
});
