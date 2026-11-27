import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { createActivityRef, createProjectId, createMessageId } from "@tutti/shared/ids";
import { createMainChatMessage } from "../collaboration-state/index.js";
import { openHostProjectStore } from "../store/index.js";
import { runGit } from "../workspace-ops/git.js";
import { AgentContextTokenRegistry } from "../server-shell/http/routes/agent-context-auth.js";
import { registerAgentContextExternalReferenceRoutes } from "../server-shell/http/routes/agent-context-external-reference-routes.js";
import { ExternalReferenceCache } from "./cache.js";
import { ExternalReferenceAccess, ReferenceAuthorizationRequiredError } from "./service.js";
import type { ReferenceAuthorization } from "@tutti/shared/schemas/api";
import { recordExternalReferenceRead, readExternalReferenceReadSources } from "./read-evidence.js";

describe("external Reference Agent Context", () => {
  it.each(["feishu_docx", "feishu_drive_file"] as const)(
    "enforces scope, invocation pinning, fresh reads and evidence for %s",
    async (kind) => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "tutti-reference-access-test-")));
      const workspace = join(root, "repo");
      mkdirSync(workspace);
      runGit(["init", "-b", "tutti/mainline"], workspace);
      const projectId = createProjectId();
      const activityRef = createActivityRef();
      const store = openHostProjectStore({
        projectId,
        localStoreRoot: join(root, "store"),
        migrationsDirectory: fileURLToPath(new URL("../../migrations", import.meta.url)),
      });
      const source = {
        source_ref: `external_ref_${"a".repeat(32)}`,
        kind,
        name: "Test",
        created_at: new Date().toISOString(),
      };
      const other = { ...source, source_ref: `external_ref_${"b".repeat(32)}` };
      const list = vi.fn().mockResolvedValue([source]);
      const read = vi.fn().mockResolvedValue({
        content: Buffer.from("first observation"),
        revision: "1",
        media_type: "text/plain",
      });
      const registry = new AgentContextTokenRegistry();
      const authorization: ReferenceAuthorization = {
        authorization_ref: `ref_auth_${"c".repeat(32)}`,
        profile: kind === "feishu_docx" ? "docx" : "drive_file",
        status: "pending",
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      };
      let authorize: (() => void) | undefined;
      const service = new ExternalReferenceAccess({
        authorizationStatus: () =>
          new Promise((resolve) => {
            authorize = () => resolve({ ...authorization, status: "authorized" });
          }),
        createCache: () =>
          new ExternalReferenceCache({ workspaceRoot: workspace, ledgerRoot: join(root, "cache") }),
        list,
        resolve: () => Promise.resolve(other),
        read,
        recordRead: (invocation, copy) => recordExternalReferenceRead(store.db, invocation, copy),
      });
      const app = fastify({ logger: false });
      registerAgentContextExternalReferenceRoutes(app, {
        project: { project_id: projectId, display_name: "Test", identity_source: "git_config" },
        tokenRegistry: registry,
        store,
        externalReferences: service,
      });
      const issue = () =>
        registry.issueToken({
          projectId,
          activityRef,
          selection: "task_compile",
          scopes: ["references:external"],
        });
      const first = issue();
      const get = (token: string, suffix = "") =>
        app.inject({
          method: "GET",
          url: `/internal/agent-context/references/external${suffix}`,
          headers: { authorization: `Bearer ${token}` },
        });
      const file = `/file?source_ref=${source.source_ref}`;
      try {
        expect((await get("invalid")).statusCode).toBe(401);
        const noScope = registry.issueToken({
          projectId,
          selection: "context_sync",
          scopes: ["references:list"],
        });
        expect((await get(noScope.token)).statusCode).toBe(403);
        expect((await get(first.token)).json()).toEqual({ items: [source] });
        list.mockResolvedValue([source, other]);
        expect(
          (await get(first.token, `/file?source_ref=${other.source_ref}`)).json(),
        ).toMatchObject({ reason: "reference_source_not_selected" });
        expect(read).not.toHaveBeenCalled();
        read.mockRejectedValueOnce(
          new ReferenceAuthorizationRequiredError({
            kind: "authorization_required",
            authorization,
          }),
        );
        let settled = false;
        const waiting = get(first.token, file).then((response) => {
          settled = true;
          return response;
        });
        await vi.waitFor(() => expect(authorize).toBeDefined());
        expect(settled).toBe(false);
        expect(readExternalReferenceReadSources(store.db, first.reference_invocation_ref)).toEqual(
          [],
        );
        authorize!();
        const observed = (await waiting).json<{
          text: string;
          path: string;
          revision: string;
        }>();
        expect(observed.text).toBe("first observation");
        expect(observed).toMatchObject({
          provenance: { origin: "external_reference", verification: "this_invocation" },
        });
        expect(readExternalReferenceReadSources(store.db, first.reference_invocation_ref)).toEqual([
          source.source_ref,
        ]);
        expect(
          readExternalReferenceReadSources(store.db, noScope.reference_invocation_ref),
        ).toEqual([]);
        read.mockResolvedValue({
          content: Buffer.from("second observation"),
          revision: "2",
          media_type: "text/plain",
        });
        expect((await get(first.token, file)).json()).toMatchObject({
          text: "first observation",
          revision: "1",
          cache_hit: true,
        });
        expect(read).toHaveBeenCalledTimes(2);
        expect((await get(issue().token, file)).json()).toMatchObject({
          text: "second observation",
          revision: "2",
        });
        const evidence = store.db
          .prepare(
            "SELECT invocation_ref, activity_ref, revision FROM external_reference_reads ORDER BY revision",
          )
          .all();
        expect(evidence).toHaveLength(2);
        expect(evidence[0]).toEqual({
          invocation_ref: first.reference_invocation_ref,
          activity_ref: activityRef,
          revision: "1",
        });
        read.mockRejectedValue(new Error("private-secret-should-never-escape"));
        const failed = await get(issue().token, file);
        expect(failed.json()).toEqual({
          kind: "unavailable",
          reason: "reference_read_unavailable",
        });
        expect(failed.body).not.toContain("private-secret");
        writeFileSync(join(workspace, observed.path), "tampered");
        expect((await get(first.token, file)).json()).toEqual({
          kind: "unavailable",
          reason: "reference_cache_invalid",
        });
        expect(store.db.prepare("SELECT * FROM external_reference_reads").all()).toHaveLength(2);
        const message = createMainChatMessage(store.db, {
          author: { kind: "human" },
          body: "Read https://my.feishu.cn/docx/AbCdEfGhIjKlMnOpQrStUvWxYz1",
        });
        const post = (payload: unknown) =>
          app.inject({
            method: "POST",
            url: "/internal/agent-context/references/external/resolve",
            headers: { authorization: `Bearer ${first.token}`, "content-type": "application/json" },
            payload: JSON.stringify(payload),
          });
        // Unknown/cross-project message IDs are not arbitrary URL capabilities.
        const missing = await post({ message_id: createMessageId(), link_index: 0 });
        expect(missing.json()).toMatchObject({
          kind: "unavailable",
          reason: "reference_message_link_not_found",
        });
        expect(
          (await post({ message_id: message.id, link_index: 0, document_url: "https://evil.test" }))
            .statusCode,
        ).toBe(400);
        const resolved = await post({ message_id: message.id, link_index: 0 });
        expect(resolved.json<{ source: unknown }>().source).toEqual(other);
        expect(resolved.json<{ request_ref: string }>().request_ref).toMatch(/^eref_/u);
        expect(resolved.headers["cache-control"]).toBe("no-store");
        read.mockResolvedValue({
          content: Buffer.from("newly admitted content"),
          revision: "3",
          media_type: "text/plain",
        });
        expect(
          (await get(first.token, `/file?source_ref=${other.source_ref}`)).json(),
        ).toMatchObject({
          text: "newly admitted content",
          provenance: { verification: "this_invocation" },
        });
        expect(
          readExternalReferenceReadSources(store.db, first.reference_invocation_ref),
        ).toContain(other.source_ref);
      } finally {
        await app.close();
        store.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});
