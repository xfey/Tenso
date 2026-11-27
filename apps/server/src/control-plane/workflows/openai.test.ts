import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createActivityRef, createProjectId, createWorkflowInvocationRef } from "@tutti/shared/ids";
import { describe, expect, it, vi } from "vitest";
// Workflow fixtures emulate JSON-RPC only; native loading is checked with the pinned binary.
vi.mock("../../providers/openai/app-server/skill-discovery.js", () => ({
  discoverCodexAppServerSkills: vi.fn(),
}));

import type { OpenAiStructuredOutputClient } from "../../providers/openai/sdk-procedure-runner.js";
import { buildTaskCompilePromptInput, createOpenAiProcedureWorkflowRunner } from "./openai.js";

const FAKE_APP_SERVER_TEST_TIMEOUT_MS = 20_000;

function createFakeAppServer(scriptBody: string): { command: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "tutti-fake-workflow-app-server-"));
  const command = join(root, "fake-codex.cjs");
  writeFileSync(command, `#!/usr/bin/env node\n${scriptBody}`, { mode: 0o700 });
  chmodSync(command, 0o700);

  return {
    command,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function createBuiltInSkillsRoot(names: string[]): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "tutti-workflow-built-in-skills-"));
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

function withGitWorkspace<T>(fn: (workspaceRoot: string) => Promise<T>): Promise<T> {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "tutti-workflow-repo-"));
  execFileSync("git", ["init", "-b", "tutti/mainline"], { cwd: workspaceRoot });

  return fn(workspaceRoot).finally(() => {
    rmSync(workspaceRoot, { recursive: true, force: true });
  });
}

const unusedSdkClient: OpenAiStructuredOutputClient = {
  responses: {
    create: () => Promise.reject(new Error("SDK structured output should not be called")),
  },
};

