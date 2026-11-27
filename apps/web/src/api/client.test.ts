import { describe, expect, it } from "vitest";

import { createRelayProjectRef, relayProjectRouteSegment } from "@tutti/shared/ids";

import {
  createCommandEnvelope,
  hostProjectApiPath,
  relayUrl,
  workspacePath,
} from "@tutti/api-client";

describe("web API helpers", () => {
  it("builds Relay and Host project-scoped URLs without mixing API namespaces", () => {
    const relayProjectRef = createRelayProjectRef();
    const routeSegment = relayProjectRouteSegment(relayProjectRef);

    expect(relayUrl("http://127.0.0.1:4370", "/api/v1/me")).toBe("http://127.0.0.1:4370/api/v1/me");
    expect(workspacePath(relayProjectRef)).toBe(`/projects/${routeSegment}/workspace`);
    expect(hostProjectApiPath(relayProjectRef, "/bootstrap")).toBe(
      `/projects/${relayProjectRef}/host/api/v1/bootstrap`,
    );
  });

  it("creates command envelopes with shared id helpers", () => {
    const envelope = createCommandEnvelope(
      { email: "ada@example.test" },
      () => new Date("2026-05-13T00:00:00.000Z"),
    );

    expect(envelope).toMatchObject({
      issued_at: "2026-05-13T00:00:00.000Z",
      payload: {
        email: "ada@example.test",
      },
    });
    expect(envelope.command_id).toMatch(/^idem_[0-7][0-9A-HJKMNP-TV-Z]{25}$/u);
  });
});
