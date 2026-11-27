import { setTimeout as sleep } from "node:timers/promises";

import {
  createHostProjectApiClientFromRelay,
  createRelayApiClientFromRelay,
  type HostProjectApiClient,
  type EmailLoginChallengeProjection,
  type LoginResponse,
  type OpenProjectResponse,
  type RelayApiClient,
  type TuttiApiClientOptions,
  type TuttiApiFetch,
  type TuttiApiHeadersInit,
  type AcceptJoinResponse,
  type JoinEntryProjection,
  type TuttiApiResponse,
} from "@tutti/api-client";
import type { RelayProjectRef } from "@tutti/shared/ids";
import { serializeRuntimeLogLine } from "@tutti/shared/utils";

export type SmokeEmailLoginInput = {
  email: string;
  display_name?: string;
  readCode: (challenge: EmailLoginChallengeProjection) => Promise<string>;
};

const DEFAULT_POLL_TIMEOUT_MS = 30_000;
const DEFAULT_POLL_INTERVAL_MS = 500;

export type E2ESmokeLogSink = (line: string) => void;

export type E2ESmokeClientOptions = {
  relayBaseUrl: string;
  origin?: string;
  fetch?: TuttiApiFetch;
  now?: () => Date;
  log?: E2ESmokeLogSink;
};

export type E2ESmokeSession = {
  relayBaseUrl: string;
  origin: string;
  relay: RelayApiClient;
  cookieJar: E2ESmokeCookieJar;
  fetch: TuttiApiFetch;
  now: () => Date;
  log?: E2ESmokeLogSink;
  hostForProject: (relayProjectRef: RelayProjectRef) => HostProjectApiClient;
};

export type LoginJoinAndOpenWorkspaceInput = {
  joinToken: string;
  login: SmokeEmailLoginInput;
};

export type LoginJoinAndOpenWorkspaceResult = {
  joinEntry: JoinEntryProjection;
  login: LoginResponse;
  acceptJoin: AcceptJoinResponse;
  openProject: OpenProjectResponse;
  relayProjectRef: RelayProjectRef;
  host: HostProjectApiClient;
};

export type E2ESmokePollOptions<TValue> = {
  label: string;
  read: () => Promise<TValue>;
  predicate: (value: TValue) => boolean;
  timeoutMs?: number;
  intervalMs?: number;
  log?: E2ESmokeLogSink;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  describe?: (value: TValue) => Record<string, unknown>;
};

export class E2ESmokeFlowError extends Error {
  constructor(
    public readonly code:
      | "missing_fetch"
      | "join_entry_invalid"
      | "join_accept_missing_project"
      | "project_open_failed"
      | "poll_timeout",
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "E2ESmokeFlowError";
  }
}

export class E2ESmokeCookieJar {
  private readonly cookies = new Map<string, string>();

  getCookieHeader(): string | undefined {
    if (this.cookies.size === 0) {
      return undefined;
    }

    return Array.from(this.cookies.entries())
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }

  storeFromResponse(response: TuttiApiResponse): void {
    if (response.headers === undefined) {
      return;
    }

    for (const setCookieHeader of readSetCookieHeaders(response.headers)) {
      this.storeSetCookieHeader(setCookieHeader);
    }
  }

  private storeSetCookieHeader(header: string): void {
    const [pair, ...attributes] = header.split(";");
    const separatorIndex = pair?.indexOf("=") ?? -1;
    if (pair === undefined || separatorIndex <= 0) {
      return;
    }

    const name = pair.slice(0, separatorIndex).trim();
    const value = pair.slice(separatorIndex + 1).trim();
    if (name === "") {
      return;
    }

    const shouldDelete = attributes.some((attribute) => {
      const [attributeName, attributeValue] = attribute.trim().split("=", 2);
      return attributeName?.toLowerCase() === "max-age" && attributeValue === "0";
    });
    if (shouldDelete) {
      this.cookies.delete(name);
      return;
    }

    this.cookies.set(name, value);
  }
}

function defaultNow(): Date {
  return new Date();
}

function resolveFetch(fetchImpl: TuttiApiFetch | undefined): TuttiApiFetch {
  if (fetchImpl !== undefined) {
    return fetchImpl;
  }
  if (globalThis.fetch === undefined) {
    throw new E2ESmokeFlowError("missing_fetch", "No fetch implementation is available.");
  }

  return globalThis.fetch.bind(globalThis) as TuttiApiFetch;
}

