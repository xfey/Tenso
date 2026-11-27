import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createActivityRef,
  createProjectId,
  createTaskId,
  createTaskModuleId,
  createWorkflowInvocationRef,
  type TaskId,
} from "@tutti/shared/ids";
import type { TaskDetailProjection, TaskProjection } from "@tutti/shared/schemas/api";
import { describe, expect, it, vi } from "vitest";
// Fake app-server fixtures test Run orchestration; native skill loading has its own binary gate.
vi.mock("../providers/openai/app-server/skill-discovery.js", () => ({
  discoverCodexAppServerSkills: vi.fn(),
}));

import { ArtifactPreviewManager } from "../artifacts/index.js";
import { OPENAI_API_KEY_AUTH_KIND, OPENAI_PROVIDER } from "../providers/openai/model-config.js";
import { CODEX_APP_SERVER_VERSION } from "../providers/openai/codex-app-server.js";
import {
  createProviderFingerprint,
  openCodexTaskSession,
  recordCodexTaskSessionThread,
  writeCodexSessionRecoveryEvidence,
} from "../providers/openai/app-server/session-store.js";
import type { OpenAiProviderConfig } from "../providers/openai/provider-config.js";
import type { OpenAiCredentialLease } from "../providers/openai/execution-access.js";
import type { RunPipelineInput } from "../control-plane/index.js";
import { createLanguageContext } from "../communication-language/index.js";
import { TASK_RUN_OUTPUT_SCHEMA, createOpenAiRunPipelineRunner } from "./openai.js";

const FAKE_APP_SERVER_TEST_TIMEOUT_MS = 60_000;

function git(args: readonly string[], cwd: string): string {
  return execFileSync("git", [...args], { cwd, encoding: "utf8" }).trim();
}

