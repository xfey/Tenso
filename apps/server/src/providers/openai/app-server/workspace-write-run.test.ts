import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";
import { discoverCodexAppServerSkills } from "./skill-discovery.js";
// Protocol fixtures do not implement native skill loading; see the pinned-binary suite.
vi.mock("./skill-discovery.js", () => ({ discoverCodexAppServerSkills: vi.fn() }));

import { createActivityRef, createTaskId } from "@tutti/shared/ids";

import { createWorkspaceWriteSandboxPolicy } from "./sandbox-policy.js";
import {
  runCodexAppServerWorkspaceWriteRun,
  type CodexAppServerApprovalHandler,
  type CodexAppServerWorkspaceWriteRunError,
} from "./workspace-write-run.js";

const FAKE_APP_SERVER_TEST_TIMEOUT_MS = 20_000;
const FAKE_APP_SERVER_REQUEST_TIMEOUT_MS = 10_000;
const FAKE_APP_SERVER_TURN_TIMEOUT_MS = 10_000;

function createFakeAppServer(scriptBody: string): { command: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "tutti-fake-workspace-write-run-"));
  const command = join(root, "fake-codex.cjs");
  writeFileSync(command, `#!/usr/bin/env node\n${scriptBody}`, { mode: 0o700 });
  chmodSync(command, 0o700);

  return {
    command,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

async function withWorkspace<T>(fn: (workspaceRoot: string) => Promise<T>): Promise<T> {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "tutti-workspace-write-run-"));
  try {
    return await fn(workspaceRoot);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}

function createSkillDirectory(root: string, name: string): void {
  const directory = join(root, name);
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${name} description\n---\n\n# ${name}\n`,
    "utf8",
  );
}

