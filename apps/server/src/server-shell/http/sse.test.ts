import { describe, expect, it } from "vitest";

import { formatSseComment, formatWorkspaceSseEvent } from "./sse.js";

describe("SSE helpers", () => {
  it("formats redacted workspace SSE events", () => {
    const frame = formatWorkspaceSseEvent({
      event_id: "evt-1",
      event_type: "query.invalidate",
      occurred_at: "2026-04-30T00:00:00.000Z",
      payload: {
        message: "sk-proj-example-secret",
      },
      invalidates: [{ kind: "provider_config" }],
    });

    expect(frame).toContain("id: evt-1\n");
    expect(frame).toContain("event: query.invalidate\n");
    expect(frame).toContain("[REDACTED:provider_api_key]");
    expect(frame).not.toContain("sk-proj-example-secret");
  });

  it("formats heartbeat comments as single-line SSE comments", () => {
    expect(formatSseComment("ping\nwith sk-proj-example-secret")).toBe(
      ": ping with [REDACTED:provider_api_key]\n\n",
    );
  });
});
