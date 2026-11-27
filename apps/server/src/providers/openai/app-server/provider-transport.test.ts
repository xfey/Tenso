import { once } from "node:events";
import {
  createServer,
  request,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { brotliCompressSync, gzipSync, zstdCompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { createCodexProviderTransport, type CodexProviderTransport } from "./provider-transport.js";

const RATE_LIMIT = JSON.stringify({
  error: { code: "rate_limit_exceeded", message: "Too many requests" },
});
const MAAS_ERROR = {
  code: "400001",
  type: "invalid_request_error",
  param: "",
  message:
    "The request is invalid: the request was rejected by an internal MaaS component. Please check the request body, required fields, and request format.",
};
const READ_BODY_ERROR = {
  ...MAAS_ERROR,
  message:
    "The request is invalid: read body failed. Please check the request body, required fields, and request format.",
};
type Reply = { status: number; headers: IncomingHttpHeaders; body: Buffer };
function call(
  transport: CodexProviderTransport,
  options: {
    path?: string;
    method?: string;
    headers?: Record<string, string>;
    body?: Buffer;
  } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      `${transport.apiBaseUrl}${options.path ?? "/responses"}`,
      {
        method: options.method ?? "POST",
        headers: { authorization: `Bearer ${transport.apiKey}`, ...options.headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () =>
          resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }),
        );
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}

async function fixture(
  handle: (req: IncomingMessage, res: ServerResponse) => void,
  check: (transport: CodexProviderTransport) => Promise<void>,
  baseQuery = "",
) {
  const server = createServer(handle);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture failed");
  const transport = await createCodexProviderTransport({
    apiBaseUrl: `http://127.0.0.1:${address.port}/custom/v1/${baseQuery}`,
    apiKey: "upstream-only-key",
  });
  try {
    await check(transport);
  } finally {
    await transport.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("Codex local provider compatibility", () => {
  it.each(["<html>413 Request Entity Too Large</html>", '{"error":{"code":"too_large"}}'])(
    "makes an upstream 413 terminal while preserving its body and true diagnostics (%s)",
    async (body) => {
      let requests = 0;
      await fixture(
        (_req, res) => {
          res.writeHead(++requests === 1 ? 413 : 200, { "retry-after": "1" }).end(body);
        },
        async (transport) => {
          const response = await call(transport);
          expect(response.status).toBe(400);
          expect(response.body.toString()).toBe(body);
          expect(response.headers["retry-after"]).toBeUndefined();
          expect(transport.readFailureDetails()).toEqual({
            turn_error_code: "provider_request_too_large",
            turn_error_http_status: 413,
          });
          expect(requests).toBe(1);
          expect((await call(transport)).status).toBe(200);
          expect(transport.readFailureDetails()).toBeUndefined();
        },
      );
    },
  );

  it("sends a smaller image request with correct length, retaining original HTTP encoding", async () => {
    const pixels = Buffer.alloc(800 * 600 * 3);
    let seed = 42;
    for (let i = 0; i < pixels.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      pixels[i] = seed >>> 24;
    }
    const png = await sharp(pixels, { raw: { width: 800, height: 600, channels: 3 } })
      .png()
      .toBuffer();
    const body = gzipSync(
      JSON.stringify({
        input: [
          {
            role: "user",
            content: [
              { type: "input_image", image_url: `data:image/png;base64,${png.toString("base64")}` },
            ],
          },
        ],
      }),
    );
    let received: Buffer | undefined;
    let receivedHeaders: IncomingHttpHeaders | undefined;
    await fixture(
      (req, res) => {
        receivedHeaders = req.headers;
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          received = Buffer.concat(chunks);
          res.end("ok");
        });
      },
      async (transport) => {
        expect(
          (
            await call(transport, {
              body,
              headers: {
                "content-encoding": "gzip",
                "content-length": String(body.length),
                "content-type": "application/json",
              },
            })
          ).status,
        ).toBe(200);
      },
    );
    expect(received!.length).toBeLessThan(body.length * 0.6);
    expect(receivedHeaders?.["content-length"]).toBe(String(received!.length));
    expect(receivedHeaders?.["content-encoding"]).toBe("gzip");
  });
  it.each([
    { error: MAAS_ERROR, contentType: "application/json" },
    { error: READ_BODY_ERROR, contentType: "application/json" },
    { error: READ_BODY_ERROR, contentType: "text/event-stream" },
  ])(
    "signals native recovery for known gateway 400s and preserves original failure facts ($contentType/$error.message)",
    async ({ error, contentType }) => {
      let requests = 0;
      const body = JSON.stringify({ error });
      await fixture(
        (_req, res) => {
          requests++;
          res
            .writeHead(requests === 7 ? 200 : 400, {
              "x-request-id": "fixture-id",
              "content-type": contentType,
            })
            .end(body);
        },
        async (transport) => {
          for (const delay of [1, 2, 4, 8, 16, 16]) {
            const response = await call(transport);
            expect(response.status).toBe(503);
            expect(response.body.toString()).toBe(body);
            expect(response.headers["x-request-id"]).toBe("fixture-id");
            expect(Number(response.headers["retry-after"])).toBeGreaterThanOrEqual(delay);
            expect(Number(response.headers["retry-after"])).toBeLessThanOrEqual(delay + 1);
            expect(transport.readFailureDetails()).toEqual({
              turn_error_code: "invalid_request_error",
              turn_error_http_status: 400,
            });
          }
          expect(requests).toBe(6); // No requests are replayed by this transport.
          expect((await call(transport)).status).toBe(200);
          expect(transport.readFailureDetails()).toBeUndefined();
          expect(Number((await call(transport)).headers["retry-after"])).toBeLessThanOrEqual(2);
        },
      );
    },
  );

  it.each([
    { ...MAAS_ERROR, code: "invalid_request_error" },
    { ...MAAS_ERROR, message: "The tool result is missing its call_id" },
    { ...MAAS_ERROR, type: "insufficient_quota" },
    { ...MAAS_ERROR, param: "input[0].content" },
    { ...MAAS_ERROR, message: `${MAAS_ERROR.message} Insufficient balance` },
    { ...READ_BODY_ERROR, code: "400002" },
    { ...READ_BODY_ERROR, type: "server_error" },
    { ...READ_BODY_ERROR, param: "input" },
    { ...READ_BODY_ERROR, message: `${READ_BODY_ERROR.message} Missing input` },
    { code: "400001" },
    "400001",
  ])("preserves other 400 errors and clears previous compatibility facts: %j", async (error) => {
    let requests = 0;
    await fixture(
      (_req, res) =>
        res.writeHead(400).end(JSON.stringify({ error: ++requests === 1 ? MAAS_ERROR : error })),
      async (transport) => {
        expect((await call(transport)).status).toBe(503);
        expect(transport.readFailureDetails()).toBeDefined();
        expect((await call(transport)).status).toBe(400);
        expect(transport.readFailureDetails()).toBeUndefined();
      },
    );
  });

  it.each(
    (["gzip", "br", "zstd"] as const).flatMap((encoding) =>
      [MAAS_ERROR, READ_BODY_ERROR].map((error) => ({ encoding, error })),
    ),
  )(
    "preserves compressed gateway rejection bytes and existing advice ($encoding/$error.message)",
    async ({ encoding, error }) => {
      const compress = { gzip: gzipSync, br: brotliCompressSync, zstd: zstdCompressSync }[encoding];
      const body = compress(Buffer.from(JSON.stringify({ error })));
      await fixture(
        (_req, res) =>
          res
            .writeHead(400, {
              "content-encoding": encoding,
              "content-length": body.length,
              "retry-after": "60",
            })
            .end(body),
        async (transport) => {
          const response = await call(transport);
          expect(response.status).toBe(503);
          expect(response.body).toEqual(body);
          expect(response.headers["retry-after"]).toBe("60");
        },
      );
    },
  );

  it.each([
    { body: Buffer.from('{"error":') },
    { body: Buffer.from(JSON.stringify({ error: MAAS_ERROR, padding: "x".repeat(70_000) })) },
    {
      body: gzipSync(JSON.stringify({ error: MAAS_ERROR, padding: "x".repeat(70_000) })),
      encoding: "gzip",
    },
  ])(
    "does not reinterpret malformed or oversized 400 bodies ($encoding)",
    async ({ body, encoding }) => {
      await fixture(
        (_req, res) =>
          res.writeHead(400, encoding ? { "content-encoding": encoding } : {}).end(body),
        async (transport) => {
          const response = await call(transport);
          expect(response.status).toBe(400);
          expect(response.body).toEqual(body);
          expect(transport.readFailureDetails()).toBeUndefined();
        },
      );
    },
  );

  it("preserves fixed upstream query parameters", async () => {
    await fixture(
      (req, res) => {
        expect(req.url).toBe("/custom/v1/responses?api-version=2026-01");
        res.end("{}");
      },
      async (transport) => {
        expect((await call(transport)).status).toBe(200);
      },
      "?api-version=2026-01",
    );
  });

  it.each([
    "file:///private/path",
    "https://user:secret@model.invalid/v1",
    "https://model.invalid/v1#secret",
  ])("rejects unsafe base URLs without leaking their value", async (apiBaseUrl) => {
    await expect(
      createCodexProviderTransport({ apiBaseUrl, apiKey: "fixture-key" }),
    ).rejects.toThrow("Invalid model API base URL.");
  });

  it("rejects malformed credentials without exposing their content", async () => {
    await expect(
      createCodexProviderTransport({
        apiBaseUrl: "https://model.invalid/v1",
        apiKey: "secret\nheader",
      }),
    ).rejects.toThrow("Invalid model API credential.");
  });

  it("keeps the default OpenAI transport unchanged", async () => {
    const transport = await createCodexProviderTransport({ apiKey: "official-key" });
    expect(transport.apiBaseUrl).toBeUndefined();
    expect(transport.apiKey).toBe("official-key");
    await transport.close();
  });

  it("adds increasing advice but never retries on its own; success resets the streak", async () => {
    let requests = 0;
    await fixture(
      (req, res) => {
        requests++;
        expect(req.url).toBe("/custom/v1/responses");
        expect(req.headers.authorization).toBe("Bearer upstream-only-key");
        expect(req.headers.cookie).toBeUndefined();
        res
          .writeHead(requests === 7 ? 200 : 429, {
            "content-type": "application/json",
            "x-request-id": "fixture",
          })
          .end(RATE_LIMIT);
      },
      async (transport) => {
        expect(transport.apiKey).not.toBe("upstream-only-key");
        for (const delay of [1, 2, 4, 8, 16, 16]) {
          const response = await call(transport, { headers: { cookie: "private-cookie" } });
          expect(response.status).toBe(429);
          expect(Number(response.headers["retry-after"])).toBeGreaterThanOrEqual(delay);
          expect(Number(response.headers["retry-after"])).toBeLessThanOrEqual(delay + 1);
          expect(response.headers["x-request-id"]).toBe("fixture");
          expect(response.body.toString()).toBe(RATE_LIMIT);
        }
        expect(requests).toBe(6);
        expect((await call(transport)).status).toBe(200);
        expect(Number((await call(transport)).headers["retry-after"])).toBeLessThanOrEqual(2);
        expect(requests).toBe(8);
      },
    );
  });

  it.each(["0", "17", "Wed, 21 Oct 2026 07:28:00 GMT", ""])(
    "preserves existing Retry-After %j",
    async (header) => {
      await fixture(
        (_req, res) => res.writeHead(429, { "retry-after": header }).end(RATE_LIMIT),
        async (transport) => {
          expect((await call(transport)).headers["retry-after"]).toBe(header);
        },
      );
    },
  );

  it.each([
    { error: { code: "insufficient_quota" } },
    { error: { type: "rate_limit_error", code: "billing_hard_limit_reached" } },
    { error: { code: "rate_limit_exceeded", message: "Insufficient balance" } },
    { error: { code: "rate_limit_exceeded", message: "账户余额不足" } },
    { error: { code: "invalid_api_key" } },
    { error: { code: "model_not_found" } },
    { error: { code: "fixture_failure", type: "server_error" } },
    { error: "rate_limit_exceeded" },
    { message: "rate_limit_exceeded" },
  ])("does not add advice to permanent or ambiguous 429: %j", async (body) => {
    await fixture(
      (_req, res) => res.writeHead(429).end(JSON.stringify(body)),
      async (transport) => {
        const response = await call(transport);
        expect(response.headers["retry-after"]).toBeUndefined();
        expect(response.body.toString()).toBe(JSON.stringify(body));
      },
    );
  });

  it.each([400, 401, 403, 503, 200])("does not reinterpret HTTP %i", async (status) => {
    await fixture(
      (_req, res) => res.writeHead(status).end(RATE_LIMIT),
      async (transport) => {
        const response = await call(transport);
        expect(response.status).toBe(status);
        expect(response.headers["retry-after"]).toBeUndefined();
      },
    );
  });

  it.each([
    ["gzip", gzipSync],
    ["br", brotliCompressSync],
    ["zstd", zstdCompressSync],
  ] as const)(
    "inspects bounded %s errors without changing compressed bytes",
    async (encoding, compress) => {
      const body = compress(Buffer.from(RATE_LIMIT));
      await fixture(
        (_req, res) =>
          res
            .writeHead(429, { "content-encoding": encoding, "content-length": body.length })
            .end(body),
        async (transport) => {
          const response = await call(transport);
          expect(response.headers["retry-after"]).toBeDefined();
          expect(response.headers["content-encoding"]).toBe(encoding);
          expect(response.headers["content-length"]).toBe(String(body.length));
          expect(response.body).toEqual(body);
        },
      );
    },
  );

  it.each([
    { body: Buffer.from("<html>rate_limit_exceeded</html>") },
    { body: Buffer.from('{"error":') },
    {
      body: Buffer.from(
        JSON.stringify({ error: { code: "rate_limit_exceeded", message: "x".repeat(70_000) } }),
      ),
    },
    {
      body: gzipSync(
        JSON.stringify({ error: { code: "rate_limit_exceeded", message: "x".repeat(70_000) } }),
      ),
      encoding: "gzip",
    },
    { body: Buffer.from(RATE_LIMIT), encoding: "gzip" },
    { body: Buffer.from(RATE_LIMIT), encoding: "unknown" },
  ])(
    "passes malformed/oversized/unknown encoding errors unchanged ($encoding)",
    async ({ body, encoding }) => {
      await fixture(
        (_req, res) =>
          res.writeHead(429, encoding ? { "content-encoding": encoding } : {}).end(body),
        async (transport) => {
          const response = await call(transport);
          expect(response.headers["retry-after"]).toBeUndefined();
          expect(response.body).toEqual(body);
        },
      );
    },
  );

  it("rejects unauthorized/browser/foreign-host/path requests before upstream access", async () => {
    let requests = 0;
    await fixture(
      (_req, res) => {
        requests++;
        res.end();
      },
      async (transport) => {
        for (const headers of [
          { authorization: "Bearer upstream-only-key" },
          { authorization: "" },
          { origin: "https://tenso.work" },
          { "sec-fetch-site": "none" },
          { host: "evil.invalid" },
        ])
          expect((await call(transport, { headers })).status).toBe(403);
        for (const path of [
          "//evil.invalid/responses",
          "/responses?target=evil",
          "/responses/../../private",
          "/other",
        ]) {
          expect((await call(transport, { path })).status).toBe(404);
        }
        expect((await call(transport, { method: "DELETE" })).status).toBe(404);
        expect(requests).toBe(0);
      },
    );
  });

  it("supports compaction and models at the configured base path", async () => {
    const paths: string[] = [];
    await fixture(
      (req, res) => {
        paths.push(req.url!);
        res.end("{}");
      },
      async (transport) => {
        await call(transport, { path: "/responses/compact" });
        await call(transport, { path: "/models", method: "GET" });
        expect(paths).toEqual(["/custom/v1/responses/compact", "/custom/v1/models"]);
      },
    );
  });

  it("does not forward redirects to the client or follow them", async () => {
    let requests = 0;
    await fixture(
      (_req, res) => {
        requests++;
        res.writeHead(307, { location: "https://other.invalid/responses" }).end("redirect");
      },
      async (transport) => {
        const result = await call(transport);
        expect(result.status).toBe(307);
        expect(result.headers.location).toBeUndefined();
        expect(result.body.toString()).toBe("redirect");
        expect(requests).toBe(1);
      },
    );
  });

  it("streams SSE before completion and preserves compressed request bytes", async () => {
    const body = gzipSync('{"model":"fixture","input":"hello"}');
    let finish: () => void = () => {};
    await fixture(
      (req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          expect(Buffer.concat(chunks)).toEqual(body);
          expect(req.headers["content-encoding"]).toBe("gzip");
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write("data: first\n\n");
          finish = () => res.end("data: last\n\n");
        });
      },
      async (transport) => {
        const response = await fetch(`${transport.apiBaseUrl}/responses`, {
          method: "POST",
          headers: { authorization: `Bearer ${transport.apiKey}`, "content-encoding": "gzip" },
          body,
        });
        const reader = response.body!.getReader();
        expect(
          new TextDecoder().decode((await reader.read()).value as Uint8Array | undefined),
        ).toBe("data: first\n\n");
        finish();
        expect(
          new TextDecoder().decode((await reader.read()).value as Uint8Array | undefined),
        ).toBe("data: last\n\n");
        expect((await reader.read()).done).toBe(true);
      },
    );
  });

  it("propagates a lost upstream connection without a fabricated HTTP error", async () => {
    await fixture(
      (req) => req.socket.destroy(),
      async (transport) => {
        await expect(call(transport)).rejects.toMatchObject({ code: "ECONNRESET" });
      },
    );
  });

  it("closes active upstream requests and its listener idempotently", async () => {
    let started: () => void = () => {};
    const seen = new Promise<void>((resolve) => {
      started = resolve;
    });
    let disconnected: Promise<unknown> = Promise.resolve();
    await fixture(
      (req) => {
        disconnected = once(req.socket, "close");
        started();
      },
      async (transport) => {
        const result = call(transport).catch(() => "closed");
        await seen;
        const closing = transport.close();
        expect(transport.close()).toBe(closing);
        await closing;
        await disconnected;
        expect(await result).toBe("closed");
        await expect(call(transport)).rejects.toMatchObject({ code: "ECONNREFUSED" });
      },
    );
  });

  it("does not send a partially buffered image request after invocation closure", async () => {
    let upstreamRequests = 0;
    await fixture(
      (_req, res) => {
        upstreamRequests++;
        res.end();
      },
      async (transport) => {
        const req = request(`${transport.apiBaseUrl}/responses`, {
          method: "POST",
          headers: { authorization: `Bearer ${transport.apiKey}`, "content-length": "1000" },
        });
        const closed = new Promise<void>((resolve) => req.once("error", () => resolve()));
        await new Promise<void>((resolve, reject) =>
          req.write('{"input":', (error) => (error ? reject(error) : resolve())),
        );
        await transport.close();
        await closed;
        expect(upstreamRequests).toBe(0);
      },
    );
  });
});
