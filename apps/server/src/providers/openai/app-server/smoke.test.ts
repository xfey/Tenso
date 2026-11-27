import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  type CodexAppServerSmokeError,
  SMOKE_SENTINEL,
  resolveCodexAppServerSmokeProviderInput,
  runCodexAppServerNoWriteSmoke,
} from "./smoke.js";

const FAKE_APP_SERVER_TEST_TIMEOUT_MS = 20_000;
const FAKE_APP_SERVER_REQUEST_TIMEOUT_MS = 10_000;
const FAKE_APP_SERVER_TURN_TIMEOUT_MS = 10_000;

function createFakeAppServer(scriptBody: string): { command: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "tutti-fake-codex-app-server-"));
  const command = join(root, "fake-codex.cjs");
  writeFileSync(command, `#!/usr/bin/env node\n${scriptBody}`, { mode: 0o700 });
  chmodSync(command, 0o700);

  return {
    command,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

const PASSING_FAKE_APP_SERVER = `
  const expectedSentinel = ${JSON.stringify(SMOKE_SENTINEL)};
  process.stdin.setEncoding("utf8");
  let buffer = "";
  function write(message) {
    process.stdout.write(JSON.stringify(message) + "\\n");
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
      if (message.method === "initialize") {
        write({ id: message.id, result: { userAgent: "fake", codexHome: "/tmp/fake", platformFamily: "unix", platformOs: "linux" } });
      } else if (message.method === "account/login/start") {
        write({ id: message.id, result: { type: "apiKey" } });
      } else if (message.method === "account/read") {
        write({ id: message.id, result: { account: { type: "apiKey" }, requiresOpenaiAuth: false } });
      } else if (message.method === "model/list") {
        write({ id: message.id, result: { data: [{ id: "gpt-5.5" }], nextCursor: null } });
      } else if (message.method === "thread/start") {
        write({ id: message.id, result: { thread: { id: "thread_fake" }, model: "gpt-5.5", modelProvider: "openai" } });
      } else if (message.method === "turn/start") {
        const inputText = (message.params.input || []).map((item) => item.text || "").join("\\n");
        if (!inputText.includes(expectedSentinel)) {
          write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
          write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "failed", error: { message: "smoke prompt did not include sentinel" } } } });
          return;
        }
        write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
        write({ method: "item/agentMessage/delta", params: { delta: "{\\"sentinel\\":\\"" + expectedSentinel + "\\"}" } });
        write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
      }
    }
  });
`;

describe("Codex app-server no-write smoke harness", () => {
  it("validates a custom gateway model by a real turn even when absent from the built-in catalog", async () => {
    const fake = createFakeAppServer(PASSING_FAKE_APP_SERVER);
    try {
      const result = await runCodexAppServerNoWriteSmoke({
        codexCommand: fake.command,
        apiKey: "sk-test-secret-value",
        apiBaseUrl: "https://example.invalid/v1",
        defaultModel: "deepseek-v4-flash",
      });
      expect(result).toMatchObject({
        status: "passed",
        default_model_available: false,
        turn_status: "completed",
      });
      await expect(
        runCodexAppServerNoWriteSmoke({
          codexCommand: fake.command,
          apiKey: "sk-test-secret-value",
          defaultModel: "unknown-official-model",
        }),
      ).rejects.toMatchObject({ code: "model_unavailable" });
    } finally {
      fake.cleanup();
    }
  });
  it("resolves explicit environment provider input without printing or validating the key", () => {
    expect(
      resolveCodexAppServerSmokeProviderInput({
        env: {
          TUTTI_API_KEY: "sk-test-secret-value",
          TUTTI_BASE_URL: "https://example.invalid/v1",
          TUTTI_MODEL: "gpt-5.5",
        },
      }),
    ).toEqual({
      source: "env",
      apiKey: "sk-test-secret-value",
      apiBaseUrl: "https://example.invalid/v1",
      defaultModel: "gpt-5.5",
    });
  });

  it("runs a no-write smoke against a fake app-server transport", async () => {
    const fake = createFakeAppServer(PASSING_FAKE_APP_SERVER);
    try {
      const result = await runCodexAppServerNoWriteSmoke({
        codexCommand: fake.command,
        apiKey: "sk-test-secret-value",
        apiBaseUrl: "https://example.invalid/v1",
        defaultModel: "gpt-5.5",
        baseEnv: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
        },
      });

      expect(result).toMatchObject({
        status: "passed",
        account_type: "apiKey",
        model: "gpt-5.5",
        model_count: 1,
        default_model_available: true,
        turn_status: "completed",
        git_status_clean: true,
        server_request_methods: [],
      });
      expect(JSON.stringify(result)).not.toContain("sk-test-secret-value");
    } finally {
      fake.cleanup();
    }
  }, FAKE_APP_SERVER_TEST_TIMEOUT_MS);

  it("redacts provider secret leakage in smoke output by default", async () => {
    const fake = createFakeAppServer(`
      const expectedSentinel = ${JSON.stringify(SMOKE_SENTINEL)};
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
          if (message.method === "initialize") write({ id: message.id, result: { userAgent: "fake", codexHome: "/tmp/fake", platformFamily: "unix", platformOs: "linux" } });
          else if (message.method === "account/login/start") write({ id: message.id, result: { type: "apiKey" } });
          else if (message.method === "account/read") write({ id: message.id, result: { account: { type: "apiKey" }, requiresOpenaiAuth: false } });
          else if (message.method === "model/list") write({ id: message.id, result: { data: [{ id: "gpt-5.5" }], nextCursor: null } });
          else if (message.method === "thread/start") write({ id: message.id, result: { thread: { id: "thread_fake" } } });
          else if (message.method === "turn/start") {
            write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
            process.stderr.write("sk-test-secret-value\\n");
            write({ method: "item/agentMessage/delta", params: { delta: "{\\"sentinel\\":\\"" + expectedSentinel + "\\"}" } });
            write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
          }
        }
      });
    `);

    try {
      const result = await runCodexAppServerNoWriteSmoke({
        codexCommand: fake.command,
        apiKey: "sk-test-secret-value",
        defaultModel: "gpt-5.5",
        requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
        turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
      });

      expect(result.status).toBe("passed");
      expect(result.stderr_had_output).toBe(true);
      expect(result.stderr_excerpt).toContain("[REDACTED");
      expect(JSON.stringify(result)).not.toContain("sk-test-secret-value");
    } finally {
      fake.cleanup();
    }
  }, FAKE_APP_SERVER_TEST_TIMEOUT_MS);

  it("rejects provider secret leakage only when strict leak check is enabled", async () => {
    const fake = createFakeAppServer(`
      const expectedSentinel = ${JSON.stringify(SMOKE_SENTINEL)};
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
          if (message.method === "initialize") write({ id: message.id, result: { userAgent: "fake", codexHome: "/tmp/fake", platformFamily: "unix", platformOs: "linux" } });
          else if (message.method === "account/login/start") write({ id: message.id, result: { type: "apiKey" } });
          else if (message.method === "account/read") write({ id: message.id, result: { account: { type: "apiKey" }, requiresOpenaiAuth: false } });
          else if (message.method === "model/list") write({ id: message.id, result: { data: [{ id: "gpt-5.5" }], nextCursor: null } });
          else if (message.method === "thread/start") write({ id: message.id, result: { thread: { id: "thread_fake" } } });
          else if (message.method === "turn/start") {
            write({ id: message.id, result: { turn: { id: "turn_fake", status: "inProgress" } } });
            process.stderr.write("sk-test-secret-value\\n");
            write({ method: "item/agentMessage/delta", params: { delta: "{\\"sentinel\\":\\"" + expectedSentinel + "\\"}" } });
            write({ method: "turn/completed", params: { threadId: "thread_fake", turn: { id: "turn_fake", status: "completed" } } });
          }
        }
      });
    `);

    try {
      await expect(
        runCodexAppServerNoWriteSmoke({
          codexCommand: fake.command,
          apiKey: "sk-test-secret-value",
          defaultModel: "gpt-5.5",
          strictLeakCheck: true,
          requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
          turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
        }),
      ).rejects.toMatchObject({
        name: "CodexAppServerSmokeError",
        code: "secret_leak_detected",
      } satisfies Partial<CodexAppServerSmokeError>);
    } finally {
      fake.cleanup();
    }
  }, FAKE_APP_SERVER_TEST_TIMEOUT_MS);

  it("fails when app-server asks for an approval or interactive request", async () => {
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
          if (message.method === "initialize") write({ id: message.id, result: { userAgent: "fake", codexHome: "/tmp/fake", platformFamily: "unix", platformOs: "linux" } });
          else if (message.method === "account/login/start") write({ id: message.id, result: { type: "apiKey" } });
          else if (message.method === "account/read") write({ id: message.id, result: { account: { type: "apiKey" }, requiresOpenaiAuth: false } });
          else if (message.method === "model/list") write({ id: message.id, result: { data: [{ id: "gpt-5.5" }], nextCursor: null } });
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
        runCodexAppServerNoWriteSmoke({
          codexCommand: fake.command,
          apiKey: "sk-test-secret-value",
          defaultModel: "gpt-5.5",
          requestTimeoutMs: FAKE_APP_SERVER_REQUEST_TIMEOUT_MS,
          turnTimeoutMs: FAKE_APP_SERVER_TURN_TIMEOUT_MS,
        }),
      ).rejects.toMatchObject({
        name: "CodexAppServerSmokeError",
        code: "unexpected_server_request",
      } satisfies Partial<CodexAppServerSmokeError>);
    } finally {
      fake.cleanup();
    }
  }, FAKE_APP_SERVER_TEST_TIMEOUT_MS);
});
