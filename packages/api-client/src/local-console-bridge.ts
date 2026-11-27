import { createLocalConsoleApiClient } from "./local-console.js";
import {
  openLocalConsoleBridgeSession,
  type LocalConsoleBridgeSession,
} from "./local-console-bridge-session.js";
import type { TuttiApiFetch } from "./http.js";

export const LOCAL_CONSOLE_IDLE_CHECK_MS = 5 * 60_000;
const SESSION_LIFETIME_MS = 12 * 60 * 60_000;
// Renew before a long setup/validation can cross the fixed setup-access deadline.
const SESSION_RENEWAL_MS = SESSION_LIFETIME_MS - 5 * 60_000;
export type LocalConsoleConnectionState = "ready" | "recovering" | "lost";
export type LocalConsoleBrowserConnection = Pick<
  LocalConsoleBridgeSession,
  "client" | "bootstrap" | "signal" | "dispose"
> & {
  state: LocalConsoleConnectionState;
  /** Activity-aware local check. A failed recovery stays latched until explicit reconnect. */
  check: () => Promise<void>;
  reconnect: () => Promise<void>;
};

/** One logical connection survives native session replacement without remounting forms. */
export async function connectLocalConsoleBrowser(options: {
  accessUrl: string;
  accountDisplayName: string;
  registerAccount: (token: string) => Promise<unknown>;
  onLost: () => void;
  signal: AbortSignal;
  fetch?: TuttiApiFetch;
  /** Native-only fresh entry authority. Browser connections remain explicitly initiated. */
  recoverAccessUrl?: () => Promise<string>;
  onStateChange?: (state: LocalConsoleConnectionState, error?: unknown) => void;
}): Promise<LocalConsoleBrowserConnection> {
  const lifetime = new AbortController();
  const open = (accessUrl: string) => {
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(120_000)]);
    return waitFor(
      openLocalConsoleBridgeSession({
        ...options,
        accessUrl,
        signal,
        onLost: () => {},
      }),
      signal,
    );
  };
  let session: LocalConsoleBridgeSession | undefined;
  let state: LocalConsoleConnectionState = "ready";
  let pending: Promise<void> | null = null;
  let failure: Error | undefined;
  let requests = 0;
  const setState = (next: LocalConsoleConnectionState, error?: unknown) => {
    state = next;
    options.onStateChange?.(next, error);
  };
  const dispose = () => {
    lifetime.abort();
    session?.dispose();
  };
  options.signal.addEventListener("abort", dispose, { once: true });
  try {
    options.signal.throwIfAborted();
    session = await open(options.accessUrl);
    lifetime.signal.throwIfAborted();
  } catch (error) {
    dispose();
    throw error;
  } finally {
    options.signal.removeEventListener("abort", dispose);
  }

  const fresh = () =>
    session &&
    !session.signal.aborted &&
    Date.now() - session.lastActivity() < LOCAL_CONSOLE_IDLE_CHECK_MS &&
    Date.now() - session.startedAt <
      (options.recoverAccessUrl ? SESSION_RENEWAL_MS : SESSION_LIFETIME_MS);

  const check = (): Promise<void> => {
    if (lifetime.signal.aborted)
      return Promise.reject(new Error("Local Console connection closed."));
    if (pending) return pending;
    if (state === "lost")
      return Promise.reject(failure ?? new Error("Local Console reconnection required."));
    if (fresh()) return Promise.resolve();
    pending = (async () => {
      if (
        session &&
        Date.now() - session.startedAt >=
          (options.recoverAccessUrl ? SESSION_RENEWAL_MS : SESSION_LIFETIME_MS)
      )
        session.dispose();
      if (session && !session.signal.aborted) {
        try {
          await session.client.heartbeat();
          return;
        } catch (error) {
          if (!session.signal.aborted) throw error;
        }
      }
      lifetime.signal.throwIfAborted();
      if (!options.recoverAccessUrl) throw new Error("Local Console reconnection required.");
      setState("recovering");
      const accessUrl = await waitFor(
        options.recoverAccessUrl(),
        AbortSignal.any([lifetime.signal, AbortSignal.timeout(90_000)]),
      );
      lifetime.signal.throwIfAborted();
      session = await open(accessUrl);
      lifetime.signal.throwIfAborted();
      failure = undefined;
      setState("ready");
    })()
      .catch((error: unknown) => {
        if (!lifetime.signal.aborted) {
          failure =
            error instanceof Error ? error : new Error("Local Console reconnection required.");
          setState("lost", error);
          if (!options.recoverAccessUrl) dispose();
          options.onLost();
        }
        throw error;
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  };

  // This URL is only a typed-client namespace; every dispatch uses the current exact native origin.
  const clientOrigin = session.origin;
  const client = createLocalConsoleApiClient({
    baseUrl: clientOrigin,
    fetch: async (input, init) => {
      const target = new URL(input);
      if (target.origin !== clientOrigin || !target.pathname.startsWith("/local-console/v1/"))
        throw new Error("Invalid Console operation.");
      const signal = AbortSignal.any([lifetime.signal, ...(init?.signal ? [init.signal] : [])]);
      signal.throwIfAborted();
      await waitFor(check(), signal);
      signal.throwIfAborted();
      const current = session!;
      // This credential-bearing POST is an explicitly read-only endpoint, not a command.
      const canReplayRead =
        (init?.method ?? "GET") === "GET" ||
        target.pathname === "/local-console/v1/account/managed-usage";
      const dispatch = (to: LocalConsoleBridgeSession) =>
        to.transport(to.origin + target.pathname + target.search, { ...init, signal });
      requests++;
      try {
        const result = await dispatch(current);
        if (!current.signal.aborted) return result;
        // Session errors also arrive as safe HTTP envelopes. Only reads may be repeated.
        if (!canReplayRead) {
          void check().catch(() => {});
          return result;
        }
      } catch (error) {
        if (signal.aborted || !current.signal.aborted) throw error;
        if (!canReplayRead) {
          void check().catch(() => {});
          throw error;
        }
      } finally {
        requests--;
      }
      await waitFor(check(), signal);
      signal.throwIfAborted();
      // At most one read replay; no retry loop when the fresh connection also fails.
      const retried = session!;
      try {
        return await dispatch(retried);
      } finally {
        if (retried.signal.aborted && !lifetime.signal.aborted) {
          failure = new Error("Local Console reconnection required.");
          setState("lost", failure);
          options.onLost();
        }
      }
    },
  });
  return {
    client,
    get bootstrap() {
      return session!.bootstrap;
    },
    get state() {
      return state;
    },
    signal: lifetime.signal,
    dispose,
    // Successful requests already renew local activity. Do not add pings during active work.
    check: () => (requests > 0 ? Promise.resolve() : check()),
    reconnect: () => {
      if (pending) return pending;
      failure = undefined;
      state = "recovering";
      session?.dispose();
      return check();
    },
  };
}

/** Cancelling one waiting operation must not cancel recovery for the other callers. */
async function waitFor<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort: () => void = () => {};
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        abort = () => reject(new Error("Local Console request cancelled."));
        signal.addEventListener("abort", abort, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