function createFakeAppServer(scriptBody: string): { command: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "tutti-fake-run-pipeline-"));
  const command = join(root, "fake-codex.cjs");
  writeFileSync(command, `#!/usr/bin/env node\n${scriptBody}`, { mode: 0o700 });
  chmodSync(command, 0o700);

  return {
    command,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function createWorkspace(options: { testScript: string }): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "tutti-run-pipeline-workspace-"));
  git(["init", "-b", "tutti/mainline"], root);
  git(["config", "user.email", "tutti@example.test"], root);
  git(["config", "user.name", "Tutti Test"], root);
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify(
      {
        private: true,
        scripts: {
          test: options.testScript,
        },
      },
      null,
      2,
    ),
    "utf8",
  );
  writeFileSync(join(root, "README.md"), "Test project\n", "utf8");
  git(["add", "-A"], root);
  git(["commit", "-m", "Initial commit"], root);

  return {
    root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function providerConfig(): OpenAiProviderConfig {
  return {
    provider: OPENAI_PROVIDER,
    auth_kind: OPENAI_API_KEY_AUTH_KIND,
    credential_ref: "cred_test",
    redacted_key: "sk-...test",
    validated_at: "2026-05-25T00:00:00.000Z",
    default_model: "gpt-5.5",
  };
}

function objectSchemasRequireEveryProperty(schema: unknown): boolean {
  if (typeof schema !== "object" || schema === null) {
    return true;
  }

  if (Array.isArray(schema)) {
    return schema.every(objectSchemasRequireEveryProperty);
  }

  const record = schema as Record<string, unknown>;
  if (
    record.type === "object" &&
    typeof record.properties === "object" &&
    record.properties !== null
  ) {
    const propertyKeys = Object.keys(record.properties);
    const required = record.required;
    if (!Array.isArray(required) || !propertyKeys.every((key) => required.includes(key))) {
      return false;
    }
  }

  return Object.values(record).every(objectSchemasRequireEveryProperty);
}

function runInput(): RunPipelineInput {
  const now = "2026-05-25T00:00:00.000Z";
  const taskId = createTaskId();
  const moduleId = createTaskModuleId();
  const workflowRef = createWorkflowInvocationRef();
  const activityRef = createActivityRef();
  const task: TaskProjection = {
    id: taskId,
    module_id: moduleId,
    title: "Add implementation note",
    summary: "Create a small implementation note.",
    status: "running",
    order: 1,
    current_activity_ref: activityRef,
    created_from_workflow_ref: workflowRef,
    created_at: now,
    updated_at: now,
  };
  const taskDetail: TaskDetailProjection = {
    task,
    detail: {
      task_id: taskId,
      contract: {
        goal: "Create implementation.md with a short note.",
        scope: ["implementation.md"],
      },
      result: {},
      updated_at: now,
    },
  };

  return {
    activity_ref: activityRef,
    task,
    task_detail: taskDetail,
    source_messages: [
      {
        role: "human",
        author_display_name: "Ada",
        text: "FAQ 1: How do I create an account?\nFAQ 2: How does billing work?",
      },
      {
        role: "human",
        author_display_name: "Lin",
        text: "FAQ 4: How do I contact support?\nFAQ 5: How is my data protected?",
      },
    ],
    clarification_rounds: [
      {
        request_payload: {
          title: "Missing FAQ entry",
          summary: "The third FAQ entry is missing.",
          request: "Please provide the missing third FAQ entry.",
        },
        answer_messages: [
          {
            role: "human",
            author_display_name: "Ada",
            text: "FAQ 3: How can I cancel my subscription?",
          },
        ],
      },
    ],
    run_lineage: { kind: "initial", attempt: 1 },
    dispatch_context: {
      trigger: "manual_run_now",
      queue_scope: { kind: "worklist" },
      current_task_id: taskId,
      ordered_task_refs: [taskId] as TaskId[],
      current_module_id: moduleId,
    },
  };
}

function recentReferences(): NonNullable<RunPipelineInput["recent_references"]> {
  return [
    {
      path: "docs/reference/files/schedule.xlsx",
      name: "schedule.xlsx",
      summary: {
        status: "available",
        text: "The workbook defines the implementation schedule.",
      },
    },
  ];
}

function fakeSuccessfulRunAppServerWithSummary(
  summary: string,
  changedPath = "implementation.md",
): {
  command: string;
  cleanup: () => void;
} {
  return createFakeAppServer(`
    const { writeFileSync } = require("node:fs");
    const { join } = require("node:path");
    const runSummary = ${JSON.stringify(summary)};
    const changedPath = ${JSON.stringify(changedPath)};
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
          writeFileSync(join(message.params.cwd, changedPath), "implemented\\n", "utf8");
          const output = {
            result: {
              completed: {
                summary: runSummary,
                user_note_candidate: null,
              },
            },
          };
          write({ method: "item/agentMessage/delta", params: { delta: JSON.stringify(output) } });
          write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
        }
      }
    });
  `);
}

function fakeSuccessfulRunAppServer(): { command: string; cleanup: () => void } {
  return fakeSuccessfulRunAppServerWithSummary("Implemented the note.");
}

function fakeNoRepoChangesRunAppServer(): { command: string; cleanup: () => void } {
  return createFakeAppServer(`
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
          const output = {
            result: {
              completed_no_repo_changes: {
                summary: "Removed the external temporary trigger file.",
                user_note_candidate: null,
              },
            },
          };
          write({ method: "item/agentMessage/delta", params: { delta: JSON.stringify(output) } });
          write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
        }
      }
    });
  `);
}

function fakeNoDiffThenSelfCorrectingRunAppServer(capturePath?: string): {
  command: string;
  cleanup: () => void;
} {
  return createFakeAppServer(`
    const { appendFileSync, writeFileSync } = require("node:fs");
    const { join } = require("node:path");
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
        else if (message.method === "thread/start") write({ id: message.id, result: { thread: { id: "thread_fake" } } });
        else if (message.method === "turn/start") {
          const promptText = message.params.input.map((item) => item.text || "").join("\\n");
          if (capturePath) appendFileSync(capturePath, promptText + "\\n--- next prompt ---\\n", "utf8");
          const correcting = promptText.includes('"gate_failure"') && promptText.includes("no_candidate_changes");
          write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
          if (correcting) {
            writeFileSync(join(message.params.cwd, "implementation.md"), "implemented after no-diff retry\\n", "utf8");
          }
          const output = {
            result: {
              completed: {
                summary: correcting
                  ? "Implemented after no-candidate feedback."
                  : "Incorrectly reported completion without repository changes.",
                user_note_candidate: null,
              },
            },
          };
          write({ method: "item/agentMessage/delta", params: { delta: JSON.stringify(output) } });
          write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
        }
      }
    });
  `);
}

function fakeTimeoutThenSuccessfulRunAppServer(capturePath: string): {
  command: string;
  cleanup: () => void;
} {
  return createFakeAppServer(`
    const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
    const { dirname, join } = require("node:path");
    const capturePath = ${JSON.stringify(capturePath)};
    const attemptPath = join(dirname(process.argv[1]), "attempt.txt");
    process.stdin.setEncoding("utf8");
    let buffer = "";
    function write(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
    function nextAttempt() {
      const previous = existsSync(attemptPath) ? Number(readFileSync(attemptPath, "utf8")) : 0;
      const current = previous + 1;
      writeFileSync(attemptPath, String(current), "utf8");
      return current;
    }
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
          const attempt = nextAttempt();
          const promptText = message.params.input.map((item) => item.text || "").join("\\n");
          appendFileSync(capturePath, "--- attempt " + attempt + " ---\\n" + promptText + "\\n", "utf8");
          write({ id: message.id, result: { turn: { id: "turn_fake_" + attempt, status: "inProgress" } } });
          if (attempt === 1) {
            setInterval(() => undefined, 1000);
            return;
          }
          writeFileSync(join(message.params.cwd, "implementation.md"), "implemented after retry\\n", "utf8");
          const output = {
            result: {
              completed: {
                summary: "Implemented after retrying the provider turn.",
                user_note_candidate: null,
              },
            },
          };
          write({ method: "item/agentMessage/delta", params: { delta: JSON.stringify(output) } });
          write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake_" + attempt, status: "completed" } } });
        }
      }
    });
  `);
}

function fakePreTurnTimeoutThenSuccessfulRunAppServer(capturePath: string): {
  command: string;
  cleanup: () => void;
} {
  return createFakeAppServer(`
    const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
    const { dirname, join } = require("node:path");
    const capturePath = ${JSON.stringify(capturePath)};
    const attemptPath = join(dirname(capturePath), "process-attempt.txt");
    const previous = existsSync(attemptPath) ? Number(readFileSync(attemptPath, "utf8")) : 0;
    const processAttempt = previous + 1;
    writeFileSync(attemptPath, String(processAttempt), "utf8");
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
          if (processAttempt > 1) write({ id: message.id, result: { thread: { id: "thread_fake" } } });
        } else if (message.method === "turn/start") {
          const promptText = message.params.input.map((item) => item.text || "").join("\\n");
          appendFileSync(capturePath, "--- process " + processAttempt + " ---\\n" + promptText + "\\n", "utf8");
          write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
          if (message.params.outputSchema === undefined) {
            writeFileSync(join(message.params.cwd, "implementation.md"), "implemented after safe retry\\n", "utf8");
            write({ method: "item/agentMessage/delta", params: { delta: "Implemented after reconnecting before execution." } });
          } else {
            const output = { result: { completed: { summary: "Implemented after a safe pre-turn retry.", user_note_candidate: null } } };
            write({ method: "item/agentMessage/delta", params: { delta: JSON.stringify(output) } });
          }
          write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
        }
      }
    });
  `);
}

function fakeSelfCorrectingRunAppServer(): { command: string; cleanup: () => void } {
  return createFakeAppServer(`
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
          const promptText = message.params.input.map((item) => item.text || "").join("\\n");
          const correcting = promptText.includes('"gate_failure"') && promptText.includes("checks_failed");
          write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
          writeFileSync(join(message.params.cwd, "implementation.md"), correcting ? "fixed\\n" : "broken\\n", "utf8");
          const output = {
            result: {
              completed: {
                summary: correcting ? "Fixed the candidate after checks feedback." : "Implemented the first candidate.",
                user_note_candidate: null,
              },
            },
          };
          write({ method: "item/agentMessage/delta", params: { delta: JSON.stringify(output) } });
          write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
        }
      }
    });
  `);
}

function fakeArtifactSelfCorrectingRunAppServer(
  initialFailure: "missing" | "invalid",
  correctionPromptPath: string,
): { command: string; cleanup: () => void } {
  return createFakeAppServer(`
    const { writeFileSync } = require("node:fs");
    const { join } = require("node:path");
    const initialFailure = ${JSON.stringify(initialFailure)};
    const correctionPromptPath = ${JSON.stringify(correctionPromptPath)};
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
          const promptText = message.params.input.map((item) => item.text || "").join("\\n");
          const correcting = promptText.includes('"gate_failure"') && promptText.includes("artifact_manifest_");
          write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
          writeFileSync(join(message.params.cwd, "index.html"), "<!doctype html><h1>Artifact ready</h1>\\n", "utf8");
          if (correcting) {
            writeFileSync(correctionPromptPath, promptText, "utf8");
            writeFileSync(
              join(message.params.cwd, "tutti.artifact.json"),
              JSON.stringify({
                version: 1,
                artifact: {
                  title: "Artifact Page",
                  kind: "static",
                  root: ".",
                  entry: "index.html",
                  network: false,
                },
              }),
              "utf8",
            );
          } else if (initialFailure === "invalid") {
            writeFileSync(
              join(message.params.cwd, "tutti.artifact.json"),
              JSON.stringify({
                version: 1,
                artifact: {
                  title: "Invalid Page",
                  kind: "server",
                  root: ".",
                  entry: "/",
                  network: false,
                },
              }),
              "utf8",
            );
          }
          const output = {
            result: {
              completed: {
                summary: correcting ? "Fixed and declared the Artifact." : "Built the first page candidate.",
                user_note_candidate: null,
              },
            },
          };
          write({ method: "item/agentMessage/delta", params: { delta: JSON.stringify(output) } });
          write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
        }
      }
    });
  `);
}

function fakeSuccessfulRunAppServerAdvancingMainline(mainlineRoot: string): {
  command: string;
  cleanup: () => void;
} {
  return createFakeAppServer(`
    const { execFileSync } = require("node:child_process");
    const { writeFileSync } = require("node:fs");
    const { join } = require("node:path");
    const mainlineRoot = ${JSON.stringify(mainlineRoot)};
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
          if (message.params.outputSchema === undefined) {
            writeFileSync(join(mainlineRoot, "mainline-note.md"), "mainline advanced\\n", "utf8");
            execFileSync("git", ["add", "mainline-note.md"], { cwd: mainlineRoot });
            execFileSync("git", ["commit", "-m", "Advance mainline during run"], { cwd: mainlineRoot });
            writeFileSync(join(message.params.cwd, "implementation.md"), "implemented\\n", "utf8");
          }
          write({ method: "item/agentMessage/delta", params: { delta: "{\\"result\\":{\\"completed\\":{\\"summary\\":\\"Implemented the note.\\",\\"user_note_candidate\\":null}}}" } });
          write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
        }
      }
    });
  `);
}

function fakeRunAdvancingMainlineWithInvalidArtifact(mainlineRoot: string): {
  command: string;
  cleanup: () => void;
} {
  return createFakeAppServer(`
    const { execFileSync } = require("node:child_process");
    const { existsSync, writeFileSync } = require("node:fs");
    const { join } = require("node:path");
    const mainlineRoot = ${JSON.stringify(mainlineRoot)};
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
          if (!existsSync(join(mainlineRoot, "tutti.artifact.json"))) {
            writeFileSync(
              join(mainlineRoot, "tutti.artifact.json"),
              JSON.stringify({
                version: 1,
                artifact: {
                  title: "Invalid Mainline Preview",
                  kind: "server",
                  root: ".",
                  entry: "/",
                  network: false,
                },
              }),
              "utf8",
            );
            writeFileSync(join(mainlineRoot, "mainline-note.md"), "mainline advanced\\n", "utf8");
            execFileSync("git", ["add", "tutti.artifact.json", "mainline-note.md"], { cwd: mainlineRoot });
            execFileSync("git", ["commit", "-m", "Advance mainline with invalid Artifact"], { cwd: mainlineRoot });
          }
          writeFileSync(join(message.params.cwd, "implementation.md"), "implemented\\n", "utf8");
          const output = {
            result: {
              completed: {
                summary: "Implemented without repairing the moved Artifact.",
                user_note_candidate: null,
              },
            },
          };
          write({ method: "item/agentMessage/delta", params: { delta: JSON.stringify(output) } });
          write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
        }
      }
    });
  `);
}

function fakeNeedsHumanRunAppServer(): { command: string; cleanup: () => void } {
  return createFakeAppServer(`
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
          write({ method: "item/agentMessage/delta", params: { delta: "{\\"result\\":{\\"needs_human\\":{\\"title\\":\\"Choose a direction\\",\\"summary\\":\\"One product decision is required.\\",\\"request\\":\\"Should the task use approach A or approach B?\\"}}}" } });
          write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
        }
      }
    });
  `);
}

function fakeSchemaFailureRunAppServer(
  error: Record<string, unknown> = {
    message: "Invalid schema for response_format 'codex_output_schema'",
    codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 400 } },
  },
): { command: string; cleanup: () => void } {
  return createFakeAppServer(`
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
          write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "failed", error: ${JSON.stringify(error)} } } });
        }
      }
    });
  `);
}

