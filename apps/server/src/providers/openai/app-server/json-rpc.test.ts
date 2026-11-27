import { spawn } from "node:child_process";

import { describe, expect, it } from "vitest";

import {
  CodexAppServerJsonRpcClient,
  type CodexAppServerProtocolError,
} from "./json-rpc.js";

const JSON_RPC_TEST_TIMEOUT_MS = 20_000;

function spawnJsonRpcFixture(script: string) {
  return spawn(process.execPath, ["-e", script], {
    stdio: "pipe",
  });
}

describe("Codex app-server JSON-RPC client", () => {
  it("matches request responses and records notifications", async () => {
    const child = spawnJsonRpcFixture(`
      process.stdin.setEncoding("utf8");
      let buffer = "";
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
            process.stdout.write(JSON.stringify({ id: message.id, result: { ok: true } }) + "\\n");
            process.stdout.write(JSON.stringify({ method: "connection.ready", params: { ok: true } }) + "\\n");
          }
        }
      });
    `);
    const client = new CodexAppServerJsonRpcClient(child);

    await expect(client.request("initialize", {})).resolves.toEqual({ ok: true });
    await expect(
      client.waitForNotification((notification) => notification.method === "connection.ready", 1000),
    ).resolves.toEqual({ method: "connection.ready", params: { ok: true } });
    expect(client.lastActivityAt).toEqual(expect.any(String));
    expect(Number.isNaN(Date.parse(client.lastActivityAt ?? ""))).toBe(false);

    client.close();
    child.kill("SIGTERM");
  });

  it("records server-initiated requests separately from responses", async () => {
    const child = spawnJsonRpcFixture(`
      process.stdout.write(JSON.stringify({ id: 99, method: "execCommandApproval", params: { command: "echo hi" } }) + "\\n");
      setTimeout(() => {}, 30000);
    `);
    const client = new CodexAppServerJsonRpcClient(child);

    await expect(client.waitForServerRequest(JSON_RPC_TEST_TIMEOUT_MS)).resolves.toEqual({
      id: 99,
      method: "execCommandApproval",
      params: { command: "echo hi" },
    });
    expect(client.lastActivityAt).toEqual(expect.any(String));
    expect(Number.isNaN(Date.parse(client.lastActivityAt ?? ""))).toBe(false);

    client.close();
    child.kill("SIGTERM");
  });

  it("responds to server-initiated requests and waits for subsequent requests", async () => {
    const child = spawnJsonRpcFixture(`
      process.stdin.setEncoding("utf8");
      let buffer = "";
      let responseCount = 0;
      function write(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
      write({ id: 99, method: "execCommandApproval", params: { command: "echo hi" } });
      process.stdin.on("data", (chunk) => {
        buffer += chunk;
        for (;;) {
          const index = buffer.indexOf("\\n");
          if (index < 0) return;
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (!line) continue;
          const message = JSON.parse(line);
          if (message.id === 99 && message.result?.decision === "approved") {
            responseCount += 1;
            write({ method: "serverRequest/resolved", params: { id: 99, responseCount } });
            write({ id: 100, method: "applyPatchApproval", params: { changes: "diff" } });
          }
        }
      });
    `);
    const client = new CodexAppServerJsonRpcClient(child);

    const firstRequest = await client.waitForServerRequest(JSON_RPC_TEST_TIMEOUT_MS);
    expect(firstRequest.id).toBe(99);

    client.respondToServerRequest(99, { decision: "approved" });

    await expect(
      client.waitForNotification(
        (notification) => notification.method === "serverRequest/resolved",
        JSON_RPC_TEST_TIMEOUT_MS,
      ),
    ).resolves.toEqual({
      method: "serverRequest/resolved",
      params: { id: 99, responseCount: 1 },
    });
    await expect(client.waitForServerRequest(JSON_RPC_TEST_TIMEOUT_MS)).resolves.toMatchObject({
      id: 100,
      method: "applyPatchApproval",
    });

    client.close();
    child.kill("SIGTERM");
  });

  it("rejects server-initiated requests with JSON-RPC errors", async () => {
    const child = spawnJsonRpcFixture(`
      process.stdin.setEncoding("utf8");
      let buffer = "";
      function write(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
      write({ id: "request_1", method: "execCommandApproval", params: { command: "npm install" } });
      process.stdin.on("data", (chunk) => {
        buffer += chunk;
        for (;;) {
          const index = buffer.indexOf("\\n");
          if (index < 0) return;
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (!line) continue;
          const message = JSON.parse(line);
          if (message.id === "request_1" && message.error?.code === "approval_declined") {
            write({ method: "serverRequest/rejected", params: { id: message.id, message: message.error.message } });
          }
        }
      });
    `);
    const client = new CodexAppServerJsonRpcClient(child);

    await expect(client.waitForServerRequest(JSON_RPC_TEST_TIMEOUT_MS)).resolves.toMatchObject({
      id: "request_1",
      method: "execCommandApproval",
    });

    client.rejectServerRequest("request_1", {
      code: "approval_declined",
      message: "User declined approval.",
    });

    await expect(
      client.waitForNotification(
        (notification) => notification.method === "serverRequest/rejected",
        JSON_RPC_TEST_TIMEOUT_MS,
      ),
    ).resolves.toEqual({
      method: "serverRequest/rejected",
      params: { id: "request_1", message: "User declined approval." },
    });

    client.close();
    child.kill("SIGTERM");
  });

  it("rejects duplicate server request responses", async () => {
    const child = spawnJsonRpcFixture(`
      process.stdout.write(JSON.stringify({ id: 99, method: "execCommandApproval", params: { command: "echo hi" } }) + "\\n");
      setTimeout(() => {}, 30000);
    `);
    const client = new CodexAppServerJsonRpcClient(child);

    await expect(client.waitForServerRequest(JSON_RPC_TEST_TIMEOUT_MS)).resolves.toMatchObject({
      id: 99,
      method: "execCommandApproval",
    });

    client.respondToServerRequest(99, { decision: "approved" });
    expect(() => client.respondToServerRequest(99, { decision: "approved" })).toThrow(
      /not pending/u,
    );

    client.close();
    child.kill("SIGTERM");
  });

  it("redacts provider-like secrets from protocol errors", async () => {
    const child = spawnJsonRpcFixture(`
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk) => {
        const message = JSON.parse(chunk.trim());
        process.stdout.write(JSON.stringify({
          id: message.id,
          error: { code: -32000, message: "bad key sk-proj-example-secret" }
        }) + "\\n");
      });
    `);
    const client = new CodexAppServerJsonRpcClient(child);

    let error: unknown;
    try {
      await client.request("account/login/start", {});
    } catch (caught) {
      error = caught;
    }

    expect(error).toMatchObject({
      name: "CodexAppServerProtocolError",
      code: "request_failed",
    } satisfies Partial<CodexAppServerProtocolError>);
    expect(error instanceof Error ? error.message : String(error)).not.toContain(
      "sk-proj-example-secret",
    );

    client.close();
    child.kill("SIGTERM");
  });

  it("keeps raw stderr out of the protocol error when the process exits early", async () => {
    const child = spawnJsonRpcFixture(`
      process.stdin.once("data", () => {
        const detail = "x".repeat(700);
        process.stderr.write("env: node: No such file or directory /Users/example/private sk-proj-example-secret " + detail, () => process.exit(127));
      });
    `);
    const client = new CodexAppServerJsonRpcClient(child);

    let error: unknown;
    try {
      await client.request("initialize", {});
    } catch (caught) {
      error = caught;
    }

    expect(error).toMatchObject({
      name: "CodexAppServerProtocolError",
      code: "process_exited",
    } satisfies Partial<CodexAppServerProtocolError>);
    const message = error instanceof Error ? error.message : String(error);
    expect(message).toContain("code=127");
    expect(message).not.toContain("stderr");
    expect(message).not.toContain("No such file or directory");
    expect(message).not.toContain("/Users/example/private");
    expect(message).not.toContain("sk-proj-example-secret");
    expect(message.length).toBeLessThan(200);

    client.close();
    child.kill("SIGTERM");
  });
});
