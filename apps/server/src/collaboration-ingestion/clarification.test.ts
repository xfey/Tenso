import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  createActivityRef,
  createIdempotencyKey,
  createProjectId,
  createWorkflowInvocationRef,
  type ClarificationRoundRef,
} from "@tutti/shared/ids";
import { clarificationAnswerRole } from "@tutti/shared/utils";
import {
  createClarificationRoundAgentMessage,
  openTaskCompileClarificationRound,
  readActiveClarificationProjection,
  readMainChatMessageWindow,
  readSubmittedClarificationMessages,
} from "../collaboration-state/index.js";
import {
  runSendClarificationRoundMessage,
  runSubmitClarificationRound,
} from "../control-plane/clarification-commands.js";
import { readTaskCompileClarificationRounds } from "../control-plane/task-compile-clarification-context.js";
import { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import { openHostProjectStore } from "../store/index.js";
import { ingestClarificationMessage, submitClarificationAnswers } from "./clarification.js";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "tutti-clarification-command-"));
  const now = () => new Date("2026-09-10T00:00:00Z");
  const store = openHostProjectStore({
    localStoreRoot: root,
    projectId: createProjectId(),
    migrationsDirectory: fileURLToPath(new URL("../../migrations", import.meta.url)),
    now,
  });
  const events = new WorkspaceEventBus({ now });
  const wake = vi.fn();
  const workflowRef = createWorkflowInvocationRef();
  const opened = openTaskCompileClarificationRound(store.db, {
    workflow_ref: workflowRef,
    activity_ref: createActivityRef(),
    request_payload: { summary: "Choose a color", request: "Blue or green?" },
    now,
  });
  const controlPlane = {
    sendClarificationRoundMessage: (
      roundId: ClarificationRoundRef,
      payload: { body: string },
      author: Parameters<typeof runSendClarificationRoundMessage>[0]["author"],
    ) => runSendClarificationRoundMessage({ store, events, roundId, payload, author, now }),
    submitClarificationRound: (
      roundId: ClarificationRoundRef,
      payload: Parameters<typeof runSubmitClarificationRound>[0]["payload"],
      commandId: ReturnType<typeof createIdempotencyKey>,
    ) =>
      runSubmitClarificationRound({
        store,
        events,
        roundId,
        payload,
        commandId,
        now,
        wakeIntentDispatcher: wake,
      }),
  };
  return {
    store,
    now,
    events,
    controlPlane,
    wake,
    workflowRef,
    roundId: opened.round.id as ClarificationRoundRef,
    close: () => {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

describe("shared clarification commands", () => {
  it("keeps explicit browser round mentions eligible for Q&A without submitting or replaying them", () => {
    const f = fixture();
    try {
      const enqueue = vi.fn();
      const options = {
        ...f,
        commandId: createIdempotencyKey(),
        payload: { body: "@tenso What remains undecided?" },
        author: { account_ref: "human_fixture", display_name: "Ada" },
        chatAssistant: { register: vi.fn(), enqueue },
      };
      const first = ingestClarificationMessage(options);
      expect(first.disposition.kind).toBe("created");
      expect(ingestClarificationMessage(options).result?.message?.id).toBe(
        first.result?.message?.id,
      );
      expect(enqueue).toHaveBeenCalledExactlyOnceWith({ message: first.result?.message });
      expect(readActiveClarificationProjection(f.store.db)).toMatchObject({
        state: "active",
        round: { status: "writable", answer_revision: 1 },
      });
      expect(f.wake).not.toHaveBeenCalled();
    } finally {
      f.close();
    }
  });

  it("rejects empty and changed snapshots; accepts operator provenance, seals once and replays", () => {
    const f = fixture();
    try {
      const submit = (revision?: number, commandId = createIdempotencyKey()) =>
        submitClarificationAnswers({
          ...f,
          commandId,
          payload: revision === undefined ? {} : { expected_answer_revision: revision },
        });
      expect(submit().disposition).toEqual({ kind: "no_answers" });
      const enqueue = vi.fn();
      const options = {
        ...f,
        commandId: createIdempotencyKey(),
        payload: { body: "Use blue." },
        author: {
          kind: "development_operator" as const,
          account_ref: "operator_fixture",
          display_name: "Dev Observer",
        },
        chatAssistant: { register: vi.fn(), enqueue },
      };
      const first = ingestClarificationMessage(options);
      expect(first.result?.message?.author.kind).toBe("system");
      expect(first.result?.message?.refs?.development_operator).toBe(true);
      expect(clarificationAnswerRole(first.result!.message!)).toBe("operator");
      expect(ingestClarificationMessage(options).result?.message?.id).toBe(
        first.result?.message?.id,
      );
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(readMainChatMessageWindow(f.store.db).items).toHaveLength(1); // Opening card only.
      const active = readActiveClarificationProjection(f.store.db);
      expect(active.state === "active" && active.round.answer_revision).toBe(1);
      expect(submit(0).disposition).toEqual({
        kind: "answers_changed",
        current_answer_revision: 1,
      });
      const command = createIdempotencyKey();
      expect(submit(1, command).disposition).toEqual({ kind: "accepted" });
      expect(submit(1, command).disposition).toEqual({ kind: "accepted" });
      expect(submit(1).disposition.kind).toBe("already_submitted");
      expect(f.wake).toHaveBeenCalledTimes(1);
      expect(
        f.store.db.prepare("SELECT COUNT(*) AS count FROM control_plane_intents").get(),
      ).toEqual({ count: 1 });
      expect(
        ingestClarificationMessage({ ...options, commandId: createIdempotencyKey() }).disposition
          .kind,
      ).toBe("stale_round");
      expect(
        readTaskCompileClarificationRounds({
          store: f.store,
          workflowRef: f.workflowRef,
          throughRoundId: f.roundId,
        })[0]?.answer_messages,
      ).toEqual([{ role: "operator", author_display_name: "Dev Observer", text: "Use blue." }]);
    } finally {
      f.close();
    }
  });

  it("reads all sealed messages, excluding post-seal agent notes and ordinary system notices as answers", () => {
    const f = fixture();
    try {
      for (let index = 0; index < 60; index++)
        ingestClarificationMessage({
          ...f,
          commandId: createIdempotencyKey(),
          payload: { body: `Answer ${index}` },
          author: { account_ref: "human_fixture", display_name: "Ada" },
        });
      expect(
        submitClarificationAnswers({
          ...f,
          commandId: createIdempotencyKey(),
          payload: { expected_answer_revision: 60 },
        }).disposition.kind,
      ).toBe("accepted");
      createClarificationRoundAgentMessage(f.store.db, {
        round_id: f.roundId,
        body: "Post-submit note",
        now: f.now,
      });
      const submitted = readSubmittedClarificationMessages(f.store.db, f.roundId);
      expect(submitted.filter((message) => clarificationAnswerRole(message) !== null)).toHaveLength(
        60,
      );
      expect(submitted.some((message) => message.body === "Post-submit note")).toBe(false);
      expect(
        clarificationAnswerRole({ author: { kind: "system" }, message_kind: "user_text" }),
      ).toBeNull();
      expect(
        clarificationAnswerRole({
          author: { kind: "agent" },
          message_kind: "user_text",
          refs: { development_operator: true },
        }),
      ).toBeNull();
    } finally {
      f.close();
    }
  });
});
