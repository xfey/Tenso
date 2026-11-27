import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { resolveRelayUrl } from "../cli/launch.js";
import { serializeRuntimeLogLine } from "@tutti/shared/utils";
import { appendHostLogLine, getHostLogFilePath } from "../cli/machine-local.js";
import { LOCAL_CONSOLE_SESSION_COOKIE, type LocalConsoleSessionRegistry } from "./session.js";

const BASE = "/local-console/bridge/v1";
const IDLE_MS = 15 * 60_000;
const LIFETIME_MS = 12 * 60 * 60_000;
const secret = () => randomBytes(32).toString("base64url");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const tokenPattern = /^[A-Za-z0-9_-]{43}$/u;

type BridgeSession = {
  origin: string;
  session: string;
  context: string;
  csrf: string;
  expires: number;
  touched: number;
  continuation?: string;
};

/** No caller-controlled destinations, control routes, session cookies or header forwarding. */
export function isConsoleBridgeOperation(method: string, path: string): boolean {
  if (method === "GET") {
    return (
      [
        "/bootstrap",
        "/projects",
        "/heartbeat",
        "/package-update",
        "/package-update?refresh=true",
      ].includes(path) || /^\/projects\/prj_[A-Za-z0-9]{1,64}\/feishu-setup$/u.test(path)
    );
  }
  return (
    method === "POST" &&
    ([
      "/folders/pick",
      "/folders/create",
      "/providers/models",
      "/projects/launch",
      "/package-update",
      "/account/managed-usage",
    ].includes(path) ||
      /^\/projects\/prj_[A-Za-z0-9]{1,64}\/(?:open|invite|stop|visibility|relocate|custom-endpoint|restore-priority)$/u.test(
        path,
      ) ||
      /^\/managed-projects\/(?:prepare|authorize|read|reconcile|validate|launch)$/u.test(path))
  );
}

function validOrigin(origin: unknown): origin is string {
  if (typeof origin !== "string") return false;
  try {
    const url = new URL(origin);
    return (
      url.origin === origin &&
      !url.username &&
      !url.password &&
      (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1"))
    );
  } catch {
    return false;
  }
}

function objectWithKeys(
  value: unknown,
  required: string[],
  optional: string[] = [],
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => required.includes(key) || optional.includes(key))
  );
}

