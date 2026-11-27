import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { createProjectId } from "@tutti/shared/ids";
import { ExternalReferenceAccess } from "../../../reference-access/service.js";
import { AgentContextTokenRegistry } from "./agent-context-auth.js";
import { registerAgentContextExternalReferenceRoutes } from "./agent-context-external-reference-routes.js";

describe("external Reference route diagnostics", () => {
  it("joins list/read/failure to the invocation without logging private content", async () => {
    const lines: string[] = [];
    const app = Fastify({ logger: { stream: { write: (line: string) => lines.push(line) } } });
    const projectId = createProjectId();
    const registry = new AgentContextTokenRegistry();
    const token = registry.issueToken({
      projectId,
      selection: "chat_assistant",
      scopes: ["references:external"],
    });
    const sourceRef = "external_ref_0123456789abcdef0123456789abcdef";
    const service = new ExternalReferenceAccess({
      createCache: () => {
        throw new Error("unused fixture cache");
      },
      list: () => Promise.resolve([]),
      read: () => Promise.reject(new Error("unused fixture transport")),
      recordRead: () => {},
    });
    const list = vi.spyOn(service, "list").mockResolvedValue([]);
    const read = vi.spyOn(service, "read").mockResolvedValue({
      copy: {
        source_ref: sourceRef,
        revision: "2",
        sha256: "a".repeat(64),
        path: "docs/reference/private-fixture-path.bin",
        size_bytes: 12,
        media_type: "text/plain",
        checked_at: new Date().toISOString(),
      },
      cache_hit: false,
      content: Buffer.from("private-fixture-document-content"),
    });
    registerAgentContextExternalReferenceRoutes(app, {
      project: {
        project_id: projectId,
        display_name: "private-fixture-project",
        identity_source: "git_config",
      },
      tokenRegistry: registry,
      externalReferences: service,
    });
    const url = "/internal/agent-context/references/external";
    const headers = { authorization: `Bearer ${token.token}` };
    try {
      const unauthorized = await app.inject({ method: "GET", url });
      expect(unauthorized.statusCode).toBe(401);
      expect(list).not.toHaveBeenCalled();
      const listed = await app.inject({ method: "GET", url, headers });
      expect(listed.json()).toEqual({ items: [] });
      const copied = await app.inject({
        method: "GET",
        url: `${url}/file?source_ref=${sourceRef}`,
        headers,
      });
      expect(copied.json()).toMatchObject({
        kind: "text",
        revision: "2",
        provenance: { origin: "external_reference", verification: "this_invocation" },
      });
      read.mockRejectedValueOnce(new Error("private-fixture-upstream-token"));
      const failed = await app.inject({
        method: "GET",
        url: `${url}/file?source_ref=${sourceRef}`,
        headers,
      });
      expect(failed.json()).toEqual({ kind: "unavailable", reason: "reference_read_unavailable" });
      expect(failed.headers["cache-control"]).toBe("no-store");
    } finally {
      await app.close();
    }
    const logs = lines.join("");
    expect(logs).toContain(token.reference_invocation_ref);
    for (const stage of [
      "external_reference_request",
      "external_reference_list",
      "external_reference_read",
      "external_reference_unavailable",
    ])
      expect(logs).toContain(stage);
    expect(logs).not.toContain("private-fixture");
    expect(logs).not.toContain(token.token);
  });
});
