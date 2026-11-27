import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import {
  CODEX_APP_SERVER_COMMAND,
  CODEX_APP_SERVER_ENTRYPOINT,
  CODEX_NO_WRITE_SMOKE_OUTPUT_SCHEMA,
  buildCodexAppServerProcessPlan,
  buildCodexCliProcessPlan,
  createCodexAppServerNoWriteSmokePlan,
  createCodexAppServerProcessEnv,
  parseCodexAppServerJsonlMessages,
} from "./codex-app-server.js";

describe("Codex app-server mapping", () => {
  it("builds an app-server stdio process plan without using codex exec", () => {
    const plan = buildCodexAppServerProcessPlan({
      codexHome: "/tmp/tutti-codex-home",
      configOverrides: [{ key: "model_provider", value: '"openai"' }],
    });

    expect(plan.command).toBe(process.execPath);
    expect(plan.args).toEqual([
      CODEX_APP_SERVER_ENTRYPOINT,
      "app-server",
      "--listen",
      "stdio://",
      "--config",
      'model_provider="openai"',
    ]);
    expect(plan.args).not.toContain("exec");
    expect(plan.transport).toEqual({ kind: "stdio", listen_url: "stdio://" });
  });

  it("keeps explicit test commands on the direct Codex argument contract", () => {
    const plan = buildCodexAppServerProcessPlan({
      codexHome: "/tmp/tutti-codex-home",
      codexCommand: "/tmp/fake-codex",
    });

    expect(plan.command).toBe("/tmp/fake-codex");
    expect(plan.args).toEqual(["app-server", "--listen", "stdio://"]);
    expect(plan.args).not.toContain(CODEX_APP_SERVER_ENTRYPOINT);
  });

  it("runs the repository-pinned Codex with the absolute Node executable under a minimal PATH", () => {
    const plan = buildCodexCliProcessPlan({ args: ["--version"] });
    const result = spawnSync(plan.command, plan.args, {
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin" },
      shell: false,
    });

    expect(plan.command).toBe(CODEX_APP_SERVER_COMMAND);
    expect(plan.args[0]).toBe(CODEX_APP_SERVER_ENTRYPOINT);
    expect(result.status).toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain("codex-cli ");
  });

  it("creates a no-write smoke plan as an app-server turn plan", () => {
    const plan = createCodexAppServerNoWriteSmokePlan({
      workingDirectory: "/tmp/tutti-smoke",
      codexHome: "/tmp/tutti-codex-home",
      prompt: "Read without writing and return the required JSON object.",
      clientVersion: "test-version",
    });

    expect(plan.process.command).toBe(process.execPath);
    expect(plan.process.args).toEqual([
      CODEX_APP_SERVER_ENTRYPOINT,
      "app-server",
      "--listen",
      "stdio://",
    ]);
    expect(plan.initialize).toEqual({
      method: "initialize",
      params: {
        clientInfo: {
          name: "tutti_host",
          title: "Tenso Host",
          version: "test-version",
        },
        capabilities: {
          experimentalApi: false,
        },
      },
    });
    expect(plan.initialized).toEqual({ method: "initialized" });
    expect(plan.threadStart).toEqual({
      method: "thread/start",
      params: {
        cwd: "/tmp/tutti-smoke",
        model: "gpt-5.5",
        approvalPolicy: "never",
        sandbox: "read-only",
        ephemeral: true,
        experimentalRawEvents: false,
        persistExtendedHistory: false,
      },
    });
    expect(plan.turnStart).toEqual({
      method: "turn/start",
      threadIdSource: "thread/start.response.thread.id",
      paramsWithoutThreadId: {
        input: [
          {
            type: "text",
            text: "Read without writing and return the required JSON object.",
            text_elements: [],
          },
        ],
        cwd: "/tmp/tutti-smoke",
        model: "gpt-5.5",
        approvalPolicy: "never",
        sandboxPolicy: {
          type: "readOnly",
          networkAccess: true,
        },
        outputSchema: CODEX_NO_WRITE_SMOKE_OUTPUT_SCHEMA,
      },
    });
  });

  it("can explicitly disable network for the no-write smoke plan", () => {
    const plan = createCodexAppServerNoWriteSmokePlan({
      workingDirectory: "/tmp/tutti-smoke",
      codexHome: "/tmp/tutti-codex-home",
      prompt: "Read without writing and return the required JSON object.",
      networkAccess: false,
    });

    expect(plan.turnStart.paramsWithoutThreadId.sandboxPolicy).toMatchObject({
      networkAccess: false,
    });
  });

  it("uses an explicit non-secret app-server process env allowlist", () => {
    expect(
      createCodexAppServerProcessEnv({
        codexHome: "/tmp/tutti-codex-home",
      }),
    ).toEqual({
      CODEX_HOME: "/tmp/tutti-codex-home",
    });
  });

  it("rejects relative runtime paths", () => {
    expect(() =>
      createCodexAppServerNoWriteSmokePlan({
        workingDirectory: "relative-target",
        codexHome: "/tmp/tutti-codex-home",
        prompt: "Read without writing and return the required JSON object.",
      }),
    ).toThrow("workingDirectory must be an absolute path");

    expect(() =>
      createCodexAppServerNoWriteSmokePlan({
        workingDirectory: "/tmp/tutti-smoke",
        codexHome: "relative-codex-home",
        prompt: "Read without writing and return the required JSON object.",
      }),
    ).toThrow("codexHome must be an absolute path");
  });

  it("parses JSONL messages and reports invalid line numbers without echoing raw output", () => {
    expect(parseCodexAppServerJsonlMessages('{"id":1}\n{"method":"turn/completed"}\n')).toEqual([
      { id: 1 },
      { method: "turn/completed" },
    ]);
    expect(() => parseCodexAppServerJsonlMessages('{"id":1}\nnot json')).toThrow("line 2");
  });
});
