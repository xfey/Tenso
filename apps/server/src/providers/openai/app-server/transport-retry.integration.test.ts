import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, zstdDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { CODEX_APP_SERVER_COMMAND, CODEX_APP_SERVER_ENTRYPOINT } from "../codex-app-server.js";
import { runCodexAppServerReadOnlyProcedure } from "./read-only-procedure.js";
import { runCodexAppServerWorkspaceWriteRun } from "./workspace-write-run.js";

function complete(reply: ServerResponse, item: Record<string, unknown>, id: number) {
  const response = { id: `resp_${id}`, status: "completed", output: [item] };
  reply.writeHead(200, { "content-type": "text/event-stream" });
  reply.end(
    [
      { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response },
    ]
      .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      .join(""),
  );
}

// Pinned native binary + local Responses endpoint. Never calls a real provider.
describe("pinned Codex transport recovery", () => {
  it.each([false, true])(
    "loopback transport bypasses proxies (control=%s)",
    async (control) => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "tenso-native-proxy-")));
      execFileSync("git", ["init", "-q", "-b", "tutti/mainline"], { cwd: root });
      let proxyRequests = 0;
      let modelRequests = 0;
      const proxy = createServer((request, reply) => {
        request.resume();
        proxyRequests++;
        reply.writeHead(502);
        reply.end("Fixture proxy rejected loopback");
      });
      const server = createServer((request, reply) => {
        request.resume();
        modelRequests++;
        complete(
          reply,
          {
            type: "message",
            id: "msg_proxy",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: '{"ok":true}', annotations: [] }],
          },
          modelRequests,
        );
      });
      try {
        proxy.listen(0, "127.0.0.1");
        server.listen(0, "127.0.0.1");
        await Promise.all([once(proxy, "listening"), once(server, "listening")]);
        const proxyAddress = proxy.address();
        const address = server.address();
        if (
          !proxyAddress ||
          typeof proxyAddress === "string" ||
          !address ||
          typeof address === "string"
        ) {
          throw new Error("Fixture listener failed");
        }
        // Inject a proxy after the production environment filter. This emulates a
        // native proxy being present without changing the machine's system proxy.
        const wrapper = join(root, "codex-proxy.cjs");
        writeFileSync(
          wrapper,
          `#!${process.execPath}\n
const { spawn } = require('node:child_process');
const env = { ...process.env };
for (const key of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy']) {
  env[key] = ${JSON.stringify(`http://127.0.0.1:${proxyAddress.port}`)};
}
if (${control}) { delete env.NO_PROXY; delete env.no_proxy; }
const child = spawn(${JSON.stringify(CODEX_APP_SERVER_COMMAND)}, [${JSON.stringify(CODEX_APP_SERVER_ENTRYPOINT)}, ...process.argv.slice(2)], { env, stdio: 'inherit' });
child.on('error', () => process.exit(1));
child.on('exit', code => process.exit(code ?? 1));
`,
          { mode: 0o700 },
        );
        const run = runCodexAppServerReadOnlyProcedure({
          workspaceRoot: root,
          codexCommand: wrapper,
          apiKey: "fixture-key",
          apiBaseUrl: `http://127.0.0.1:${address.port}/v1`,
          defaultModel: "fixture-model",
          prompt: "Return the fixture result.",
          outputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["ok"],
            properties: { ok: { type: "boolean" } },
          },
          validateOutput: (value: unknown): value is { ok: true } =>
            typeof value === "object" && value !== null && "ok" in value && value.ok === true,
          baseEnv: { PATH: process.env.PATH, HOME: root },
          requestTimeoutMs: 15_000,
          turnTimeoutMs: 60_000,
          webSearchMode: "disabled",
        });
        if (control) {
          await expect(run).rejects.toMatchObject({
            code: "turn_failed",
            details: {
              turn_status: "failed",
              turn_error_code: "httpConnectionFailed",
              turn_error_http_status: 502,
            },
          });
          expect(proxyRequests).toBe(6);
          expect(modelRequests).toBe(0);
        } else {
          expect((await run).output).toEqual({ ok: true });
          expect(proxyRequests).toBe(0);
          expect(modelRequests).toBe(1);
        }
      } finally {
        for (const listener of [proxy, server]) {
          listener.closeAllConnections();
          await new Promise<void>((resolve) => listener.close(() => resolve()));
        }
        rmSync(root, { recursive: true, force: true });
      }
    },
    90_000,
  );
  it("compresses real native image-tool history without changing the screenshot on disk", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "tenso-native-images-")));
    execFileSync("git", ["init", "-q", "-b", "tutti/mainline"], { cwd: root });
    const pixels = Buffer.alloc(800 * 600 * 3);
    let seed = 42;
    for (let i = 0; i < pixels.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      pixels[i] = seed >>> 24;
    }
    const original = await sharp(pixels, { raw: { width: 800, height: 600, channels: 3 } })
      .png()
      .toBuffer();
    const path = join(root, "screenshot.png");
    writeFileSync(path, original);
    let requests = 0;
    let imageUrl: string | undefined;
    let fixtureError: unknown;
    const server = createServer((request, reply) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
        const bytes = Buffer.concat(chunks);
        const body =
          request.headers["content-encoding"] === "gzip"
            ? gunzipSync(bytes)
            : request.headers["content-encoding"] === "zstd"
              ? zstdDecompressSync(bytes)
              : bytes;
        const input = JSON.parse(body.toString()) as {
          input: Array<{ type: string; output?: Array<{ type: string; image_url?: string }> }>;
        };
        requests++;
        if (requests === 1) {
          complete(
            reply,
            {
              type: "function_call",
              id: "fc_image",
              call_id: "call_image",
              name: "view_image",
              arguments: JSON.stringify({ path }),
              status: "completed",
            },
            requests,
          );
          return;
        }
        imageUrl = input.input
          .flatMap((item) => (Array.isArray(item.output) ? item.output : []))
          .find((part) => part.type === "input_image")?.image_url;
        complete(
          reply,
          {
            type: "message",
            id: "msg_done",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: '{"ok":true}', annotations: [] }],
          },
          requests,
        );
      })().catch((error: unknown) => {
        fixtureError = error;
        reply.destroy();
      });
    });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Fixture listener failed");
      const result = await runCodexAppServerReadOnlyProcedure({
        workspaceRoot: root,
        apiKey: "fixture-key",
        apiBaseUrl: `http://127.0.0.1:${address.port}/v1`,
        defaultModel: "fixture-model",
        prompt: "Inspect the screenshot, then return the fixture result.",
        outputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["ok"],
          properties: { ok: { type: "boolean" } },
        },
        validateOutput: (value: unknown): value is { ok: true } =>
          typeof value === "object" && value !== null && "ok" in value && value.ok === true,
        baseEnv: { PATH: process.env.PATH, HOME: root },
        requestTimeoutMs: 15_000,
        turnTimeoutMs: 30_000,
        webSearchMode: "disabled",
      });
      expect(result.output).toEqual({ ok: true });
      expect(fixtureError).toBeUndefined();
      expect(requests).toBe(2);
      expect(imageUrl).toMatch(/^data:image\/jpeg;base64,/);
      expect(Buffer.from(imageUrl!.split(",")[1]!, "base64").length).toBeLessThan(
        original.length * 0.5,
      );
      expect(readFileSync(path).equals(original)).toBe(true);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
  it.each([
    { mode: "http", status: 502, failures: 5, succeeds: true, tool: false },
    { mode: "http", status: 502, failures: Infinity, succeeds: false, tool: false },
    { mode: "http", status: 503, failures: 5, succeeds: true, tool: true },
    { mode: "http", status: 503, failures: Infinity, succeeds: false, tool: false },
    { mode: "http", status: 429, failures: 5, succeeds: true, tool: false, retryAfter: "0" },
    { mode: "rate-limit", status: 429, failures: 5, succeeds: true, tool: true },
    { mode: "rate-limit", status: 429, failures: Infinity, succeeds: false, tool: false },
    { mode: "maas", status: 400, failures: 5, succeeds: true, tool: true },
    { mode: "maas", status: 400, failures: Infinity, succeeds: false, tool: false },
    { mode: "maas-two-steps", status: 400, failures: 5, succeeds: true, tool: true },
    { mode: "mixed-maas", status: 400, failures: Infinity, succeeds: false, tool: true },
    { mode: "read-body", status: 400, failures: 5, succeeds: true, tool: true },
    { mode: "read-body", status: 400, failures: Infinity, succeeds: false, tool: true },
    { mode: "mixed-read-body", status: 400, failures: Infinity, succeeds: false, tool: true },
    // Ambiguous 429s remain terminal; only explicit transient rate limits gain advice.
    { mode: "http", status: 429, failures: Infinity, succeeds: false, tool: false },
    { mode: "socket", status: 0, failures: 5, succeeds: true, tool: false },
    { mode: "stream", status: 0, failures: 5, succeeds: true, tool: false },
    { mode: "http", status: 400, failures: Infinity, succeeds: false, tool: false },
    { mode: "http", status: 413, failures: Infinity, succeeds: false, tool: false },
    { mode: "http", status: 413, failures: Infinity, succeeds: false, tool: true },
    { mode: "http", status: 401, failures: Infinity, succeeds: false, tool: false },
    { mode: "quota", status: 429, failures: Infinity, succeeds: false, tool: false },
  ])(
    "$mode/$status: failures=$failures, succeeds=$succeeds, tool=$tool",
    async (scenario) => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "tenso-native-retry-")));
      execFileSync("git", ["init", "-q", "-b", "tutti/mainline"], { cwd: root });
      const gatewayRejection =
        scenario.mode.includes("maas") || scenario.mode.includes("read-body");
      const requests: Array<{ input?: Array<{ type: string; call_id?: string }> }> = [];
      let fixtureError: unknown;
      const server = createServer((request, reply) => {
        void (async () => {
          const chunks: Buffer[] = [];
          for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
          const bytes = Buffer.concat(chunks);
          const encoding = request.headers["content-encoding"];
          const decoded =
            encoding === "gzip"
              ? gunzipSync(bytes)
              : encoding === "zstd"
                ? zstdDecompressSync(bytes)
                : bytes;
          requests.push(JSON.parse(decoded.toString()) as (typeof requests)[number]);
          const n = requests.length;
          const toolRequest = scenario.mode === "maas-two-steps" ? 6 : 1;
          if (scenario.tool && n === toolRequest) {
            complete(
              reply,
              {
                type: "function_call",
                id: "fc_once",
                call_id: "call_once",
                name: "exec_command",
                arguments: JSON.stringify({ cmd: "printf x >> executed.txt", workdir: root }),
                status: "completed",
              },
              n,
            );
            return;
          }
          const failing =
            scenario.mode === "maas-two-steps"
              ? n <= 11
              : n - (scenario.tool ? 1 : 0) <= scenario.failures;
          if (failing) {
            if (scenario.mode === "socket") {
              request.socket.destroy();
              return;
            }
            if (scenario.mode === "stream") {
              reply.writeHead(200, { "content-type": "text/event-stream" });
              reply.end(
                `event: response.created\ndata: ${JSON.stringify({ type: "response.created", response: { id: `resp_${n}`, status: "in_progress", output: [] } })}\n\n`,
              );
              return;
            }
            const mixedNetworkFailure =
              scenario.mode.startsWith("mixed-") && (n - (scenario.tool ? 1 : 0)) % 2 === 1;
            const readBodyFailure =
              scenario.mode === "read-body" || (scenario.mode === "mixed-read-body" && n > 3);
            reply.writeHead(mixedNetworkFailure ? 503 : scenario.status, {
              "content-type": readBodyFailure ? "text/event-stream" : "application/json",
              ...("retryAfter" in scenario ? { "retry-after": scenario.retryAfter } : {}),
            });
            reply.end(
              JSON.stringify({
                error: {
                  type:
                    scenario.mode === "quota"
                      ? "insufficient_quota"
                      : scenario.mode === "rate-limit"
                        ? "rate_limit_exceeded"
                        : scenario.status === 400
                          ? "invalid_request_error"
                          : "server_error",
                  code:
                    scenario.mode === "quota"
                      ? "insufficient_quota"
                      : scenario.mode === "rate-limit"
                        ? "rate_limit_exceeded"
                        : scenario.status === 400
                          ? "400001"
                          : "fixture_failure",
                  message: readBodyFailure
                    ? "The request is invalid: read body failed. Please check the request body, required fields, and request format."
                    : gatewayRejection
                      ? "The request is invalid: the request was rejected by an internal MaaS component. Please check the request body, required fields, and request format."
                      : "Fixture provider error",
                },
              }),
            );
            return;
          }
          complete(
            reply,
            {
              type: "message",
              id: `msg_${n}`,
              role: "assistant",
              status: "completed",
              content: [{ type: "output_text", text: '{"ok":true}', annotations: [] }],
            },
            n,
          );
        })().catch((error: unknown) => {
          fixtureError = error;
          reply.destroy();
        });
      });
      try {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Fixture listener failed");
        const options = {
          workspaceRoot: root,
          apiKey: "fixture-key",
          apiBaseUrl: `http://127.0.0.1:${address.port}/v1`,
          defaultModel: "fixture-model",
          prompt: "Return the fixture result.",
          outputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["ok"],
            properties: { ok: { type: "boolean" } },
          },
          validateOutput: (value: unknown): value is { ok: true } =>
            typeof value === "object" && value !== null && "ok" in value && value.ok === true,
          baseEnv: { PATH: process.env.PATH, HOME: root },
          requestTimeoutMs: 15_000,
          turnTimeoutMs: scenario.mode === "maas-two-steps" ? 120_000 : 60_000,
          webSearchMode: "disabled" as const,
        };
        const promise = scenario.tool
          ? runCodexAppServerWorkspaceWriteRun({
              ...options,
              sandboxMode: "danger-full-access",
              approvalPolicy: "never",
            })
          : runCodexAppServerReadOnlyProcedure(options);
        if (scenario.succeeds) expect((await promise).output).toEqual({ ok: true });
        else
          await expect(promise).rejects.toMatchObject({
            code: "turn_failed",
            ...(scenario.status === 413
              ? {
                  details: {
                    turn_error_code: "provider_request_too_large",
                    turn_error_http_status: 413,
                  },
                }
              : {}),
            ...(gatewayRejection
              ? {
                  details: {
                    turn_error_code: "invalid_request_error",
                    turn_error_http_status: 400,
                  },
                }
              : {}),
          });
        // Unlike the SDK, native Codex maps a generic 401 to UnexpectedStatus
        // and exhausts the same bounded stream budget. Keep this visible.
        const permanent =
          scenario.status === 413 ||
          (scenario.status === 400 && !gatewayRejection) ||
          scenario.mode === "quota" ||
          (scenario.status === 429 &&
            scenario.mode !== "rate-limit" &&
            !("retryAfter" in scenario));
        expect(requests).toHaveLength(
          scenario.mode === "maas-two-steps" ? 12 : (permanent ? 1 : 6) + (scenario.tool ? 1 : 0),
        );
        if (scenario.tool) {
          expect(readFileSync(join(root, "executed.txt"), "utf8")).toBe("x");
          expect(
            requests
              .slice(scenario.mode === "maas-two-steps" ? 6 : 1)
              .every(
                (r) =>
                  r.input?.filter(
                    (x) => x.type === "function_call_output" && x.call_id === "call_once",
                  ).length === 1,
              ),
          ).toBe(true);
        }
        if (gatewayRejection) {
          const retries = requests.slice(
            scenario.tool ? (scenario.mode === "maas-two-steps" ? 6 : 1) : 0,
          );
          expect(
            retries.every((r) => JSON.stringify(r.input) === JSON.stringify(retries[0]?.input)),
          ).toBe(true);
        }
        expect(fixtureError).toBeUndefined();
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        rmSync(root, { recursive: true, force: true });
      }
    },
    150_000,
  );
  it("resumes the same durable Thread after the local transport rotates", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "tenso-native-resume-")));
    const project = join(root, "project");
    mkdirSync(project);
    execFileSync("git", ["init", "-q", "-b", "tutti/mainline"], { cwd: project });
    const requests: string[] = [];
    let fixtureError: unknown;
    const server = createServer((request, reply) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
        const bytes = Buffer.concat(chunks);
        const encoding = request.headers["content-encoding"];
        requests.push(
          (encoding === "gzip"
            ? gunzipSync(bytes)
            : encoding === "zstd"
              ? zstdDecompressSync(bytes)
              : bytes
          ).toString(),
        );
        expect(request.headers.authorization).toBe("Bearer fixture-key");
        complete(
          reply,
          {
            type: "message",
            id: `msg_${requests.length}`,
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: '{"ok":true}', annotations: [] }],
          },
          requests.length,
        );
      })().catch((error: unknown) => {
        fixtureError = error;
        reply.destroy();
      });
    });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Fixture listener failed");
      const threads: string[] = [];
      const options = {
        workspaceRoot: project,
        apiKey: "fixture-key",
        apiBaseUrl: `http://127.0.0.1:${address.port}/v1`,
        defaultModel: "fixture-model",
        prompt: "first-sentinel",
        outputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["ok"],
          properties: { ok: { type: "boolean" } },
        },
        validateOutput: (value: unknown): value is { ok: true } =>
          typeof value === "object" && value !== null && "ok" in value && value.ok === true,
        baseEnv: { PATH: process.env.PATH, HOME: root },
        requestTimeoutMs: 15_000,
        turnTimeoutMs: 20_000,
        webSearchMode: "disabled" as const,
        session: {
          codexHome: join(root, "session"),
          onThreadReady: (thread: string) => {
            threads.push(thread);
          },
        },
      };
      expect((await runCodexAppServerReadOnlyProcedure(options)).output).toEqual({ ok: true });
      expect(threads).toHaveLength(1);
      expect(
        (
          await runCodexAppServerReadOnlyProcedure({
            ...options,
            prompt: "next-sentinel",
            session: { ...options.session, threadId: threads[0]! },
          })
        ).output,
      ).toEqual({ ok: true });
      expect(threads).toEqual([threads[0], threads[0]]);
      expect(requests).toHaveLength(2);
      expect(requests[1]).toContain("first-sentinel");
      expect(requests[1]).toContain("next-sentinel");
      expect(fixtureError).toBeUndefined();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
  it.each(["pending", "maas", "read-body"])(
    "aborts the local upstream request when the original invocation deadline expires (%s)",
    async (mode) => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "tenso-native-deadline-")));
      execFileSync("git", ["init", "-q", "-b", "tutti/mainline"], { cwd: root });
      let requests = 0;
      let disconnected = false;
      const server = createServer((request, reply) => {
        requests++;
        request.resume();
        request.socket.once("close", () => {
          disconnected = true;
        });
        if (mode !== "pending")
          reply.writeHead(400).end(
            JSON.stringify({
              error: {
                code: "400001",
                type: "invalid_request_error",
                message:
                  mode === "read-body"
                    ? "The request is invalid: read body failed. Please check the request body, required fields, and request format."
                    : "The request is invalid: the request was rejected by an internal MaaS component. Please check the request body, required fields, and request format.",
              },
            }),
          );
      });
      try {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Fixture listener failed");
        const started = Date.now();
        await expect(
          runCodexAppServerReadOnlyProcedure({
            workspaceRoot: root,
            apiKey: "fixture-key",
            apiBaseUrl: `http://127.0.0.1:${address.port}/v1`,
            defaultModel: "fixture-model",
            prompt: "Return the fixture result.",
            outputSchema: { type: "object", properties: {} },
            validateOutput: (value: unknown): value is object =>
              typeof value === "object" && value !== null,
            baseEnv: { PATH: process.env.PATH, HOME: root },
            requestTimeoutMs: 15_000,
            turnTimeoutMs: 20_000,
            invocationDeadline: Date.now() + 5_000,
            webSearchMode: "disabled",
          }),
        ).rejects.toBeInstanceOf(Error);
        expect(Date.now() - started).toBeLessThan(12_000);
        if (mode === "pending") expect(requests).toBe(1);
        else {
          expect(requests).toBeGreaterThanOrEqual(1);
          expect(requests).toBeLessThan(6);
        }
        expect(disconnected).toBe(true);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        rmSync(root, { recursive: true, force: true });
      }
    },
    20_000,
  );
});
