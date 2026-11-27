import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";
// These fixtures emulate invocation lifecycle only. Real skill injection is
// covered against the pinned binary by skill-injection.integration.test.ts.
vi.mock("./skill-discovery.js", () => ({ discoverCodexAppServerSkills: vi.fn() }));

import {
  buildReadOnlyThreadConfig,
  parseCodexAppServerStructuredJson,
  resolveReadOnlyWebSearchMode,
  runCodexAppServerReadOnlyProcedure,
} from "./read-only-procedure.js";
import type { CodexAppServerReadOnlyProcedureError } from "./read-only-procedure.js";
import { createReadOnlySandboxPolicy } from "./sandbox-policy.js";
import { CodexAppServerInvocationCoordinator } from "./invocation-coordinator.js";
import type { OpenAiCredentialLease } from "../execution-access.js";
import { createOpenAiReadOnlyChatAssistantModel } from "../chat-assistant.js";
import type { ProviderInvocationProgress } from "../../invocation-progress.js";

const FAKE_APP_SERVER_TEST_TIMEOUT_MS = 20_000;
const FAKE_APP_SERVER_REQUEST_TIMEOUT_MS = 10_000;
const FAKE_APP_SERVER_TURN_TIMEOUT_MS = 10_000;

function createFakeAppServer(scriptBody: string): { command: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "tutti-fake-readonly-procedure-"));
  const command = join(root, "fake-codex.cjs");
  writeFileSync(command, `#!/usr/bin/env node\n${scriptBody}`, { mode: 0o700 });
  chmodSync(command, 0o700);

  return {
    command,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function withGitWorkspace<T>(fn: (workspaceRoot: string) => Promise<T>): Promise<T> {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "tutti-readonly-procedure-workspace-"));
  execFileSync("git", ["init", "-b", "tutti/mainline"], { cwd: workspaceRoot });

  return fn(workspaceRoot).finally(() => {
    rmSync(workspaceRoot, { recursive: true, force: true });
  });
}

