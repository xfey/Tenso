import { describe, expect, it } from "vitest";
import { TuttiApiError } from "@tutti/api-client";
import {
  createActivityRef,
  createIdempotencyKey,
  createMessageId,
  createWorkflowInvocationRef,
} from "@tutti/shared/ids";
import {
  submissionObservationNote,
  submissionTracker,
  unconfirmedSubmission,
} from "./submission-observation.js";
import { scratchpadSubmitState } from "./scratchpad-submit-state.js";
import { emptyScratchpad } from "./shared.js";
import { chatRequestLabel } from "./chat-request-observation.js";
import { mapScratchpad } from "../ui/mappers/workspace-scratchpad.js";

const now = "2026-09-17T00:00:00.000Z";
const workflow = createWorkflowInvocationRef();
const activity = createActivityRef();
const command = createIdempotencyKey();
const base = {
  scratchpad: { ...emptyScratchpad(), state: "ready" as const, topic: "Next cycle" },
  execution: { status: "idle" as const, summary: "Idle", updated_at: now },
  clarification: { state: "none" as const },
  approval: { state: "none" as const },
};
const succeeded = {
  operation: { kind: "worklist_submit" as const, ref: workflow },
  activity_ref: activity,
  created_at: now,
  status: "succeeded" as const,
  phase: "settled" as const,
};

describe("shared request presentation", () => {
  it("uses final submission identity across a pre-refresh response and command replay", () => {
    const response = {
      command_id: command,
      disposition: { kind: "accepted" as const },
      invalidates: [],
      result: {
        submission_ref: workflow,
        workflow_ref: createWorkflowInvocationRef(),
        activity_ref: activity,
      },
    };
    expect(submissionTracker(response, command)).toMatchObject({ workflowRef: workflow });
    expect(
      submissionTracker({ ...response, result: { submission_ref: workflow } }, command),
    ).toEqual({ kind: "unconfirmed", commandId: command });
  });
  it("reconnects without inventing a failure or unlocking an unconfirmed command", () => {
    const tracker = { kind: "unconfirmed" as const, commandId: command };
    expect(scratchpadSubmitState({ ...base, tracker, submission: null })).toMatchObject({
      submitPending: false,
      actionsDisabled: true,
      settled: false,
    });
    expect(submissionObservationNote(null, "current", tracker)).toContain("not confirmed");
    expect(
      submissionObservationNote(
        { ...succeeded, status: "running", phase: "preparing" },
        "stale",
        tracker,
      ),
    ).toContain("Reconnecting");
  });
  it("ignores a late unrelated terminal but recovers the same submission on page reload", () => {
    expect(
      scratchpadSubmitState({
        ...base,
        tracker: {
          kind: "activity",
          activityRef: createActivityRef(),
          workflowRef: createWorkflowInvocationRef(),
        },
        submission: succeeded,
      }),
    ).toMatchObject({ submitPending: true, settled: false });
    expect(scratchpadSubmitState({ ...base, tracker: null, submission: succeeded })).toMatchObject({
      settled: true,
      submitPending: false,
    });
  });
  it("keeps unknown locked and writable clarification waiting; neither is terminal", () => {
    expect(
      scratchpadSubmitState({
        ...base,
        tracker: null,
        submission: { ...succeeded, status: "unknown", phase: "unconfirmed" },
      }),
    ).toMatchObject({ actionsDisabled: true, settled: false });
  });
  it("does not query legacy Hosts or definitive rejections as lost acceptances", () => {
    expect(unconfirmedSubmission(new Error("network"), false, command)).toBeNull();
    expect(
      unconfirmedSubmission(
        new TuttiApiError({
          message: "denied",
          code: "forbidden",
          statusCode: 403,
          retryable: false,
        }),
        true,
        command,
      ),
    ).toBeNull();
    expect(unconfirmedSubmission(new Error("lost"), true, command)).toEqual({
      kind: "unconfirmed",
      commandId: command,
    });
  });
  it("places the observation note on the visible current Scratchpad page", () => {
    const mapped = mapScratchpad(base.scratchpad, [], "Status reconnecting");
    expect(mapped.pages?.at(-1)?.footerNote?.text).toBe("Status reconnecting");
  });
  it("shows Chat lifecycle metadata without a new message or exposing raw error text", () => {
    expect(chatRequestLabel(null, true)).toBeUndefined();
    const request = {
      operation: { kind: "chat_answer" as const, ref: createMessageId() },
      revision: 1,
      created_at: now,
      updated_at: now,
      status: "running" as const,
      phase: "answer" as const,
    };
    expect(chatRequestLabel(request, true)).toBe("Answer status reconnecting");
    expect(chatRequestLabel(request, false)).toBe("Preparing answer");
  });
});
