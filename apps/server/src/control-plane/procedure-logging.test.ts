import { describe, expect, it } from "vitest";
import { procedureExecutionErrorFields } from "./procedure-logging.js";
import { CodexAppServerReadOnlyProcedureError } from "../providers/openai/app-server/read-only-procedure.js";

describe("Procedure error diagnostics", () => {
  it("retains structured output evidence without raw provider content", () => {
    const fields = procedureExecutionErrorFields(
      new CodexAppServerReadOnlyProcedureError("output_parse_failed", "private provider message", {
        output_parse_reason: "no_json_object",
        agent_output_chars: 282,
        json_candidate_count: 0,
        agent_message_count: 1,
        completed_tool_count: 0,
        file_tool_count: 0,
        turn_status: "completed",
        stderr_excerpt: "private stderr sk-provider-secret",
        agent_message_excerpt: "private document content",
        turn_error_message: "private provider error",
      }),
    );
    expect(fields).toMatchObject({
      error_name: "CodexAppServerReadOnlyProcedureError",
      error_code: "output_parse_failed",
      error_details: {
        output_parse_reason: "no_json_object",
        agent_output_chars: 282,
        json_candidate_count: 0,
        completed_tool_count: 0,
        file_tool_count: 0,
      },
    });
    expect(JSON.stringify(fields)).not.toContain("private");
    expect(JSON.stringify(fields)).not.toContain("sk-provider-secret");
  });
});