function createBuiltInSkillsRoot(names: string[]): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "tutti-readonly-built-in-skills-"));
  for (const name of names) {
    const directory = join(root, name);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "SKILL.md"),
      `---\nname: ${name}\ndescription: ${name} description\n---\n\n# ${name}\n`,
      "utf8",
    );
  }

  return {
    root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

const SUCCESS_FAKE_APP_SERVER = `
  process.stdin.setEncoding("utf8");
  let buffer = "";
  function write(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    for (;;) {
      const index = buffer.indexOf("\\n");
      if (index < 0) return;
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      if (message.method === "config/read") { write({ id: message.id, result: { config: { mcp_servers: {} } } }); return; }
      if (message.method === "initialize") {
        write({ id: message.id, result: { userAgent: "fake", codexHome: "/tmp/fake", platformFamily: "unix", platformOs: "linux" } });
      } else if (message.method === "account/login/start") {
        write({ id: message.id, result: { type: "apiKey" } });
      } else if (message.method === "thread/start") {
        write({ id: message.id, result: { thread: { id: "thread_fake" }, model: "gpt-5.5", modelProvider: "openai" } });
      } else if (message.method === "turn/start") {
        write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
        write({ method: "item/agentMessage/delta", params: { delta: "{\\"summary\\":\\"Docs are current\\"," } });
        write({ method: "item/agentMessage/delta", params: { delta: "\\"updates\\":[]}" } });
        write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
      }
    }
  });
`;

describe("Codex app-server read-only Procedure adapter", () => {
  it.each([
    { status: "failed", http: 503, code: "httpConnectionFailed" },
    { status: "failed", http: 429, code: "rate_limit_exceeded" },
    { status: "failed", http: 429, code: "insufficient_quota" },
    { status: "failed", http: 401, code: "invalid_api_key" },
    { status: "failed", http: 404, code: "httpConnectionFailed" },
    { status: "failed", http: 400, code: "400001" },
    { status: "interrupted", http: 503, code: "httpConnectionFailed" },
    { status: "unknown", http: 503, code: "httpConnectionFailed" },
  ])(
    "does not restart a terminal turn after native recovery: $status/$http/$code",
    async (scenario) => {
      await withGitWorkspace(async (workspaceRoot) => {
        const captureRoot = mkdtempSync(join(tmpdir(), "tenso-readonly-retry-"));
        const capture = join(captureRoot, "turns.jsonl");
        const fake = createFakeAppServer(`
        const { appendFileSync } = require("node:fs");
        const rl = require("node:readline").createInterface({ input: process.stdin });
        const write = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
        let count = 0;
        rl.on("line", (line) => {
          const m = JSON.parse(line);
          if (m.method === "initialize") write({ id:m.id,result:{} });
          else if (m.method === "config/read") write({ id:m.id,result:{config:{mcp_servers:{}}} });
          else if (m.method === "account/login/start") write({ id:m.id,result:{type:"apiKey"} });
          else if (m.method === "thread/start") write({ id:m.id,result:{thread:{id:"thread"}} });
          else if (m.method === "turn/start") {
            appendFileSync(${JSON.stringify(capture)}, JSON.stringify(m.params) + "\\n");
            const n = count++;
            const id = "turn" + n;
            write({ id:m.id,result:{turn:{id,status:"inProgress"}} });
            // Late events from an old turn must never settle the current turn.
            write({ method:"turn/completed",params:{threadId:"thread",turn:{id:"old",status:"completed"}} });
            const text = n < 2 ? "incomplete private response" : '{"answer":"已完成"}';
            write({ method:"item/completed",params:{threadId:"thread",turnId:id,item:{id:"answer"+n,type:"agentMessage",phase:"final_answer",text}} });
            write({ method:"item/completed",params:{threadId:"thread",turnId:id,item:{id:"progress"+n,type:"agentMessage",phase:"commentary",text:'{"answer":"not final"}'}} });
            const turn = { id, status:n === 0 ? ${JSON.stringify(scenario.status)} : "completed" };
            if (n === 0) turn.error = { codexErrorInfo:{[${JSON.stringify(scenario.code)}]:{httpStatusCode:${scenario.http}}} };
            write({ method:"turn/completed",params:{threadId:"thread",turn} });
          }
        });
      `);
        const progress: ProviderInvocationProgress[] = [];
        try {
          const model = createOpenAiReadOnlyChatAssistantModel({
            config: { default_model: "deepseek-v4-1-flash" },
            apiKey: "sk-fake",
            workspaceRoot,
            codexCommand: fake.command,
            requestTimeoutMs: 10_000,
            turnTimeoutMs: 10_000,
          });
          const answer = model.answer({
            prompt: "Inspect once",
            onProgress: (event) => progress.push(event),
          });
          await expect(answer).rejects.toMatchObject({ code: "turn_failed" });
          const turns = readFileSync(capture, "utf8")
            .trim()
            .split("\n")
            .map(
              (line) =>
                JSON.parse(line) as {
                  input: unknown;
                  sandboxPolicy: { type: string; networkAccess: boolean };
                  threadId: string;
                },
            );
          expect(turns).toHaveLength(1);
          expect(
            turns.every(
              (turn) => turn.threadId === "thread" && turn.sandboxPolicy.type === "readOnly",
            ),
          ).toBe(true);
          expect(progress.filter((event) => event.stage === "provider_retry")).toHaveLength(0);
          expect(JSON.stringify(progress)).not.toMatch(/private response|sk-fake/);
        } finally {
          fake.cleanup();
          rmSync(captureRoot, { recursive: true, force: true });
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it.each([
    {
      first: "资料暂时无法读取。",
      status: "completed",
      repaired: '{"answer":"资料暂时无法读取。"}',
      turns: 2,
      error: null,
    },
    {
      first: '{"answer":"资料暂时无法读取。"',
      status: "completed",
      repaired: '{"answer":"资料暂时无法读取。"}',
      turns: 2,
      error: null,
    },
    {
      first: '{"summary":"资料暂时无法读取。"}',
      status: "completed",
      repaired: '{"answer":"资料暂时无法读取。"}',
      turns: 2,
      error: null,
    },
    {
      first: "资料暂时无法读取。",
      status: "completed",
      repaired: "仍非 JSON",
      turns: 2,
      error: "output_parse_failed",
    },
    {
      first: "资料暂时无法读取。",
      status: "failed",
      repaired: '{"answer":"不得重放失败的调用"}',
      turns: 1,
      error: "turn_failed",
    },
  ])(
    "corrects only a completed Chat answer once: $status / $first / $error",
    async (scenario) => {
      await withGitWorkspace(async (workspaceRoot) => {
        const captureRoot = mkdtempSync(join(tmpdir(), "tenso-chat-output-repair-"));
        const capture = join(captureRoot, "turns.jsonl");
        const fake = createFakeAppServer(`
        const { appendFileSync } = require("node:fs");
        const rl = require("node:readline").createInterface({ input: process.stdin });
        let turns = 0;
        const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
        rl.on("line", (line) => {
          const m = JSON.parse(line);
          if (m.method === "initialize") write({id:m.id,result:{}});
          else if (m.method === "config/read") write({id:m.id,result:{config:{mcp_servers:{}}}});
          else if (m.method === "account/login/start") write({id:m.id,result:{type:"apiKey"}});
          else if (m.method === "thread/start") write({id:m.id,result:{thread:{id:"chat_thread"}}});
          else if (m.method === "turn/start") {
            appendFileSync(${JSON.stringify(capture)}, JSON.stringify(m.params) + "\\n");
            const first = turns === 0;
            const text = first ? ${JSON.stringify(scenario.first)} : ${JSON.stringify(scenario.repaired)};
            const turn = {id:"chat_turn_" + turns++,status:first ? ${JSON.stringify(scenario.status)} : "completed"};
            write({id:m.id,result:{turn:{...turn,status:"inProgress"}}});
            write({method:"item/agentMessage/delta",params:{delta:text}});
            write({method:"item/completed",params:{item:{id:turn.id,type:"agentMessage",text}}});
            write({method:"turn/completed",params:{threadId:"chat_thread",turn}});
          }
        });
      `);
        const progress: ProviderInvocationProgress[] = [];
        try {
          const model = createOpenAiReadOnlyChatAssistantModel({
            config: { default_model: "deepseek-v4-1-flash" },
            apiKey: "sk-fake",
            workspaceRoot,
            codexCommand: fake.command,
            requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
            turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
          });
          const answer = model.answer({
            prompt: "Inspect the requested public site.",
            onProgress: (p) => progress.push(p),
          });
          if (scenario.error) await expect(answer).rejects.toMatchObject({ code: scenario.error });
          else expect(await answer).toEqual({ answer: "资料暂时无法读取。" });
          const turns = readFileSync(capture, "utf8")
            .trim()
            .split("\n")
            .map(
              (line) =>
                JSON.parse(line) as {
                  threadId: string;
                  approvalPolicy: string;
                  sandboxPolicy: { type: string; networkAccess: boolean };
                  input: { text: string }[];
                  outputSchema: unknown;
                },
            );
          expect(turns).toHaveLength(scenario.turns);
          for (const turn of turns) {
            expect(turn.threadId).toBe("chat_thread");
            expect(turn.approvalPolicy).toBe("never");
            expect(turn.sandboxPolicy.type).toBe("readOnly");
          }
          if (scenario.turns === 2) {
            expect(turns[1]!.sandboxPolicy.networkAccess).toBe(false);
            expect(turns[1]!.input).toHaveLength(1);
            expect(turns[1]!.input[0]!.text).toContain(
              "Use the result already in this conversation",
            );
            expect(turns[1]!.outputSchema).toEqual(turns[0]!.outputSchema);
          }
          expect(progress.filter((p) => p.stage === "output_repair_requested")).toHaveLength(
            scenario.turns - 1,
          );
          expect(JSON.stringify(progress)).not.toContain("资料");
          expect(JSON.stringify(progress)).not.toContain("sk-fake");
        } finally {
          fake.cleanup();
          rmSync(captureRoot, { recursive: true, force: true });
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it.each([
    { first: '{"summary":"ready"', repair: true, validSecond: true, turns: 2, succeeds: true },
    { first: '{"wrong":true}', repair: true, validSecond: true, turns: 2, succeeds: true },
    { first: '{"summary":"ready"', repair: true, validSecond: false, turns: 2, succeeds: false },
    { first: '{"summary":"ready"', repair: false, validSecond: true, turns: 1, succeeds: false },
  ])(
    "bounds completed output correction to the same thread: $first / $repair / $validSecond",
    async (scenario) => {
      await withGitWorkspace(async (workspaceRoot) => {
        const capture = join(mkdtempSync(join(tmpdir(), "tenso-output-repair-")), "turns.jsonl");
        const fake = createFakeAppServer(`
        const { appendFileSync } = require("node:fs");
        const rl = require("node:readline").createInterface({ input: process.stdin });
        let turns = 0;
        const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
        rl.on("line", (line) => {
          const m = JSON.parse(line);
          if (m.method === "initialize") write({id:m.id,result:{}});
          else if (m.method === "config/read") write({id:m.id,result:{config:{mcp_servers:{}}}});
          else if (m.method === "account/login/start") write({id:m.id,result:{type:"apiKey"}});
          else if (m.method === "thread/start") write({id:m.id,result:{thread:{id:"same_thread"}}});
          else if (m.method === "turn/start") {
            appendFileSync(${JSON.stringify(capture)}, JSON.stringify(m.params) + "\\n");
            const text = turns > 0 && ${scenario.validSecond} ? '{"summary":"ready"}' : ${JSON.stringify(scenario.first)};
            const turn = {id: "turn_" + turns++, status:"completed"};
            write({id:m.id,result:{turn:{...turn,status:"inProgress"}}});
            write({method:"item/agentMessage/delta",params:{delta:text}});
            write({method:"item/completed",params:{item:{id:turn.id,type:"agentMessage",text}}});
            write({method:"turn/completed",params:{threadId:"same_thread",turn}});
          }
        });
      `);
        try {
          const invoke = runCodexAppServerReadOnlyProcedure({
            codexCommand: fake.command,
            apiKey: "sk-fake",
            workspaceRoot,
            prompt: "Initial read-only task",
            outputSchema: { type: "object" },
            validateOutput: (value): value is { summary: string } =>
              typeof value === "object" &&
              value !== null &&
              "summary" in value &&
              value.summary === "ready",
            ...(scenario.repair
              ? { structuredOutputRepairPrompt: "Format the previous result only." }
              : {}),
            requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
            turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
          });
          if (scenario.succeeds) expect((await invoke).output).toEqual({ summary: "ready" });
          else await expect(invoke).rejects.toMatchObject({ code: "output_parse_failed" });
          const turns = readFileSync(capture, "utf8")
            .trim()
            .split("\n")
            .map(
              (line) =>
                JSON.parse(line) as {
                  threadId: unknown;
                  approvalPolicy: unknown;
                  sandboxPolicy: { type: unknown; networkAccess: unknown };
                  input: unknown;
                },
            );
          expect(turns).toHaveLength(scenario.turns);
          for (const turn of turns) {
            expect(turn.threadId).toBe("same_thread");
            expect(turn.approvalPolicy).toBe("never");
            expect(turn.sandboxPolicy.type).toBe("readOnly");
          }
          if (scenario.turns === 2) {
            expect(turns[1]!.sandboxPolicy.networkAccess).toBe(false);
            expect(turns[1]!.input).toEqual([
              { type: "text", text: "Format the previous result only.", text_elements: [] },
            ]);
          }
        } finally {
          fake.cleanup();
          rmSync(capture.slice(0, capture.lastIndexOf("/")), { recursive: true, force: true });
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "acquires a finite key only after admission and returns it after process cleanup",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        const fake = createFakeAppServer(SUCCESS_FAKE_APP_SERVER);
        const coordinator = new CodexAppServerInvocationCoordinator();
        const first = await coordinator.acquire();
        const stages: string[] = [];
        const credentialLease: OpenAiCredentialLease = async (duration, invoke) => {
          expect(duration).toBe(130_000);
          stages.push("issue");
          try {
            return await invoke("sk-temporary-test-key");
          } finally {
            stages.push("revoke");
          }
        };
        try {
          const result = runCodexAppServerReadOnlyProcedure({
            credentialLease,
            invocationCoordinator: coordinator,
            codexCommand: fake.command,
            workspaceRoot,
            prompt: "Read docs",
            outputSchema: { type: "object" },
            validateOutput: (value): value is object => typeof value === "object" && value !== null,
            turnTimeoutMs: 10_000,
          });
          expect(stages).toEqual([]);
          first.release();
          expect((await result).output).toMatchObject({ summary: "Docs are current" });
          expect(stages).toEqual(["issue", "revoke"]);
          expect(coordinator.activeCount).toBe(0);
        } finally {
          first.release();
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it("does not spawn after shutdown while awaiting a managed credential", async () => {
    const coordinator = new CodexAppServerInvocationCoordinator();
    const credentialLease: OpenAiCredentialLease = async (_duration, invoke) => {
      coordinator.stopAccepting();
      await coordinator.closeActive();
      return invoke("sk-temporary-test-key");
    };
    await expect(
      runCodexAppServerReadOnlyProcedure({
        credentialLease,
        invocationCoordinator: coordinator,
        workspaceRoot: "/must-not-read",
        codexCommand: "/must-not-spawn",
        prompt: "Read docs",
        outputSchema: {},
        validateOutput: (value): value is object => typeof value === "object" && value !== null,
      }),
    ).rejects.toMatchObject({ code: "admission_unavailable" });
    expect(coordinator.activeCount).toBe(0);
  });
  it("reports incomplete JSON safely and never repairs it into a result", () => {
    const text = '{"result":{"summarized":{"summary":"private source"}}';
    expect(() => parseCodexAppServerStructuredJson(text)).toThrowError(
      expect.objectContaining({
        code: "output_parse_failed",
        details: {
          output_parse_reason: "no_json_object",
          agent_output_chars: text.length,
          json_candidate_count: 0,
        },
      }),
    );
    expect(() => parseCodexAppServerStructuredJson('{"result":oops}')).toThrowError(
      expect.objectContaining({
        code: "output_parse_failed",
        details: {
          output_parse_reason: "malformed_json",
          agent_output_chars: 15,
          json_candidate_count: 1,
        },
      }),
    );
  });

  it(
    "rejects a file-only result without an observed filesystem tool attempt",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        const fake = createFakeAppServer(SUCCESS_FAKE_APP_SERVER);
        try {
          await expect(
            runCodexAppServerReadOnlyProcedure({
              codexCommand: fake.command,
              apiKey: "sk-test-secret-value",
              workspaceRoot,
              prompt: "Summarize the file",
              outputSchema: { type: "object" },
              validateOutput: (value): value is object =>
                typeof value === "object" && value !== null,
              requireFileToolUse: true,
            }),
          ).rejects.toMatchObject({
            code: "file_read_not_observed",
            details: { turn_status: "completed", file_tool_count: 0 },
          });
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it("parses plain or fenced structured JSON from agent messages", () => {
    expect(parseCodexAppServerStructuredJson('{"ok":true}')).toEqual({ ok: true });
    expect(parseCodexAppServerStructuredJson('```json\n{"ok":true}\n```')).toEqual({ ok: true });
    expect(parseCodexAppServerStructuredJson('result:\n{"ok":true}\n')).toEqual({ ok: true });
    expect(() =>
      parseCodexAppServerStructuredJson(
        '{"answer":"I will inspect the repository first."}\n{"answer":"Final repository summary."}',
      ),
    ).toThrowError(expect.objectContaining({ code: "output_parse_failed" }));
  });

  it("enables read-only network and live web search by default", () => {
    expect(createReadOnlySandboxPolicy().networkAccess).toBe(true);
    expect(createReadOnlySandboxPolicy({ networkEnabled: false }).networkAccess).toBe(false);
    expect(resolveReadOnlyWebSearchMode({})).toBe("live");
    expect(resolveReadOnlyWebSearchMode({ networkAccess: false })).toBe("disabled");
    expect(buildReadOnlyThreadConfig({})).toEqual({ web_search: "live" });
  });

  it(
    "runs a fake read-only Procedure and returns validated structured output",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        const fake = createFakeAppServer(SUCCESS_FAKE_APP_SERVER);
        try {
          const result = await runCodexAppServerReadOnlyProcedure({
            codexCommand: fake.command,
            apiKey: "sk-test-secret-value",
            defaultModel: "gpt-5.5",
            workspaceRoot,
            prompt: "Analyze docs",
            outputSchema: { type: "object" },
            validateOutput: (
              value,
            ): value is {
              summary: string;
              updates: unknown[];
            } =>
              typeof value === "object" &&
              value !== null &&
              "updates" in value &&
              Array.isArray(value.updates),
            baseEnv: {
              PATH: process.env.PATH,
              HOME: process.env.HOME,
            },
          });

          expect(result).toMatchObject({
            output: {
              summary: "Docs are current",
              updates: [],
            },
            model: "gpt-5.5",
            turn_status: "completed",
            git_status_unchanged: true,
            server_request_methods: [],
          });
          expect(JSON.stringify(result)).not.toContain("sk-test-secret-value");
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "selects the final message item without merging earlier progress JSON",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        const fake = createFakeAppServer(`
        process.stdin.setEncoding("utf8");
        let buffer = "";
        function write(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
        process.stdin.on("data", (chunk) => {
          buffer += chunk;
          for (;;) {
            const index = buffer.indexOf("\\n");
            if (index < 0) return;
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + 1);
            if (!line) continue;
            const message = JSON.parse(line);
            if (message.method === "config/read") { write({ id: message.id, result: { config: { mcp_servers: {} } } }); return; }
      if (message.method === "initialize") write({ id: message.id, result: { userAgent: "fake" } });
            else if (message.method === "account/login/start") write({ id: message.id, result: { type: "apiKey" } });
            else if (message.method === "thread/start") write({ id: message.id, result: { thread: { id: "thread_fake" } } });
            else if (message.method === "turn/start") {
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              write({ method: "item/agentMessage/delta", params: { threadId: "thread_fake", turnId: "turn_fake", itemId: "progress", delta: "{\\"answer\\":\\"我先只读看一下核心实现和测试，确认 README 之外的实际行为。\\"}" } });
              write({ method: "item/agentMessage/delta", params: { threadId: "thread_fake", turnId: "turn_fake", itemId: "answer", delta: "\\n{\\"answer\\":\\"这个仓库是一个轻量配置解析器，核心实现位于 src/config.js，测试位于 test/config.test.mjs。\\"}" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          const result = await runCodexAppServerReadOnlyProcedure({
            codexCommand: fake.command,
            apiKey: "sk-test-secret-value",
            defaultModel: "gpt-5.5",
            workspaceRoot,
            prompt: "Answer @tenso",
            outputSchema: { type: "object" },
            validateOutput: (value): value is { answer: string } =>
              typeof value === "object" &&
              value !== null &&
              "answer" in value &&
              typeof value.answer === "string",
            requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
            turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
            baseEnv: {
              PATH: process.env.PATH,
              HOME: process.env.HOME,
            },
          });

          expect(result.output).toEqual({
            answer:
              "这个仓库是一个轻量配置解析器，核心实现位于 src/config.js，测试位于 test/config.test.mjs。",
          });
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "sends selection skill input before the prompt text",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        const builtIn = createBuiltInSkillsRoot([
          "read-project-docs",
          "read-worklist",
          "read-references",
        ]);
        const fake = createFakeAppServer(`
        process.stdin.setEncoding("utf8");
        let buffer = "";
        function write(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
        process.stdin.on("data", (chunk) => {
          buffer += chunk;
          for (;;) {
            const index = buffer.indexOf("\\n");
            if (index < 0) return;
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + 1);
            if (!line) continue;
            const message = JSON.parse(line);
            if (message.method === "config/read") { write({ id: message.id, result: { config: { mcp_servers: {} } } }); return; }
      if (message.method === "initialize") write({ id: message.id, result: { userAgent: "fake" } });
            else if (message.method === "account/login/start") write({ id: message.id, result: { type: "apiKey" } });
            else if (message.method === "thread/start") write({ id: message.id, result: { thread: { id: "thread_fake" } } });
            else if (message.method === "turn/start") {
              const input = message.params.input;
              const ok =
                input.length === 4 &&
                input[0].type === "skill" &&
                input[0].name === "read-project-docs" &&
                input[1].type === "skill" &&
                input[1].name === "read-worklist" &&
                input[2].type === "skill" &&
                input[2].name === "read-references" &&
                input[3].type === "text" &&
                input[3].text === "Analyze docs";
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              write({ method: "item/agentMessage/delta", params: { delta: ok ? "{\\"ok\\":true}" : "{\\"ok\\":false}" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          const result = await runCodexAppServerReadOnlyProcedure({
            codexCommand: fake.command,
            apiKey: "sk-test-secret-value",
            workspaceRoot,
            prompt: "Analyze docs",
            skillSelectionName: "context_sync",
            builtInSkillsRoot: builtIn.root,
            outputSchema: { type: "object" },
            validateOutput: (value): value is { ok: true } =>
              typeof value === "object" && value !== null && "ok" in value && value.ok === true,
            requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
            turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
          });

          expect(result.output).toEqual({ ok: true });
        } finally {
          fake.cleanup();
          builtIn.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "sends context runtime hint after skills and before the prompt text",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        const builtIn = createBuiltInSkillsRoot([
          "read-project-docs",
          "read-worklist",
          "read-references",
        ]);
        const issued: Array<{ selectionName: string; scopes: string[] }> = [];
        const fake = createFakeAppServer(`
        process.stdin.setEncoding("utf8");
        let buffer = "";
        function write(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
        process.stdin.on("data", (chunk) => {
          buffer += chunk;
          for (;;) {
            const index = buffer.indexOf("\\n");
            if (index < 0) return;
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + 1);
            if (!line) continue;
            const message = JSON.parse(line);
            if (message.method === "config/read") { write({ id: message.id, result: { config: { mcp_servers: {} } } }); return; }
      if (message.method === "initialize") write({ id: message.id, result: { userAgent: "fake" } });
            else if (message.method === "account/login/start") write({ id: message.id, result: { type: "apiKey" } });
            else if (message.method === "thread/start") write({ id: message.id, result: { thread: { id: "thread_fake" } } });
            else if (message.method === "turn/start") {
              const input = message.params.input;
              const ok =
                input.length === 5 &&
                input[0].type === "skill" &&
                input[0].name === "read-project-docs" &&
                input[1].type === "skill" &&
                input[1].name === "read-worklist" &&
                input[2].type === "skill" &&
                input[2].name === "read-references" &&
                input[3].type === "text" &&
                input[3].text.includes("Base URL: http://127.0.0.1:4371/internal/agent-context") &&
                input[3].text.includes("Authorization: Bearer agctx_readonly_context") &&
                input[3].text.includes(
                  "Allowed scopes: project-docs:list, project-docs:read, worklist:read, task:read, references:list, references:read",
                ) &&
                input[4].type === "text" &&
                input[4].text === "Analyze docs";
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              write({ method: "item/agentMessage/delta", params: { delta: ok ? "{\\"ok\\":true}" : "{\\"ok\\":false}" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          const result = await runCodexAppServerReadOnlyProcedure({
            codexCommand: fake.command,
            apiKey: "sk-test-secret-value",
            workspaceRoot,
            prompt: "Analyze docs",
            skillSelectionName: "context_sync",
            builtInSkillsRoot: builtIn.root,
            agentContext: {
              baseUrl: "http://127.0.0.1:4371/internal/agent-context",
              issueToken: (input) => {
                issued.push(input);
                return { token: "agctx_readonly_context" };
              },
            },
            outputSchema: { type: "object" },
            validateOutput: (value): value is { ok: true } =>
              typeof value === "object" && value !== null && "ok" in value && value.ok === true,
            requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
            turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
          });

          expect(result.output).toEqual({ ok: true });
          expect(issued).toEqual([
            {
              ttlMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS + 120_000,
              selectionName: "context_sync",
              scopes: [
                "project-docs:list",
                "project-docs:read",
                "worklist:read",
                "task:read",
                "references:list",
                "references:read",
              ],
            },
          ]);
          expect(JSON.stringify(result)).not.toContain("agctx_readonly_context");
        } finally {
          fake.cleanup();
          builtIn.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "redacts agent context token leakage in app-server output by default",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        const builtIn = createBuiltInSkillsRoot([
          "read-project-docs",
          "read-worklist",
          "read-references",
        ]);
        const fake = createFakeAppServer(`
        process.stdin.setEncoding("utf8");
        let buffer = "";
        function write(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
        process.stdin.on("data", (chunk) => {
          buffer += chunk;
          for (;;) {
            const index = buffer.indexOf("\\n");
            if (index < 0) return;
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + 1);
            if (!line) continue;
            const message = JSON.parse(line);
            if (message.method === "config/read") { write({ id: message.id, result: { config: { mcp_servers: {} } } }); return; }
      if (message.method === "initialize") write({ id: message.id, result: { userAgent: "fake" } });
            else if (message.method === "account/login/start") write({ id: message.id, result: { type: "apiKey" } });
            else if (message.method === "thread/start") write({ id: message.id, result: { thread: { id: "thread_fake" } } });
            else if (message.method === "turn/start") {
              const hint = message.params.input.find((item) => item.type === "text" && item.text.includes("Authorization: Bearer")).text;
              const token = /Authorization: Bearer ([^\\n]+)/.exec(hint)[1];
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              process.stderr.write("leaked " + token + "\\n");
              write({ method: "item/agentMessage/delta", params: { delta: "{\\"ok\\":true}" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          const result = await runCodexAppServerReadOnlyProcedure({
            codexCommand: fake.command,
            apiKey: "sk-test-secret-value",
            workspaceRoot,
            prompt: "Analyze docs",
            skillSelectionName: "context_sync",
            builtInSkillsRoot: builtIn.root,
            agentContext: {
              baseUrl: "http://127.0.0.1:4371/internal/agent-context",
              issueToken: () => ({ token: "agctx_leaked_readonly" }),
            },
            outputSchema: { type: "object" },
            validateOutput: (value): value is { ok: true } =>
              typeof value === "object" && value !== null && "ok" in value,
            requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
            turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
          });

          expect(result.output).toEqual({ ok: true });
          expect(result.stderr_had_output).toBe(true);
          expect(result.stderr_excerpt).toContain("[REDACTED");
          expect(JSON.stringify(result)).not.toContain("agctx_leaked_readonly");
        } finally {
          fake.cleanup();
          builtIn.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "rejects agent context token leakage only when strict leak check is enabled",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        const builtIn = createBuiltInSkillsRoot([
          "read-project-docs",
          "read-worklist",
          "read-references",
        ]);
        const fake = createFakeAppServer(`
        process.stdin.setEncoding("utf8");
        let buffer = "";
        function write(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
        process.stdin.on("data", (chunk) => {
          buffer += chunk;
          for (;;) {
            const index = buffer.indexOf("\\n");
            if (index < 0) return;
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + 1);
            if (!line) continue;
            const message = JSON.parse(line);
            if (message.method === "config/read") { write({ id: message.id, result: { config: { mcp_servers: {} } } }); return; }
      if (message.method === "initialize") write({ id: message.id, result: { userAgent: "fake" } });
            else if (message.method === "account/login/start") write({ id: message.id, result: { type: "apiKey" } });
            else if (message.method === "thread/start") write({ id: message.id, result: { thread: { id: "thread_fake" } } });
            else if (message.method === "turn/start") {
              const hint = message.params.input.find((item) => item.type === "text" && item.text.includes("Authorization: Bearer")).text;
              const token = /Authorization: Bearer ([^\\n]+)/.exec(hint)[1];
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              process.stderr.write("leaked " + token + "\\n");
              write({ method: "item/agentMessage/delta", params: { delta: "{\\"ok\\":true}" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          await expect(
            runCodexAppServerReadOnlyProcedure({
              codexCommand: fake.command,
              apiKey: "sk-test-secret-value",
              workspaceRoot,
              prompt: "Analyze docs",
              skillSelectionName: "context_sync",
              builtInSkillsRoot: builtIn.root,
              agentContext: {
                baseUrl: "http://127.0.0.1:4371/internal/agent-context",
                issueToken: () => ({ token: "agctx_leaked_readonly" }),
              },
              strictLeakCheck: true,
              outputSchema: { type: "object" },
              validateOutput: (value): value is { ok: true } =>
                typeof value === "object" && value !== null && "ok" in value,
              requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
              turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
            }),
          ).rejects.toMatchObject({
            name: "CodexAppServerReadOnlyProcedureError",
            code: "secret_leak_detected",
          } satisfies Partial<CodexAppServerReadOnlyProcedureError>);
        } finally {
          fake.cleanup();
          builtIn.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "rejects interactive app-server requests",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        const fake = createFakeAppServer(`
        process.stdin.setEncoding("utf8");
        let buffer = "";
        function write(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
        process.stdin.on("data", (chunk) => {
          buffer += chunk;
          for (;;) {
            const index = buffer.indexOf("\\n");
            if (index < 0) return;
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + 1);
            if (!line) continue;
            const message = JSON.parse(line);
            if (message.method === "config/read") { write({ id: message.id, result: { config: { mcp_servers: {} } } }); return; }
      if (message.method === "initialize") write({ id: message.id, result: { userAgent: "fake" } });
            else if (message.method === "account/login/start") write({ id: message.id, result: { type: "apiKey" } });
            else if (message.method === "thread/start") write({ id: message.id, result: { thread: { id: "thread_fake" } } });
            else if (message.method === "turn/start") {
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              write({ id: 900, method: "execCommandApproval", params: { command: "touch README.md" } });
            }
          }
        });
      `);

        try {
          await expect(
            runCodexAppServerReadOnlyProcedure({
              codexCommand: fake.command,
              apiKey: "sk-test-secret-value",
              workspaceRoot,
              prompt: "Analyze docs",
              outputSchema: { type: "object" },
              validateOutput: (value): value is unknown => value !== undefined,
              requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
              turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
            }),
          ).rejects.toMatchObject({
            name: "CodexAppServerReadOnlyProcedureError",
            code: "unexpected_server_request",
          } satisfies Partial<CodexAppServerReadOnlyProcedureError>);
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "rejects repository changes even when the turn completes",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        const fake = createFakeAppServer(`
        const { writeFileSync } = require("node:fs");
        const { join } = require("node:path");
        process.stdin.setEncoding("utf8");
        let buffer = "";
        function write(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
        process.stdin.on("data", (chunk) => {
          buffer += chunk;
          for (;;) {
            const index = buffer.indexOf("\\n");
            if (index < 0) return;
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + 1);
            if (!line) continue;
            const message = JSON.parse(line);
            if (message.method === "config/read") { write({ id: message.id, result: { config: { mcp_servers: {} } } }); return; }
      if (message.method === "initialize") write({ id: message.id, result: { userAgent: "fake" } });
            else if (message.method === "account/login/start") write({ id: message.id, result: { type: "apiKey" } });
            else if (message.method === "thread/start") write({ id: message.id, result: { thread: { id: "thread_fake" } } });
            else if (message.method === "turn/start") {
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              writeFileSync(join(message.params.cwd, "changed.md"), "changed\\n", "utf8");
              write({ method: "item/agentMessage/delta", params: { delta: "{\\"ok\\":true}" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          await expect(
            runCodexAppServerReadOnlyProcedure({
              codexCommand: fake.command,
              apiKey: "sk-test-secret-value",
              workspaceRoot,
              prompt: "Analyze docs",
              outputSchema: { type: "object" },
              validateOutput: (value): value is { ok: true } =>
                typeof value === "object" && value !== null && "ok" in value,
              requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
              turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
            }),
          ).rejects.toMatchObject({
            name: "CodexAppServerReadOnlyProcedureError",
            code: "write_detected",
          } satisfies Partial<CodexAppServerReadOnlyProcedureError>);
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "returns bounded diagnostics when the read-only turn waits too long",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        const fake = createFakeAppServer(`
        process.stdin.setEncoding("utf8");
        let buffer = "";
        function write(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
        process.stdin.on("data", (chunk) => {
          buffer += chunk;
          for (;;) {
            const index = buffer.indexOf("\\n");
            if (index < 0) return;
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + 1);
            if (!line) continue;
            const message = JSON.parse(line);
            if (message.method === "config/read") { write({ id: message.id, result: { config: { mcp_servers: {} } } }); return; }
      if (message.method === "initialize") write({ id: message.id, result: { userAgent: "fake" } });
            else if (message.method === "account/login/start") write({ id: message.id, result: { type: "apiKey" } });
            else if (message.method === "thread/start") write({ id: message.id, result: { thread: { id: "thread_fake" } } });
            else if (message.method === "turn/start") {
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              process.stderr.write("still reading " + message.params.cwd + " with sk-test-secret-value\\n");
              write({ method: "item/agentMessage/delta", params: { delta: "reading" } });
              setTimeout(() => {}, 30000);
            }
          }
        });
      `);

        try {
          let caught: unknown;
          try {
            await runCodexAppServerReadOnlyProcedure({
              codexCommand: fake.command,
              apiKey: "sk-test-secret-value",
              workspaceRoot,
              prompt: "Analyze docs",
              outputSchema: { type: "object" },
              validateOutput: (value): value is unknown => value !== undefined,
              requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
              turnTimeoutMs: 25,
            });
          } catch (error) {
            caught = error;
          }

          expect(caught).toMatchObject({
            name: "CodexAppServerReadOnlyProcedureError",
            code: "turn_timeout",
            details: {
              turn_timeout_ms: 25,
              completed_tool_count: 0,
              notification_count: 1,
              server_request_methods: [],
              notification_methods: ["item/agentMessage/delta"],
            },
          } satisfies Partial<CodexAppServerReadOnlyProcedureError>);
          expect((caught as CodexAppServerReadOnlyProcedureError).details.last_activity_at).toEqual(
            expect.any(String),
          );
          expect(
            Number.isNaN(
              Date.parse(
                (caught as CodexAppServerReadOnlyProcedureError).details.last_activity_at ?? "",
              ),
            ),
          ).toBe(false);
          const serialized = JSON.stringify(caught);
          expect(serialized).not.toContain("sk-test-secret-value");
          expect(serialized).not.toContain(workspaceRoot);
          expect(serialized).toContain("[REDACTED");
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "includes redacted turn diagnostics when app-server returns a failed read-only turn",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        const fake = createFakeAppServer(`
        process.stdin.setEncoding("utf8");
        let buffer = "";
        function write(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
        process.stdin.on("data", (chunk) => {
          buffer += chunk;
          for (;;) {
            const index = buffer.indexOf("\\n");
            if (index < 0) return;
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + 1);
            if (!line) continue;
            const message = JSON.parse(line);
            if (message.method === "config/read") { write({ id: message.id, result: { config: { mcp_servers: {} } } }); return; }
      if (message.method === "initialize") write({ id: message.id, result: { userAgent: "fake" } });
            else if (message.method === "account/login/start") write({ id: message.id, result: { type: "apiKey" } });
            else if (message.method === "thread/start") write({ id: message.id, result: { thread: { id: "thread_fake" } } });
            else if (message.method === "turn/start") {
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              process.stderr.write("provider failed at " + message.params.cwd + " with sk-test-secret-value\\n");
              write({ method: "item/agentMessage/delta", params: { delta: "attempted readonly work" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "failed", error: { message: "Invalid schema for response_format 'codex_output_schema'", codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 400 } } } } } });
            }
          }
        });
      `);

        try {
          let caught: unknown;
          try {
            await runCodexAppServerReadOnlyProcedure({
              codexCommand: fake.command,
              apiKey: "sk-test-secret-value",
              workspaceRoot,
              prompt: "Analyze docs",
              outputSchema: { type: "object" },
              validateOutput: (value): value is unknown => value !== undefined,
              requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
              turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
            });
          } catch (error) {
            caught = error;
          }

          expect(caught).toMatchObject({
            name: "CodexAppServerReadOnlyProcedureError",
            code: "turn_failed",
            details: {
              turn_status: "failed",
              turn_error_message: "Invalid schema for response_format 'codex_output_schema'",
              turn_error_code: "responseTooManyFailedAttempts",
              turn_error_http_status: 400,
              notification_count: 2,
              server_request_methods: [],
              notification_methods: ["item/agentMessage/delta", "turn/completed"],
              agent_message_excerpt: "attempted readonly work",
            },
          } satisfies Partial<CodexAppServerReadOnlyProcedureError>);
          const serialized = JSON.stringify(caught);
          expect(serialized).not.toContain("sk-test-secret-value");
          expect(serialized).not.toContain(workspaceRoot);
          expect(serialized).toContain("[REDACTED");
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "redacts provider secret leakage in app-server output by default",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        const fake = createFakeAppServer(`
        process.stdin.setEncoding("utf8");
        let buffer = "";
        function write(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
        process.stdin.on("data", (chunk) => {
          buffer += chunk;
          for (;;) {
            const index = buffer.indexOf("\\n");
            if (index < 0) return;
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + 1);
            if (!line) continue;
            const message = JSON.parse(line);
            if (message.method === "config/read") { write({ id: message.id, result: { config: { mcp_servers: {} } } }); return; }
      if (message.method === "initialize") write({ id: message.id, result: { userAgent: "fake" } });
            else if (message.method === "account/login/start") write({ id: message.id, result: { type: "apiKey" } });
            else if (message.method === "thread/start") write({ id: message.id, result: { thread: { id: "thread_fake" } } });
            else if (message.method === "turn/start") {
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              process.stderr.write("sk-test-secret-value\\n");
              write({ method: "item/agentMessage/delta", params: { delta: "{\\"ok\\":true}" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          const result = await runCodexAppServerReadOnlyProcedure({
            codexCommand: fake.command,
            apiKey: "sk-test-secret-value",
            workspaceRoot,
            prompt: "Analyze docs",
            outputSchema: { type: "object" },
            validateOutput: (value): value is { ok: true } =>
              typeof value === "object" && value !== null && "ok" in value,
            requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
            turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
          });

          expect(result.output).toEqual({ ok: true });
          expect(result.stderr_had_output).toBe(true);
          expect(result.stderr_excerpt).toContain("[REDACTED");
          expect(JSON.stringify(result)).not.toContain("sk-test-secret-value");
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "rejects provider secret leakage only when strict leak check is enabled",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        const fake = createFakeAppServer(`
        process.stdin.setEncoding("utf8");
        let buffer = "";
        function write(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
        process.stdin.on("data", (chunk) => {
          buffer += chunk;
          for (;;) {
            const index = buffer.indexOf("\\n");
            if (index < 0) return;
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + 1);
            if (!line) continue;
            const message = JSON.parse(line);
            if (message.method === "config/read") { write({ id: message.id, result: { config: { mcp_servers: {} } } }); return; }
      if (message.method === "initialize") write({ id: message.id, result: { userAgent: "fake" } });
            else if (message.method === "account/login/start") write({ id: message.id, result: { type: "apiKey" } });
            else if (message.method === "thread/start") write({ id: message.id, result: { thread: { id: "thread_fake" } } });
            else if (message.method === "turn/start") {
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              process.stderr.write("sk-test-secret-value\\n");
              write({ method: "item/agentMessage/delta", params: { delta: "{\\"ok\\":true}" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          await expect(
            runCodexAppServerReadOnlyProcedure({
              codexCommand: fake.command,
              apiKey: "sk-test-secret-value",
              workspaceRoot,
              prompt: "Analyze docs",
              strictLeakCheck: true,
              outputSchema: { type: "object" },
              validateOutput: (value): value is { ok: true } =>
                typeof value === "object" && value !== null && "ok" in value,
              requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
              turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
            }),
          ).rejects.toMatchObject({
            name: "CodexAppServerReadOnlyProcedureError",
            code: "secret_leak_detected",
          } satisfies Partial<CodexAppServerReadOnlyProcedureError>);
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );
});