describe("Codex app-server workspace-write Run adapter", () => {
  it("uses a restricted workspace-write sandbox policy", () => {
    expect(createWorkspaceWriteSandboxPolicy("/tmp/repo")).toEqual({
      type: "workspaceWrite",
      writableRoots: ["/tmp/repo"],
      networkAccess: true,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false,
    });
  });

  it(
    "resumes a durable thread across processes and changes per-turn sandbox and schema",
    async () => {
      await withWorkspace(async (workspaceRoot) => {
        const durableRoot = mkdtempSync(join(tmpdir(), "tutti-durable-codex-home-"));
        const codexHome = join(durableRoot, "codex-home");
        mkdirSync(codexHome, { recursive: true, mode: 0o700 });
        const capturePath = join(durableRoot, "rpc.txt");
        const fake = createFakeAppServer(`
        const { appendFileSync } = require("node:fs");
        const capturePath = ${JSON.stringify(capturePath)};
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
            else if (message.method === "thread/start") {
              appendFileSync(capturePath, "start:" + String(message.params.ephemeral) + "\\n", "utf8");
              write({ id: message.id, result: { thread: { id: "thread_durable" } } });
            } else if (message.method === "thread/resume") {
              appendFileSync(capturePath, "resume:" + message.params.threadId + "\\n", "utf8");
              write({ id: message.id, result: { thread: { id: message.params.threadId } } });
            } else if (message.method === "thread/archive") {
              appendFileSync(capturePath, "archive:" + message.params.threadId + "\\n", "utf8");
              write({ id: message.id, result: {} });
            } else if (message.method === "turn/start") {
              const structured = message.params.outputSchema !== undefined;
              appendFileSync(
                capturePath,
                "turn:" + message.params.sandboxPolicy.type + ":" + String(structured) + "\\n",
                "utf8",
              );
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              write({ method: "item/agentMessage/delta", params: { delta: structured ? "{\\"ok\\":true}" : "implementation complete" } });
              write({ method: "turn/completed", params: { threadId: "thread_durable", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          let threadId: string | undefined;
          const execute = await runCodexAppServerWorkspaceWriteRun<string>({
            codexCommand: fake.command,
            apiKey: "sk-test-secret-value",
            workspaceRoot,
            prompt: "Implement the task",
            session: {
              codexHome,
              onThreadReady: (value) => {
                threadId = value;
              },
            },
            requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
            turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
          });
          let archived = false;
          const finalize = await runCodexAppServerWorkspaceWriteRun<{ ok: boolean }>({
            codexCommand: fake.command,
            apiKey: "sk-test-secret-value",
            workspaceRoot,
            prompt: "Prepare the result",
            sandboxMode: "read-only",
            networkAccess: false,
            outputSchema: { type: "object" },
            validateOutput: (value): value is { ok: boolean } =>
              typeof value === "object" && value !== null && "ok" in value && value.ok === true,
            session: {
              codexHome,
              ...(threadId === undefined ? {} : { threadId }),
              archiveAfterTurn: () => true,
              onThreadArchived: () => {
                archived = true;
              },
            },
            requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
            turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
          });

          expect(execute.output).toBe("implementation complete");
          expect(finalize.output).toEqual({ ok: true });
          expect(archived).toBe(true);
          expect(readFileSync(capturePath, "utf8")).toBe(
            [
              "start:false",
              "turn:dangerFullAccess:false",
              "resume:thread_durable",
              "turn:readOnly:true",
              "archive:thread_durable",
              "",
            ].join("\n"),
          );
        } finally {
          fake.cleanup();
          rmSync(durableRoot, { recursive: true, force: true });
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "defaults execution to full access without approval prompts",
    async () => {
      await withWorkspace(async (workspaceRoot) => {
        const fake = createFakeAppServer(`
        process.stdin.setEncoding("utf8");
        let buffer = "";
        let threadStartOk = false;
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
            else if (message.method === "thread/start") {
              threadStartOk =
                message.params.approvalPolicy === "never" &&
                message.params.approvalsReviewer === "auto_review" &&
                message.params.sandbox === "danger-full-access";
              write({ id: message.id, result: { thread: { id: "thread_fake" } } });
            } else if (message.method === "turn/start") {
              const turnStartOk =
                message.params.approvalPolicy === "never" &&
                message.params.approvalsReviewer === "auto_review" &&
                message.params.sandboxPolicy.type === "dangerFullAccess";
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              write({ method: "item/agentMessage/delta", params: { delta: threadStartOk && turnStartOk ? "{\\"decision\\":\\"completed\\",\\"summary\\":\\"Approval defaults applied\\",\\"docs\\":\\"checked_no_change\\",\\"changed_paths\\":[],\\"clarification_request_payload\\":{\\"title\\":\\"\\",\\"summary\\":\\"\\",\\"request\\":\\"\\"}}" : "{\\"decision\\":\\"failed\\",\\"summary\\":\\"Approval defaults mismatch\\",\\"docs\\":\\"not_checked\\",\\"changed_paths\\":[],\\"clarification_request_payload\\":{\\"title\\":\\"\\",\\"summary\\":\\"\\",\\"request\\":\\"\\"}}" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          const result = await runCodexAppServerWorkspaceWriteRun({
            codexCommand: fake.command,
            apiKey: "sk-test-secret-value",
            workspaceRoot,
            prompt: "Implement task",
            outputSchema: { type: "object" },
            validateOutput: (
              value,
            ): value is {
              decision: "completed" | "failed";
              summary: string;
              docs: "checked_no_change" | "not_checked";
              changed_paths: string[];
            } =>
              typeof value === "object" &&
              value !== null &&
              "decision" in value &&
              (value.decision === "completed" || value.decision === "failed"),
            requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
            turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
          });

          expect(result.output).toMatchObject({
            decision: "completed",
            summary: "Approval defaults applied",
          });
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "allows forcing browser-mediated approval review from env",
    async () => {
      await withWorkspace(async (workspaceRoot) => {
        const fake = createFakeAppServer(`
        process.stdin.setEncoding("utf8");
        let buffer = "";
        let threadStartOk = false;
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
            else if (message.method === "thread/start") {
              threadStartOk =
                message.params.approvalPolicy === "on-request" &&
                message.params.approvalsReviewer === "user" &&
                message.params.sandbox === "workspace-write";
              write({ id: message.id, result: { thread: { id: "thread_fake" } } });
            } else if (message.method === "turn/start") {
              const turnStartOk =
                message.params.approvalPolicy === "on-request" &&
                message.params.approvalsReviewer === "user" &&
                message.params.sandboxPolicy.type === "workspaceWrite" &&
                message.params.sandboxPolicy.writableRoots.length === 1 &&
                message.params.sandboxPolicy.writableRoots[0] === ${JSON.stringify(workspaceRoot)};
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              write({ method: "item/agentMessage/delta", params: { delta: threadStartOk && turnStartOk ? "{\\"decision\\":\\"completed\\",\\"summary\\":\\"Approval reviewer override applied\\",\\"docs\\":\\"checked_no_change\\",\\"changed_paths\\":[],\\"clarification_request_payload\\":{\\"title\\":\\"\\",\\"summary\\":\\"\\",\\"request\\":\\"\\"}}" : "{\\"decision\\":\\"failed\\",\\"summary\\":\\"Approval reviewer override mismatch\\",\\"docs\\":\\"not_checked\\",\\"changed_paths\\":[],\\"clarification_request_payload\\":{\\"title\\":\\"\\",\\"summary\\":\\"\\",\\"request\\":\\"\\"}}" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          const result = await runCodexAppServerWorkspaceWriteRun({
            codexCommand: fake.command,
            apiKey: "sk-test-secret-value",
            workspaceRoot,
            prompt: "Implement task",
            sandboxMode: "workspace-write",
            outputSchema: { type: "object" },
            validateOutput: (
              value,
            ): value is {
              decision: "completed" | "failed";
              summary: string;
              docs: "checked_no_change" | "not_checked";
              changed_paths: string[];
            } =>
              typeof value === "object" &&
              value !== null &&
              "decision" in value &&
              (value.decision === "completed" || value.decision === "failed"),
            baseEnv: {
              ...process.env,
              TUTTI_CODEX_APPROVALS_REVIEWER: "user",
            },
            requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
            turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
          });

          expect(result.output).toMatchObject({
            decision: "completed",
            summary: "Approval reviewer override applied",
          });
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "runs a fake workspace-write Run and returns validated structured output",
    async () => {
      await withWorkspace(async (workspaceRoot) => {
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
              writeFileSync(join(message.params.cwd, "implemented.md"), "done\\n", "utf8");
              write({ method: "item/agentMessage/delta", params: { delta: "{\\"decision\\":\\"completed\\",\\"summary\\":\\"Implemented\\",\\"docs\\":\\"checked_no_change\\",\\"changed_paths\\":[\\"implemented.md\\"],\\"clarification_request_payload\\":{\\"title\\":\\"\\",\\"summary\\":\\"\\",\\"request\\":\\"\\"}}" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          const result = await runCodexAppServerWorkspaceWriteRun({
            codexCommand: fake.command,
            apiKey: "sk-test-secret-value",
            defaultModel: "gpt-5.5",
            workspaceRoot,
            prompt: "Implement task",
            outputSchema: { type: "object" },
            validateOutput: (
              value,
            ): value is {
              decision: "completed";
              summary: string;
              docs: "checked_no_change";
              changed_paths: string[];
            } =>
              typeof value === "object" &&
              value !== null &&
              "decision" in value &&
              value.decision === "completed",
            requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
            turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
            baseEnv: {
              PATH: process.env.PATH,
              HOME: process.env.HOME,
            },
          });

          expect(result).toMatchObject({
            output: {
              decision: "completed",
              summary: "Implemented",
              docs: "checked_no_change",
              changed_paths: ["implemented.md"],
              clarification_request_payload: {
                title: "",
                summary: "",
                request: "",
              },
            },
            model: "gpt-5.5",
            turn_status: "completed",
            server_request_methods: [],
          });
          expect(existsSync(join(workspaceRoot, "implemented.md"))).toBe(true);
          expect(readFileSync(join(workspaceRoot, "implemented.md"), "utf8")).toBe("done\n");
          expect(JSON.stringify(result)).not.toContain("sk-test-secret-value");
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "selects the final message item without joining earlier progress text",
    async () => {
      await withWorkspace(async (workspaceRoot) => {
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
              write({ method: "item/agentMessage/delta", params: { itemId: "progress", delta: "{\\"decision\\":\\"blocked\\",\\"summary\\":\\"Starting repository inspection.\\",\\"docs\\":\\"not_checked\\",\\"changed_paths\\":[],\\"clarification_request_payload\\":{\\"title\\":\\"\\",\\"summary\\":\\"\\",\\"request\\":\\"\\"}}" } });
              write({ method: "item/agentMessage/delta", params: { itemId: "final", delta: "\\n{\\"decision\\":\\"completed\\",\\"summary\\":\\"Implemented final candidate.\\",\\"docs\\":\\"checked_no_change\\",\\"changed_paths\\":[\\"src/slug.js\\"],\\"clarification_request_payload\\":{\\"title\\":\\"\\",\\"summary\\":\\"\\",\\"request\\":\\"\\"}}" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          const result = await runCodexAppServerWorkspaceWriteRun({
            codexCommand: fake.command,
            apiKey: "sk-test-secret-value",
            defaultModel: "gpt-5.5",
            workspaceRoot,
            prompt: "Implement task",
            outputSchema: { type: "object" },
            validateOutput: (
              value,
            ): value is {
              decision: "completed" | "blocked";
              summary: string;
              docs: "checked_no_change" | "not_checked";
              changed_paths: string[];
            } =>
              typeof value === "object" &&
              value !== null &&
              "decision" in value &&
              (value.decision === "completed" || value.decision === "blocked"),
            requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
            turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
            baseEnv: {
              PATH: process.env.PATH,
              HOME: process.env.HOME,
            },
          });

          expect(result.output).toMatchObject({
            decision: "completed",
            summary: "Implemented final candidate.",
            changed_paths: ["src/slug.js"],
          });
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "sends built-in and user skill input before the prompt text",
    async () => {
      await withWorkspace(async (workspaceRoot) => {
        const skillsRoot = mkdtempSync(join(tmpdir(), "tutti-workspace-skills-"));
        const builtInSkillsRoot = join(skillsRoot, "built-in");
        const userSkillsRoot = join(skillsRoot, "project-skills");
        createSkillDirectory(builtInSkillsRoot, "read-project-docs");
        createSkillDirectory(builtInSkillsRoot, "read-worklist");
        createSkillDirectory(builtInSkillsRoot, "read-references");
        createSkillDirectory(userSkillsRoot, "review-helper");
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
                input[3].type === "skill" &&
                input[3].name === "review-helper" &&
                input[4].type === "text" &&
                input[4].text === "Implement task";
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              write({ method: "item/agentMessage/delta", params: { delta: ok ? "{\\"decision\\":\\"completed\\",\\"summary\\":\\"Implemented with skills\\",\\"docs\\":\\"checked_no_change\\",\\"changed_paths\\":[],\\"clarification_request_payload\\":{\\"title\\":\\"\\",\\"summary\\":\\"\\",\\"request\\":\\"\\"}}" : "{\\"decision\\":\\"failed\\",\\"summary\\":\\"Skill input mismatch\\",\\"docs\\":\\"not_checked\\",\\"changed_paths\\":[],\\"clarification_request_payload\\":{\\"title\\":\\"\\",\\"summary\\":\\"\\",\\"request\\":\\"\\"}}" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          const result = await runCodexAppServerWorkspaceWriteRun({
            codexCommand: fake.command,
            apiKey: "sk-test-secret-value",
            workspaceRoot,
            prompt: "Implement task",
            skillSelectionName: "workspace_write_run",
            builtInSkillsRoot,
            userSkillsRoot,
            outputSchema: { type: "object" },
            validateOutput: (
              value,
            ): value is {
              decision: "completed" | "failed";
              summary: string;
              docs: "checked_no_change" | "not_checked";
              changed_paths: string[];
            } =>
              typeof value === "object" &&
              value !== null &&
              "decision" in value &&
              (value.decision === "completed" || value.decision === "failed"),
            requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
            turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
          });

          expect(result.output).toMatchObject({
            decision: "completed",
            summary: "Implemented with skills",
          });
          const discovery = vi
            .mocked(discoverCodexAppServerSkills)
            .mock.calls.find(([input]) => input.cwd === workspaceRoot)?.[0];
          expect(discovery?.skills.map((skill) => skill.name)).toEqual([
            "read-project-docs",
            "read-worklist",
            "read-references",
            "review-helper",
          ]);
          expect(discovery?.skills.every((skill) => skill.path.endsWith("/SKILL.md"))).toBe(true);
        } finally {
          fake.cleanup();
          rmSync(skillsRoot, { recursive: true, force: true });
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "sends context runtime hint after skills and before the prompt text",
    async () => {
      await withWorkspace(async (workspaceRoot) => {
        const builtInSkillsRoot = mkdtempSync(join(tmpdir(), "tutti-workspace-built-in-skills-"));
        createSkillDirectory(builtInSkillsRoot, "read-project-docs");
        createSkillDirectory(builtInSkillsRoot, "read-worklist");
        createSkillDirectory(builtInSkillsRoot, "read-references");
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
                input[3].text.includes("Authorization: Bearer agctx_workspace_context") &&
                input[3].text.includes("Allowed scopes: project-docs:list, project-docs:read, worklist:read, task:read, references:list, references:read, references:external") &&
                input[4].type === "text" &&
                input[4].text === "Implement task";
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              write({ method: "item/agentMessage/delta", params: { delta: ok ? "{\\"decision\\":\\"completed\\",\\"summary\\":\\"Implemented with context\\",\\"docs\\":\\"checked_no_change\\",\\"changed_paths\\":[],\\"clarification_request_payload\\":{\\"title\\":\\"\\",\\"summary\\":\\"\\",\\"request\\":\\"\\"}}" : "{\\"decision\\":\\"failed\\",\\"summary\\":\\"Context hint mismatch\\",\\"docs\\":\\"not_checked\\",\\"changed_paths\\":[],\\"clarification_request_payload\\":{\\"title\\":\\"\\",\\"summary\\":\\"\\",\\"request\\":\\"\\"}}" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          const result = await runCodexAppServerWorkspaceWriteRun({
            codexCommand: fake.command,
            apiKey: "sk-test-secret-value",
            workspaceRoot,
            prompt: "Implement task",
            skillSelectionName: "workspace_write_run",
            builtInSkillsRoot,
            agentContext: {
              baseUrl: "http://127.0.0.1:4371/internal/agent-context",
              issueToken: (input) => {
                issued.push(input);
                return { token: "agctx_workspace_context" };
              },
            },
            outputSchema: { type: "object" },
            validateOutput: (
              value,
            ): value is {
              decision: "completed" | "failed";
              summary: string;
              docs: "checked_no_change" | "not_checked";
              changed_paths: string[];
            } =>
              typeof value === "object" &&
              value !== null &&
              "decision" in value &&
              (value.decision === "completed" || value.decision === "failed"),
            requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
            turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
          });

          expect(result.output).toMatchObject({
            decision: "completed",
            summary: "Implemented with context",
          });
          expect(issued).toEqual([
            {
              selectionName: "workspace_write_run",
              ttlMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS + 120_000,
              scopes: [
                "project-docs:list",
                "project-docs:read",
                "worklist:read",
                "task:read",
                "references:list",
                "references:read",
                "references:external",
              ],
            },
          ]);
          expect(JSON.stringify(result)).not.toContain("agctx_workspace_context");
        } finally {
          fake.cleanup();
          rmSync(builtInSkillsRoot, { recursive: true, force: true });
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "redacts provider secret leakage in app-server output by default",
    async () => {
      await withWorkspace(async (workspaceRoot) => {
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
              write({ method: "item/agentMessage/delta", params: { delta: "{\\"decision\\":\\"completed\\",\\"summary\\":\\"Implemented\\",\\"docs\\":\\"checked_no_change\\",\\"changed_paths\\":[],\\"clarification_request_payload\\":{\\"title\\":\\"\\",\\"summary\\":\\"\\",\\"request\\":\\"\\"}}" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          const result = await runCodexAppServerWorkspaceWriteRun({
            codexCommand: fake.command,
            apiKey: "sk-test-secret-value",
            workspaceRoot,
            prompt: "Implement task",
            outputSchema: { type: "object" },
            validateOutput: (
              value,
            ): value is {
              decision: "completed";
              summary: string;
              docs: "checked_no_change";
              changed_paths: string[];
            } =>
              typeof value === "object" &&
              value !== null &&
              "decision" in value &&
              value.decision === "completed",
            requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
            turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
          });

          expect(result.output).toMatchObject({
            decision: "completed",
            summary: "Implemented",
          });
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
      await withWorkspace(async (workspaceRoot) => {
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
              write({ method: "item/agentMessage/delta", params: { delta: "{\\"decision\\":\\"completed\\",\\"summary\\":\\"Implemented\\",\\"docs\\":\\"checked_no_change\\",\\"changed_paths\\":[],\\"clarification_request_payload\\":{\\"title\\":\\"\\",\\"summary\\":\\"\\",\\"request\\":\\"\\"}}" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          await expect(
            runCodexAppServerWorkspaceWriteRun({
              codexCommand: fake.command,
              apiKey: "sk-test-secret-value",
              workspaceRoot,
              prompt: "Implement task",
              strictLeakCheck: true,
              outputSchema: { type: "object" },
              validateOutput: (
                value,
              ): value is {
                decision: "completed";
                summary: string;
                docs: "checked_no_change";
                changed_paths: string[];
              } =>
                typeof value === "object" &&
                value !== null &&
                "decision" in value &&
                value.decision === "completed",
              requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
              turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
            }),
          ).rejects.toMatchObject({
            name: "CodexAppServerWorkspaceWriteRunError",
            code: "secret_leak_detected",
          } satisfies Partial<CodexAppServerWorkspaceWriteRunError>);
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "redacts skill paths from failed turn diagnostics",
    async () => {
      await withWorkspace(async (workspaceRoot) => {
        const builtInSkillsRoot = mkdtempSync(join(tmpdir(), "tutti-workspace-built-in-skills-"));
        createSkillDirectory(builtInSkillsRoot, "read-project-docs");
        createSkillDirectory(builtInSkillsRoot, "read-worklist");
        createSkillDirectory(builtInSkillsRoot, "read-references");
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
              const skillPath = message.params.input[0].path;
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              process.stderr.write("failed near " + skillPath + "\\n");
              write({ method: "item/agentMessage/delta", params: { delta: "inspected " + skillPath } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "failed", error: { message: "Skill path leaked " + skillPath } } } });
            }
          }
        });
      `);

        try {
          let caught: unknown;
          try {
            await runCodexAppServerWorkspaceWriteRun({
              codexCommand: fake.command,
              apiKey: "sk-test-secret-value",
              workspaceRoot,
              prompt: "Implement task",
              skillSelectionName: "workspace_write_run",
              builtInSkillsRoot,
              outputSchema: { type: "object" },
              validateOutput: (value): value is unknown => value !== undefined,
              requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
              turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
            });
          } catch (error) {
            caught = error;
          }

          expect(caught).toMatchObject({
            name: "CodexAppServerWorkspaceWriteRunError",
            code: "turn_failed",
          } satisfies Partial<CodexAppServerWorkspaceWriteRunError>);
          const serialized = JSON.stringify(caught);
          expect(serialized).not.toContain(builtInSkillsRoot);
          expect(serialized).not.toContain(join(builtInSkillsRoot, "read-project-docs"));
          expect(serialized).not.toContain(join(builtInSkillsRoot, "read-worklist"));
          expect(serialized).toContain("[REDACTED:local_path]");
        } finally {
          fake.cleanup();
          rmSync(builtInSkillsRoot, { recursive: true, force: true });
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "uses a non-websocket OpenAI-compatible provider when apiBaseUrl is configured",
    async () => {
      await withWorkspace(async (workspaceRoot) => {
        const fake = createFakeAppServer(`
        process.stdin.setEncoding("utf8");
        let buffer = "";
        let threadModelProvider = "";
        const argsText = process.argv.join("\\n");
        const hasCustomProviderConfig =
          argsText.includes("model_provider") &&
          argsText.includes("tutti_openai_compatible") &&
          argsText.includes("model_providers.tutti_openai_compatible.base_url") &&
          argsText.includes("http://127.0.0.1:") && !argsText.includes("https://example.invalid/v1") &&
          argsText.includes("model_providers.tutti_openai_compatible.supports_websockets=false");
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
            else if (message.method === "thread/start") {
              threadModelProvider = message.params.modelProvider;
              write({ id: message.id, result: { thread: { id: "thread_fake" } } });
            } else if (message.method === "turn/start") {
              const ok =
                hasCustomProviderConfig &&
                threadModelProvider === "tutti_openai_compatible" &&
                message.params.modelProvider === "tutti_openai_compatible";
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              if (!ok) {
                write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "failed", error: { message: "custom provider config missing" } } } });
                return;
              }
              write({ method: "item/agentMessage/delta", params: { delta: "{\\"decision\\":\\"completed\\",\\"summary\\":\\"Configured custom provider.\\",\\"docs\\":\\"checked_no_change\\",\\"changed_paths\\":[],\\"clarification_request_payload\\":{\\"title\\":\\"\\",\\"summary\\":\\"\\",\\"request\\":\\"\\"}}" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          const result = await runCodexAppServerWorkspaceWriteRun({
            codexCommand: fake.command,
            apiKey: "sk-test-secret-value",
            apiBaseUrl: "https://example.invalid/v1",
            workspaceRoot,
            prompt: "Implement task",
            outputSchema: { type: "object" },
            validateOutput: (
              value,
            ): value is {
              decision: "completed";
              summary: string;
            } =>
              typeof value === "object" &&
              value !== null &&
              "decision" in value &&
              value.decision === "completed",
            requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
            turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
          });

          expect(result.output).toMatchObject({
            decision: "completed",
            summary: "Configured custom provider.",
          });
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "responds to approved app-server requests and continues the turn",
    async () => {
      await withWorkspace(async (workspaceRoot) => {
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
              write({ id: 900, method: "item/commandExecution/requestApproval", params: { command: "npm install", cwd: message.params.cwd } });
            } else if (message.id === 900) {
              const ok = message.result && message.result.decision === "accept";
              write({ method: "item/agentMessage/delta", params: { delta: ok ? "{\\"decision\\":\\"completed\\",\\"summary\\":\\"Approval accepted\\",\\"docs\\":\\"checked_no_change\\",\\"changed_paths\\":[\\"package-lock.json\\"],\\"clarification_request_payload\\":{\\"title\\":\\"\\",\\"summary\\":\\"\\",\\"request\\":\\"\\"}}" : "{\\"decision\\":\\"failed\\",\\"summary\\":\\"Approval response mismatch\\",\\"docs\\":\\"not_checked\\",\\"changed_paths\\":[],\\"clarification_request_payload\\":{\\"title\\":\\"\\",\\"summary\\":\\"\\",\\"request\\":\\"\\"}}" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);
        const taskId = createTaskId();
        const activityRef = createActivityRef();
        const observed: Parameters<CodexAppServerApprovalHandler>[0][] = [];

        try {
          const result = await runCodexAppServerWorkspaceWriteRun({
            codexCommand: fake.command,
            apiKey: "sk-test-secret-value",
            workspaceRoot,
            prompt: "Implement task",
            outputSchema: { type: "object" },
            validateOutput: (
              value,
            ): value is {
              decision: "completed" | "failed";
              summary: string;
              changed_paths: string[];
            } =>
              typeof value === "object" &&
              value !== null &&
              "decision" in value &&
              (value.decision === "completed" || value.decision === "failed"),
            approvalContext: {
              workspaceRoot,
              taskId,
              activityRef,
            },
            approvalHandler: (input) => {
              observed.push(input);
              return Promise.resolve({
                kind: "result",
                result: { decision: "accept" },
              });
            },
            requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
            turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
          });

          expect(result.output).toMatchObject({
            decision: "completed",
            summary: "Approval accepted",
          });
          expect(result.server_request_methods).toEqual(["item/commandExecution/requestApproval"]);
          expect(observed).toHaveLength(1);
          expect(observed[0]?.request).toMatchObject({
            id: 900,
            method: "item/commandExecution/requestApproval",
          });
          expect(observed[0]?.context).toMatchObject({
            workspaceRoot,
            taskId,
            activityRef,
          });
          expect(observed[0]?.context.sensitiveValues).toContain("sk-test-secret-value");
          expect(observed[0]?.context.sensitiveValues).toContain(workspaceRoot);
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "sends approval handler errors back as JSON-RPC errors",
    async () => {
      await withWorkspace(async (workspaceRoot) => {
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
              write({ id: 901, method: "item/permissions/requestApproval", params: { permissions: { network: { enabled: true } } } });
            } else if (message.id === 901) {
              const code = message.error && message.error.code;
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "failed", error: { message: "Approval rejected by browser: " + code } } } });
            }
          }
        });
      `);

        try {
          await expect(
            runCodexAppServerWorkspaceWriteRun({
              codexCommand: fake.command,
              apiKey: "sk-test-secret-value",
              workspaceRoot,
              prompt: "Implement task",
              outputSchema: { type: "object" },
              validateOutput: (value): value is unknown => value !== undefined,
              approvalHandler: () =>
                Promise.resolve({
                  kind: "error",
                  error: {
                    code: "approval_declined",
                    message: "Approval request was declined.",
                  },
                }),
              requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
              turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
            }),
          ).rejects.toMatchObject({
            name: "CodexAppServerWorkspaceWriteRunError",
            code: "turn_failed",
            details: {
              turn_status: "failed",
              turn_error_message: "Approval rejected by browser: approval_declined",
            },
          } satisfies Partial<CodexAppServerWorkspaceWriteRunError>);
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "rejects interactive app-server requests",
    async () => {
      await withWorkspace(async (workspaceRoot) => {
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
              write({ id: 900, method: "execCommandApproval", params: { command: "npm install" } });
            }
          }
        });
      `);

        try {
          await expect(
            runCodexAppServerWorkspaceWriteRun({
              codexCommand: fake.command,
              apiKey: "sk-test-secret-value",
              workspaceRoot,
              prompt: "Implement task",
              outputSchema: { type: "object" },
              validateOutput: (value): value is unknown => value !== undefined,
              requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
              turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
            }),
          ).rejects.toMatchObject({
            name: "CodexAppServerWorkspaceWriteRunError",
            code: "unexpected_server_request",
          } satisfies Partial<CodexAppServerWorkspaceWriteRunError>);
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "returns bounded diagnostics when the turn waits too long",
    async () => {
      await withWorkspace(async (workspaceRoot) => {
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
              process.stderr.write("still running in " + message.params.cwd + " with sk-test-secret-value\\n");
              write({ method: "item/agentMessage/delta", params: { delta: "working" } });
              setTimeout(() => {}, 30000);
            }
          }
        });
      `);

        try {
          let caught: unknown;
          try {
            await runCodexAppServerWorkspaceWriteRun({
              codexCommand: fake.command,
              apiKey: "sk-test-secret-value",
              workspaceRoot,
              prompt: "Implement task",
              outputSchema: { type: "object" },
              validateOutput: (value): value is unknown => value !== undefined,
              requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
              turnTimeoutMs: 25,
            });
          } catch (error) {
            caught = error;
          }

          expect(caught).toMatchObject({
            name: "CodexAppServerWorkspaceWriteRunError",
            code: "turn_timeout",
            details: {
              turn_timeout_ms: 25,
              notification_count: 1,
              server_request_methods: [],
              notification_methods: ["item/agentMessage/delta"],
            },
          } satisfies Partial<CodexAppServerWorkspaceWriteRunError>);
          expect((caught as CodexAppServerWorkspaceWriteRunError).details.last_activity_at).toEqual(
            expect.any(String),
          );
          expect(
            Number.isNaN(
              Date.parse(
                (caught as CodexAppServerWorkspaceWriteRunError).details.last_activity_at ?? "",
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
    "includes redacted turn diagnostics when app-server returns a failed turn",
    async () => {
      await withWorkspace(async (workspaceRoot) => {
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
              write({ method: "item/agentMessage/delta", params: { delta: "attempted work" } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "failed", error: { message: "Invalid schema for response_format 'codex_output_schema'", codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 400 } } } } } });
            }
          }
        });
      `);

        try {
          let caught: unknown;
          try {
            await runCodexAppServerWorkspaceWriteRun({
              codexCommand: fake.command,
              apiKey: "sk-test-secret-value",
              workspaceRoot,
              prompt: "Implement task",
              outputSchema: { type: "object" },
              validateOutput: (value): value is unknown => value !== undefined,
              requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
              turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
            });
          } catch (error) {
            caught = error;
          }

          expect(caught).toMatchObject({
            name: "CodexAppServerWorkspaceWriteRunError",
            code: "turn_failed",
            details: {
              turn_status: "failed",
              turn_error_message: "Invalid schema for response_format 'codex_output_schema'",
              turn_error_code: "responseTooManyFailedAttempts",
              turn_error_http_status: 400,
              agent_message_excerpt: "attempted work",
            },
          } satisfies Partial<CodexAppServerWorkspaceWriteRunError>);
          const serialized = JSON.stringify(caught);
          expect(serialized).not.toContain("sk-test-secret-value");
          expect(serialized).not.toContain(workspaceRoot);
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );
});