export function registerConsoleBrowserBridge(
  app: FastifyInstance,
  options: {
    sessions: LocalConsoleSessionRegistry;
    now?: () => Date;
    tuttiHome?: string;
  },
) {
  const registry = new Map<string, BridgeSession>();
  app.addHook("onResponse", (request, reply, done) => {
    if (options.tuttiHome && request.url.startsWith(`${BASE}/`)) {
      const suffix = request.url.slice(BASE.length);
      const stage = [
        "/session",
        "/account",
        "/account/complete",
        "/request",
        "/disconnect",
      ].includes(suffix)
        ? suffix.slice(1).replaceAll("/", "_")
        : "rejected";
      try {
        appendHostLogLine(
          getHostLogFilePath(options.tuttiHome),
          serializeRuntimeLogLine({
            service: "host",
            component: "console-bridge",
            level: reply.statusCode >= 400 ? "warn" : "info",
            message: "Console bridge request",
            now: options.now ?? (() => new Date()),
            fields: { request_id: request.id, stage, status: reply.statusCode },
          }),
        );
      } catch {
        /* Diagnostic failure never changes access or reveals request data. */
      }
    }
    done();
  });
  const now = () => (options.now?.() ?? new Date()).getTime();
  const remove = (key: string, entry: BridgeSession) => {
    options.sessions.revokeSession(entry.session);
    if (entry.continuation) options.sessions.revokeAccessToken(entry.continuation);
    registry.delete(key);
  };
  const purge = () => {
    for (const [key, entry] of registry) {
      if (entry.expires <= now() || entry.touched + IDLE_MS <= now()) remove(key, entry);
    }
  };
  const fail = (request: FastifyRequest, reply: FastifyReply, status: number, code: string) =>
    reply.code(status).send({
      error: {
        code,
        message: "Reconnect this computer from Projects.",
        retryable: false,
        request_id: request.id,
      },
    });

  // A preflight is only a transport negotiation. Every actual request separately authenticates
  // its native-configured origin and entry capability; a successful OPTIONS grants no access.
  app.addHook("onRequest", (request, reply, done) => {
    if (!request.url.startsWith(`${BASE}/`)) return done();
    reply.header("cache-control", "no-store").header("vary", "Origin");
    if (!validOrigin(request.headers.origin)) {
      void fail(request, reply, 403, "bridge_origin_rejected");
      return;
    }
    if (request.url.includes("?")) {
      void fail(request, reply, 400, "bridge_input_invalid");
      return;
    }
    reply
      .header("access-control-allow-origin", request.headers.origin)
      .header("access-control-expose-headers", "x-tutti-request-id");
    if (request.method === "OPTIONS") {
      const requested = String(request.headers["access-control-request-headers"] ?? "")
        .toLowerCase()
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);
      if (
        request.headers["access-control-request-method"] !== "POST" ||
        requested.some((v) => !["authorization", "content-type"].includes(v))
      ) {
        void fail(request, reply, 403, "bridge_preflight_rejected");
        return;
      }
      reply
        .header("access-control-allow-methods", "POST")
        .header("access-control-allow-headers", "authorization, content-type")
        .header("access-control-allow-private-network", "true");
      void reply.code(204).send();
      return;
    }
    done();
  });
  app.options(`${BASE}/*`, (_request, reply) => reply.code(204).send());

  app.post(`${BASE}/session`, (request, reply) => {
    purge();
    const body = request.body;
    if (
      !objectWithKeys(body, ["access_token"]) ||
      typeof body.access_token !== "string" ||
      !tokenPattern.test(body.access_token)
    )
      return fail(request, reply, 400, "bridge_input_invalid");
    const context = options.sessions.readEntryContext(body.access_token);
    const origin = request.headers.origin;
    const configured = context ? resolveRelayUrl(context.environment).replace(/\/$/u, "") : null;
    if (!context || !validOrigin(origin) || configured !== origin)
      return fail(request, reply, 403, "bridge_entry_rejected");
    if (registry.size >= 16) return fail(request, reply, 429, "bridge_capacity_reached");
    const session = options.sessions.exchangeAccessToken(
      body.access_token,
      undefined,
      undefined,
      true,
    );
    if (!session?.sessionToken) return fail(request, reply, 401, "bridge_entry_expired");
    const token = secret();
    registry.set(hash(token), {
      origin,
      session: session.sessionToken,
      context: session.contextToken,
      csrf: session.csrfToken,
      touched: now(),
      expires: now() + LIFETIME_MS,
    });
    return { bridge_token: token };
  });

  function authenticate(request: FastifyRequest): [string, BridgeSession] | null {
    purge();
    const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/u.exec(
      String(request.headers.authorization ?? ""),
    )?.[1];
    const key = bearer ? hash(bearer) : "";
    const entry = registry.get(key);
    if (
      !entry ||
      entry.origin !== request.headers.origin ||
      !options.sessions.readSession(entry.session, entry.context)
    )
      return null;
    entry.touched = now();
    return [key, entry];
  }

  app.post(`${BASE}/disconnect`, (request, reply) => {
    const auth = authenticate(request);
    if (!auth) return fail(request, reply, 401, "bridge_session_required");
    if (request.body !== undefined) return fail(request, reply, 400, "bridge_input_invalid");
    remove(...auth);
    return { status: "disconnected" };
  });
  app.post(`${BASE}/account`, (request, reply) => {
    const auth = authenticate(request);
    if (!auth) return fail(request, reply, 401, "bridge_session_required");
    if (request.body !== undefined) return fail(request, reply, 400, "bridge_input_invalid");
    const entry = auth[1];
    const session = options.sessions.readSession(entry.session, entry.context)!;
    if (session.accountReady) return fail(request, reply, 409, "bridge_account_already_ready");
    if (entry.continuation) options.sessions.revokeAccessToken(entry.continuation);
    const issued = options.sessions.issueAccountContinuation(session.context);
    entry.continuation = issued.token;
    return { access_token: issued.token, expires_at: issued.expires_at };
  });
  app.post(`${BASE}/account/complete`, (request, reply) => {
    const auth = authenticate(request);
    if (!auth) return fail(request, reply, 401, "bridge_session_required");
    const entry = auth[1];
    const body = request.body;
    if (
      !objectWithKeys(body, ["access_token", "account_display_name"]) ||
      body.access_token !== entry.continuation ||
      typeof body.access_token !== "string" ||
      typeof body.account_display_name !== "string" ||
      !body.account_display_name.trim() ||
      body.account_display_name.length > 80
    )
      return fail(request, reply, 400, "bridge_account_mismatch");
    const session = options.sessions.exchangeAccessToken(
      body.access_token,
      undefined,
      body.account_display_name,
      true,
    );
    if (!session?.sessionToken) return fail(request, reply, 401, "bridge_account_expired");
    options.sessions.revokeSession(entry.session);
    entry.session = session.sessionToken;
    entry.context = session.contextToken;
    entry.csrf = session.csrfToken;
    delete entry.continuation;
    return { status: "ready" };
  });
  app.post(`${BASE}/request`, async (request, reply) => {
    const auth = authenticate(request);
    if (!auth) return fail(request, reply, 401, "bridge_session_required");
    const [key, entry] = auth;
    const body = request.body;
    if (
      !objectWithKeys(body, ["method", "path"], ["body"]) ||
      typeof body.method !== "string" ||
      typeof body.path !== "string" ||
      !isConsoleBridgeOperation(body.method, body.path) ||
      (body.body !== undefined && typeof body.body !== "string") ||
      (body.method === "GET" && body.body !== undefined)
    )
      return fail(request, reply, 400, "bridge_operation_rejected");
    if (!options.sessions.readSession(entry.session, entry.context)?.accountReady)
      return fail(request, reply, 401, "bridge_account_required");
    const response = await app.inject({
      method: body.method as "GET" | "POST",
      url: `/local-console/v1${body.path}`,
      headers: {
        host: request.headers.host!,
        origin: `http://${request.headers.host}`,
        cookie: `${LOCAL_CONSOLE_SESSION_COOKIE}=${entry.session}`,
        "x-local-console-context": entry.context,
        "x-local-console-csrf": entry.csrf,
        ...(body.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body.body === undefined ? {} : { payload: body.body }),
    });
    purge();
    if (registry.get(key) !== entry) return fail(request, reply, 401, "bridge_session_required");
    if (response.rawPayload.length > 2 * 1024 * 1024)
      return fail(request, reply, 502, "bridge_response_too_large");
    let data: unknown;
    try {
      data = response.json();
    } catch {
      return fail(request, reply, 502, "bridge_response_invalid");
    }
    // The reused controller only needs a readiness marker; never expose native cookie/CSRF.
    if (
      body.path === "/bootstrap" &&
      typeof data === "object" &&
      data !== null &&
      "csrf_token" in data
    )
      data = { ...data, csrf_token: "bridge" };
    return reply.code(response.statusCode).send(data);
  });
  app.addHook("onClose", (_instance, done) => {
    for (const [key, entry] of registry) remove(key, entry);
    done();
  });
}
