import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import {
  createServer,
  Agent as HttpAgent,
  request as httpRequest,
  validateHeaderValue,
  type ClientRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import type { Writable } from "node:stream";
import { brotliDecompressSync, gunzipSync, inflateSync, zstdDecompressSync } from "node:zlib";
import { isRecoverableGatewayRejection } from "../gateway-request-rejection.js";
import { MAX_IMAGE_REQUEST_BUFFER_BYTES, ModelRequestImages } from "./request-images.js";

type TransportFailure =
  | { turn_error_code: "invalid_request_error"; turn_error_http_status: 400 }
  | { turn_error_code: "provider_request_too_large"; turn_error_http_status: 413 };

const MAX_ERROR_BYTES = 64 * 1024;
const TRANSIENT_CODES = new Set([
  "rate_limit_exceeded",
  "rate_limit_error",
  "too_many_requests",
  "requests_per_minute_exceeded",
  "tokens_per_minute_exceeded",
]);
const PERMANENT_ERROR =
  /quota|balance|billing|credit|payment|funds|budget|spend|insufficient|auth|api[ _-]?key|permission|model[ _-]?(?:not|unavailable)|余额|额度|欠费|扣费|充值|鉴权|认证|权限/i;
const HOP_HEADERS = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];

function forwardedHeaders(headers: IncomingHttpHeaders): IncomingHttpHeaders {
  const result = { ...headers };
  for (const name of [...HOP_HEADERS, ...(headers.connection?.split(",") ?? [])]) {
    delete result[name.trim().toLowerCase()];
  }
  return result;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Inspect only a bounded copy; forward the original bytes, including compression.
function readError(
  body: Buffer,
  encoding: string | undefined,
): Record<string, unknown> | undefined {
  try {
    const options = { maxOutputLength: MAX_ERROR_BYTES };
    const decoded =
      encoding === "gzip"
        ? gunzipSync(body, options)
        : encoding === "deflate"
          ? inflateSync(body, options)
          : encoding === "br"
            ? brotliDecompressSync(body, options)
            : encoding === "zstd"
              ? zstdDecompressSync(body, options)
              : encoding === undefined || encoding === "identity"
                ? body
                : undefined;
    if (decoded === undefined) return undefined;
    const parsed: unknown = JSON.parse(decoded.toString("utf8"));
    return record(parsed) && record(parsed.error) ? parsed.error : undefined;
  } catch {
    return undefined;
  }
}

function isExplicitRateLimit(error: Record<string, unknown> | undefined): boolean {
  if (error === undefined) return false;
  const { code, type, message } = error;
  const fields = [code, type, message].filter(
    (field): field is string => typeof field === "string",
  );
  if (fields.some((field) => PERMANENT_ERROR.test(field))) return false;
  return [code, type].some(
    (field) => typeof field === "string" && TRANSIENT_CODES.has(field.toLowerCase()),
  );
}

async function forwardResponse(
  upstream: IncomingMessage,
  reply: ServerResponse,
  nextDelay: () => number,
  onFailure: (failure: TransportFailure) => void,
): Promise<void> {
  const headers = forwardedHeaders(upstream.headers);
  const status = upstream.statusCode ?? 502;
  // Node does not follow redirects; prevent the downstream client from doing
  // so either. The configured upstream is the only allowed credential target.
  if (status >= 300 && status < 400) delete headers.location;
  if (status === 413) {
    // Native Codex retries generic 413s. A local terminal 400 prevents sending
    // the same oversized context five more times; retain the real status for UI.
    onFailure({ turn_error_code: "provider_request_too_large", turn_error_http_status: 413 });
    delete headers["retry-after"];
    reply.writeHead(400, headers);
    upstream.pipe(reply);
    return;
  }
  // Only inspect the known rejection and rate limits missing retry advice.
  if (status !== 400 && (status !== 429 || headers["retry-after"] !== undefined)) {
    reply.writeHead(status, headers);
    upstream.pipe(reply);
    return;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  let streaming = false;
  for await (const chunk of upstream as AsyncIterable<Buffer>) {
    if (!streaming) {
      size += chunk.length;
      if (size <= MAX_ERROR_BYTES) {
        chunks.push(chunk);
        continue;
      }
      streaming = true;
      reply.writeHead(status, headers);
      for (const buffered of chunks) {
        await writeChunk(reply, buffered);
      }
      chunks.length = 0;
    }
    await writeChunk(reply, chunk);
  }
  if (!streaming) {
    const body = Buffer.concat(chunks);
    const error = readError(body, upstream.headers["content-encoding"]);
    let localStatus = status;
    if (status === 400 && isRecoverableGatewayRejection(error)) {
      // This is a local retry signal, not a claim that upstream returned 503.
      // Native Codex owns the single five-retry budget (including mixed network
      // failures). Preserve upstream facts for the terminal adapter error.
      onFailure({ turn_error_code: "invalid_request_error", turn_error_http_status: 400 });
      localStatus = 503;
      headers["retry-after"] ??= String(nextDelay());
    } else if (status === 429 && isExplicitRateLimit(error)) {
      headers["retry-after"] ??= String(nextDelay());
    }
    reply.writeHead(localStatus, headers);
    reply.end(body);
  } else {
    reply.end();
  }
}

async function writeChunk(reply: Writable, chunk: Buffer): Promise<void> {
  if (reply.destroyed) throw new Error("Model transport closed.");
  if (reply.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      reply.off("drain", drained);
      reply.off("close", closed);
      reply.off("error", closed);
    };
    const drained = () => {
      cleanup();
      resolve();
    };
    const closed = () => {
      cleanup();
      reject(new Error("Model transport closed."));
    };
    reply.once("drain", drained);
    reply.once("close", closed);
    reply.once("error", closed);
  });
}

