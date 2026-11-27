import type { OpenAiJsonSchema } from "../../providers/openai/sdk-procedure-runner.js";

const STRING_ARRAY_SCHEMA = {
  type: "array",
  items: { type: "string" },
} as const;

const CLARIFICATION_REQUEST_PAYLOAD_SCHEMA = {
  type: "object",
  required: ["summary", "request", "title"],
  additionalProperties: false,
  properties: {
    summary: { type: "string" },
    request: { type: "string" },
    title: { type: "string" },
  },
} as const;

const SCRATCHPAD_SNAPSHOT_SCHEMA = {
  type: "object",
  required: ["topic", "background_summary", "current_consensus", "open_questions", "task_changes"],
  additionalProperties: false,
  properties: {
    topic: { type: "string" },
    background_summary: { type: "string" },
    current_consensus: STRING_ARRAY_SCHEMA,
    open_questions: STRING_ARRAY_SCHEMA,
    task_changes: STRING_ARRAY_SCHEMA,
  },
} as const;

const SCRATCHPAD_REQUEST_PAYLOAD_SCHEMA = {
  type: "object",
  required: ["summary", "request"],
  additionalProperties: false,
  properties: {
    summary: { type: "string" },
    request: { type: "string" },
  },
} as const;

const TASK_COMPILE_PROPOSAL_SCHEMA = {
  type: "object",
  required: ["modules", "tasks"],
  additionalProperties: false,
  properties: {
    modules: {
      type: "array",
      items: {
        type: "object",
        required: ["temp_key", "name"],
        additionalProperties: false,
        properties: {
          temp_key: { type: "string", minLength: 1 },
          name: { type: "string", minLength: 1 },
        },
      },
    },
    tasks: {
      type: "array",
      items: {
        type: "object",
        required: ["module_ref", "title", "goal", "scope"],
        additionalProperties: false,
        properties: {
          module_ref: {
            type: "object",
            required: ["kind", "key"],
            additionalProperties: false,
            properties: {
              kind: { type: "string", enum: ["new", "existing"] },
              key: { type: "string", minLength: 1 },
            },
          },
          title: { type: "string", minLength: 1 },
          goal: { type: "string", minLength: 1 },
          scope: STRING_ARRAY_SCHEMA,
        },
      },
    },
  },
} as const;

export const SCRATCHPAD_REFRESH_OUTPUT_SCHEMA: OpenAiJsonSchema = {
  type: "object",
  required: ["result"],
  additionalProperties: false,
  properties: {
    result: {
      anyOf: [
        {
          type: "object",
          required: ["decision", "scratchpad_snapshot"],
          additionalProperties: false,
          properties: {
            decision: { type: "string", enum: ["ready"] },
            scratchpad_snapshot: SCRATCHPAD_SNAPSHOT_SCHEMA,
          },
        },
        {
          type: "object",
          required: ["decision", "request_payload"],
          additionalProperties: false,
          properties: {
            decision: { type: "string", enum: ["needs_human"] },
            request_payload: SCRATCHPAD_REQUEST_PAYLOAD_SCHEMA,
          },
        },
      ],
    },
  },
} as const;

export const TASK_COMPILE_OUTPUT_SCHEMA: OpenAiJsonSchema = {
  type: "object",
  required: ["result"],
  additionalProperties: false,
  properties: {
    result: {
      anyOf: [
        {
          type: "object",
          required: ["proposal"],
          additionalProperties: false,
          properties: {
            proposal: TASK_COMPILE_PROPOSAL_SCHEMA,
          },
        },
        {
          type: "object",
          required: ["clarification_request_payload"],
          additionalProperties: false,
          properties: {
            clarification_request_payload: CLARIFICATION_REQUEST_PAYLOAD_SCHEMA,
          },
        },
      ],
    },
  },
} as const;

const CONTEXT_SYNC_DOCUMENT_UPDATE_SCHEMA = {
  type: "object",
  required: ["path", "content"],
  additionalProperties: false,
  properties: {
    path: { type: "string", minLength: 1 },
    content: { type: "string", minLength: 1 },
  },
} as const;

export const CONTEXT_SYNC_OUTPUT_SCHEMA: OpenAiJsonSchema = {
  type: "object",
  required: ["summary", "updates"],
  additionalProperties: false,
  properties: {
    summary: { type: "string" },
    updates: {
      type: "array",
      items: CONTEXT_SYNC_DOCUMENT_UPDATE_SCHEMA,
    },
  },
} as const;

export const PROJECT_BRIEF_REFRESH_OUTPUT_SCHEMA: OpenAiJsonSchema = {
  type: "object",
  required: ["product_summary", "tech_summary", "structure_summary", "principles_summary"],
  additionalProperties: false,
  properties: {
    product_summary: { type: "string" },
    tech_summary: { type: "string" },
    structure_summary: { type: "string" },
    principles_summary: { type: "string" },
  },
} as const;

export const REFERENCE_FILE_SUMMARY_OUTPUT_SCHEMA: OpenAiJsonSchema = {
  type: "object",
  required: ["result"],
  additionalProperties: false,
  properties: {
    result: {
      anyOf: [
        {
          type: "object",
          required: ["summarized"],
          additionalProperties: false,
          properties: {
            summarized: {
              type: "object",
              required: ["summary"],
              additionalProperties: false,
              properties: {
                summary: { type: "string" },
              },
            },
          },
        },
        {
          type: "object",
          required: ["unavailable"],
          additionalProperties: false,
          properties: {
            unavailable: {
              type: "object",
              required: ["reason"],
              additionalProperties: false,
              properties: {
                reason: { type: "string" },
              },
            },
          },
        },
      ],
    },
  },
} as const;

export const FOLLOW_UP_CHECK_OUTPUT_SCHEMA: OpenAiJsonSchema = {
  type: "object",
  required: ["result"],
  additionalProperties: false,
  properties: {
    result: {
      anyOf: [
        {
          type: "object",
          required: ["resume"],
          additionalProperties: false,
          properties: {
            resume: {
              type: "object",
              required: ["summary"],
              additionalProperties: false,
              properties: {
                summary: { type: "string" },
              },
            },
          },
        },
        {
          type: "object",
          required: ["needs_more_input"],
          additionalProperties: false,
          properties: {
            needs_more_input: CLARIFICATION_REQUEST_PAYLOAD_SCHEMA,
          },
        },
        {
          type: "object",
          required: ["requires_retasking"],
          additionalProperties: false,
          properties: {
            requires_retasking: {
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
} as const;
