import {
  createLocalConsoleApiClient,
  type LocalConsoleApiClient,
  type LocalConsoleBootstrap,
} from "./local-console.js";
import { requestJson, type TuttiApiFetch } from "./http.js";

export type LocalConsoleBridgeSession = {
  transport: TuttiApiFetch;
  origin: string;
  lastActivity: () => number;
  startedAt: number;
  client: LocalConsoleApiClient;
  bootstrap: LocalConsoleBootstrap;
  signal: AbortSignal;
  dispose: () => void;
};

/** Exact rendezvous result only. No discovery, cookies, persistent storage or Relay proxy. */
export async function openLocalConsoleBridgeSession(options: {
  accessUrl: string;
  accountDisplayName: string;
  registerAccount: (token: string) => Promise<unknown>;
  onLost: () => void;
  signal: AbortSignal;
  fetch?: TuttiApiFetch;
}): Promise<LocalConsoleBridgeSession> {
  const url = new URL(options.accessUrl);
  const params = new URLSearchParams(url.hash.slice(1));
  const accessToken = params.get("access_token");
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.pathname !== "/console" ||
    url.search ||
    url.username ||
    url.password ||
    params.size !== 1 ||
    !accessToken ||
    !/^[A-Za-z0-9_-]{43}$/u.test(accessToken)
  )
    throw new Error("Invalid Local Console entry.");

  const lifetime = new AbortController();
  let bridgeToken = "";
  let ready = false;
  const startedAt = Date.now();
  let lastActivity = startedAt;
  const fetchImpl: TuttiApiFetch =
    options.fetch ?? (globalThis.fetch.bind(globalThis) as TuttiApiFetch);
  const transport = {
    baseUrl: `${url.origin}/local-console/bridge/v1`,
    credentials: "omit" as const,
    fetch: fetchImpl,
  };
  const dispose = () => {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    const token = bridgeToken;
    bridgeToken = "";
    if (token)
      void requestJson(transport, "/disconnect", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(3_000),
      }).catch(() => {});
  };
  const call = async <T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> => {
    lifetime.signal.throwIfAborted();
    const timeoutMs =
      path === "/request" &&
      typeof body === "object" &&
      body !== null &&
      "method" in body &&
      body.method === "POST"
        ? 660_000
        : 60_000;
    const combined = AbortSignal.any([
      lifetime.signal,
      ...(signal ? [signal] : []),
      AbortSignal.timeout(timeoutMs),
    ]);
    const requestedAt = Date.now();
    const result = await requestJson<T>(transport, path, {
      method: "POST",
      signal: combined,
      ...(bridgeToken ? { headers: { authorization: `Bearer ${bridgeToken}` } } : {}),
      ...(body === undefined ? {} : { body }),
    });
    combined.throwIfAborted();
    lastActivity = Math.max(lastActivity, requestedAt);
    return result;
  };
  options.signal.addEventListener("abort", dispose, { once: true });
  try {
    options.signal.throwIfAborted();
    const entry = await call<{ bridge_token: string }>(
      "/session",
      { access_token: accessToken },
      options.signal,
    );
    if (!/^[A-Za-z0-9_-]{43}$/u.test(entry.bridge_token))
      throw new Error("Invalid Local Console session.");
    bridgeToken = entry.bridge_token;
    const continuation = await call<{ access_token: string }>(
      "/account",
      undefined,
      options.signal,
    );
    if (!/^[A-Za-z0-9_-]{43}$/u.test(continuation.access_token))
      throw new Error("Invalid account continuation.");
    await options.registerAccount(continuation.access_token);
    options.signal.throwIfAborted();
    lifetime.signal.throwIfAborted();
    await call(
      "/account/complete",
      { access_token: continuation.access_token, account_display_name: options.accountDisplayName },
      options.signal,
    );

    const bridgeFetch: TuttiApiFetch = async (input, init) => {
      const target = new URL(input);
      if (target.origin !== url.origin || !target.pathname.startsWith("/local-console/v1/"))
        throw new Error("Invalid Console operation.");
      try {
        const data = await call<unknown>(
          "/request",
          {
            method: init?.method ?? "GET",
            path: target.pathname.slice("/local-console/v1".length) + target.search,
            ...(init?.body === undefined ? {} : { body: init.body }),
          },
          init?.signal,
        );
        return {
          ok: true,
          status: 200,
          text: () => {
            lifetime.signal.throwIfAborted();
            return Promise.resolve(JSON.stringify(data));
          },
        };
      } catch (error) {
        // requestJson's adapter preserves status/code by returning a safe JSON error envelope.
        const failure = error as { statusCode?: number; code?: string; requestId?: string };
        if (
          ready &&
          !lifetime.signal.aborted &&
          !init?.signal?.aborted &&
          (!failure.statusCode ||
            [
              "bridge_session_required",
              "console_setup_access_invalid",
              "response_read_error",
              "response_parse_error",
            ].includes(failure.code ?? ""))
        ) {
          dispose();
          options.onLost();
        }
        if (failure.statusCode)
          return {
            ok: false,
            status: failure.statusCode,
            text: () =>
              Promise.resolve(
                JSON.stringify({
                  error: {
                    code: failure.code,
                    request_id: failure.requestId,
                    message: "Local Console operation could not be completed.",
                    retryable: false,
                  },
                }),
              ),
          };
        throw new Error(
          "Local Console connection was lost. Reconnect this computer; an accepted operation may still finish.",
          { cause: error },
        );
      }
    };
    const client = createLocalConsoleApiClient({ baseUrl: url.origin, fetch: bridgeFetch });
    const bootstrap = await client.getBootstrap();
    if (bootstrap.account_gate?.status !== "ready")
      throw new Error("Local Console account is not ready.");
    ready = true;
    return {
      client,
      bootstrap,
      signal: lifetime.signal,
      dispose,
      transport: bridgeFetch,
      origin: url.origin,
      lastActivity: () => lastActivity,
      startedAt,
    };
  } catch (error) {
    dispose();
    throw error;
  } finally {
    options.signal.removeEventListener("abort", dispose);
  }
}