async function forwardRequestBody(
  request: IncomingMessage,
  headers: IncomingHttpHeaders,
  images: ModelRequestImages,
  signal: AbortSignal,
  start: (headers: IncomingHttpHeaders) => ClientRequest,
): Promise<void> {
  if (request.method !== "POST") {
    request.pipe(start(headers));
    return;
  }
  let chunks: Buffer[] = [];
  let size = 0;
  let passthrough: ClientRequest | undefined;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    signal.throwIfAborted();
    if (passthrough) {
      await writeChunk(passthrough, chunk);
      continue;
    }
    size += chunk.length;
    if (size > MAX_IMAGE_REQUEST_BUFFER_BYTES) {
      // Optimization is bounded; larger requests retain the existing streaming
      // behavior and the configured provider's own admission policy.
      passthrough = start(headers);
      for (const buffered of chunks) await writeChunk(passthrough, buffered);
      chunks = [];
      await writeChunk(passthrough, chunk);
    } else {
      chunks.push(chunk);
    }
  }
  if (passthrough) {
    passthrough.end();
    return;
  }
  const body = await images.optimize(Buffer.concat(chunks), headers["content-encoding"], signal);
  signal.throwIfAborted();
  headers["content-length"] = String(body.length);
  start(headers).end(body);
}

export type CodexProviderTransport = {
  apiBaseUrl?: string;
  apiKey: string;
  readFailureDetails: () => TransportFailure | undefined;
  close: () => Promise<void>;
};

