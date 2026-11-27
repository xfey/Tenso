import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import type { LocalConsoleInvocationContext } from "./invocation-context.js";

export const LOCAL_CONSOLE_SESSION_COOKIE = "tutti_local_console_session";
const ACCESS_TOKEN_TTL_MS = 60_000;
const ACCOUNT_CONTINUATION_TTL_MS = 15 * 60_000;
const SESSION_TTL_MS = 12 * 60 * 60 * 1_000;

type ExpiringValue = {
  hash: string;
  expiresAt: number;
};

type LocalConsoleAccessToken = ExpiringValue & {
  accountReady: boolean;
  context: LocalConsoleInvocationContext;
};

type LocalConsoleSession = ExpiringValue & {
  csrfToken: string;
  defaultContextHash: string;
};

type LocalConsoleContext = ExpiringValue & {
  accountReady: boolean;
  accountDisplayName?: string;
  accountHandoffToken?: string;
  accountHandoffExpiresAt?: number;
  sessionHash: string;
  context: LocalConsoleInvocationContext;
};

function createSecret(): string {
  return randomBytes(32).toString("base64url");
}

function hashSecret(value: string): string {
  return createHash("sha256").update(value).digest("base64url");
}

function secretEquals(value: string, expectedHash: string): boolean {
  const actual = Buffer.from(hashSecret(value));
  const expected = Buffer.from(expectedHash);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export type IssuedLocalConsoleAccessToken = {
  token: string;
  expires_at: string;
};

export type ExchangedLocalConsoleSession = {
  sessionToken?: string;
  contextToken: string;
  csrfToken: string;
  expires_at: string;
};

export type ReadLocalConsoleSession = {
  accountReady: boolean;
  accountDisplayName?: string;
  accountHandoff?: {
    token: string;
    expires_at: string;
  };
  csrfToken: string;
  context: LocalConsoleInvocationContext;
};

function normalizeAccountDisplayName(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized === undefined || normalized === "" || normalized.length > 80
    ? undefined
    : normalized;
}

export class LocalConsoleSessionRegistry {
  readonly #accessTokens = new Map<string, LocalConsoleAccessToken>();
  readonly #sessions = new Map<string, LocalConsoleSession>();
  readonly #contexts = new Map<string, LocalConsoleContext>();
  readonly #now: () => Date;
  #browserSessionToken: string | undefined;

  constructor(options: { now?: () => Date } = {}) {
    this.#now = options.now ?? (() => new Date());
  }

  issueAccessToken(context: LocalConsoleInvocationContext): IssuedLocalConsoleAccessToken {
    return this.#issueAccessToken({
      accountReady: false,
      context,
      ttlMs: ACCESS_TOKEN_TTL_MS,
    });
  }

  issueAccountContinuation(context: LocalConsoleInvocationContext): IssuedLocalConsoleAccessToken {
    return this.#issueAccessToken({
      accountReady: true,
      context,
      ttlMs: ACCOUNT_CONTINUATION_TTL_MS,
    });
  }

  #issueAccessToken(options: {
    accountReady: boolean;
    context: LocalConsoleInvocationContext;
    ttlMs: number;
  }): IssuedLocalConsoleAccessToken {
    this.#purgeExpired();
    const token = createSecret();
    const expiresAt = this.#now().getTime() + options.ttlMs;
    this.#accessTokens.set(hashSecret(token), {
      accountReady: options.accountReady,
      hash: hashSecret(token),
      expiresAt,
      context: options.context,
    });
    return { token, expires_at: new Date(expiresAt).toISOString() };
  }

  exchangeAccessToken(
    token: string,
    existingSessionToken?: string,
    accountDisplayName?: string,
    isolated = false,
  ): ExchangedLocalConsoleSession | null {
    this.#purgeExpired();
    const accessTokenHash = hashSecret(token);
    const accessToken = this.#accessTokens.get(accessTokenHash);
    if (
      accessToken === undefined ||
      accessToken.expiresAt <= this.#now().getTime() ||
      !secretEquals(token, accessToken.hash)
    ) {
      return null;
    }
    this.#accessTokens.delete(accessTokenHash);

    let sessionToken: string | undefined;
    let sessionHash = "";
    let session: LocalConsoleSession | undefined;
    if (!isolated && existingSessionToken !== undefined) {
      sessionHash = hashSecret(existingSessionToken);
      const existingSession = this.#sessions.get(sessionHash);
      if (
        existingSession !== undefined &&
        existingSession.expiresAt > this.#now().getTime() &&
        secretEquals(existingSessionToken, existingSession.hash)
      ) {
        session = existingSession;
      }
    }

    if (!isolated && session === undefined && this.#browserSessionToken !== undefined) {
      const sharedSessionHash = hashSecret(this.#browserSessionToken);
      const sharedSession = this.#sessions.get(sharedSessionHash);
      if (
        sharedSession !== undefined &&
        sharedSession.expiresAt > this.#now().getTime() &&
        secretEquals(this.#browserSessionToken, sharedSession.hash)
      ) {
        sessionToken = this.#browserSessionToken;
        sessionHash = sharedSessionHash;
        session = sharedSession;
      }
    }

    if (session === undefined) {
      sessionToken = createSecret();
      if (!isolated) this.#browserSessionToken = sessionToken;
      sessionHash = hashSecret(sessionToken);
      session = {
        hash: sessionHash,
        csrfToken: createSecret(),
        expiresAt: this.#now().getTime() + SESSION_TTL_MS,
        defaultContextHash: "",
      };
      this.#sessions.set(sessionHash, session);
    }

    const contextToken = createSecret();
    const contextHash = hashSecret(contextToken);
    const normalizedAccountDisplayName = accessToken.accountReady
      ? normalizeAccountDisplayName(accountDisplayName)
      : undefined;
    session.defaultContextHash = contextHash;
    this.#contexts.set(contextHash, {
      accountReady: accessToken.accountReady,
      ...(normalizedAccountDisplayName === undefined
        ? {}
        : { accountDisplayName: normalizedAccountDisplayName }),
      ...(accessToken.accountReady
        ? {
            accountHandoffToken: token,
            accountHandoffExpiresAt: accessToken.expiresAt,
          }
        : {}),
      hash: contextHash,
      expiresAt: session.expiresAt,
      sessionHash,
      context: accessToken.context,
    });

    return {
      ...(sessionToken === undefined ? {} : { sessionToken }),
      contextToken,
      csrfToken: session.csrfToken,
      expires_at: new Date(session.expiresAt).toISOString(),
    };
  }

  /** Inspect only a fresh native entry, never an account-ready continuation. */
  readEntryContext(token: string): LocalConsoleInvocationContext | null {
    this.#purgeExpired();
    const access = this.#accessTokens.get(hashSecret(token));
    return access && !access.accountReady && secretEquals(token, access.hash)
      ? access.context
      : null;
  }

  revokeAccessToken(token: string): void {
    this.#accessTokens.delete(hashSecret(token));
  }

  revokeSession(token: string): void {
    this.#sessions.delete(hashSecret(token));
    this.#purgeExpired();
  }

  readSession(token: string | undefined, contextToken?: string): ReadLocalConsoleSession | null {
    this.#purgeExpired();
    if (token === undefined || token.trim() === "") {
      return null;
    }
    const session = this.#sessions.get(hashSecret(token));
    if (
      session === undefined ||
      session.expiresAt <= this.#now().getTime() ||
      !secretEquals(token, session.hash)
    ) {
      return null;
    }

    const contextHash =
      contextToken === undefined ? session.defaultContextHash : hashSecret(contextToken);
    const context = this.#contexts.get(contextHash);
    if (
      context === undefined ||
      context.sessionHash !== hashSecret(token) ||
      context.expiresAt <= this.#now().getTime() ||
      (contextToken !== undefined && !secretEquals(contextToken, context.hash))
    ) {
      return null;
    }
    return {
      accountReady: context.accountReady,
      ...(context.accountDisplayName === undefined
        ? {}
        : { accountDisplayName: context.accountDisplayName }),
      ...(context.accountHandoffToken === undefined || context.accountHandoffExpiresAt === undefined
        ? {}
        : {
            accountHandoff: {
              token: context.accountHandoffToken,
              expires_at: new Date(context.accountHandoffExpiresAt).toISOString(),
            },
          }),
      csrfToken: session.csrfToken,
      context: context.context,
    };
  }

  #purgeExpired(): void {
    const now = this.#now().getTime();
    for (const [key, value] of this.#accessTokens) {
      if (value.expiresAt <= now) {
        this.#accessTokens.delete(key);
      }
    }
    for (const [key, value] of this.#sessions) {
      if (value.expiresAt <= now) {
        this.#sessions.delete(key);
      }
    }
    if (
      this.#browserSessionToken !== undefined &&
      !this.#sessions.has(hashSecret(this.#browserSessionToken))
    ) {
      this.#browserSessionToken = undefined;
    }
    for (const [key, value] of this.#contexts) {
      if (value.expiresAt <= now || !this.#sessions.has(value.sessionHash)) {
        this.#contexts.delete(key);
      }
    }
  }
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  if (header === undefined) {
    return {};
  }
  const cookies: Record<string, string> = {};
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (name !== "") {
      cookies[name] = value;
    }
  }
  return cookies;
}

export function localConsoleSessionCookie(token: string, expiresAt: string): string {
  return [
    `${LOCAL_CONSOLE_SESSION_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Expires=${new Date(expiresAt).toUTCString()}`,
  ].join("; ");
}
