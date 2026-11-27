import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import Fastify from "fastify";

import { describe, expect, it } from "vitest";

import {
  createActivityRef,
  createProjectId,
  createTaskId,
  createWorkflowInvocationRef,
  type ProjectId,
} from "@tutti/shared/ids";

import {
  applyTaskCompileProposal,
  createMainChatMessage,
  readWorklistProjection,
  recordRunResult,
  upsertScratchpadProjection,
} from "../../../collaboration-state/index.js";
import { getProjectUserSkillsRoot } from "../../../skills/index.js";
import { openHostProjectStore, type HostProjectStore } from "../../../store/index.js";
import {
  updateReferenceSummaries,
  writeManagedReferenceSnapshot,
} from "../../../workspace-ops/index.js";
import { createTrustedRelaySessionMetadataStore } from "../../session/relay-session-context.js";
import { createHostServer } from "../create-server.js";
import { AgentContextTokenRegistry, type AgentContextTokenRecord } from "./agent-context.js";
import { registerAgentContextReferenceRoutes } from "./agent-context-reference-routes.js";

const migrationsDirectory = fileURLToPath(new URL("../../../../migrations", import.meta.url));

async function withTempStore<T>(fn: (store: HostProjectStore) => Promise<T>): Promise<T> {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-agent-context-store-"));
  const store = openHostProjectStore({
    localStoreRoot: join(tempDir, "store"),
    projectId: createProjectId(),
    migrationsDirectory,
  });
  try {
    return await fn(store);
  } finally {
    store.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function git(workspaceRoot: string, args: string[]): string {
  const result = spawnSync("git", args, { cwd: workspaceRoot, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }

  return result.stdout.trim();
}

async function withViewerWorkspace<T>(fn: (workspaceRoot: string) => Promise<T>): Promise<T> {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "tutti-agent-context-viewer-"));
  try {
    git(workspaceRoot, ["init", "-b", "tutti/mainline"]);
    git(workspaceRoot, ["config", "user.email", "agent-context@example.test"]);
    git(workspaceRoot, ["config", "user.name", "Agent Context Test"]);
    return await fn(workspaceRoot);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}

function commitAll(workspaceRoot: string, message: string): void {
  git(workspaceRoot, ["add", "."]);
  git(workspaceRoot, ["commit", "-m", message]);
}

function createAgentContextTestServer(
  options: {
    projectId?: ProjectId;
    store?: HostProjectStore;
    tuttiHome?: string;
    workspaceRoot?: string;
    registry?: AgentContextTokenRegistry;
    now?: () => Date;
  } = {},
) {
  const now = options.now ?? (() => new Date("2026-06-01T10:00:00.000Z"));
  const projectId = options.projectId ?? createProjectId();
  const registry =
    options.registry ??
    new AgentContextTokenRegistry({
      now,
      tokenFactory: () => "agctx_test_token",
    });
  const app = createHostServer({
    logger: false,
    now,
    agentContext: { tokenRegistry: registry },
    projectApi: {
      project: {
        project_id: projectId,
        display_name: "Example",
        identity_source: "git_config",
      },
      server: {
        version: "0.0.0",
        started_at: "2026-06-01T09:00:00.000Z",
        mode: "development",
      },
      relay: {
        getState: () => ({
          status: "connected",
          relay_url: "http://127.0.0.1:4370",
          join_token_reusable: true,
        }),
      },
      trustedMetadataStore: createTrustedRelaySessionMetadataStore(),
      ...(options.store === undefined ? {} : { store: options.store }),
      ...(options.tuttiHome === undefined ? {} : { tuttiHome: options.tuttiHome }),
      ...(options.workspaceRoot === undefined
        ? {}
        : {
            workspaceOps: {
              workspaceRoot: options.workspaceRoot,
              viewerAssetCacheRoot: join(
                options.workspaceRoot,
                ".tutti-test-cache",
                "viewer-assets",
              ),
            },
          }),
      now,
    },
  });

  return { app, projectId, registry };
}

function bearer(token: AgentContextTokenRecord): { Authorization: string } {
  return { Authorization: `Bearer ${token.token}` };
}

function createUserSkill(userSkillsRoot: string, name: string, body = ""): void {
  const directory = join(userSkillsRoot, name);
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, "SKILL.md"),
    [
      "---",
      `name: ${name}`,
      `description: ${name} description`,
      "---",
      "",
      `# ${name}`,
      "",
      body,
      "",
    ].join("\n"),
    "utf8",
  );
}

