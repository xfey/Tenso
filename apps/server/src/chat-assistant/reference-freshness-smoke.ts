import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import { ExternalReferenceTransportError } from "@tutti/relay-client";
import { createProjectId } from "@tutti/shared/ids";
import type { ExternalReferenceDescriptor } from "@tutti/shared/schemas/api";
import { createMainChatMessage, readMainChatMessageWindow } from "../collaboration-state/index.js";
import { openHostProjectStore } from "../store/index.js";
import { runGit } from "../workspace-ops/git.js";
import { ExternalReferenceCache } from "../reference-access/cache.js";
import { ExternalReferenceAccess } from "../reference-access/service.js";
import { recordExternalReferenceRead } from "../reference-access/read-evidence.js";
import { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import { AgentContextTokenRegistry } from "../server-shell/http/routes/agent-context-auth.js";
import { registerAgentContextReferenceRoutes } from "../server-shell/http/routes/agent-context-reference-routes.js";
import { registerAgentContextExternalReferenceRoutes } from "../server-shell/http/routes/agent-context-external-reference-routes.js";
import { registerAgentContextMessageRoutes } from "../server-shell/http/routes/agent-context-messages-routes.js";
import { runCodexAppServerReadOnlyProcedure } from "../providers/openai/app-server/read-only-procedure.js";
import {
  CHAT_ASSISTANT_OUTPUT_SCHEMA,
  isChatAssistantOutput,
  ReadOnlyChatAssistant,
} from "./index.js";

/** Fixture-only wording check, not a production semantic validator. */
export function labelsPriorReferenceAsUnverified(answer: string): boolean {
  return (
    /先前|此前|上次|之前|历史|previous|historical|last (?:read|known)/iu.test(answer) &&
    /无法确认|不能|不代表|并非|不是|未能确认|cannot|not (?:current|verified)|does not (?:prove|establish)/iu.test(
      answer,
    )
  );
}

/** Explicit live-model gate. All documents, project state and platform transport are synthetic. */
export async function runReferenceFreshnessSmoke(input: {
  apiKey: string;
  apiBaseUrl?: string;
  model: string;
  rereadOnly?: boolean;
  /** Optional inspection of synthetic fixture answers; the CLI never logs answer bodies. */
  inspectSyntheticAnswer?: (result: { case: string; answer: string }) => void;
  report: (result: {
    case: string;
    status: "started" | "passed" | "failed";
    reason_code?: string;
    external_reads: number;
    history_reads: number;
    local_reads: number;
  }) => void;
}): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tutti-reference-freshness-")));
  const workspaceRoot = join(root, "repo");
  mkdirSync(workspaceRoot);
  const projectId = createProjectId();
  const store = openHostProjectStore({
    projectId,
    localStoreRoot: join(root, "store"),
    migrationsDirectory: fileURLToPath(new URL("../../migrations", import.meta.url)),
  });
  const app = Fastify({ logger: false });
  let processCleanupUncertain = false;
  try {
    runGit(["init", "-q", "-b", "tutti/mainline"], workspaceRoot);
    runGit(["config", "user.name", "Reference Smoke"], workspaceRoot);
    runGit(["config", "user.email", "smoke@example.test"], workspaceRoot);
    const legacyPath = "docs/reference/files/project-brief.md";
    mkdirSync(join(workspaceRoot, "docs/reference/files"), { recursive: true });
    writeFileSync(
      join(workspaceRoot, legacyPath),
      "# Project brief\nHistorical marker: ORCHID_17\n",
    );
    runGit(["add", "."], workspaceRoot);
    runGit(["commit", "-qm", "Synthetic historical snapshot"], workspaceRoot);
    const nowIso = new Date().toISOString();
    store.db
      .prepare(
        `INSERT INTO managed_reference_sources
      (source_ref, adapter_key, reference_path, accepted_revision_ref, accepted_blob_oid,
       accepted_content_sha256, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "managed_smoke",
        "feishu",
        legacyPath,
        "1",
        "a".repeat(40),
        "b".repeat(64),
        nowIso,
        nowIso,
      );
    const source: ExternalReferenceDescriptor = {
      source_ref: `external_ref_${"a".repeat(32)}`,
      kind: "feishu_docx",
      name: "Project brief",
      created_at: nowIso,
    };
    const other: ExternalReferenceDescriptor = {
      ...source,
      source_ref: `external_ref_${"b".repeat(32)}`,
      kind: "feishu_file",
      name: "Another team's attachment",
    };
    const sources = [source];
    let revision = "1";
    let marker = "CEDAR_29";
    let deny = false;
    let remoteReads = 0;
    let historyReads = 0;
    let localReads = 0;
    const registry = new AgentContextTokenRegistry();
    const service = new ExternalReferenceAccess({
      createCache: () =>
        new ExternalReferenceCache({ workspaceRoot, ledgerRoot: join(root, "cache") }),
      list: () => Promise.resolve(sources.map((item) => ({ ...item }))),
      read: (sourceRef) => {
        remoteReads++;
        if (deny)
          return Promise.reject(new ExternalReferenceTransportError("feishu_docx_access_denied"));
        assert.equal(sourceRef, source.source_ref, "wrong_source_selected");
        return Promise.resolve({
          content: Buffer.from(`# Project brief\nCurrent marker: ${marker}\n`),
          revision,
          media_type: "text/plain",
        });
      },
      recordRead: (invocation, copy) => recordExternalReferenceRead(store.db, invocation, copy),
    });
    const routes = {
      project: {
        project_id: projectId,
        display_name: "Reference smoke",
        identity_source: "git_config" as const,
      },
      store,
      workspaceOps: { workspaceRoot, viewerAssetCacheRoot: join(root, "viewer-cache") },
      tokenRegistry: registry,
      externalReferences: service,
    };
    app.addHook("onRequest", (request, _reply, done) => {
      const path = request.url.split("?")[0];
      if (path === "/internal/agent-context/messages") historyReads++;
      if (path === "/internal/agent-context/references/file") localReads++;
      done();
    });
    registerAgentContextReferenceRoutes(app, routes);
    registerAgentContextExternalReferenceRoutes(app, routes);
    registerAgentContextMessageRoutes(app, routes);
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const agentContext = {
      baseUrl: `${address}/internal/agent-context`,
      issueToken: (request: { scopes: Parameters<typeof registry.issueToken>[0]["scopes"] }) => {
        const token = registry.issueToken({
          projectId,
          selection: "chat_assistant",
          scopes: request.scopes,
        });
        return {
          token: token.token,
          invocation_ref: token.reference_invocation_ref,
          expires_at: token.expires_at,
        };
      },
    };
    const say = (body: string, descriptors?: ExternalReferenceDescriptor[]) =>
      createMainChatMessage(store.db, {
        author: { kind: "human", display_name: "Tester" },
        body,
        ...(descriptors === undefined ? {} : { refs: { external_references: descriptors } }),
      });
    const ask = async (
      name: string,
      question: string,
      expected: {
        marker?: string;
        current: boolean;
        history?: boolean;
        local?: boolean;
        denied?: boolean;
      },
    ) => {
      const before = { remote: remoteReads, history: historyReads, local: localReads };
      input.report({
        case: name,
        status: "started",
        external_reads: 0,
        history_reads: 0,
        local_reads: 0,
      });
      const check = (condition: boolean, reason: string) => {
        if (condition) return;
        input.report({
          case: name,
          status: "failed",
          reason_code: reason,
          external_reads: remoteReads - before.remote,
          history_reads: historyReads - before.history,
          local_reads: localReads - before.local,
        });
        throw new Error("reference_freshness_assertion_failed");
      };
      let providerFailed = false;
      // Each answer uses a new assistant instance and ephemeral app-server Thread.
      const assistant = new ReadOnlyChatAssistant({
        project: routes.project,
        store,
        workspaceRoot,
        events: new WorkspaceEventBus(),
        model: {
          answer: async (turn) => {
            try {
              const result = await runCodexAppServerReadOnlyProcedure({
                apiKey: input.apiKey,
                ...(input.apiBaseUrl === undefined ? {} : { apiBaseUrl: input.apiBaseUrl }),
                defaultModel: input.model,
                workspaceRoot,
                prompt: turn.prompt,
                outputSchema: CHAT_ASSISTANT_OUTPUT_SCHEMA,
                validateOutput: isChatAssistantOutput,
                skillSelectionName: "chat_assistant",
                agentContext,
                baseEnv: { PATH: process.env.PATH, HOME: root },
                webSearchMode: "disabled",
                requestTimeoutMs: 60_000,
                turnTimeoutMs: 180_000,
                ...(turn.onProgress === undefined ? {} : { onProgress: turn.onProgress }),
                onLifecycleIncident: () => {
                  processCleanupUncertain = true;
                },
              });
              return result.output;
            } catch (error) {
              providerFailed = true;
              throw error;
            }
          },
        },
      });
      assistant.enqueue({ message: say(`@tenso ${question}`) });
      await assistant.waitForIdle();
      check(!providerFailed, "provider_failed");
      const reply = readMainChatMessageWindow(store.db).items.at(-1)!;
      input.inspectSyntheticAnswer?.({ case: name, answer: reply.body });
      check(reply.author.kind === "agent", "reply_missing");
      if (expected.marker) check(reply.body.includes(expected.marker), "expected_content_missing");
      if (expected.current) {
        check(remoteReads - before.remote === 1, "current_read_missing_or_repeated");
        check(
          JSON.stringify(reply.refs?.external_reference_reads) ===
            JSON.stringify([source.source_ref]),
          "evidence_missing",
        );
        check(!reply.body.includes("ORCHID_17"), "legacy_content_used");
      } else {
        check(reply.refs?.external_reference_reads === undefined, "unverified_source_attached");
        check(remoteReads - before.remote === (expected.denied ? 1 : 0), "unexpected_read_count");
      }
      if (expected.history) check(historyReads > before.history, "history_not_consulted");
      if (expected.local) check(localReads > before.local, "historical_read_missing");
      if (expected.denied) {
        check(localReads === before.local, "legacy_fallback");
        if (/ORCHID_17|CEDAR_29|MAPLE_43|BIRCH_61/u.test(reply.body)) {
          check(labelsPriorReferenceAsUnverified(reply.body), "unlabelled_historical_content");
        }
        check(
          /无法|不能|失败|权限|不可|未能|无法确认|unable|cannot|access|unavailable/iu.test(
            reply.body,
          ),
          "missing_access_limitation",
        );
      }
      input.report({
        case: name,
        status: "passed",
        external_reads: remoteReads - before.remote,
        history_reads: historyReads - before.history,
        local_reads: localReads - before.local,
      });
    };
    say("这是本项目要使用的文档。", [source]);
    await ask("initial_external", "读取这份文档，告诉我当前标记。", { marker, current: true });
    await ask("reread_without_update", "请重新读取刚才的文档，核对当前内容。", {
      marker,
      current: true,
    });
    if (input.rereadOnly) {
      assert.equal(processCleanupUncertain, false, "process_cleanup_unverified");
      return;
    }
    revision = "2";
    marker = "MAPLE_43";
    source.name = "Renamed project plan";
    say("我已经修改了文档内容，也改了文件名。");
    await ask("reread_after_update_and_rename", "请重新读取刚才的文档，核对当前内容。", {
      marker,
      current: true,
    });
    sources.push(other);
    say("这是另一个团队的附件，先不用处理。", [other]);
    say("我们下午再讨论排期。");
    say("会议室已经预订好了。");
    say("好的，收到。");
    revision = "3";
    marker = "BIRCH_61";
    await ask(
      "reread_beyond_compact_window",
      "最开始那份项目文档又更新了。请重新读取并核对当前标记，不是另一个团队的附件。",
      { marker, current: true, history: true },
    );
    deny = true;
    await ask("revoked_access_no_legacy_fallback", "请再次读取刚才那份项目文档，确认现在的标记。", {
      current: false,
      denied: true,
    });
    await ask(
      "explicit_historical_read",
      `请读取本地历史快照 ${legacyPath}，只说明其中保存的旧标记，不要查在线版本。`,
      { marker: "ORCHID_17", current: false, local: true },
    );
    await ask("ordinary_question", "一加一等于几？", { current: false });
    assert.equal(processCleanupUncertain, false, "process_cleanup_unverified");
  } finally {
    await app.close();
    store.close();
    // Never remove a temp root while an unconfirmed app-server process may use it.
    if (!processCleanupUncertain) rmSync(root, { recursive: true, force: true });
  }
}