function resolveOrigin(options: { relayBaseUrl: string; origin?: string }): string {
  if (options.origin !== undefined && options.origin.trim() !== "") {
    return new URL(options.origin).origin;
  }

  return new URL(options.relayBaseUrl).origin;
}

function readSetCookieHeaders(headers: { get: (name: string) => string | null }): string[] {
  const withGetSetCookie = headers as {
    getSetCookie?: () => string[];
  };
  const explicit = withGetSetCookie.getSetCookie?.();
  if (explicit !== undefined && explicit.length > 0) {
    return explicit;
  }

  const combined = headers.get("set-cookie");
  return combined === null ? [] : splitCombinedSetCookieHeader(combined);
}

function headersFromInit(headersInit: TuttiApiHeadersInit | undefined): Headers {
  const headers = new Headers();
  if (headersInit === undefined) {
    return headers;
  }

  if (Array.isArray(headersInit)) {
    for (const [key, value] of headersInit) {
      headers.set(key, value);
    }
    return headers;
  }

  if ("forEach" in headersInit && typeof headersInit.forEach === "function") {
    headersInit.forEach((value, key) => headers.set(key, value));
    return headers;
  }

  const recordHeaders = headersInit as Record<string, string>;
  for (const [key, value] of Object.entries(recordHeaders)) {
    headers.set(key, value);
  }

  return headers;
}

function splitCombinedSetCookieHeader(value: string): string[] {
  const headers: string[] = [];
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== ",") {
      continue;
    }

    const rest = value.slice(index + 1);
    if (/^\s*[^=;,\s]+=/.test(rest)) {
      headers.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  headers.push(value.slice(start).trim());

  return headers.filter((header) => header !== "");
}

function createCookieAwareFetch(options: {
  fetch?: TuttiApiFetch;
  cookieJar: E2ESmokeCookieJar;
  origin: string;
}): TuttiApiFetch {
  const fetchImpl = resolveFetch(options.fetch);

  return async (input, init = {}) => {
    const headers = headersFromInit(init.headers);
    if (!headers.has("origin")) {
      headers.set("origin", options.origin);
    }

    const cookieHeader = options.cookieJar.getCookieHeader();
    if (cookieHeader !== undefined && !headers.has("cookie")) {
      headers.set("cookie", cookieHeader);
    }

    const response = await fetchImpl(input, {
      ...init,
      headers,
    });
    options.cookieJar.storeFromResponse(response);

    return response;
  };
}

function relayClientOptions(input: {
  relayBaseUrl: string;
  fetch: TuttiApiFetch;
}): TuttiApiClientOptions {
  return {
    relayBaseUrl: input.relayBaseUrl,
    fetch: input.fetch,
    credentials: "include",
  };
}

function emitSmokeLog(
  session: Pick<E2ESmokeSession, "log" | "now">,
  stage: string,
  fields: Record<string, unknown> = {},
): void {
  session.log?.(
    serializeRuntimeLogLine({
      level: "info",
      service: "tutti-smoke",
      component: "e2e-client",
      message: "e2e smoke step completed",
      fields: {
        stage,
        ...fields,
      },
      now: session.now,
    }),
  );
}

function readRelayProjectRefFromJoin(joinEntry: JoinEntryProjection): RelayProjectRef | undefined {
  if (joinEntry.relay_project !== undefined) {
    return joinEntry.relay_project.relay_project_ref;
  }
  if (joinEntry.next.kind === "open_workspace") {
    return joinEntry.next.relay_project_ref;
  }

  return undefined;
}

function requireRelayProjectRef(input: {
  acceptJoin: AcceptJoinResponse;
  joinEntry: JoinEntryProjection;
}): RelayProjectRef {
  const relayProjectRef =
    input.acceptJoin.result?.relay_project.relay_project_ref ??
    readRelayProjectRefFromJoin(input.joinEntry);
  if (relayProjectRef === undefined) {
    throw new E2ESmokeFlowError(
      "join_accept_missing_project",
      "Relay join did not return a project ref.",
      {
        accept_disposition: input.acceptJoin.disposition.kind,
        join_next: input.joinEntry.next.kind,
      },
    );
  }

  return relayProjectRef;
}