function fakePromptCaptureRunAppServer(capturePath: string): {
  command: string;
  cleanup: () => void;
} {
  return createFakeAppServer(`
    const { writeFileSync } = require("node:fs");
    const { join } = require("node:path");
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
        else if (message.method === "thread/start") write({ id: message.id, result: { thread: { id: "thread_fake" } } });
        else if (message.method === "turn/start") {
          const promptText = message.params.input.map((item) => item.text || "").join("\\n");
          write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
          if (message.params.outputSchema === undefined) {
            writeFileSync(capturePath, promptText, "utf8");
            writeFileSync(join(message.params.cwd, "implementation.md"), "implemented\\n", "utf8");
          }
          write({ method: "item/agentMessage/delta", params: { delta: "{\\"result\\":{\\"completed\\":{\\"summary\\":\\"Implemented the note.\\",\\"user_note_candidate\\":null}}}" } });
          write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
        }
      }
    });
  `);
}

function fakeMalformedFinalizeRecoveryAppServer(
  capturePath: string,
  malformedGateRecovery = false,
): {
  command: string;
  cleanup: () => void;
} {
  return createFakeAppServer(`
    const { appendFileSync, writeFileSync } = require("node:fs");
    const { join } = require("node:path");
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
          appendFileSync(capturePath, JSON.stringify({ method: "thread/start", ephemeral: message.params.ephemeral }) + "\\n", "utf8");
          write({ id: message.id, result: { thread: { id: "thread_recovery" } } });
        } else if (message.method === "thread/resume") {
          appendFileSync(capturePath, JSON.stringify({ method: "thread/resume", threadId: message.params.threadId }) + "\\n", "utf8");
          write({ id: message.id, result: { thread: { id: message.params.threadId } } });
        } else if (message.method === "thread/archive") {
          appendFileSync(capturePath, JSON.stringify({ method: "thread/archive", threadId: message.params.threadId }) + "\\n", "utf8");
          write({ id: message.id, result: {} });
        } else if (message.method === "turn/start") {
          const prompt = message.params.input.map((item) => item.text || "").join("\\n");
          const structured = message.params.outputSchema !== undefined;
          const gateRecovery = prompt.includes("gate_failure");
          const recovery = prompt.includes("provider_output_failure") || gateRecovery;
          appendFileSync(capturePath, JSON.stringify({
            method: "turn/start",
            prompt,
            structured,
            sandbox: message.params.sandboxPolicy.type,
          }) + "\\n", "utf8");
          write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
          if (!structured) {
            writeFileSync(join(message.params.cwd, "implementation.md"), "implemented once\\n", "utf8");
            write({ method: "item/agentMessage/delta", params: { delta: "Implemented the requested note." } });
          } else if (gateRecovery && ${malformedGateRecovery}) {
            appendFileSync(join(message.params.cwd, "implementation.md"), "corrected once\\n", "utf8");
            write({ method: "item/agentMessage/delta", params: { delta: "Recovered, but missing JSON format." } });
          } else if (!recovery) {
            write({ method: "item/agentMessage/delta", params: { delta: "Implementation is complete, but this is not JSON." } });
          } else {
            const decision = gateRecovery
              ? "{\\"result\\":{\\"completed_no_repo_changes\\":{\\"summary\\":\\"Recovered the valid result.\\",\\"user_note_candidate\\":null}}}"
              : "{\\"result\\":{\\"completed\\":{\\"summary\\":\\"Recovered the valid result.\\",\\"user_note_candidate\\":null}}}";
            write({ method: "item/agentMessage/delta", params: { delta: decision } });
          }
          write({ method: "turn/completed", params: { threadId: "thread_recovery", turn: { id: "turn_fake", status: "completed" } } });
        }
      }
    });
  `);
}

function fakeClarificationContinuationAppServer(capturePath: string): {
  command: string;
  cleanup: () => void;
} {
  return createFakeAppServer(`
    const { appendFileSync, existsSync, writeFileSync } = require("node:fs");
    const { join } = require("node:path");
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
          appendFileSync(capturePath, JSON.stringify({ method: "thread/start" }) + "\\n", "utf8");
          write({ id: message.id, result: { thread: { id: "thread_clarification" } } });
        } else if (message.method === "thread/resume") {
          appendFileSync(capturePath, JSON.stringify({ method: "thread/resume" }) + "\\n", "utf8");
          write({ id: message.id, result: { thread: { id: message.params.threadId } } });
        } else if (message.method === "thread/archive") {
          appendFileSync(capturePath, JSON.stringify({ method: "thread/archive" }) + "\\n", "utf8");
          write({ id: message.id, result: {} });
        } else if (message.method === "turn/start") {
          const prompt = message.params.input.map((item) => item.text || "").join("\\n");
          const structured = message.params.outputSchema !== undefined;
          const continuation = prompt.includes('"continuation"');
          appendFileSync(capturePath, JSON.stringify({ method: "turn/start", prompt, structured }) + "\\n", "utf8");
          write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
          if (!structured && continuation) {
            writeFileSync(join(message.params.cwd, "implementation.md"), "implemented after clarification\\n", "utf8");
          }
          if (structured) {
            const completed = existsSync(join(message.params.cwd, "implementation.md"));
            const output = completed
              ? { result: { completed: { summary: "Implemented after clarification.", user_note_candidate: null } } }
              : { result: { needs_human: { title: "Choose mode", summary: "A mode decision is required.", request: "Use mode A or mode B?" } } };
            write({ method: "item/agentMessage/delta", params: { delta: JSON.stringify(output) } });
          } else {
            write({ method: "item/agentMessage/delta", params: { delta: "Execution handoff." } });
          }
          write({ method: "turn/completed", params: { threadId: "thread_clarification", turn: { id: "turn_fake", status: "completed" } } });
        }
      }
    });
  `);
}

function fakeIgnoredDependencyArtifactRunAppServer(): {
  command: string;
  cleanup: () => void;
} {
  return createFakeAppServer(`
    const { chmodSync, mkdirSync, writeFileSync } = require("node:fs");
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
          const root = message.params.cwd;
          writeFileSync(join(root, ".gitignore"), "node_modules/\\n", "utf8");
          writeFileSync(join(root, "package.json"), JSON.stringify({
            private: true,
            scripts: {
              test: 'node -e "process.exit(0)"',
              "artifact:preview": "preview-fixture"
            }
          }, null, 2) + "\\n", "utf8");
          mkdirSync(join(root, "node_modules", ".bin"), { recursive: true });
          const previewCommand = join(root, "node_modules", ".bin", "preview-fixture");
          writeFileSync(previewCommand, [
            "#!/usr/bin/env node",
            "const http = require('node:http');",
            "const host = process.env.HOST || '127.0.0.1';",
            "const port = Number(process.env.PORT);",
            "const server = http.createServer((_request, response) => {",
            "  response.writeHead(200, { 'content-type': 'text/html' });",
            "  response.end('<!doctype html><h1>Persistent dependency ready</h1>');",
            "});",
            "server.listen(port, host);",
            "process.on('SIGTERM', () => server.close(() => process.exit(0)));",
            ""
          ].join("\\n"), "utf8");
          chmodSync(previewCommand, 0o700);
          writeFileSync(join(root, "tutti.artifact.json"), JSON.stringify({
            version: 1,
            artifact: {
              title: "Persistent Dependency Preview",
              kind: "server",
              cwd: ".",
              entry: "/",
              network: false
            }
          }, null, 2) + "\\n", "utf8");
          write({ method: "item/agentMessage/delta", params: { delta: "{\\"result\\":{\\"completed\\":{\\"summary\\":\\"Prepared the dependency-backed Artifact.\\",\\"user_note_candidate\\":null}}}" } });
          write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
        }
      }
    });
  `);
}

