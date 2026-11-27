import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  createActivityRef,
  createProjectId,
  createWorkflowInvocationRef,
  type ClarificationRoundRef,
} from "@tutti/shared/ids";
import {
  applyTaskCompileProposal,
  createClarificationRoundAgentMessage,
  createClarificationRoundMessage,
  markTaskRunStarted,
  openTaskCompileClarificationRound,
  recordRunNeedsHumanResult,
  submitClarificationRound,
} from "../../../../collaboration-state/index.js";
import { openHostProjectStore } from "../../../../store/index.js";
import { readProjectTimelineProjection } from "./project-timeline-projection.js";

function fixture(kind: "task_compile" | "task" = "task_compile") {
  const root = mkdtempSync(join(tmpdir(), "tutti-timeline-clarification-"));
  let tick = 0;
  const now = () => new Date(Date.parse("2026-09-10T12:00:00.000Z") + tick++ * 1_000);
  const store = openHostProjectStore({
    localStoreRoot: root,
    projectId: createProjectId(),
    migrationsDirectory: fileURLToPath(new URL("../../../../../migrations", import.meta.url)),
    now,
  });
  const workflowRef = createWorkflowInvocationRef();
  const proposal = applyTaskCompileProposal(store.db, {
    workflow_ref: workflowRef,
    proposal: {
      modules: [{ temp_key: "welcome", name: "Welcome" }],
      tasks: [
        {
          module_temp_key: "welcome",
          title: "Welcome page",
          summary: "Build the agreed welcome page.",
          contract: { goal: "Welcome page", scope: ["Static HTML"] },
        },
      ],
    },
    now,
  });
  const taskId = proposal.changed_task_ids[0]!;
  const activityRef = createActivityRef();
  const request = { summary: "Choose the language", request: "Chinese or English?" };
  if (kind === "task") {
    markTaskRunStarted(store.db, { task_id: taskId, activity_ref: activityRef, now });
  }
  const opened =
    kind === "task_compile"
      ? openTaskCompileClarificationRound(store.db, {
          workflow_ref: workflowRef,
          activity_ref: activityRef,
          request_payload: request,
          now,
        })
      : recordRunNeedsHumanResult(store.db, {
          task_id: taskId,
          activity_ref: activityRef,
          run_lineage: { attempt: 1, kind: "initial" },
          result: {
            result_kind: "needs_human",
            summary: request.summary,
            clarification_request_payload: request,
          },
          now,
        });
  const roundId = opened.round.id as ClarificationRoundRef;
  const answer = (
    authorKind: "human" | "system",
    operator = false,
    displayName?: string,
    body = "Use Chinese.",
  ) =>
    createClarificationRoundMessage(store.db, {
      round_id: roundId,
      author: {
        kind: authorKind,
        ...(displayName === undefined ? {} : { display_name: displayName }),
      },
      body,
      ...(operator ? { refs: { development_operator: true as const } } : {}),
      now,
    });
  return {
    store,
    now,
    roundId,
    answer,
    seal: () => submitClarificationRound(store.db, { round_id: roundId, now }),
    trace: () =>
      readProjectTimelineProjection({ db: store.db, now }).items.find(
        (item) => item.kind === (kind === "task_compile" ? "task_accepted" : "task_update"),
      )?.trace_card,
    close: () => {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

describe("Timeline submitted clarification evidence", () => {
  it.each(["task_compile", "task"] as const)(
    "includes human and explicit operator answers for %s",
    (kind) => {
      const f = fixture(kind);
      try {
        const human = f.answer("human", false, "Ada");
        const operator = f.answer("system", true, "Dev Observer");
        f.answer("system", false, "System", "Delivery notice, not an answer.");
        createClarificationRoundAgentMessage(f.store.db, {
          round_id: f.roundId,
          body: "Agent explanation, not an answer.",
          refs: { development_operator: true },
          now: f.now,
        });
        f.seal();
        expect(() => f.answer("system", true, "Late operator", "Not submitted.")).toThrow(
          "cannot insert non-agent message into sealed clarification round",
        );
        createClarificationRoundAgentMessage(f.store.db, {
          round_id: f.roundId,
          body: "Late agent reply, not submitted.",
          now: f.now,
        });
        const trace = f.trace();
        expect(trace?.clarification).toMatchObject({
          answer_count: 2,
          answers: [
            { message_id: human.id, author: "Ada", body: human.body },
            { message_id: operator.id, author: "Dev Observer (operator)", body: operator.body },
          ],
        });
        expect(JSON.stringify(trace)).not.toContain("Delivery notice");
        expect(JSON.stringify(trace)).not.toContain("Agent explanation");
        expect(JSON.stringify(trace)).not.toContain("Not submitted");
        expect(JSON.stringify(trace)).not.toContain("Late agent reply");
      } finally {
        f.close();
      }
    },
  );

  it("keeps total answer counts while bounding snippets and preserving operator identity", () => {
    const f = fixture();
    try {
      const operator = f.answer("system", true, undefined, "x".repeat(400));
      f.answer("human", false, "Ada");
      f.answer("system", true, "Observer");
      f.answer("human", false, "Lin");
      f.seal();
      const clarification = f.trace()?.clarification;
      expect(clarification?.answer_count).toBe(4);
      expect(clarification?.answers).toHaveLength(3);
      expect(clarification?.answers?.[0]).toMatchObject({
        message_id: operator.id,
        author: "Development operator",
        body: `${"x".repeat(277)}...`,
      });
    } finally {
      f.close();
    }
  });

  it("uses the submitted operator decision instead of falling back to the question", () => {
    const f = fixture();
    try {
      f.answer("system", true, " Dev Observer ", "Use English for this project.");
      f.seal();
      const trace = f.trace();
      expect(trace?.clarification).toMatchObject({
        answer_count: 1,
        answers: [{ author: "Dev Observer (operator)", body: "Use English for this project." }],
      });
      expect(trace?.decisions).toContainEqual({
        title: "Clarified decision",
        source: "clarification",
        summary: "Use English for this project.",
      });
    } finally {
      f.close();
    }
  });

  it("does not call unsubmitted answers accepted evidence", () => {
    const f = fixture();
    try {
      f.answer("system", true, "Observer");
      expect(f.trace()?.clarification).toBeUndefined();
    } finally {
      f.close();
    }
  });
});