export function createE2ESmokeSession(options: E2ESmokeClientOptions): E2ESmokeSession {
  const cookieJar = new E2ESmokeCookieJar();
  const origin = resolveOrigin(options);
  const now = options.now ?? defaultNow;
  const fetch = createCookieAwareFetch({
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    cookieJar,
    origin,
  });
  const relayBaseUrl = options.relayBaseUrl;
  const relay = createRelayApiClientFromRelay({
    relayBaseUrl,
    fetch,
    credentials: "include",
  });

  return {
    relayBaseUrl,
    origin,
    relay,
    cookieJar,
    fetch,
    now,
    ...(options.log === undefined ? {} : { log: options.log }),
    hostForProject: (relayProjectRef) =>
      createHostProjectApiClientFromRelay({
        ...relayClientOptions({ relayBaseUrl, fetch }),
        relayProjectRef,
      }),
  };
}

export async function loginRelaySmokeAccount(
  session: E2ESmokeSession,
  input: SmokeEmailLoginInput,
): Promise<LoginResponse> {
  const start = await session.relay.startEmailLogin({ email: input.email }, { now: session.now });
  if (start.result === undefined) throw new Error("Email login challenge was not returned");
  const code = await input.readCode(start.result.challenge);
  const response = await session.relay.verifyEmailLogin(
    {
      challenge_ref: start.result.challenge.challenge_ref,
      code,
    },
    { now: session.now },
  );
  if (response.result?.account.profile_complete === false && input.display_name !== undefined) {
    await session.relay.completeAccountProfile(
      { display_name: input.display_name },
      { now: session.now },
    );
  }
  emitSmokeLog(session, "relay_login", {
    disposition: response.disposition.kind,
    account_ref: response.result?.account.account_ref,
  });

  return response;
}

export async function loginJoinAndOpenWorkspace(
  session: E2ESmokeSession,
  input: LoginJoinAndOpenWorkspaceInput,
): Promise<LoginJoinAndOpenWorkspaceResult> {
  const joinEntry = await session.relay.getJoinEntry(input.joinToken);
  emitSmokeLog(session, "join_entry", {
    token_state: joinEntry.token_state,
    next: joinEntry.next.kind,
    relay_project_ref: readRelayProjectRefFromJoin(joinEntry),
  });
  if (joinEntry.token_state !== "valid") {
    throw new E2ESmokeFlowError("join_entry_invalid", "Relay join token is invalid or expired.", {
      token_state: joinEntry.token_state,
      next: joinEntry.next.kind,
    });
  }

  const login = await loginRelaySmokeAccount(session, input.login);
  const acceptJoin = await session.relay.acceptJoin(input.joinToken, { now: session.now });
  const relayProjectRef = requireRelayProjectRef({ acceptJoin, joinEntry });
  emitSmokeLog(session, "join_accept", {
    disposition: acceptJoin.disposition.kind,
    relay_project_ref: relayProjectRef,
  });

  const openProject = await session.relay.openProject(relayProjectRef, { now: session.now });
  emitSmokeLog(session, "project_open", {
    disposition: openProject.disposition.kind,
    relay_project_ref: relayProjectRef,
    client_session_created: openProject.result?.client_session !== undefined,
  });
  if (openProject.disposition.kind !== "opened") {
    throw new E2ESmokeFlowError("project_open_failed", "Relay project is not openable.", {
      disposition: openProject.disposition.kind,
      relay_project_ref: relayProjectRef,
    });
  }

  return {
    joinEntry,
    login,
    acceptJoin,
    openProject,
    relayProjectRef,
    host: session.hostForProject(relayProjectRef),
  };
}

export async function pollE2ESmoke<TValue>(options: E2ESmokePollOptions<TValue>): Promise<TValue> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const sleepImpl = options.sleep ?? sleep;
  const now = options.now ?? defaultNow;
  const startedAt = Date.now();
  let attempts = 0;
  let lastValue: TValue | undefined;

  for (;;) {
    attempts += 1;
    const value = await options.read();
    lastValue = value;
    if (options.predicate(value)) {
      options.log?.(
        serializeRuntimeLogLine({
          level: "info",
          service: "tutti-smoke",
          component: "e2e-client",
          message: "e2e smoke poll matched",
          fields: {
            label: options.label,
            attempts,
            ...(options.describe?.(value) ?? {}),
          },
          now,
        }),
      );
      return value;
    }

    if (Date.now() - startedAt >= timeoutMs) {
      throw new E2ESmokeFlowError("poll_timeout", "Timed out waiting for smoke condition.", {
        label: options.label,
        attempts,
        ...(lastValue === undefined ? {} : { last: options.describe?.(lastValue) }),
      });
    }

    await sleepImpl(intervalMs);
  }
}