/** Invocation-local HTTP compatibility, never a second request/retry owner. */
export async function createCodexProviderTransport(input: {
  apiBaseUrl?: string;
  apiKey: string;
}): Promise<CodexProviderTransport> {
  if (input.apiBaseUrl === undefined)
    return { apiKey: input.apiKey, readFailureDetails: () => undefined, close: async () => {} };
  let target: URL;
  try {
    target = new URL(input.apiBaseUrl);
    if (
      !["http:", "https:"].includes(target.protocol) ||
      target.username ||
      target.password ||
      target.hash
    )
      throw new Error();
  } catch {
    throw new Error("Invalid model API base URL.");
  }
  try {
    validateHeaderValue("authorization", `Bearer ${input.apiKey}`);
  } catch {
    throw new Error("Invalid model API credential.");
  }
  const agent =
    target.protocol === "https:"
      ? new HttpsAgent({ keepAlive: true })
      : new HttpAgent({ keepAlive: true });
  const apiKey = randomBytes(32).toString("hex");
  const expectedAuth = Buffer.from(`Bearer ${apiKey}`);
  const pending = new Set<ClientRequest>();
  const images = new ModelRequestImages();
  const bodies = new Set<AbortController>();
  let host = "";
  let closed = false;
  let rateLimitStreak = 0;
  let lastFailure: TransportFailure | undefined;
  const server = createServer((request, reply) => {
    const auth = Buffer.from(request.headers.authorization ?? "");
    if (
      closed ||
      request.headers.host !== host ||
      request.headers.origin !== undefined ||
      request.headers["sec-fetch-site"] !== undefined ||
      auth.length !== expectedAuth.length ||
      !timingSafeEqual(auth, expectedAuth)
    ) {
      reply.writeHead(403, { connection: "close" }).end();
      return;
    }
    // Only the native Responses endpoints and model discovery; no open proxy,
    // browser cookies, arbitrary paths, redirect following or local file access.
    const allowed =
      (request.method === "POST" &&
        ["/responses", "/responses/compact"].includes(request.url ?? "")) ||
      (request.method === "GET" && request.url === "/models");
    if (!allowed) {
      reply.writeHead(404, { connection: "close" }).end();
      return;
    }
    lastFailure = undefined;
    const url = new URL(target);
    url.pathname = `${target.pathname.replace(/\/+$/, "")}${request.url}`;
    const headers = forwardedHeaders(request.headers);
    headers.host = target.host;
    headers.authorization = `Bearer ${input.apiKey}`;
    delete headers.cookie;
    const controller = new AbortController();
    bodies.add(controller);
    request.on("error", () => reply.destroy());
    reply.once("close", () => {
      controller.abort();
      bodies.delete(controller);
    });
    const start = (outgoingHeaders: IncomingHttpHeaders) => {
      controller.signal.throwIfAborted();
      const upstream = (target.protocol === "https:" ? httpsRequest : httpRequest)(url, {
        method: request.method,
        headers: outgoingHeaders,
        agent,
      });
      pending.add(upstream);
      upstream.once("close", () => pending.delete(upstream));
      // Preserve interrupted SSE/socket failures for the native retry owner.
      upstream.on("error", () => {
        lastFailure = undefined;
        reply.destroy();
      });
      reply.once("close", () => upstream.destroy());
      upstream.on("response", (response) => {
        if (response.statusCode !== 429 && response.statusCode !== 400) rateLimitStreak = 0;
        response.on("error", () => reply.destroy());
        void forwardResponse(
          response,
          reply,
          () => {
            const seconds = Math.min(16, 2 ** Math.min(rateLimitStreak++, 4));
            return seconds + Math.floor(Math.random() * 2);
          },
          (failure) => {
            lastFailure = failure;
          },
        ).catch(() => reply.destroy());
      });
      return upstream;
    };
    void forwardRequestBody(request, headers, images, controller.signal, start).catch(() =>
      reply.destroy(),
    );
  });
  // Large prompts and long model turns keep their existing invocation deadline.
  server.requestTimeout = 0;
  server.on("upgrade", (_request, socket) => socket.destroy());
  server.on("connect", (_request, socket) => socket.destroy());
  server.on("clientError", (_error, socket) => socket.destroy());
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  } catch {
    agent.destroy();
    server.close();
    throw new Error("Could not start local model transport.");
  }
  const address = server.address();
  if (address === null || typeof address === "string") {
    agent.destroy();
    server.close();
    throw new Error("Local model transport did not open.");
  }
  host = `127.0.0.1:${address.port}`;
  let closing: Promise<void> | undefined;
  return {
    apiBaseUrl: `http://${host}`,
    apiKey,
    readFailureDetails: () => lastFailure,
    close() {
      closing ??= new Promise<void>((resolve) => {
        closed = true;
        images.clear();
        for (const controller of bodies) controller.abort();
        server.close(() => resolve());
        server.closeAllConnections();
        for (const request of pending) request.destroy();
        agent.destroy();
      });
      return closing;
    },
  };
}