describe("OpenAI Procedure workflow runner", () => {
  it("maps every ordered task_compile clarification round into provider context", () => {
    expect(
      buildTaskCompilePromptInput({
        workflow_ref: createWorkflowInvocationRef(),
        scratchpad: {
          topic: "B project",
          background_summary: "B is pinned.",
          current_consensus: [],
          open_questions: [],
          task_changes: ["Build B"],
        },
        source_messages: [
          {
            role: "human",
            author_display_name: "Ada",
            text: "FAQ 1: Account setup\nFAQ 2: Billing\nFAQ 4: Support\nFAQ 5: Privacy",
          },
        ],
        worklist: { modules: [] },
        clarification_rounds: [
          {
            request_payload: {
              title: "Region",
              summary: "Choose a region.",
              request: "Which region?",
            },
            answer_messages: [{ role: "human", author_display_name: "Ada", text: "China." }],
          },
          {
            request_payload: {
              summary: "Choose metrics.",
              request: "Which metrics?",
            },
            answer_messages: [{ role: "human", text: "Win rate and pick rate." }],
          },
        ],
      }),
    ).toMatchObject({
      scratchpad: { topic: "B project" },
      source_messages: [
        {
          role: "human",
          author_display_name: "Ada",
          text: "FAQ 1: Account setup\nFAQ 2: Billing\nFAQ 4: Support\nFAQ 5: Privacy",
        },
      ],
      clarification_rounds: [
        {
          request: { title: "Region", summary: "Choose a region.", request: "Which region?" },
          answer_messages: [{ role: "human", author_display_name: "Ada", text: "China." }],
        },
        {
          request: { summary: "Choose metrics.", request: "Which metrics?" },
          answer_messages: [{ role: "human", text: "Win rate and pick rate." }],
        },
      ],
    });
  });

  it("keeps recent task_compile references compact and preserves terminal summaries", () => {
    const promptInput = buildTaskCompilePromptInput({
      workflow_ref: createWorkflowInvocationRef(),
      scratchpad: {
        topic: "Community event",
        background_summary: "Use the uploaded planning files.",
        current_consensus: [],
        open_questions: [],
        task_changes: ["Build the event site"],
      },
      source_messages: [],
      worklist: { modules: [] },
      recent_references: [
        {
          path: "docs/reference/files/schedule.xlsx",
          name: "schedule.xlsx",
          summary: { status: "available", text: "The workbook defines the schedule." },
        },
        {
          path: "docs/reference/files/venue.bin",
          name: "venue.bin",
          summary: { status: "unavailable", reason: "unsupported_binary" },
        },
      ],
    });

    expect(promptInput.recent_references).toEqual([
      {
        path: "docs/reference/files/schedule.xlsx",
        name: "schedule.xlsx",
        summary: { status: "available", text: "The workbook defines the schedule." },
      },
      {
        path: "docs/reference/files/venue.bin",
        name: "venue.bin",
        summary: { status: "unavailable", reason: "unsupported_binary" },
      },
    ]);
    expect(JSON.stringify(promptInput)).not.toContain("blob_oid");
    expect(JSON.stringify(promptInput)).not.toContain("message_id");
    expect(JSON.stringify(promptInput)).not.toContain("workflow_ref");
  });

  it("runs scratchpad_refresh through SDK structured output and unwraps the provider result", async () => {
    const calls: unknown[] = [];
    const recordedUsages: unknown[] = [];
    const workflowRef = createWorkflowInvocationRef();
    const activityRef = createActivityRef();
    const runner = createOpenAiProcedureWorkflowRunner({
      client: {
        responses: {
          create: (body) => {
            calls.push(body);
            return Promise.resolve({
              output_text: JSON.stringify({
                result: {
                  decision: "ready",
                  scratchpad_snapshot: {
                    topic: "First screen",
                    background_summary: "The team is discussing the first usable screen.",
                    current_consensus: ["Start with the web workspace"],
                    open_questions: [],
                    task_changes: ["Build the first usable screen."],
                  },
                },
              }),
              usage: {
                input_tokens: 10,
                input_tokens_details: { cached_tokens: 2 },
                output_tokens: 5,
                output_tokens_details: { reasoning_tokens: 1 },
                total_tokens: 15,
              },
            });
          },
        },
      },
      config: {
        default_model: "gpt-5.5",
      },
      recordUsage: (usage) => {
        recordedUsages.push(usage);
      },
    });

    const output = await runner.runScratchpadRefresh(
      {
        worklist: { modules: [] },
        messages: [
          {
            role: "human",
            author_display_name: "Ada",
            text: "Let's build the first screen.",
          },
        ],
      },
      { workflow_ref: workflowRef, activity_ref: activityRef },
    );

    expect(output).toMatchObject({
      decision: "ready",
      scratchpad_snapshot: {
        topic: "First screen",
        task_changes: ["Build the first usable screen."],
      },
    });
    expect(calls).toHaveLength(1);
    const call = calls[0] as {
      text: {
        format: {
          name: string;
          strict: boolean;
          schema: {
            type: string;
            required: string[];
            properties: { result: { anyOf: unknown[] } };
          };
        };
      };
    };
    expect(call.text.format.name).toBe("scratchpad_refresh_output");
    expect(call.text.format.strict).toBe(true);
    expect(call.text.format.schema.type).toBe("object");
    expect(call.text.format.schema.required).toEqual(["result"]);
    expect(call.text.format.schema.properties.result.anyOf).toHaveLength(2);
    expect(recordedUsages).toEqual([
      expect.objectContaining({
        provider: "openai",
        source: "scratchpad_refresh",
        model: "gpt-5.5",
        workflow_ref: workflowRef,
        activity_ref: activityRef,
        usage: {
          input_tokens: 10,
          cached_input_tokens: 2,
          output_tokens: 5,
          reasoning_output_tokens: 1,
          total_tokens: 15,
        },
      }),
    ]);
  });

  it("runs project_brief_refresh through SDK structured output", async () => {
    const calls: unknown[] = [];
    const recordedUsages: unknown[] = [];
    const workflowRef = createWorkflowInvocationRef();
    const activityRef = createActivityRef();
    const runner = createOpenAiProcedureWorkflowRunner({
      client: {
        responses: {
          create: (body) => {
            calls.push(body);
            return Promise.resolve({
              output_text: JSON.stringify({
                product_summary: "A collaboration workspace for small teams.",
                tech_summary: "React and Fastify with SQLite.",
                structure_summary: "Web code lives under apps/web.",
                principles_summary: "Reuse existing boundaries.",
              }),
              usage: {
                input_tokens: 12,
                input_tokens_details: { cached_tokens: 3 },
                output_tokens: 8,
                output_tokens_details: { reasoning_tokens: 2 },
                total_tokens: 20,
              },
            });
          },
        },
      },
      config: {
        default_model: "gpt-5.5",
      },
      recordUsage: (usage) => {
        recordedUsages.push(usage);
      },
    });

    const output = await runner.runProjectBriefRefresh?.(
      {
        docs: [
          {
            doc_key: "product",
            path: "product.md",
            status: "available",
            content: "# Product\n\n## Purpose\nA collaboration workspace.",
          },
        ],
      },
      { workflow_ref: workflowRef, activity_ref: activityRef },
    );

    expect(output?.product_summary).toBe("A collaboration workspace for small teams.");
    expect(output?.principles_summary).toBe("Reuse existing boundaries.");
    expect(calls).toHaveLength(1);
    const call = calls[0] as {
      text: {
        format: {
          name: string;
          strict: boolean;
          schema: {
            type: string;
            required: string[];
          };
        };
      };
    };
    expect(call.text.format.name).toBe("project_brief_refresh_output");
    expect(call.text.format.strict).toBe(true);
    expect(call.text.format.schema.type).toBe("object");
    expect(call.text.format.schema.required).toEqual([
      "product_summary",
      "tech_summary",
      "structure_summary",
      "principles_summary",
    ]);
    expect(recordedUsages).toEqual([
      expect.objectContaining({
        provider: "openai",
        source: "project_brief_refresh",
        model: "gpt-5.5",
        workflow_ref: workflowRef,
        activity_ref: activityRef,
        usage: {
          input_tokens: 12,
          cached_input_tokens: 3,
          output_tokens: 8,
          reasoning_output_tokens: 2,
          total_tokens: 20,
        },
      }),
    ]);
  });

  it("requires Codex app-server read-only for task_compile", async () => {
    let sdkCalls = 0;
    const runner = createOpenAiProcedureWorkflowRunner({
      client: {
        responses: {
          create: () => {
            sdkCalls += 1;
            return Promise.reject(new Error("SDK structured output should not be called"));
          },
        },
      },
      config: {
        default_model: "gpt-5.5",
      },
    });

    await expect(
      runner.runTaskCompile({
        workflow_ref: createWorkflowInvocationRef(),
        scratchpad: {
          topic: "Build UI",
          background_summary: "Need a first UI slice.",
          current_consensus: ["Start with the web app"],
          open_questions: [],
          task_changes: ["Build UI"],
        },
        source_messages: [],
        worklist: { modules: [] },
      }),
    ).rejects.toThrow("Codex app-server read-only Procedure adapter is not configured");
    expect(sdkCalls).toBe(0);
  });

  it(
    "runs task_compile through Codex app-server read-only when configured",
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
            else if (message.method === "thread/start") {
              const ok =
                message.params.config.web_search === "disabled" &&
                message.params.sandbox === "read-only";
              write({ id: message.id, result: { thread: { id: ok ? "thread_fake" : "thread_bad" } } });
            } else if (message.method === "turn/start") {
              const input = message.params.input;
              const ok =
                message.params.threadId === "thread_fake" &&
                message.params.sandboxPolicy.type === "readOnly" &&
                message.params.sandboxPolicy.networkAccess === false &&
                input.length === 5 &&
                input[0].type === "skill" &&
                input[0].name === "read-project-docs" &&
                input[1].type === "skill" &&
                input[1].name === "read-worklist" &&
                input[2].type === "skill" &&
                input[2].name === "read-references" &&
                input[3].type === "text" &&
                input[3].text.includes("Allowed scopes: project-docs:list, project-docs:read, worklist:read, task:read, references:list, references:read") &&
                input[4].type === "text" &&
                input[4].text.includes("task_compile") &&
                input[4].text.includes("read-project-docs") &&
                input[4].text.includes("read-worklist") &&
                input[4].text.includes("read-references") &&
                input[4].text.includes("Exact FAQ source copy") &&
                !input[4].text.includes("context_entry_json") &&
                !input[4].text.includes("workflow_ref") &&
                !input[4].text.includes("\\"id\\": \\"current\\"") &&
                !input[4].text.includes("\\"state\\": \\"ready\\"") &&
                !input[4].text.includes("\\"order\\"") &&
                !input[4].text.includes("\\"created_at\\"");
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              const output = ok
                ? "{\\"result\\":{\\"proposal\\":{\\"modules\\":[{\\"temp_key\\":\\"frontend\\",\\"name\\":\\"Frontend\\"}],\\"tasks\\":[{\\"module_ref\\":{\\"kind\\":\\"new\\",\\"key\\":\\"frontend\\"},\\"title\\":\\"Build UI\\",\\"goal\\":\\"Build the first UI slice.\\",\\"scope\\":[\\"apps/web\\",\\"Follow Project Docs\\",\\"UI renders the first slice\\"]}]}}}"
                : "{\\"result\\":{\\"proposal\\":{\\"modules\\":[],\\"tasks\\":[]}}}";
              write({ method: "item/agentMessage/delta", params: { delta: output } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);
        const issued: Array<{ selectionName: string; scopes: string[] }> = [];

        try {
          const runner = createOpenAiProcedureWorkflowRunner({
            client: unusedSdkClient,
            config: {
              default_model: "gpt-5.5",
            },
            readOnlyAppServer: {
              apiKey: "sk-test-secret-value",
              workspaceRoot,
              codexCommand: fake.command,
              builtInSkillsRoot: builtIn.root,
              requestTimeoutMs: 10_000,
              turnTimeoutMs: 10_000,
              baseEnv: {
                PATH: process.env.PATH,
                HOME: process.env.HOME,
              },
              agentContext: {
                baseUrl: "http://127.0.0.1:4371/internal/agent-context",
                issueToken: (input) => {
                  issued.push(input);
                  return { token: "agctx_task_compile" };
                },
              },
            },
          });

          const output = await runner.runTaskCompile({
            workflow_ref: createWorkflowInvocationRef(),
            scratchpad: {
              topic: "Build UI",
              background_summary: "Need a first UI slice.",
              current_consensus: ["Start with the web app"],
              open_questions: [],
              task_changes: ["Build UI"],
            },
            source_messages: [
              {
                role: "human",
                author_display_name: "Ada",
                text: "Exact FAQ source copy",
              },
            ],
            worklist: { modules: [] },
          });

          expect(output).toMatchObject({
            decision: "ready",
            proposal: {
              modules: [{ temp_key: "frontend", name: "Frontend" }],
              tasks: [
                {
                  title: "Build UI",
                  summary: "Build the first UI slice.",
                  module_temp_key: "frontend",
                  contract: {
                    goal: "Build the first UI slice.",
                    scope: ["apps/web", "Follow Project Docs", "UI renders the first slice"],
                  },
                },
              ],
            },
          });
          expect(issued).toEqual([
            {
              selectionName: "task_compile",
              ttlMs: 130_000,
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
        } finally {
          fake.cleanup();
          builtIn.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "resumes one durable task_compile Thread across clarification and archives the proposal",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        const builtIn = createBuiltInSkillsRoot([
          "read-project-docs",
          "read-worklist",
          "read-references",
        ]);
        const tuttiHome = mkdtempSync(join(tmpdir(), "tutti-workflow-durable-home-"));
        const capturePath = join(tuttiHome, "thread-events.txt");
        const fake = createFakeAppServer(`
        const { appendFileSync } = require("node:fs");
        const capturePath = ${JSON.stringify(capturePath)};
        process.stdin.setEncoding("utf8");
        let buffer = "";
        let resumed = false;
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
              appendFileSync(capturePath, "start:" + message.params.ephemeral + "\\n", "utf8");
              write({ id: message.id, result: { thread: { id: "thread_compile" } } });
            } else if (message.method === "thread/resume") {
              resumed = true;
              appendFileSync(capturePath, "resume:" + message.params.threadId + "\\n", "utf8");
              write({ id: message.id, result: { thread: { id: "thread_compile" } } });
            } else if (message.method === "thread/archive") {
              appendFileSync(capturePath, "archive:" + message.params.threadId + "\\n", "utf8");
              write({ id: message.id, result: {} });
            } else if (message.method === "turn/start") {
              write({ id: message.id, result: { turn: { id: "turn_compile", status: "inProgress" } } });
              const output = resumed
                ? { result: { proposal: { modules: [{ temp_key: "core", name: "Core" }], tasks: [{ module_ref: { kind: "new", key: "core" }, title: "Build UI", goal: "Build the clarified UI.", scope: ["apps/web"] }] } } }
                : { result: { clarification_request_payload: { title: "Choose layout", summary: "A layout decision is required.", request: "Use grid or list?" } } };
              write({ method: "item/agentMessage/delta", params: { delta: JSON.stringify(output) } });
              write({ method: "turn/completed", params: { threadId: "thread_compile", turn: { id: "turn_compile", status: "completed" } } });
            }
          }
        });
      `);
        const workflowRef = createWorkflowInvocationRef();
        const baseInput = {
          workflow_ref: workflowRef,
          scratchpad: {
            topic: "Build UI",
            background_summary: "Need a clarified UI slice.",
            current_consensus: [],
            open_questions: ["Which layout?"],
            task_changes: ["Build UI"],
          },
          source_messages: [],
          worklist: { modules: [] },
        };

        try {
          const runner = createOpenAiProcedureWorkflowRunner({
            client: unusedSdkClient,
            config: {
              default_model: "gpt-5.5",
            },
            readOnlyAppServer: {
              apiKey: "sk-test-secret-value",
              workspaceRoot,
              codexCommand: fake.command,
              builtInSkillsRoot: builtIn.root,
              tuttiHome,
              projectId: createProjectId(),
              requestTimeoutMs: 10_000,
              turnTimeoutMs: 10_000,
              baseEnv: { PATH: process.env.PATH, HOME: process.env.HOME },
            },
          });
          const context = { workflow_ref: workflowRef, activity_ref: createActivityRef() };

          const first = await runner.runTaskCompile(baseInput, context);
          const second = await runner.runTaskCompile(
            {
              ...baseInput,
              clarification_rounds: [
                {
                  request_payload:
                    first.decision === "needs_human"
                      ? first.clarification_request_payload
                      : { summary: "Unexpected", request: "Unexpected" },
                  answer_messages: [{ role: "human", text: "Use grid." }],
                },
              ],
            },
            context,
          );

          expect(first).toMatchObject({ decision: "needs_human" });
          expect(second).toMatchObject({
            decision: "ready",
            proposal: { tasks: [{ title: "Build UI" }] },
          });
          expect(readFileSync(capturePath, "utf8").trim().split("\n")).toEqual([
            "start:false",
            "resume:thread_compile",
            "archive:thread_compile",
          ]);
        } finally {
          fake.cleanup();
          builtIn.cleanup();
          rmSync(tuttiHome, { recursive: true, force: true });
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "runs context_sync with Project Docs, Worklist, and References skills",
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
                input.length === 5 &&
                input[0].type === "skill" &&
                input[0].name === "read-project-docs" &&
                input[1].type === "skill" &&
                input[1].name === "read-worklist" &&
                input[2].type === "skill" &&
                input[2].name === "read-references" &&
                input[3].type === "text" &&
                input[3].text.includes("Allowed scopes: project-docs:list, project-docs:read, worklist:read, task:read, references:list, references:read") &&
                input[4].type === "text" &&
                input[4].text.includes("context_sync") &&
                !input[4].text.includes("worklist_all_tasks_completed") &&
                !input[4].text.includes("workflow_input_json");
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              const output = ok
                ? "{\\"summary\\":\\"Stage docs are current.\\",\\"updates\\":[]}"
                : "{\\"summary\\":\\"Missing expected context.\\",\\"updates\\":[{\\"path\\":\\"tech.md\\",\\"content\\":\\"# Tech\\\\n\\"}]}";
              write({ method: "item/agentMessage/delta", params: { delta: output } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);
        const issued: Array<{ selectionName: string; scopes: string[] }> = [];

        try {
          const runner = createOpenAiProcedureWorkflowRunner({
            client: unusedSdkClient,
            config: {
              default_model: "gpt-5.5",
            },
            readOnlyAppServer: {
              apiKey: "sk-test-secret-value",
              workspaceRoot,
              codexCommand: fake.command,
              builtInSkillsRoot: builtIn.root,
              requestTimeoutMs: 10_000,
              turnTimeoutMs: 10_000,
              baseEnv: {
                PATH: process.env.PATH,
                HOME: process.env.HOME,
              },
              agentContext: {
                baseUrl: "http://127.0.0.1:4371/internal/agent-context",
                issueToken: (input) => {
                  issued.push(input);
                  return { token: "agctx_context_sync" };
                },
              },
            },
          });
          const runContextSync = runner.runContextSync;
          if (runContextSync === undefined) {
            throw new Error("expected context_sync runner");
          }

          const output = await runContextSync({
            workflow_ref: createWorkflowInvocationRef(),
            activity_ref: createActivityRef(),
            trigger: {
              kind: "manual",
            },
          });

          expect(output).toMatchObject({
            summary: "Stage docs are current.",
            updates: [],
          });
          expect(issued).toEqual([
            {
              selectionName: "context_sync",
              ttlMs: 130_000,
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
        } finally {
          fake.cleanup();
          builtIn.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "runs reference_summary_refresh without skills or network",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "docs/reference/files"), { recursive: true });
        writeFileSync(
          join(workspaceRoot, "docs/reference/files/brief.md"),
          "# Brief\n\nThis reference describes the target body.\n",
          "utf8",
        );

        const workspaceRootJson = JSON.stringify(workspaceRoot);
        const fake = createFakeAppServer(`
        const { readdirSync, readFileSync } = require("node:fs");
        const { join } = require("node:path");
        const workspaceRoot = ${workspaceRootJson};
        process.stdin.setEncoding("utf8");
        let buffer = "";
        let threadStartOk = false;
        function write(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
        function scopedReadOk(message) {
          const files = readdirSync(message.params.cwd).sort();
          return (
            message.params.cwd !== workspaceRoot &&
            message.params.cwd.includes("tutti-reference-summary-") &&
            files.length === 1 &&
            files[0] === "target.md" &&
            readFileSync(join(message.params.cwd, "target.md"), "utf8").includes("This reference describes the target body.")
          );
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
            else if (message.method === "thread/start") {
              threadStartOk =
                message.params.config.web_search === "disabled" &&
                message.params.sandbox === "read-only" &&
                scopedReadOk(message);
              write({ id: message.id, result: { thread: { id: threadStartOk ? "thread_fake" : "thread_bad" } } });
            } else if (message.method === "turn/start") {
              const input = message.params.input;
              const ok =
                threadStartOk &&
                message.params.threadId === "thread_fake" &&
                message.params.sandboxPolicy.type === "readOnly" &&
                message.params.sandboxPolicy.networkAccess === false &&
                scopedReadOk(message) &&
                input.length === 1 &&
                input[0].type === "text" &&
                input[0].text.includes("one copied target reference file") &&
                input[0].text.includes('"result"') &&
                !input[0].text.includes("docs/reference/files/brief.md") &&
                !input[0].text.includes("brief.md") &&
                !input[0].text.includes("abcdef") &&
                !input[0].text.includes("text/markdown") &&
                !input[0].text.includes("workflow_ref") &&
                !input[0].text.includes("activity_ref") &&
                !input[0].text.includes("workflow_input_json") &&
                !input[0].text.includes("context_entry_json") &&
                !input[0].text.includes("Allowed scopes:");
              write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
              const output = ok
                ? "{\\"result\\":{\\"summarized\\":{\\"summary\\":\\"Brief captures the reference body.\\"}}}"
                : "{\\"result\\":{\\"unavailable\\":{\\"reason\\":\\"missing expected context\\"}}}";
              write({ method: "item/completed", params: { item: { type: "commandExecution", status: "completed", exitCode: 0 } } });
              write({ method: "item/agentMessage/delta", params: { delta: output } });
              write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
            }
          }
        });
      `);

        try {
          const runner = createOpenAiProcedureWorkflowRunner({
            client: unusedSdkClient,
            config: {
              default_model: "gpt-5.5",
            },
            readOnlyAppServer: {
              apiKey: "sk-test-secret-value",
              workspaceRoot,
              codexCommand: fake.command,
              requestTimeoutMs: 10_000,
              turnTimeoutMs: 10_000,
              baseEnv: {
                PATH: process.env.PATH,
                HOME: process.env.HOME,
              },
            },
          });
          const runReferenceFileSummary = runner.runReferenceFileSummary;
          if (runReferenceFileSummary === undefined) {
            throw new Error("expected reference_summary_refresh runner");
          }

          const output = await runReferenceFileSummary({
            workflow_ref: createWorkflowInvocationRef(),
            activity_ref: createActivityRef(),
            file: {
              path: "docs/reference/files/brief.md",
              name: "brief.md",
              category: "file",
              size_bytes: 128,
              blob_oid: "abcdef",
              media_type: "text/markdown",
            },
          });

          expect(output).toEqual({
            decision: "summarized",
            summary: "Brief captures the reference body.",
            unavailable_reason: "",
            read_paths: ["docs/reference/files/brief.md"],
          });
        } finally {
          fake.cleanup();
        }
      });
    },
    FAKE_APP_SERVER_TEST_TIMEOUT_MS,
  );
});
