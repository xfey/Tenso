import { describe, expect, it } from "vitest";

import {
  CONTEXT_SYNC_OUTPUT_SCHEMA,
  FOLLOW_UP_CHECK_OUTPUT_SCHEMA,
  PROJECT_BRIEF_REFRESH_OUTPUT_SCHEMA,
  REFERENCE_FILE_SUMMARY_OUTPUT_SCHEMA,
  SCRATCHPAD_REFRESH_OUTPUT_SCHEMA,
  TASK_COMPILE_OUTPUT_SCHEMA,
  isContextSyncWorkflowOutput,
  isFollowUpCheckStructuredOutput,
  isFollowUpCheckWorkflowOutput,
  isProjectBriefRefreshWorkflowOutput,
  isReferenceFileSummaryStructuredOutput,
  isReferenceFileSummaryWorkflowOutput,
  isScratchpadRefreshStructuredOutput,
  isScratchpadRefreshWorkflowOutput,
  isTaskCompileStructuredOutput,
  isTaskCompileWorkflowOutput,
} from "./structured-output.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    return null;
  }

  return value;
}

function assertStrictObjectSchema(schema: unknown, path = "schema"): void {
  if (!isRecord(schema)) {
    return;
  }

  if (schema.type === "object" && isRecord(schema.properties)) {
    const propertyKeys = Object.keys(schema.properties).sort();
    const required = readStringArray(schema.required);
    expect(schema.additionalProperties, `${path}.additionalProperties`).toBe(false);
    expect(required === null ? required : [...required].sort(), `${path}.required`).toEqual(
      propertyKeys,
    );
    for (const [key, propertySchema] of Object.entries(schema.properties)) {
      assertStrictObjectSchema(propertySchema, `${path}.properties.${key}`);
    }
  }

  if (schema.type === "array") {
    assertStrictObjectSchema(schema.items, `${path}.items`);
  }

  if (Array.isArray(schema.anyOf)) {
    for (const [index, branch] of schema.anyOf.entries()) {
      assertStrictObjectSchema(branch, `${path}.anyOf.${index}`);
    }
  }
}