describe("agent context internal routes", () => {
  it("reads a full long message through scoped Unicode-safe continuations", async () => {
    await withTempStore(async (store) => {
      const body = "中🙂".repeat(25_000) + "末尾要求";
      const message = createMainChatMessage(store.db, {
        body,
        author: { kind: "human", display_name: "Mina" },
      });
      const { app, projectId, registry } = createAgentContextTestServer({ store });
      const token = registry.issueToken({
        projectId,
        selection: "chat_assistant",
        scopes: ["messages:read"],
      });
      try {
        const list = await app.inject({
          method: "GET",
          url: "/internal/agent-context/messages",
          headers: bearer(token),
        });
        const path = list.json<{ items: Array<{ body_read_path: string }> }>().items[0]!
          .body_read_path;
        expect(path).toBe(`/messages/${message.id}`);
        let offset = 0,
          reconstructed = "";
        for (;;) {
          const response = await app.inject({
            method: "GET",
            url: `/internal/agent-context${path}?offset=${offset}&max_chars=6001`,
            headers: bearer(token),
          });
          expect(response.statusCode).toBe(200);
          const part = response.json<{ body: string; next_offset?: number }>();
          reconstructed += part.body;
          if (part.next_offset === undefined) break;
          expect(part.next_offset).toBeGreaterThan(offset);
          offset = part.next_offset;
        }
        expect(reconstructed).toBe(body);
        const invalid = await app.inject({
          method: "GET",
          url: `/internal/agent-context${path}?offset=2`,
          headers: bearer(token),
        });
        expect(invalid.statusCode).toBe(400);
        const unauthorized = await app.inject({
          method: "GET",
          url: `/internal/agent-context${path}`,
        });
        expect(unauthorized.statusCode).toBe(401);
        const zeroProgress = await app.inject({
          method: "GET",
          url: `/internal/agent-context${path}?offset=1&max_chars=1`,
          headers: bearer(token),
        });
        expect(zeroProgress.statusCode).toBe(400);
      } finally {
        await app.close();
      }
    });
  });

  it("requires scoped invocation tokens and stays out of browser-facing OpenAPI", async () => {
    await withTempStore(async (store) => {
      let now = new Date("2026-06-01T10:00:00.000Z");
      let tokenIndex = 0;
      const registry = new AgentContextTokenRegistry({
        now: () => now,
        tokenFactory: () => `agctx_${now.getTime()}_${tokenIndex++}`,
      });
      const { app, projectId } = createAgentContextTestServer({
        store,
        registry,
        now: () => now,
      });
      const messagesToken = registry.issueToken({
        projectId,
        selection: "chat_assistant",
        scopes: ["messages:read"],
      });
      const expiredToken = registry.issueToken({
        projectId,
        selection: "chat_assistant",
        scopes: ["messages:read"],
        ttlMs: 1,
      });
      const wrongProjectToken = registry.issueToken({
        projectId: createProjectId(),
        selection: "chat_assistant",
        scopes: ["messages:read"],
      });
      now = new Date("2026-06-01T10:00:00.010Z");

      try {
        const noToken = await app.inject({
          method: "GET",
          url: "/internal/agent-context/messages",
        });
        const expired = await app.inject({
          method: "GET",
          url: "/internal/agent-context/messages",
          headers: bearer(expiredToken),
        });
        const missingScope = await app.inject({
          method: "GET",
          url: "/internal/agent-context/scratchpad",
          headers: bearer(messagesToken),
        });
        const wrongProject = await app.inject({
          method: "GET",
          url: "/internal/agent-context/messages",
          headers: bearer(wrongProjectToken),
        });
        const openapi = await app.inject({ method: "GET", url: "/api/v1/openapi.json" });

        expect(noToken.statusCode).toBe(401);
        expect(expired.statusCode).toBe(401);
        expect(expired.body).not.toContain(expiredToken.token);
        expect(missingScope.statusCode).toBe(403);
        expect(wrongProject.statusCode).toBe(403);
        expect(openapi.statusCode).toBe(200);
        expect(openapi.body).not.toContain("/internal/agent-context");
        expect(openapi.body).not.toContain("AgentContextToken");
      } finally {
        await app.close();
      }
    });
  });

  it("returns bounded chat and Scratchpad context", async () => {
    await withTempStore(async (store) => {
      createMainChatMessage(store.db, {
        body: "First discussion",
        author: { kind: "human", display_name: "Ada" },
        now: () => new Date("2026-06-01T10:00:00.000Z"),
      });
      createMainChatMessage(store.db, {
        body: "Second discussion",
        author: { kind: "agent", display_name: "Tenso" },
        refs: { external_reference_reads: [`external_ref_${"a".repeat(32)}`] },
        now: () => new Date("2026-06-01T10:01:00.000Z"),
      });
      createMainChatMessage(store.db, {
        body: "x".repeat(6_010),
        author: { kind: "human", display_name: "Mina" },
        now: () => new Date("2026-06-01T10:02:00.000Z"),
      });
      upsertScratchpadProjection(store.db, {
        topic: "topic ".repeat(200),
        background_summary: "background ".repeat(1_000),
        current_consensus: Array.from({ length: 60 }, (_, index) => `consensus ${index}`),
        open_questions: ["question"],
        task_changes: ["change"],
        now: () => new Date("2026-06-01T10:03:00.000Z"),
      });
      const { app, projectId, registry } = createAgentContextTestServer({ store });
      const token = registry.issueToken({
        projectId,
        selection: "chat_assistant",
        scopes: ["messages:read", "scratchpad:read"],
      });

      try {
        const latest = await app.inject({
          method: "GET",
          url: "/internal/agent-context/messages?scope=main_chat&limit=2",
          headers: bearer(token),
        });
        const latestBody = latest.json<{
          items: Array<{ body: string; body_truncated: boolean }>;
          page: { next_cursor?: string; has_older: boolean; limit: number };
        }>();
        const older = await app.inject({
          method: "GET",
          url: `/internal/agent-context/messages?scope=main_chat&cursor=${encodeURIComponent(
            latestBody.page.next_cursor ?? "",
          )}&limit=2`,
          headers: bearer(token),
        });
        const start = await app.inject({
          method: "GET",
          url: "/internal/agent-context/messages?scope=main_chat&anchor=start&limit=1",
          headers: bearer(token),
        });
        const invalidCursor = await app.inject({
          method: "GET",
          url: "/internal/agent-context/messages?scope=main_chat&cursor=not-a-cursor",
          headers: bearer(token),
        });
        const scratchpad = await app.inject({
          method: "GET",
          url: "/internal/agent-context/scratchpad",
          headers: bearer(token),
        });

        expect(latest.statusCode).toBe(200);
        expect(latestBody.items).toHaveLength(2);
        expect(latestBody.items[0]).toMatchObject({
          external_reference_sources: [`external_ref_${"a".repeat(32)}`],
        });
        expect(latestBody.items[1]).toMatchObject({ body_truncated: true });
        expect(latestBody.page).toMatchObject({ has_older: true, limit: 2 });
        expect(older.statusCode).toBe(200);
        expect(older.json()).toMatchObject({ items: [{ body: "First discussion" }] });
        expect(start.statusCode).toBe(200);
        expect(start.json()).toMatchObject({
          items: [{ body: "First discussion" }],
          page: { has_newer: true },
        });
        expect(invalidCursor.statusCode).toBe(400);
        expect(invalidCursor.json()).toMatchObject({
          error: { code: "bad_request", message: "Cursor is invalid" },
        });
        expect(scratchpad.statusCode).toBe(200);
        expect(scratchpad.json()).toMatchObject({
          topic_truncated: true,
          background_summary_truncated: true,
          current_consensus_truncated: true,
        });
      } finally {
        await app.close();
      }
    });
  });

  it("returns paged Worklist and task detail context", async () => {
    await withTempStore(async (store) => {
      const taskId = createTaskId();
      applyTaskCompileProposal(store.db, {
        workflow_ref: createWorkflowInvocationRef(),
        proposal: {
          modules: [{ temp_key: "module", name: "Backend" }],
          tasks: [
            {
              module_temp_key: "module",
              title: "Expose agent routes",
              summary: "Add read-only context routes.",
              contract: {
                goal: "Expose read-only context API.",
                scope: ["messages", "scratchpad", "worklist"],
              },
            },
          ],
        },
        now: () => new Date("2026-06-01T10:00:00.000Z"),
      });
      const worklist = readWorklistProjection(store.db);
      const createdTaskId = worklist.modules[0]?.tasks[0]?.id ?? taskId;
      recordRunResult(store.db, {
        activity_ref: createActivityRef(),
        task_id: createdTaskId as ReturnType<typeof createTaskId>,
        run_lineage: { kind: "initial", attempt: 1 },
        result: {
          result_kind: "finished",
          outcome: "completed",
          summary: "Implemented context routes.",
          checks: "passed",
          docs: "checked_no_change",
        },
        now: () => new Date("2026-06-01T10:05:00.000Z"),
      });
      const { app, projectId, registry } = createAgentContextTestServer({ store });
      const token = registry.issueToken({
        projectId,
        selection: "workspace_write_run",
        scopes: ["worklist:read", "task:read"],
      });

      try {
        const worklistResponse = await app.inject({
          method: "GET",
          url: "/internal/agent-context/worklist?limit=1",
          headers: bearer(token),
        });
        const taskResponse = await app.inject({
          method: "GET",
          url: `/internal/agent-context/tasks/${createdTaskId}`,
          headers: bearer(token),
        });

        expect(worklistResponse.statusCode).toBe(200);
        expect(worklistResponse.json()).toMatchObject({
          items: [
            {
              module: { name: "Backend" },
              task: { title: "Expose agent routes", status: "done" },
            },
          ],
          page: { limit: 1, has_more: false },
        });
        expect(taskResponse.statusCode).toBe(200);
        expect(taskResponse.json()).toMatchObject({
          task_id: createdTaskId,
          contract: {
            goal: "Expose read-only context API.",
          },
          latest_result: {
            conclusion: "finished",
            summary: "Implemented context routes.",
          },
        });
      } finally {
        await app.close();
      }
    });
  });

  it("lists and reads user skills without exposing host-local paths", async () => {
    await withTempStore(async (store) => {
      const tempDir = mkdtempSync(join(tmpdir(), "tutti-agent-context-skills-"));
      const tuttiHome = join(tempDir, "home");
      const projectId = createProjectId();
      const userSkillsRoot = getProjectUserSkillsRoot(tuttiHome, projectId);
      try {
        createUserSkill(userSkillsRoot, "debian-linux-triage", "Use Debian tooling.\n".repeat(80));
        createUserSkill(userSkillsRoot, "review-helper", "Review implementation changes.");
        const { app, registry } = createAgentContextTestServer({
          projectId,
          store,
          tuttiHome,
        });
        const token = registry.issueToken({
          projectId,
          selection: "chat_assistant",
          scopes: ["skills:list", "skills:read"],
        });

        try {
          const list = await app.inject({
            method: "GET",
            url: "/internal/agent-context/skills?limit=1",
            headers: bearer(token),
          });
          const detail = await app.inject({
            method: "GET",
            url: "/internal/agent-context/skills/debian-linux-triage?max_chars=120",
            headers: bearer(token),
          });
          const missing = await app.inject({
            method: "GET",
            url: "/internal/agent-context/skills/missing-skill",
            headers: bearer(token),
          });

          expect(list.statusCode).toBe(200);
          expect(list.json()).toMatchObject({
            items: [
              {
                name: "debian-linux-triage",
                description: "debian-linux-triage description",
                enabled: true,
                source: "user",
              },
            ],
            page: { limit: 1, has_more: true },
          });
          expect(detail.statusCode).toBe(200);
          expect(detail.json()).toMatchObject({
            kind: "skill",
            skill: {
              name: "debian-linux-triage",
              source: "user",
            },
            skill_md_truncated: true,
          });
          expect(detail.body).toContain("Use Debian toolin");
          expect(detail.body).not.toContain(tuttiHome);
          expect(missing.statusCode).toBe(200);
          expect(missing.json()).toMatchObject({
            kind: "unavailable",
            skill_name: "missing-skill",
            reason: "not_found",
          });
        } finally {
          await app.close();
        }
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });

  it("lists and reads project docs without failing on missing docs", async () => {
    await withTempStore(async (store) => {
      await withViewerWorkspace(async (workspaceRoot) => {
        writeFileSync(
          join(workspaceRoot, "product.md"),
          "# Product\n\n## Purpose\n\nTo be confirmed.\n",
          "utf8",
        );
        commitAll(workspaceRoot, "Project docs");

        const { app, projectId, registry } = createAgentContextTestServer({
          store,
          workspaceRoot,
        });
        const token = registry.issueToken({
          projectId,
          selection: "chat_assistant",
          scopes: ["project-docs:list", "project-docs:read"],
        });

        try {
          const list = await app.inject({
            method: "GET",
            url: "/internal/agent-context/project-docs",
            headers: bearer(token),
          });
          const product = await app.inject({
            method: "GET",
            url: "/internal/agent-context/project-docs/file?doc_key=product&max_bytes=80",
            headers: bearer(token),
          });
          const missing = await app.inject({
            method: "GET",
            url: "/internal/agent-context/project-docs/file?doc_key=tech",
            headers: bearer(token),
          });

          expect(list.statusCode).toBe(200);
          const docs = list.json<{
            docs: Array<{
              doc_key: string;
              path: string;
              status: string;
              reason?: string;
            }>;
          }>().docs;
          expect(docs.find((doc) => doc.doc_key === "product")).toMatchObject({
            path: "product.md",
            status: "available",
          });
          expect(docs.find((doc) => doc.doc_key === "development")).toMatchObject({
            path: "development.md",
            status: "unavailable",
            reason: "missing",
          });
          expect(docs.find((doc) => doc.doc_key === "tech")).toBeUndefined();
          expect(product.statusCode).toBe(200);
          expect(product.json()).toMatchObject({
            kind: "text",
            doc_key: "product",
            contains_unconfirmed_placeholders: true,
          });
          expect(missing.statusCode).toBe(200);
          expect(missing.json()).toMatchObject({
            kind: "unavailable",
            doc_key: "tech",
            status: "missing",
            reason: "missing",
          });
        } finally {
          await app.close();
        }
      });
    });
  }, 40_000);

  it("lists and reads reference text through viewer policy", async () => {
    await withTempStore(async (store) => {
      await withViewerWorkspace(async (workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "docs", "reference", "files"), { recursive: true });
        writeFileSync(
          join(workspaceRoot, "docs", "reference", "files", "brief.md"),
          "# Brief\nReference body\n",
          "utf8",
        );
        mkdirSync(join(workspaceRoot, "docs", "reference", "reports", "weekly", "final"), {
          recursive: true,
        });
        writeFileSync(
          join(workspaceRoot, "docs", "reference", "reports", "weekly", "final", "summary.md"),
          "# Deep summary\n",
          "utf8",
        );
        const sourceBlobOid = git(workspaceRoot, ["hash-object", "docs/reference/files/brief.md"]);
        writeFileSync(
          join(workspaceRoot, "docs", "reference", "README.md"),
          [
            "# Reference Files",
            "",
            "## Files",
            "",
            "## Images",
            "",
            "## Summaries",
            "",
            "<!-- tutti-reference-summaries:v1",
            JSON.stringify(
              {
                items: [
                  {
                    path: "docs/reference/files/brief.md",
                    status: "available",
                    generated_at: "2026-06-01T10:00:00.000Z",
                    source_blob_oid: sourceBlobOid,
                    summary: "Brief summarizes reference body context.",
                    read_paths: ["docs/reference/files/brief.md"],
                  },
                ],
              },
              null,
              2,
            ),
            "-->",
            "",
            "- `docs/reference/files/brief.md`: Brief summarizes reference body context.",
            "",
          ].join("\n"),
          "utf8",
        );
        writeFileSync(join(workspaceRoot, ".env"), "SECRET=1\n", "utf8");
        commitAll(workspaceRoot, "Reference files");

        const logLines: string[] = [];
        const { app, projectId, registry } = createAgentContextTestServer({
          store,
          workspaceRoot,
        });
        const token = registry.issueToken({
          projectId,
          selection: "workspace_write_run",
          scopes: ["references:list", "references:read"],
        });

        try {
          const list = await app.inject({
            method: "GET",
            url: "/internal/agent-context/references?limit=10",
            headers: bearer(token),
          });
          const file = await app.inject({
            method: "GET",
            url: "/internal/agent-context/references/file?path=docs%2Freference%2Ffiles%2Fbrief.md&max_bytes=7",
            headers: bearer(token),
          });
          const deepFile = await app.inject({
            method: "GET",
            url: "/internal/agent-context/references/file?path=docs%2Freference%2Freports%2Fweekly%2Ffinal%2Fsummary.md",
            headers: bearer(token),
          });
          const secret = await app.inject({
            method: "GET",
            url: "/internal/agent-context/references/file?path=.env",
            headers: bearer(token),
          });
          const missing = await app.inject({
            method: "GET",
            url: "/internal/agent-context/references/file?path=docs%2Freference%2Ffiles%2Fmissing.md",
            headers: bearer(token),
          });

          expect(list.statusCode).toBe(200);
          expect(list.json()).toMatchObject({
            items: [
              {
                path: "docs/reference/files/brief.md",
                can_read_text: true,
                provenance: { origin: "local_reference", verification: "local_only" },
                summary: {
                  status: "available",
                  text: "Brief summarizes reference body context.",
                  read_paths: ["docs/reference/files/brief.md"],
                },
              },
              {
                path: "docs/reference/reports/weekly/final/summary.md",
                can_read_text: true,
                summary: { status: "missing" },
              },
            ],
            page: { limit: 10 },
          });
          expect(
            list.json<{ items: Array<{ path: string }> }>().items.map((item) => item.path),
          ).toContain("docs/reference/reports/weekly/final/summary.md");
          expect(file.statusCode).toBe(200);
          expect(file.json()).toMatchObject({
            kind: "text",
            text: "# Brief",
            truncated: true,
            bytes_read: 7,
            provenance: { origin: "local_reference", verification: "local_only" },
            summary: {
              status: "available",
              text: "Brief summarizes reference body context.",
            },
          });
          expect(deepFile.statusCode).toBe(200);
          expect(deepFile.json()).toMatchObject({
            kind: "text",
            text: "# Deep summary\n",
            truncated: false,
          });
          expect(secret.statusCode).toBe(200);
          expect(secret.json()).toMatchObject({ kind: "unavailable", reason: "secret_like" });
          expect(missing.statusCode).toBe(200);
          expect(missing.json()).toMatchObject({ kind: "unavailable", reason: "not_found" });
          const diagnosticApp = Fastify({
            disableRequestLogging: true,
            logger: {
              stream: {
                write: (line: string) => {
                  logLines.push(line);
                },
              },
            },
          });
          registerAgentContextReferenceRoutes(diagnosticApp, {
            project: { project_id: projectId, display_name: "Test", identity_source: "git_config" },
            tokenRegistry: registry,
            store,
            workspaceOps: {
              workspaceRoot,
              viewerAssetCacheRoot: join(workspaceRoot, ".tutti-test-cache"),
            },
          });
          try {
            for (const route of [
              "",
              "/file?path=docs%2Freference%2Ffiles%2Fbrief.md",
              "/file?path=docs%2Freference%2Ffiles%2Fmissing.md",
            ]) {
              await diagnosticApp.inject({
                method: "GET",
                url: `/internal/agent-context/references${route}`,
                headers: bearer(token),
              });
            }
          } finally {
            await diagnosticApp.close();
          }
          const logs = logLines
            .map((line) => JSON.parse(line) as Record<string, unknown>)
            .filter(
              (line) => typeof line.stage === "string" && line.stage.startsWith("local_reference_"),
            );
          expect(logs.some((log) => log.stage === "local_reference_list")).toBe(true);
          expect(
            logs.some(
              (log) => log.stage === "local_reference_read" && log.verification === "local_only",
            ),
          ).toBe(true);
          expect(
            logs.some(
              (log) =>
                log.stage === "local_reference_unavailable" && log.reason_code === "not_found",
            ),
          ).toBe(true);
          expect(logs.every((log) => log.invocation_ref === token.reference_invocation_ref)).toBe(
            true,
          );
          for (const excluded of [
            token.token,
            workspaceRoot,
            "brief.md",
            "# Brief",
            "Reference body",
            "SECRET=1",
          ]) {
            expect(JSON.stringify(logs)).not.toContain(excluded);
          }
        } finally {
          await app.close();
        }
      });
    });
  }, 40_000);

  it("reads the current managed Reference snapshot while exposing summary freshness", async () => {
    await withTempStore(async (store) => {
      await withViewerWorkspace(async (workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial project");
        const path = "docs/reference/cloud/project-brief.md";
        const created = writeManagedReferenceSnapshot({
          workspaceRoot,
          path,
          content: Buffer.from("# Project brief\n\nInitial direction.\n", "utf8"),
        });
        store.db
          .prepare(
            `INSERT INTO managed_reference_sources
          (source_ref, adapter_key, reference_path, accepted_revision_ref, accepted_blob_oid,
           accepted_content_sha256, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            "managed_fixture",
            "feishu",
            path,
            "1",
            created.file.blob_oid,
            "a".repeat(64),
            "2026-06-01T10:00:00.000Z",
            "2026-06-01T10:00:00.000Z",
          );
        updateReferenceSummaries({
          workspaceRoot,
          summaries: [
            {
              path,
              status: "available",
              generated_at: "2026-06-01T10:00:00.000Z",
              source_blob_oid: created.file.blob_oid,
              summary: "The project brief describes the initial direction.",
              read_paths: [path],
            },
          ],
        });
        const updated = writeManagedReferenceSnapshot({
          workspaceRoot,
          path,
          content: Buffer.from("# Project brief\n\nCurrent direction and constraints.\n", "utf8"),
          expectedBlobOid: created.file.blob_oid,
        });

        const { app, projectId, registry } = createAgentContextTestServer({
          store,
          workspaceRoot,
        });
        const token = registry.issueToken({
          projectId,
          selection: "task_compile",
          scopes: ["references:list", "references:read"],
        });

        try {
          const staleList = await app.inject({
            method: "GET",
            url: "/internal/agent-context/references?limit=10",
            headers: bearer(token),
          });
          const currentFile = await app.inject({
            method: "GET",
            url: `/internal/agent-context/references/file?path=${encodeURIComponent(path)}`,
            headers: bearer(token),
          });

          expect(staleList.statusCode).toBe(200);
          expect(staleList.json()).toMatchObject({
            items: [
              {
                path,
                summary: {
                  status: "stale",
                  text: "The project brief describes the initial direction.",
                  source_blob_oid: created.file.blob_oid,
                },
                provenance: { origin: "managed_snapshot", verification: "local_only" },
              },
            ],
          });
          expect(currentFile.statusCode).toBe(200);
          expect(currentFile.json()).toMatchObject({
            kind: "text",
            path,
            text: "# Project brief\n\nCurrent direction and constraints.\n",
            summary: { status: "stale" },
            provenance: { origin: "managed_snapshot", verification: "local_only" },
          });

          updateReferenceSummaries({
            workspaceRoot,
            summaries: [
              {
                path,
                status: "available",
                generated_at: "2026-06-01T10:01:00.000Z",
                source_blob_oid: updated.file.blob_oid,
                summary: "The project brief contains the current direction and constraints.",
                read_paths: [path],
              },
            ],
          });
          const refreshedFile = await app.inject({
            method: "GET",
            url: `/internal/agent-context/references/file?path=${encodeURIComponent(path)}`,
            headers: bearer(token),
          });
          expect(refreshedFile.json()).toMatchObject({
            kind: "text",
            provenance: { origin: "managed_snapshot", verification: "local_only" },
            text: "# Project brief\n\nCurrent direction and constraints.\n",
            summary: {
              status: "available",
              text: "The project brief contains the current direction and constraints.",
              source_blob_oid: updated.file.blob_oid,
            },
          });
        } finally {
          await app.close();
        }
      });
    });
  }, 40_000);
});
