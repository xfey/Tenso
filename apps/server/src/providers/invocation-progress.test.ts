import { describe, expect, it } from "vitest";
import { providerInvocationFailureCounters } from "./invocation-progress.js";

describe("Chat failure diagnostics", () => {
  it("retains only finite counts and activity age, never raw details", () => {
    const counters = providerInvocationFailureCounters(
      {
        details: {
          turn_timeout_ms: 600_000,
          notification_count: 12,
          completed_tool_count: 2,
          agent_output_chars: 400,
          json_candidate_count: 0,
          agent_message_count: 1,
          output_parse_reason: "no_json_object",
          last_activity_at: "2026-09-17T00:00:00.000Z",
          server_request_methods: ["private-method"],
          stderr_excerpt: "private stderr",
          agent_message_excerpt: "private answer",
          notification_methods: ["private"],
        },
      },
      Date.parse("2026-09-17T00:00:10.000Z"),
    );
    expect(counters).toEqual({
      turn_timeout_ms: 600_000,
      notification_count: 12,
      completed_tool_count: 2,
      agent_output_chars: 400,
      json_candidate_count: 0,
      agent_message_count: 1,
      output_parse_reason: "no_json_object",
      last_activity_age_ms: 10_000,
      server_request_count: 1,
    });
    expect(JSON.stringify(counters)).not.toContain("private");
  });
  it("drops malformed and unbounded fields", () => {
    for (const value of [NaN, Infinity, -1, 1.5, "secret"])
      expect(
        providerInvocationFailureCounters({
          details: {
            turn_timeout_ms: value,
            notification_count: value,
            completed_tool_count: value,
            agent_output_chars: value,
            json_candidate_count: value,
            agent_message_count: value,
            output_parse_reason: value,
            last_activity_at: value,
          },
        }),
      ).toEqual({});
    expect(providerInvocationFailureCounters(new Error("secret"))).toEqual({});
  });
});