describe("OpenAI Run pipeline", () => {
  it(
    "leases separate credentials for Execute, Finalize and output Recovery",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const captureRoot = mkdtempSync(join(tmpdir(), "tutti-managed-turn-leases-"));
      const fake = fakeMalformedFinalizeRecoveryAppServer(join(captureRoot, "turns.txt"));
      const events: string[] = [];
      let active = false;
      const credentialLease: OpenAiCredentialLease = async (duration, invoke) => {
        expect(active).toBe(false);
        expect(duration).toBeGreaterThan(120_000);
        expect(duration).toBeLessThanOrEqual(130_000);
        active = true;
        const key = `sk-managed-test-${events.length}`;
        events.push("issue");
        try {
          return await invoke(key);
        } finally {
          active = false;
          events.push("revoke");
        }
      };
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: { default_model: "gpt-5.5" },
          credentialLease,
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          turnTimeoutMs: 10_000,
        });
        const result = await runner.runTask(runInput());
        expect(result.result_kind).toBe("finished");
        expect(events).toEqual(["issue", "revoke", "issue", "revoke", "issue", "revoke"]);
        expect(active).toBe(false);
      } finally {
        fake.cleanup();
        rmSync(captureRoot, { recursive: true, force: true });
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it("uses a strict task-run output schema compatible with OpenAI response_format", () => {
    expect(objectSchemasRequireEveryProperty(TASK_RUN_OUTPUT_SCHEMA)).toBe(true);
    expect(JSON.stringify(TASK_RUN_OUTPUT_SCHEMA)).not.toContain("changed_paths");
    expect(JSON.stringify(TASK_RUN_OUTPUT_SCHEMA)).not.toContain('"docs"');
    expect(JSON.stringify(TASK_RUN_OUTPUT_SCHEMA)).not.toContain("blocked");
  });

  it("pauses before provider execution when the Host Codex sandbox is unavailable", async () => {
    const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
    try {
      const stages: string[] = [];
      const input = runInput();
      input.on_stage = ({ stage }) => stages.push(stage);
      const runner = createOpenAiRunPipelineRunner({
        config: providerConfig(),
        apiKey: "sk-test-secret-value",
        workspaceRoot: workspace.root,
        codexCommand: join(workspace.root, "provider-must-not-start"),
        codexSandboxReadiness: () => ({
          kind: "unavailable",
          reason: "user_namespace_unavailable",
          summary: "Codex Linux sandbox could not create its required user namespace.",
          guidance: "Install bubblewrap and load the distribution bwrap-userns-restrict profile.",
        }),
      });

      const result = await runner.runTask(input);

      expect(result).toEqual({
        result_kind: "needs_human",
        summary: "Codex Linux sandbox could not create its required user namespace.",
        clarification_request_payload: {
          title: "Host sandbox setup required",
          summary: "Codex Linux sandbox could not create its required user namespace.",
          request:
            "Install bubblewrap and load the distribution bwrap-userns-restrict profile. After the project Host environment is fixed, submit this round to retry the same task.",
        },
      });
      expect(stages).toEqual(["codex_sandbox_preflight"]);
      expect(git(["status", "--porcelain", "--untracked-files=all"], workspace.root)).toBe("");
    } finally {
      workspace.cleanup();
    }
  });

  it(
    "sends slim initial task-run context to Codex",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const captureRoot = mkdtempSync(join(tmpdir(), "tutti-run-pipeline-prompt-"));
      const capturePath = join(captureRoot, "prompt.txt");
      const fake = fakePromptCaptureRunAppServer(capturePath);
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });
        const input = runInput();
        input.recent_references = recentReferences();

        await runner.runTask(input);

        const prompt = readFileSync(capturePath, "utf8");
        expect(prompt).toContain('"title"');
        expect(prompt).toContain('"goal"');
        expect(prompt).toContain('"scope"');
        expect(prompt).toContain("Create implementation.md with a short note.");
        expect(prompt).toContain('"source_messages"');
        expect(prompt).toContain("FAQ 1: How do I create an account?");
        expect(prompt).toContain("FAQ 4: How do I contact support?");
        expect(prompt).toContain('"clarification_rounds"');
        expect(prompt).toContain("FAQ 3: How can I cancel my subscription?");
        expect(prompt).toContain("Please provide the missing third FAQ entry.");
        expect(prompt).not.toContain('"request_payload"');
        expect(prompt).toContain('"recent_references"');
        expect(prompt).toContain("docs/reference/files/schedule.xlsx");
        expect(prompt).toContain("The workbook defines the implementation schedule.");
        expect(prompt).not.toContain("blob_oid");
        expect(prompt).not.toContain('"task_ref"');
        expect(prompt).not.toContain(input.task.id);
        expect(prompt).not.toContain(input.task.created_from_workflow_ref);
        expect(prompt).not.toContain('"context_entry_json"');
        expect(prompt).not.toContain('"lineage"');
        expect(prompt).not.toContain('"task_detail"');
        expect(prompt).not.toContain('"dispatch_context"');
        expect(prompt).not.toContain('"activity_ref"');
        expect(prompt).not.toContain("run_workspace_root");
        expect(prompt).not.toContain('"changed_paths"');
        expect(prompt).not.toContain('"docs":');
      } finally {
        fake.cleanup();
        rmSync(captureRoot, { recursive: true, force: true });
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "sends slim continuation context to Codex",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const captureRoot = mkdtempSync(join(tmpdir(), "tutti-run-pipeline-prompt-"));
      const capturePath = join(captureRoot, "prompt.txt");
      const fake = fakePromptCaptureRunAppServer(capturePath);
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });
        const input = runInput();
        input.recent_references = recentReferences();
        input.run_lineage = {
          kind: "continuation",
          attempt: 2,
          parent_activity_ref: createActivityRef(),
          root_activity_ref: createActivityRef(),
        };
        input.task_detail.detail.result = {
          result_kind: "needs_human",
          summary: "STALE TASK DETAIL RESULT SHOULD NOT BE PROMPTED",
        };
        input.continuation_context = {
          previous_run: {
            summary: "Need a mode decision.",
            clarification_request_payload: {
              title: "Choose mode",
              summary: "The Run needs a mode decision.",
              request: "Should this task implement mode A or mode B?",
            },
          },
          clarification: {
            messages_truncated: false,
            resolved_rounds: [
              {
                request_payload: {
                  title: "Choose mode",
                  summary: "The Run needs a mode decision.",
                  request: "Should this task implement mode A or mode B?",
                },
                answer_messages: [
                  {
                    author: { kind: "human", display_name: "Ada" },
                    text: "Use mode A.",
                    created_at: "2026-05-25T00:05:00.000Z",
                  },
                ],
              },
            ],
          },
          follow_up_check: {
            decision: "resume",
            summary: "The answer resolves the blocker.",
          },
        };

        await runner.runTask(input);

        const prompt = readFileSync(capturePath, "utf8");
        expect(prompt).toContain('"continuation"');
        expect(prompt).toContain("Need a mode decision.");
        expect(prompt).toContain("Use mode A.");
        expect(prompt).toContain("The answer resolves the blocker.");
        expect(prompt).toContain('"source_messages"');
        expect(prompt).toContain("FAQ 1: How do I create an account?");
        expect(prompt).toContain('"clarification_rounds"');
        expect(prompt).toContain("FAQ 3: How can I cancel my subscription?");
        expect(prompt).toContain('"goal"');
        expect(prompt).toContain('"scope"');
        expect(prompt).toContain('"recent_references"');
        expect(prompt).toContain("docs/reference/files/schedule.xlsx");
        expect(prompt).not.toContain('"task_ref"');
        expect(prompt).not.toContain(input.task.id);
        expect(prompt).not.toContain(input.task.created_from_workflow_ref);
        expect(prompt).not.toContain('"lineage"');
        expect(prompt).not.toContain('"task_detail"');
        expect(prompt).not.toContain('"dispatch_context"');
        expect(prompt).not.toContain("STALE TASK DETAIL RESULT SHOULD NOT BE PROMPTED");
        expect(prompt).not.toContain('"changed_paths"');
        expect(prompt).not.toContain('"docs":');
      } finally {
        fake.cleanup();
        rmSync(captureRoot, { recursive: true, force: true });
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "runs Codex in the persistent project workspace and creates an accepted checkpoint",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const fake = fakeSuccessfulRunAppServer();
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });

        const progress: Array<{ stage: string; summary: string }> = [];
        const input = runInput();
        input.on_stage = (event) => progress.push(event);

        const result = await runner.runTask(input);

        expect(result).toMatchObject({
          result_kind: "finished",
          outcome: "completed",
          checks: "passed",
          docs: "updated",
          changed_paths: ["implementation.md"],
          promotion: {
            status: "promoted",
          },
        });
        expect(existsSync(join(workspace.root, "implementation.md"))).toBe(true);
        expect(readFileSync(join(workspace.root, "implementation.md"), "utf8")).toBe(
          "implemented\n",
        );
        expect(git(["rev-parse", "--verify", "HEAD"], workspace.root)).toBe(
          result.result_kind === "finished" ? result.promotion?.commit_oid : undefined,
        );
        expect(git(["rev-parse", `tutti/accepted/${input.activity_ref}`], workspace.root)).toBe(
          result.result_kind === "finished" ? result.promotion?.commit_oid : undefined,
        );
        expect(
          git(
            [
              "for-each-ref",
              "--format=%(refname:short)",
              "refs/heads/tutti/run",
              "refs/heads/tutti/merge",
            ],
            workspace.root,
          ),
        ).toBe("");
        expect(
          git(["worktree", "list", "--porcelain"], workspace.root)
            .split("\n")
            .filter((line) => line.startsWith("worktree ")),
        ).toHaveLength(1);
        expect(progress).toEqual(
          expect.arrayContaining([
            {
              stage: "provider_task_run",
              summary: "running Codex task implementation.",
            },
            {
              stage: "checks",
              summary: "running project checks.",
            },
            {
              stage: "accepted_checkpoint",
              summary: "saving the validated project state as an accepted checkpoint.",
            },
          ]),
        );
      } finally {
        fake.cleanup();
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "corrects malformed output after a modifying Recovery without repeating the modification",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const tuttiHome = mkdtempSync(join(tmpdir(), "tenso-recovery-format-"));
      const capturePath = join(tuttiHome, "turns.jsonl");
      const fake = fakeMalformedFinalizeRecoveryAppServer(capturePath, true);
      try {
        const input = runInput();
        input.correction_context = {
          previous_provider_result: { decision: "failed", summary: "Previous Run failed." },
          summary: "Previous Run failed.",
          reason_code: "codex_task_failed",
          guidance: "Continue from the retained project state.",
          diagnostic: {
            source: "previous_run_result",
            text: "Previous Run failed.",
            truncated: false,
          },
          promotion_failure: null,
        };
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          tuttiHome,
          projectId: createProjectId(),
          codexCommand: fake.command,
          baseEnv: { PATH: process.env.PATH, HOME: process.env.HOME },
        });
        expect(await runner.runTask(input)).toMatchObject({
          outcome: "completed",
          checks: "passed",
        });
        expect(readFileSync(join(workspace.root, "implementation.md"), "utf8")).toBe(
          "corrected once\n",
        );
        const events = readFileSync(capturePath, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(
          events.filter((event) => event.method === "turn/start").map((event) => event.sandbox),
        ).toEqual(["dangerFullAccess", "readOnly"]);
        expect(events.filter((event) => event.method === "thread/start")).toHaveLength(1);
        expect(events.filter((event) => event.method === "thread/resume")).toHaveLength(1);
      } finally {
        fake.cleanup();
        rmSync(tuttiHome, { recursive: true, force: true });
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "recovers malformed Finalize output in the same durable Thread without re-executing",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const tuttiHome = mkdtempSync(join(tmpdir(), "tutti-run-pipeline-home-"));
      const capturePath = join(tuttiHome, "turns.jsonl");
      const fake = fakeMalformedFinalizeRecoveryAppServer(capturePath);
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          tuttiHome,
          projectId: createProjectId(),
          codexCommand: fake.command,
          baseEnv: { PATH: process.env.PATH, HOME: process.env.HOME },
        });

        const result = await runner.runTask({
          ...runInput(),
          communication_language: createLanguageContext({
            scope: "workflow",
            inherited: { locale: "zh-Hans", preference: "auto" },
            pinned: true,
          }),
        });
        const events = readFileSync(capturePath, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        const turns = events.filter((event) => event.method === "turn/start");

        expect(result).toMatchObject({
          result_kind: "finished",
          outcome: "completed",
          checks: "passed",
          changed_paths: ["implementation.md"],
          promotion: { status: "promoted" },
        });
        expect(readFileSync(join(workspace.root, "implementation.md"), "utf8")).toBe(
          "implemented once\n",
        );
        expect(events.filter((event) => event.method === "thread/start")).toEqual([
          { method: "thread/start", ephemeral: false },
        ]);
        expect(events.filter((event) => event.method === "thread/resume")).toHaveLength(2);
        expect(events.filter((event) => event.method === "thread/archive")).toHaveLength(1);
        expect(turns.map((turn) => [turn.sandbox, turn.structured])).toEqual([
          ["dangerFullAccess", false],
          ["readOnly", true],
          ["readOnly", true],
        ]);
        expect(String(turns[0]?.prompt)).toContain('"goal"');
        expect(String(turns[1]?.prompt)).toContain("Return one JSON object");
        expect(String(turns[1]?.prompt)).not.toContain('"goal"');
        expect(String(turns[2]?.prompt)).toContain(
          "Implementation is complete, but this is not JSON.",
        );
        expect(String(turns[2]?.prompt)).toContain("provider_output_failure");
        for (const turn of turns) {
          expect(String(turn.prompt)).toContain('"locale": "zh-Hans"');
          expect(String(turn.prompt)).toContain(
            "Communication language is NOT deliverable language",
          );
        }
        expect(String(turns[2]?.prompt)).toContain("Return one JSON object");
        expect(String(turns[2]?.prompt)).not.toContain('"goal"');
      } finally {
        fake.cleanup();
        rmSync(tuttiHome, { recursive: true, force: true });
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "adds parent Activity machine-local evidence to a manual Retry Recovery turn",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const tuttiHome = mkdtempSync(join(tmpdir(), "tutti-run-manual-retry-home-"));
      const capturePath = join(tuttiHome, "turns.jsonl");
      const fake = fakeMalformedFinalizeRecoveryAppServer(capturePath);
      const projectId = createProjectId();
      const input = runInput();
      const parentActivityRef = createActivityRef();
      input.run_lineage = {
        kind: "retry",
        attempt: 2,
        parent_activity_ref: parentActivityRef,
        root_activity_ref: parentActivityRef,
      };
      input.correction_context = {
        previous_provider_result: { decision: "failed", summary: "Previous Run failed." },
        summary: "Previous Run failed.",
        reason_code: "codex_task_failed",
        guidance: "Continue from the retained project state.",
        diagnostic: {
          source: "previous_run_result",
          text: "Previous Run failed.",
          truncated: false,
        },
        promotion_failure: null,
      };
      const created = openCodexTaskSession({
        tuttiHome,
        projectId,
        taskId: input.task.id as TaskId,
        compatibility: {
          codexVersion: CODEX_APP_SERVER_VERSION,
          model: providerConfig().default_model,
          providerFingerprint: createProviderFingerprint({ providerKind: "openai" }),
        },
      });
      const threaded = recordCodexTaskSessionThread(created, "thread_recovery");
      writeCodexSessionRecoveryEvidence({
        session: threaded,
        ownerActivityRef: parentActivityRef,
        evidence: {
          previous_agent_output: "PARENT RAW FINAL OUTPUT",
          provider_output_failure: { kind: "malformed_or_missing_json" },
        },
      });

      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          tuttiHome,
          projectId,
          codexCommand: fake.command,
          baseEnv: { PATH: process.env.PATH, HOME: process.env.HOME },
        });

        await runner.runTask(input);

        const events = readFileSync(capturePath, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        const recoveryTurn = events.find((event) => event.method === "turn/start");
        expect(String(recoveryTurn?.prompt)).toContain("previous_run_recovery_evidence");
        expect(String(recoveryTurn?.prompt)).toContain("PARENT RAW FINAL OUTPUT");
        expect(events.filter((event) => event.method === "thread/start")).toHaveLength(0);
        expect(events.filter((event) => event.method === "thread/resume")).toHaveLength(1);
      } finally {
        fake.cleanup();
        rmSync(tuttiHome, { recursive: true, force: true });
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "starts a bounded Recovery Thread with canonical Task context when the old session is incompatible",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const tuttiHome = mkdtempSync(join(tmpdir(), "tutti-run-incompatible-session-home-"));
      const capturePath = join(tuttiHome, "turns.jsonl");
      const fake = fakeMalformedFinalizeRecoveryAppServer(capturePath);
      const projectId = createProjectId();
      const input = runInput();
      const parentActivityRef = createActivityRef();
      input.run_lineage = {
        kind: "retry",
        attempt: 2,
        parent_activity_ref: parentActivityRef,
        root_activity_ref: parentActivityRef,
      };
      input.correction_context = {
        previous_provider_result: { decision: "failed", summary: "Previous Run failed." },
        summary: "Previous Run failed.",
        reason_code: "codex_task_failed",
        guidance: "Continue from the retained project state.",
        diagnostic: {
          source: "previous_run_result",
          text: "Previous Run failed.",
          truncated: false,
        },
        promotion_failure: null,
      };
      openCodexTaskSession({
        tuttiHome,
        projectId,
        taskId: input.task.id as TaskId,
        compatibility: {
          codexVersion: "0.1.0-incompatible",
          model: "old-model",
          providerFingerprint: createProviderFingerprint({ providerKind: "openai" }),
        },
      });

      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          tuttiHome,
          projectId,
          codexCommand: fake.command,
          baseEnv: { PATH: process.env.PATH, HOME: process.env.HOME },
        });

        await runner.runTask(input);

        const events = readFileSync(capturePath, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        const recoveryTurn = events.find((event) => event.method === "turn/start");
        expect(events.filter((event) => event.method === "thread/start")).toEqual([
          { method: "thread/start", ephemeral: false },
        ]);
        expect(events.filter((event) => event.method === "thread/resume")).toHaveLength(0);
        expect(String(recoveryTurn?.prompt)).toContain('"task_context"');
        expect(String(recoveryTurn?.prompt)).toContain(input.task_detail.detail.contract.goal);
      } finally {
        fake.cleanup();
        rmSync(tuttiHome, { recursive: true, force: true });
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "continues clarification with Execute then Finalize in the existing Task Thread",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const tuttiHome = mkdtempSync(join(tmpdir(), "tutti-run-continuation-home-"));
      const capturePath = join(tuttiHome, "turns.jsonl");
      const fake = fakeClarificationContinuationAppServer(capturePath);
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          tuttiHome,
          projectId: createProjectId(),
          codexCommand: fake.command,
          baseEnv: { PATH: process.env.PATH, HOME: process.env.HOME },
        });
        const initial = runInput();
        const first = await runner.runTask(initial);
        expect(first).toMatchObject({
          result_kind: "needs_human",
          clarification_request_payload: { request: "Use mode A or mode B?" },
        });

        const continuation = {
          ...initial,
          activity_ref: createActivityRef(),
          run_lineage: {
            kind: "continuation" as const,
            attempt: 2,
            parent_activity_ref: initial.activity_ref,
            root_activity_ref: initial.activity_ref,
          },
          continuation_context: {
            previous_run: {
              summary: "A mode decision is required.",
              clarification_request_payload: {
                title: "Choose mode",
                summary: "A mode decision is required.",
                request: "Use mode A or mode B?",
              },
            },
            clarification: {
              messages_truncated: false,
              resolved_rounds: [
                {
                  request_payload: {
                    title: "Choose mode",
                    summary: "A mode decision is required.",
                    request: "Use mode A or mode B?",
                  },
                  answer_messages: [
                    {
                      author: { kind: "human" as const, display_name: "Ada" },
                      text: "Use mode A.",
                      created_at: "2026-08-20T02:00:00.000Z",
                    },
                  ],
                },
              ],
            },
            follow_up_check: { decision: "resume" as const, summary: "Mode A is clear." },
          },
        } satisfies RunPipelineInput;
        const second = await runner.runTask(continuation);
        expect(second).toMatchObject({
          result_kind: "finished",
          outcome: "completed",
          promotion: { status: "promoted" },
        });

        const events = readFileSync(capturePath, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        const turns = events.filter((event) => event.method === "turn/start");
        expect(events.filter((event) => event.method === "thread/start")).toHaveLength(1);
        expect(events.filter((event) => event.method === "thread/resume")).toHaveLength(3);
        expect(events.filter((event) => event.method === "thread/archive")).toHaveLength(1);
        expect(turns.map((turn) => turn.structured)).toEqual([false, true, false, true]);
        expect(String(turns[2]?.prompt)).toContain('"continuation"');
        expect(String(turns[2]?.prompt)).toContain("Use mode A.");
        expect(String(turns[2]?.prompt)).not.toContain('"source_messages"');
        expect(String(turns[2]?.prompt)).not.toContain('"goal"');
        expect(String(turns[3]?.prompt)).toContain("Return one JSON object");
        expect(String(turns[3]?.prompt)).not.toContain("Use mode A.");
      } finally {
        fake.cleanup();
        rmSync(tuttiHome, { recursive: true, force: true });
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "completes explicit no-repo-change tasks without checks or promotion",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(1)"' });
      const fake = fakeNoRepoChangesRunAppServer();
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });

        const progress: Array<{ stage: string; summary: string }> = [];
        const input = runInput();
        input.on_stage = (event) => progress.push(event);
        const before = git(["rev-parse", "--verify", "HEAD"], workspace.root);

        const result = await runner.runTask(input);
        const after = git(["rev-parse", "--verify", "HEAD"], workspace.root);

        expect(result).toMatchObject({
          result_kind: "finished",
          outcome: "completed",
          summary: "Removed the external temporary trigger file.",
          checks: "skipped",
          docs: "checked_no_change",
          skip_reason_code: "validation_not_applicable",
          changed_paths: [],
          promotion: {
            status: "not_attempted",
            reason_code: "no_repo_changes_required",
          },
        });
        expect(after).toBe(before);
        expect(git(["tag", "--list", `tutti/accepted/${input.activity_ref}`], workspace.root)).toBe(
          "",
        );
        expect(progress.some((event) => event.stage === "checks")).toBe(false);
        expect(progress.some((event) => event.stage === "promotion")).toBe(false);
      } finally {
        fake.cleanup();
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "keeps an ignored npm executable available to the formal Artifact runtime after acceptance",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const fake = fakeIgnoredDependencyArtifactRunAppServer();
      const manager = new ArtifactPreviewManager({
        baseEnv: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
        },
        readyTimeoutMs: 10_000,
      });
      try {
        const input = runInput();
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });

        const result = await runner.runTask(input);

        expect(result).toMatchObject({
          result_kind: "finished",
          outcome: "completed",
          checks: "passed",
          promotion: { status: "promoted" },
        });
        expect(existsSync(join(workspace.root, "node_modules", ".bin", "preview-fixture"))).toBe(
          true,
        );
        expect(git(["ls-tree", "-r", "--name-only", "HEAD"], workspace.root)).not.toContain(
          "node_modules",
        );
        manager.renewLease({ viewerId: "viewer-one", workspaceRoot: workspace.root });
        await expect
          .poll(
            () => {
              const projection = manager.readProjection();
              return projection.artifact.status === "declared"
                ? projection.artifact.preview.status
                : projection.artifact.status;
            },
            { timeout: 10_000, interval: 100 },
          )
          .toBe("ready");
      } finally {
        await manager.stopAll();
        fake.cleanup();
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "still self-corrects ordinary completed results with no candidate diff",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const captureRoot = mkdtempSync(join(tmpdir(), "tutti-self-correction-prompt-"));
      const capturePath = join(captureRoot, "prompts.txt");
      const fake = fakeNoDiffThenSelfCorrectingRunAppServer(capturePath);
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });

        const progress: Array<{ stage: string; summary: string }> = [];
        const input = runInput();
        input.on_stage = (event) => progress.push(event);

        const result = await runner.runTask(input);

        expect(result).toMatchObject({
          result_kind: "finished",
          outcome: "completed",
          checks: "passed",
          docs: "updated",
          changed_paths: ["implementation.md"],
          promotion: {
            status: "promoted",
          },
        });
        expect(result.summary).toContain("Implemented after no-candidate feedback.");
        expect(readFileSync(join(workspace.root, "implementation.md"), "utf8")).toBe(
          "implemented after no-diff retry\n",
        );
        expect(progress).toEqual(
          expect.arrayContaining([
            {
              stage: "self_correction",
              summary: "retrying task implementation after pipeline feedback.",
            },
          ]),
        );
        const capturedPrompts = readFileSync(capturePath, "utf8");
        expect(capturedPrompts.match(/FAQ 1: How do I create an account\?/gu)).toHaveLength(2);
        expect(capturedPrompts.match(/FAQ 3: How can I cancel my subscription\?/gu)).toHaveLength(
          2,
        );
      } finally {
        fake.cleanup();
        rmSync(captureRoot, { recursive: true, force: true });
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it.each([undefined, 900_000])(
    "preserves the full Task execution and result budget (override %s)",
    async (turnTimeoutMs) => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const fake = fakeSuccessfulRunAppServer();
      const budgets: number[] = [];
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          credentialLease: async (maximumDurationMs, invoke) => {
            budgets.push(maximumDurationMs);
            return invoke("sk-test-secret-value");
          },
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          ...(turnTimeoutMs === undefined ? {} : { turnTimeoutMs }),
          baseEnv: { PATH: process.env.PATH, HOME: process.env.HOME },
        });
        expect(await runner.runTask(runInput())).toMatchObject({ result_kind: "finished" });
        // Both Execute and Finalize must retain the documented twenty-minute
        // default (plus bounded setup), not an outer ten-minute Procedure cap.
        expect(budgets).toHaveLength(2);
        for (const budget of budgets) {
          expect(budget).toBeGreaterThan(turnTimeoutMs ?? 3_600_000);
          expect(budget).toBeLessThanOrEqual((turnTimeoutMs ?? 3_600_000) + 120_000);
        }
      } finally {
        fake.cleanup();
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "does not repeat a task turn when a provider timeout leaves its state unknown",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const captureRoot = mkdtempSync(join(tmpdir(), "tutti-provider-retry-prompt-"));
      const capturePath = join(captureRoot, "prompts.txt");
      const fake = fakeTimeoutThenSuccessfulRunAppServer(capturePath);
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          turnTimeoutMs: 25,
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });

        const progress: Array<{ stage: string; summary: string }> = [];
        const input = runInput();
        input.recent_references = recentReferences();
        input.on_stage = (event) => progress.push(event);

        const result = await runner.runTask(input);

        expect(result).toMatchObject({
          result_kind: "failed",
          error_code: "codex_app_server_turn_state_unknown",
          failure: { code: "provider_turn_timeout", phase: "executing" },
          retryable: false,
        });
        expect(existsSync(join(workspace.root, "implementation.md"))).toBe(false);
        expect(progress.some((event) => event.stage === "provider_retry")).toBe(false);
        expect(progress.some((event) => event.stage === "self_correction")).toBe(false);
        const capturedPrompts = readFileSync(capturePath, "utf8");
        expect(capturedPrompts.match(/docs\/reference\/files\/schedule\.xlsx/gu)).toHaveLength(1);
        expect(capturedPrompts.match(/FAQ 1: How do I create an account\?/gu)).toHaveLength(1);
        expect(capturedPrompts.match(/FAQ 3: How can I cancel my subscription\?/gu)).toHaveLength(
          1,
        );
      } finally {
        fake.cleanup();
        rmSync(captureRoot, { recursive: true, force: true });
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "retries only the same business turn when the provider fails before turn start",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const captureRoot = mkdtempSync(join(tmpdir(), "tutti-provider-safe-retry-prompt-"));
      const capturePath = join(captureRoot, "prompts.txt");
      const fake = fakePreTurnTimeoutThenSuccessfulRunAppServer(capturePath);
      try {
        const progress: Array<{ stage: string; summary: string }> = [];
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          // The first thread intentionally never replies; keep that timeout test
          // without also imposing a 500 ms startup deadline on healthy child processes.
          requestTimeoutMs: 2_000,
          artifactApplicabilityJudge: () =>
            Promise.resolve({ decision: "not_applicable", reason: "No browser surface." }),
          baseEnv: { PATH: process.env.PATH, HOME: process.env.HOME },
        });
        const input = runInput();
        input.on_stage = (event) => progress.push(event);

        const result = await runner.runTask(input);

        expect(result, JSON.stringify({ result, progress })).toMatchObject({
          result_kind: "finished",
          outcome: "completed",
          changed_paths: ["implementation.md"],
        });
        expect(readFileSync(join(workspace.root, "implementation.md"), "utf8")).toBe(
          "implemented after safe retry\n",
        );
        expect(progress).toContainEqual({
          stage: "provider_retry",
          summary: "retrying the Codex connection before the task turn started.",
        });
        const capturedPrompts = readFileSync(capturePath, "utf8");
        expect(
          capturedPrompts.match(/Create implementation\.md with a short note\./gu),
        ).toHaveLength(1);
        expect(capturedPrompts.match(/Prepare the result for the work above/gu)).toHaveLength(1);
      } finally {
        fake.cleanup();
        rmSync(captureRoot, { recursive: true, force: true });
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "does not require documentation work for code-only promoted changes",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const fake = fakeSuccessfulRunAppServerWithSummary(
        "Implemented the code path.",
        "implementation.js",
      );
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          artifactApplicabilityJudge: () =>
            Promise.resolve({
              decision: "not_applicable",
              reason: "The candidate changes an internal code path without a browser entry.",
            }),
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });

        const result = await runner.runTask(runInput());

        expect(result).toMatchObject({
          result_kind: "finished",
          outcome: "completed",
          checks: "passed",
          docs: "not_checked",
          changed_paths: ["implementation.js"],
          promotion: {
            status: "promoted",
            summary: "Accepted checkpoint created after validation and checks.",
          },
        });
        expect(existsSync(join(workspace.root, "implementation.js"))).toBe(true);
      } finally {
        fake.cleanup();
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "fails closed when the Artifact applicability judge exhausts its internal retry",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const fake = fakeSuccessfulRunAppServerWithSummary(
        "Implemented an internal code path.",
        "implementation.js",
      );
      try {
        let judgeCalls = 0;
        const progress: Array<{ stage: string; summary: string }> = [];
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          artifactApplicabilityJudge: () => {
            judgeCalls += 1;
            return Promise.reject(
              Object.assign(new Error(`provider unavailable at ${workspace.root}`), {
                retryable: true,
              }),
            );
          },
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });
        const input = runInput();
        input.on_stage = (event) => progress.push(event);

        const result = await runner.runTask(input);

        expect(result).toMatchObject({
          result_kind: "failed",
          error_code: "artifact_applicability_failed",
          retryable: false,
          changed_paths: ["implementation.js"],
          promotion: {
            status: "not_attempted",
            reason_code: "artifact_applicability_failed",
          },
        });
        expect(judgeCalls).toBe(2);
        expect(existsSync(join(workspace.root, "implementation.js"))).toBe(true);
        expect(JSON.stringify(result)).not.toContain(workspace.root);
        expect(progress.some((event) => event.stage === "self_correction")).toBe(false);
        expect(progress.some((event) => event.stage === "checks")).toBe(false);
      } finally {
        fake.cleanup();
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "self-corrects failed checks before creating the accepted checkpoint",
    async () => {
      const workspace = createWorkspace({
        testScript:
          'node -e "const fs=require(\\"fs\\"); process.exit(fs.readFileSync(\\"implementation.md\\", \\"utf8\\").includes(\\"fixed\\") ? 0 : 1)"',
      });
      const fake = fakeSelfCorrectingRunAppServer();
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });

        const progress: Array<{ stage: string; summary: string }> = [];
        const input = runInput();
        input.on_stage = (event) => progress.push(event);

        const result = await runner.runTask(input);

        expect(result).toMatchObject({
          result_kind: "finished",
          outcome: "completed",
          checks: "passed",
          docs: "updated",
          changed_paths: ["implementation.md"],
          promotion: {
            status: "promoted",
          },
        });
        expect(result.summary).toContain("Fixed the candidate after checks feedback.");
        expect(readFileSync(join(workspace.root, "implementation.md"), "utf8")).toBe("fixed\n");
        expect(progress).toEqual(
          expect.arrayContaining([
            {
              stage: "self_correction",
              summary: "retrying task implementation after pipeline feedback.",
            },
          ]),
        );
      } finally {
        fake.cleanup();
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "self-corrects missing and invalid Artifact candidates before checks and acceptance",
    async () => {
      for (const [initialFailure, reasonCode] of [
        ["missing", "artifact_manifest_missing"],
        ["invalid", "artifact_manifest_invalid"],
      ] as const) {
        const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
        const captureRoot = mkdtempSync(join(tmpdir(), "tutti-artifact-correction-"));
        const correctionPromptPath = join(captureRoot, "prompt.txt");
        const fake = fakeArtifactSelfCorrectingRunAppServer(initialFailure, correctionPromptPath);
        try {
          const runner = createOpenAiRunPipelineRunner({
            config: providerConfig(),
            apiKey: "sk-test-secret-value",
            workspaceRoot: workspace.root,
            codexCommand: fake.command,
            baseEnv: {
              PATH: process.env.PATH,
              HOME: process.env.HOME,
            },
          });
          const progress: Array<{ stage: string; summary: string }> = [];
          const input = runInput();
          input.task.title = "Build a browser page";
          input.task_detail.detail.contract.goal = "Create a browser-viewable landing page.";
          input.task_detail.detail.contract.scope = ["index.html", "Artifact preview"];
          input.recent_references = recentReferences();
          input.on_stage = (event) => progress.push(event);

          const result = await runner.runTask(input);

          expect(result).toMatchObject({
            result_kind: "finished",
            outcome: "completed",
            checks: "passed",
            changed_paths: ["index.html", "tutti.artifact.json"],
            promotion: { status: "promoted" },
          });
          expect(readFileSync(join(workspace.root, "index.html"), "utf8")).toContain(
            "Artifact ready",
          );
          const manifest = JSON.parse(
            readFileSync(join(workspace.root, "tutti.artifact.json"), "utf8"),
          ) as { artifact: { kind: string; network: boolean } };
          expect(manifest.artifact).toMatchObject({ kind: "static", network: false });
          const correctionPrompt = readFileSync(correctionPromptPath, "utf8");
          expect(correctionPrompt).toContain(reasonCode);
          expect(correctionPrompt).toContain('"diagnostic"');
          expect(correctionPrompt).toContain('"promotion_failure": null');
          expect(correctionPrompt).toContain('"recent_references"');
          expect(correctionPrompt).toContain("docs/reference/files/schedule.xlsx");
          expect(correctionPrompt).toContain(
            initialFailure === "missing"
              ? "tutti.artifact.json was not found"
              : "server artifact cwd is required",
          );
          expect(progress).toEqual(
            expect.arrayContaining([
              {
                stage: "artifact_candidate_validate",
                summary: "validating the candidate Artifact preview.",
              },
              {
                stage: "self_correction",
                summary: "retrying task implementation after pipeline feedback.",
              },
            ]),
          );
        } finally {
          fake.cleanup();
          rmSync(captureRoot, { recursive: true, force: true });
          workspace.cleanup();
        }
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "removes task-run validation caveats from successful summaries without adding structured status",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const fake = fakeSuccessfulRunAppServerWithSummary(
        "Implemented the note. Local validation commands were unavailable. Tenso checks still need to run.",
      );
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });

        const result = await runner.runTask(runInput());

        expect(result).toMatchObject({
          result_kind: "finished",
          outcome: "completed",
          checks: "passed",
          promotion: {
            status: "promoted",
          },
        });
        expect(result.summary).toBe("Implemented the note.");
        expect(result.summary).not.toContain("Checks passed");
        expect(result.summary).not.toContain("Promotion complete");
        expect(result.summary).not.toContain("validation commands were unavailable");
        expect(result.summary).not.toContain("Tenso checks still need to run");
      } finally {
        fake.cleanup();
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "creates an accepted checkpoint after an ordinary mainline commit",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const fake = fakeSuccessfulRunAppServerAdvancingMainline(workspace.root);
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });

        const result = await runner.runTask(runInput());

        expect(result).toMatchObject({
          result_kind: "finished",
          outcome: "completed",
          checks: "passed",
          docs: "updated",
          changed_paths: ["implementation.md"],
          promotion: {
            status: "promoted",
            summary: "Accepted checkpoint created after validation and checks.",
          },
        });
        expect(result.summary).toBe("Implemented the note.");
        expect(result.summary).not.toContain("Promotion reconciled");
        expect(readFileSync(join(workspace.root, "mainline-note.md"), "utf8")).toBe(
          "mainline advanced\n",
        );
        expect(readFileSync(join(workspace.root, "implementation.md"), "utf8")).toBe(
          "implemented\n",
        );
        expect(git(["rev-parse", "--verify", "HEAD"], workspace.root)).toBe(
          result.result_kind === "finished" ? result.promotion?.commit_oid : undefined,
        );
      } finally {
        fake.cleanup();
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "keeps an invalid persistent Artifact candidate after self-correction is exhausted",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const fake = fakeRunAdvancingMainlineWithInvalidArtifact(workspace.root);
      try {
        const progress: Array<{ stage: string; summary: string }> = [];
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });
        const input = runInput();
        input.on_stage = (event) => progress.push(event);

        const result = await runner.runTask(input);

        expect(result).toMatchObject({
          result_kind: "failed",
          error_code: "artifact_manifest_invalid",
          retryable: false,
          promotion: {
            status: "not_attempted",
            reason_code: "artifact_manifest_invalid",
          },
        });
        expect(result.summary).toContain("Self-correction retry limit reached");
        expect(existsSync(join(workspace.root, "implementation.md"))).toBe(true);
        expect(existsSync(join(workspace.root, "tutti.artifact.json"))).toBe(true);
        expect(progress).toContainEqual({
          stage: "artifact_candidate_validate",
          summary: "validating the candidate Artifact preview.",
        });
        expect(progress.some((event) => event.stage === "self_correction")).toBe(true);
      } finally {
        fake.cleanup();
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "returns needs-human without checks or an accepted checkpoint",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(1)"' });
      const fake = fakeNeedsHumanRunAppServer();
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });

        const before = git(["rev-parse", "--verify", "HEAD"], workspace.root);
        const result = await runner.runTask(runInput());
        const after = git(["rev-parse", "--verify", "HEAD"], workspace.root);

        expect(result).toMatchObject({
          result_kind: "needs_human",
          summary: "One product decision is required.",
          clarification_request_payload: {
            title: "Choose a direction",
            summary: "One product decision is required.",
            request: "Should the task use approach A or approach B?",
          },
          changed_paths: [],
        });
        expect(after).toBe(before);
      } finally {
        fake.cleanup();
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "returns a non-retryable schema error when the provider rejects task-run output schema",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const fake = fakeSchemaFailureRunAppServer();
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });

        const result = await runner.runTask(runInput());

        expect(result).toMatchObject({
          result_kind: "failed",
          error_code: "codex_app_server_output_schema_invalid",
          failure: { code: "provider_schema_invalid", phase: "executing" },
          retryable: false,
        });
        expect(result.summary).toContain("result format");
        expect(result.summary).toContain("support");
        expect(result.summary).not.toContain("Provider execution failed");
      } finally {
        fake.cleanup();
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it.each([
    [
      { code: "insufficient_quota", message: "private upstream detail" },
      "provider_quota_or_billing_required",
    ],
    [
      {
        codexErrorInfo: "other",
        message: JSON.stringify({
          error: {
            type: "invalid_request_error",
            code: "400001",
            message: "private upstream detail",
          },
        }),
      },
      "provider_request_rejected",
    ],
    [
      {
        codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 503 } },
        message: "private upstream detail",
      },
      "provider_service_unavailable",
    ],
    [
      {
        codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 413 } },
        message: "private upstream detail",
      },
      "provider_request_too_large",
    ],
  ] as const)(
    "projects bounded provider facts while preserving the Retry error code (%j)",
    async (error, code) => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const fake = fakeSchemaFailureRunAppServer(error);
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          baseEnv: { PATH: process.env.PATH, HOME: process.env.HOME },
        });
        const result = await runner.runTask(runInput());
        expect(result).toMatchObject({
          result_kind: "failed",
          error_code: "codex_app_server_turn_failed",
          retryable: false,
          failure: { code, phase: "executing" },
        });
        expect(JSON.stringify(result)).not.toContain("private upstream detail");
        expect(JSON.stringify(result)).not.toContain("sk-test-secret-value");
      } finally {
        fake.cleanup();
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "records failed checks without promoting",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(1)"' });
      const fake = fakeSuccessfulRunAppServer();
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });

        const before = git(["rev-parse", "--verify", "HEAD"], workspace.root);
        const result = await runner.runTask(runInput());
        const after = git(["rev-parse", "--verify", "HEAD"], workspace.root);

        expect(result).toMatchObject({
          result_kind: "finished",
          outcome: "failed",
          checks: "failed",
          failure: { code: "checks_failed", phase: "validating" },
          docs: "updated",
          changed_paths: ["implementation.md"],
          promotion: {
            status: "not_attempted",
            reason_code: "checks_failed",
          },
        });
        expect(after).toBe(before);
        expect(existsSync(join(workspace.root, "implementation.md"))).toBe(true);
      } finally {
        fake.cleanup();
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "accepts successful Artifact preview output as part of the final live workspace state",
    async () => {
      const workspace = createWorkspace({ testScript: 'node -e "process.exit(0)"' });
      const fake = fakeSuccessfulRunAppServer();
      const manifest = {
        version: 1 as const,
        artifact: {
          title: "Generated preview",
          kind: "server" as const,
          cwd: ".",
          entry: "/",
          network: false,
        },
      };
      writeFileSync(
        join(workspace.root, "tutti.artifact.json"),
        `${JSON.stringify(manifest)}\n`,
        "utf8",
      );
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          artifactApplicabilityJudge: () =>
            Promise.resolve({
              decision: "artifact_required",
              reason: "The candidate declares a browser-viewable server Artifact.",
            }),
          validateArtifactCandidate: ({ repoRoot }) => {
            writeFileSync(join(repoRoot, "generated-by-preview.txt"), "generated\n", "utf8");
            return Promise.resolve({
              status: "valid",
              declaration: {
                manifest,
                runtime: {
                  kind: "server",
                  cwd_path: "",
                  entry_path: "/",
                },
              },
            });
          },
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });

        const result = await runner.runTask(runInput());

        expect(result).toMatchObject({
          result_kind: "finished",
          outcome: "completed",
          checks: "passed",
          changed_paths: ["generated-by-preview.txt", "implementation.md", "tutti.artifact.json"],
          promotion: { status: "promoted" },
        });
        expect(git(["show", "HEAD:generated-by-preview.txt"], workspace.root)).toBe("generated");
      } finally {
        fake.cleanup();
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "accepts successful check output as part of the final live workspace state",
    async () => {
      const workspace = createWorkspace({
        testScript:
          'node -e "require(\\"fs\\").appendFileSync(\\"generated.txt\\", \\"generated\\\\n\\")"',
      });
      const fake = fakeSuccessfulRunAppServer();
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          artifactApplicabilityJudge: () =>
            Promise.resolve({
              decision: "not_applicable",
              reason: "The candidate has no browser-viewable entry.",
            }),
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });

        const before = git(["rev-parse", "--verify", "HEAD"], workspace.root);
        const result = await runner.runTask(runInput());
        const after = git(["rev-parse", "--verify", "HEAD"], workspace.root);

        expect(result).toMatchObject({
          result_kind: "finished",
          outcome: "completed",
          checks: "passed",
          changed_paths: ["generated.txt", "implementation.md"],
          promotion: {
            status: "promoted",
          },
        });
        expect(after).not.toBe(before);
        expect(existsSync(join(workspace.root, "generated.txt"))).toBe(true);
        expect(existsSync(join(workspace.root, "implementation.md"))).toBe(true);
        expect(git(["show", "HEAD:generated.txt"], workspace.root)).toBe("generated");
      } finally {
        fake.cleanup();
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "does not create an empty checkpoint when successful checks remove all candidate changes",
    async () => {
      const workspace = createWorkspace({
        testScript: "node -e \"require('fs').rmSync('implementation.md')\"",
      });
      const fake = fakeSuccessfulRunAppServer();
      try {
        const runner = createOpenAiRunPipelineRunner({
          config: providerConfig(),
          apiKey: "sk-test-secret-value",
          workspaceRoot: workspace.root,
          codexCommand: fake.command,
          baseEnv: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });

        const input = runInput();
        const before = git(["rev-parse", "--verify", "HEAD"], workspace.root);
        const result = await runner.runTask(input);
        const after = git(["rev-parse", "--verify", "HEAD"], workspace.root);

        expect(result).toMatchObject({
          result_kind: "finished",
          outcome: "failed",
          checks: "passed",
          changed_paths: [],
          promotion: {
            status: "not_attempted",
            reason_code: "no_candidate_changes",
          },
        });
        expect(result.summary).toContain("Self-correction retry limit reached");
        expect(after).toBe(before);
        expect(git(["tag", "--list", `tutti/accepted/${input.activity_ref}`], workspace.root)).toBe(
          "",
        );
      } finally {
        fake.cleanup();
        workspace.cleanup();
      }
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );
});