describe("Procedure structured output schemas", () => {
  it("keep provider-facing schemas compatible with strict Responses JSON schema", () => {
    for (const schema of [
      SCRATCHPAD_REFRESH_OUTPUT_SCHEMA,
      TASK_COMPILE_OUTPUT_SCHEMA,
      CONTEXT_SYNC_OUTPUT_SCHEMA,
      REFERENCE_FILE_SUMMARY_OUTPUT_SCHEMA,
      FOLLOW_UP_CHECK_OUTPUT_SCHEMA,
    ]) {
      expect(schema).toMatchObject({ type: "object" });
      expect(schema).not.toHaveProperty("anyOf");
      expect(schema).not.toHaveProperty("oneOf");
      expect(schema).not.toHaveProperty("allOf");
      expect(schema).not.toHaveProperty("enum");
      expect(schema).not.toHaveProperty("not");
      assertStrictObjectSchema(schema);
    }
  });

  it("validates Phase 6 read-only Procedure outputs", () => {
    expect(CONTEXT_SYNC_OUTPUT_SCHEMA).toMatchObject({ type: "object" });
    expect(REFERENCE_FILE_SUMMARY_OUTPUT_SCHEMA).toMatchObject({ type: "object" });

    expect(
      isContextSyncWorkflowOutput({
        summary: "tech.md needs a framework correction.",
        updates: [
          {
            path: "tech.md",
            content: "# Tech\n\n## Frameworks\n\n- Vite\n",
          },
        ],
      }),
    ).toBe(true);

    expect(
      isContextSyncWorkflowOutput({
        summary: "Extra fields should be rejected by structured validation.",
        updates: [
          {
            path: "tech.md",
            content: "# Tech\n",
            reason: "Extra metadata is no longer part of the schema.",
          },
        ],
      }),
    ).toBe(false);

    expect(
      isReferenceFileSummaryStructuredOutput({
        result: {
          summarized: {
            summary: "Brief captures the reference body.",
          },
        },
      }),
    ).toBe(true);

    expect(
      isReferenceFileSummaryStructuredOutput({
        result: {
          unavailable: {
            reason: "The file appears to contain secret-like content.",
          },
        },
      }),
    ).toBe(true);

    expect(
      isReferenceFileSummaryStructuredOutput({
        result: {
          summarized: { summary: "Brief captures the reference body." },
          unavailable: { reason: "Extra branch should be rejected." },
        },
      }),
    ).toBe(false);

    expect(
      isReferenceFileSummaryStructuredOutput({
        result: {
          summarized: {
            summary: "",
          },
        },
      }),
    ).toBe(false);

    expect(
      isReferenceFileSummaryWorkflowOutput({
        decision: "summarized",
        summary: "Brief captures the reference body.",
        unavailable_reason: "",
        read_paths: ["docs/reference/files/brief.md"],
      }),
    ).toBe(true);
  });

  it("validates compact task_compile Procedure outputs", () => {
    const schema = TASK_COMPILE_OUTPUT_SCHEMA as {
      type: string;
      required: string[];
      properties: { result: { anyOf: unknown[] } };
    };
    expect(schema.type).toBe("object");
    expect(schema.required).toEqual(["result"]);
    expect(schema.properties.result.anyOf).toHaveLength(2);

    expect(
      isTaskCompileStructuredOutput({
        result: {
          proposal: {
            modules: [{ temp_key: "frontend", name: "Frontend" }],
            tasks: [
              {
                module_ref: { kind: "new", key: "frontend" },
                title: "Build first screen",
                goal: "Create the first usable screen.",
                scope: ["apps/web", "Follow Project Docs", "The screen renders"],
              },
            ],
          },
        },
      }),
    ).toBe(true);

    expect(
      isTaskCompileStructuredOutput({
        result: {
          proposal: {
            modules: [],
            tasks: [
              {
                module_ref: { kind: "existing", key: "mod_existing" },
                title: "Extend API",
                goal: "Add the next API slice.",
                scope: ["apps/server", "API route responds"],
              },
            ],
          },
        },
      }),
    ).toBe(true);

    expect(
      isTaskCompileStructuredOutput({
        result: {
          clarification_request_payload: {
            title: "Scope needed",
            summary: "A major scope decision is missing.",
            request: "Should this target web only or include the API as well?",
          },
        },
      }),
    ).toBe(true);

    expect(
      isTaskCompileStructuredOutput({
        result: {
          proposal: {
            modules: [{ temp_key: "frontend", name: "Frontend" }],
            tasks: [
              {
                module_ref: { kind: "new", key: "missing" },
                title: "Build first screen",
                goal: "Create the first usable screen.",
                scope: ["apps/web"],
              },
            ],
          },
        },
      }),
    ).toBe(false);

    expect(
      isTaskCompileStructuredOutput({
        result: {
          decision: "ready",
          proposal: {
            modules: [{ temp_key: "frontend", name: "Frontend" }],
            tasks: [
              {
                module_ref: { kind: "new", key: "frontend" },
                title: "Build first screen",
                goal: "Create the first usable screen.",
                scope: ["apps/web"],
              },
            ],
          },
        },
      }),
    ).toBe(false);

    expect(
      isTaskCompileStructuredOutput({
        result: {
          proposal: {
            modules: [{ temp_key: "frontend", name: "Frontend" }],
            tasks: [
              {
                module_ref: { kind: "new", key: "frontend" },
                title: "Build first screen",
                summary: "Legacy summary.",
                contract: {
                  goal: "Create the first usable screen.",
                  scope: ["apps/web"],
                },
              },
            ],
          },
        },
      }),
    ).toBe(false);

    expect(
      isTaskCompileWorkflowOutput({
        decision: "ready",
        proposal: {
          modules: [{ temp_key: "frontend", name: "Frontend" }],
          tasks: [
            {
              module_temp_key: "frontend",
              title: "Build first screen",
              summary: "Create the first usable screen.",
              contract: {
                goal: "Create the first usable screen.",
                scope: ["apps/web"],
              },
            },
          ],
        },
      }),
    ).toBe(true);

    expect(
      isTaskCompileWorkflowOutput({
        decision: "ready",
        proposal: { modules: [], tasks: [] },
        clarification_request_payload: { title: "", summary: "", request: "" },
      }),
    ).toBe(false);
  });

  it("validates project_brief_refresh Procedure outputs", () => {
    const schema = PROJECT_BRIEF_REFRESH_OUTPUT_SCHEMA as {
      type: string;
      required: string[];
      additionalProperties: boolean;
    };
    expect(schema.type).toBe("object");
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual([
      "product_summary",
      "tech_summary",
      "structure_summary",
      "principles_summary",
    ]);

    expect(
      isProjectBriefRefreshWorkflowOutput({
        product_summary: "A small app for project collaboration.",
        tech_summary: "React and Fastify with SQLite.",
        structure_summary: "Frontend code lives in apps/web.",
        principles_summary: "Reuse existing boundaries.",
      }),
    ).toBe(true);

    expect(
      isProjectBriefRefreshWorkflowOutput({
        product_summary: "A small app.",
        tech_summary: "React.",
        structure_summary: "apps/web.",
        principles_summary: "Reuse boundaries.",
        extra_summary: "Short context.",
        task_changes: [],
      }),
    ).toBe(false);
  });

  it("validates mutually exclusive scratchpad_refresh Procedure outputs", () => {
    const schema = SCRATCHPAD_REFRESH_OUTPUT_SCHEMA as {
      type: string;
      required: string[];
      properties: { result: { anyOf: unknown[] } };
    };
    expect(schema.type).toBe("object");
    expect(schema.required).toEqual(["result"]);
    expect(schema.properties.result.anyOf).toHaveLength(2);

    expect(
      isScratchpadRefreshStructuredOutput({
        result: {
          decision: "ready",
          scratchpad_snapshot: {
            topic: "First screen",
            background_summary: "The team is shaping the first UI slice.",
            current_consensus: ["Start with the web workspace"],
            open_questions: [],
            task_changes: ["Build the first usable screen."],
          },
        },
      }),
    ).toBe(true);

    expect(
      isScratchpadRefreshStructuredOutput({
        result: {
          decision: "needs_human",
          request_payload: {
            summary: "A key scope choice is missing.",
            request: "Should the first delivery target a static page or a CMS-backed flow?",
          },
        },
      }),
    ).toBe(true);

    expect(
      isScratchpadRefreshWorkflowOutput({
        decision: "ready",
        scratchpad_snapshot: {
          topic: "First screen",
          background_summary: "The team is shaping the first UI slice.",
          current_consensus: [],
          open_questions: [],
          task_changes: [],
        },
        request_payload: {
          summary: "",
          request: "",
        },
      }),
    ).toBe(false);

    expect(
      isScratchpadRefreshStructuredOutput({
        decision: "ready",
        scratchpad_snapshot: {
          topic: "First screen",
          background_summary: "The team is shaping the first UI slice.",
          current_consensus: [],
          open_questions: [],
          task_changes: [],
        },
      }),
    ).toBe(false);
  });

  it("validates follow-up check Procedure outputs", () => {
    expect(FOLLOW_UP_CHECK_OUTPUT_SCHEMA).toMatchObject({ type: "object" });

    expect(
      isFollowUpCheckStructuredOutput({
        result: {
          resume: {
            summary: "The answer resolves the blocker.",
          },
        },
      }),
    ).toBe(true);

    expect(
      isFollowUpCheckStructuredOutput({
        result: {
          needs_more_input: {
            title: "More details needed",
            summary: "The answer is not enough to continue.",
            request: "Which behavior should be preferred?",
          },
        },
      }),
    ).toBe(true);

    expect(
      isFollowUpCheckStructuredOutput({
        result: {
          requires_retasking: {
            summary: "The answer changes the task contract.",
          },
        },
      }),
    ).toBe(true);

    expect(
      isFollowUpCheckStructuredOutput({
        result: {
          needs_more_input: { summary: "", request: "", title: "" },
        },
      }),
    ).toBe(false);

    expect(
      isFollowUpCheckWorkflowOutput({
        decision: "resume",
        summary: "The answer resolves the blocker.",
      }),
    ).toBe(true);
  });
});
