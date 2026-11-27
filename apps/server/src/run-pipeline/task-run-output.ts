import type { ClarificationRequestPayload } from "@tutti/shared/schemas/api";

import type { OpenAiJsonSchema } from "../providers/openai/sdk-procedure-runner.js";

export type TaskRunDocsStatus =
  | "updated"
  | "checked_no_change"
  | "not_checked"
  | "sync_deferred";

export type InitialTaskRunOutput = {
  result:
    | {
        completed: {
          summary: string;
          user_note_candidate: string | null;
        };
      }
    | {
        completed_no_repo_changes: {
          summary: string;
          user_note_candidate: string | null;
        };
      }
    | {
        needs_human: ClarificationRequestPayload;
      }
    | {
        failed: {
          summary: string;
        };
      };
};

export type CompletedTaskRunOutput = {
  decision: "completed";
  summary: string;
  user_note_candidate?: string;
};

export type CompletedNoRepoChangesTaskRunOutput = {
  decision: "completed_no_repo_changes";
  summary: string;
  user_note_candidate?: string;
};

export type TaskRunOutput =
  | CompletedTaskRunOutput
  | CompletedNoRepoChangesTaskRunOutput
  | {
      decision: "needs_human";
      summary: string;
      clarification_request_payload: ClarificationRequestPayload;
    }
  | {
      decision: "failed";
      summary: string;
    };

const TASK_RUN_CLARIFICATION_REQUEST_PAYLOAD_SCHEMA = {
  type: "object",
  required: ["title", "summary", "request"],
  additionalProperties: false,
  properties: {
    title: { type: "string" },
    summary: { type: "string" },
    request: { type: "string" },
  },
} as const;

export const TASK_RUN_OUTPUT_SCHEMA: OpenAiJsonSchema = {
  type: "object",
  required: ["result"],
  additionalProperties: false,
  properties: {
    result: {
      anyOf: [
        {
          type: "object",
          required: ["completed"],
          additionalProperties: false,
          properties: {
            completed: {
              type: "object",
              required: ["summary", "user_note_candidate"],
              additionalProperties: false,
              properties: {
                summary: { type: "string" },
                user_note_candidate: {
                  anyOf: [{ type: "string" }, { type: "null" }],
                },
              },
            },
          },
        },
        {
          type: "object",
          required: ["completed_no_repo_changes"],
          additionalProperties: false,
          properties: {
            completed_no_repo_changes: {
              type: "object",
              required: ["summary", "user_note_candidate"],
              additionalProperties: false,
              properties: {
                summary: { type: "string" },
                user_note_candidate: {
                  anyOf: [{ type: "string" }, { type: "null" }],
                },
              },
            },
          },
        },
        {
          type: "object",
          required: ["needs_human"],
          additionalProperties: false,
          properties: {
            needs_human: TASK_RUN_CLARIFICATION_REQUEST_PAYLOAD_SCHEMA,
          },
        },
        {
          type: "object",
          required: ["failed"],
          additionalProperties: false,
          properties: {
            failed: {
              type: "object",
              required: ["summary"],
              additionalProperties: false,
              properties: {
                summary: { type: "string" },
              },
            },
          },
        },
      ],
    },
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTaskRunClarificationRequestPayloadShape(value: unknown): value is {
  title: string;
  summary: string;
  request: string;
} {
  if (!isRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  return (
    keys.every((key) => key === "title" || key === "summary" || key === "request") &&
    typeof value.title === "string" &&
    typeof value.summary === "string" &&
    typeof value.request === "string"
  );
}

function isTaskRunClarificationRequestPayload(
  value: unknown,
): value is ClarificationRequestPayload {
  if (!isTaskRunClarificationRequestPayloadShape(value)) {
    return false;
  }
  return value.summary.trim().length > 0 && value.request.trim().length > 0;
}

function isSummaryRecord(value: unknown): value is { summary: string } {
  return (
    isRecord(value) &&
    Object.keys(value).every((key) => key === "summary") &&
    typeof value.summary === "string"
  );
}

function isCompletedRecord(value: unknown): value is {
  summary: string;
  user_note_candidate: string | null;
} {
  return (
    isRecord(value) &&
    Object.keys(value).every((key) => key === "summary" || key === "user_note_candidate") &&
    typeof value.summary === "string" &&
    (typeof value.user_note_candidate === "string" || value.user_note_candidate === null)
  );
}

function normalizedUserNoteCandidate(value: string | null): string | undefined {
  const trimmed = (value ?? "").trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

export function isInitialTaskRunOutput(value: unknown): value is InitialTaskRunOutput {
  if (!isRecord(value) || !isRecord(value.result) || Object.keys(value).length !== 1) {
    return false;
  }

  const branchKeys = Object.keys(value.result);
  if (branchKeys.length !== 1) {
    return false;
  }

  if ("completed" in value.result) {
    return isCompletedRecord(value.result.completed);
  }

  if ("completed_no_repo_changes" in value.result) {
    return isCompletedRecord(value.result.completed_no_repo_changes);
  }

  if ("needs_human" in value.result) {
    return isTaskRunClarificationRequestPayload(value.result.needs_human);
  }

  if ("failed" in value.result) {
    return isSummaryRecord(value.result.failed);
  }

  return false;
}

export function normalizeTaskRunOutput(output: InitialTaskRunOutput): TaskRunOutput {
  if ("completed" in output.result) {
    const userNoteCandidate = normalizedUserNoteCandidate(
      output.result.completed.user_note_candidate,
    );
    return {
      decision: "completed",
      summary: output.result.completed.summary,
      ...(userNoteCandidate === undefined ? {} : { user_note_candidate: userNoteCandidate }),
    };
  }

  if ("completed_no_repo_changes" in output.result) {
    const userNoteCandidate = normalizedUserNoteCandidate(
      output.result.completed_no_repo_changes.user_note_candidate,
    );
    return {
      decision: "completed_no_repo_changes",
      summary: output.result.completed_no_repo_changes.summary,
      ...(userNoteCandidate === undefined ? {} : { user_note_candidate: userNoteCandidate }),
    };
  }

  if ("needs_human" in output.result) {
    return {
      decision: "needs_human",
      summary: output.result.needs_human.summary,
      clarification_request_payload: output.result.needs_human,
    };
  }

  return {
    decision: "failed",
    summary: output.result.failed.summary,
  };
}
