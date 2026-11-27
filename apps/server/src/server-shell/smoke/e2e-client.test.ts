import { describe, expect, it } from "vitest";

import type { TuttiApiRequestInput, TuttiApiRequestInit } from "@tutti/api-client";
import type { RelayProjectRef } from "@tutti/shared/ids";

import {
  createE2ESmokeSession,
  loginJoinAndOpenWorkspace,
  loginRelaySmokeAccount,
  pollE2ESmoke,
} from "./e2e-client.js";

type RecordedRequest = {
  method: string;
  url: string;
  path: string;
  headers: Record<string, string>;
  body?: string;
};

const FIXED_NOW = new Date("2026-06-16T00:00:00.000Z");

function requestUrl(input: TuttiApiRequestInput): string {
  if (typeof input === "string") {
    return input;
  }

  return input.toString();
}

function recordHeaders(headers: Headers): Record<string, string> {
  const output: Record<string, string> = {};
  headers.forEach((value, key) => {
    output[key] = value;
  });
  return output;
}

function headersFromInit(headersInit: TuttiApiRequestInit["headers"]): Headers {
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

function jsonResponse(value: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(value), {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

describe("E2E smoke API helper", () => {
  it("logs in with explicit OTP delivery and carries Relay cookies", async () => {
    const requests: RecordedRequest[] = [];
    const fetch = (input: TuttiApiRequestInput, init: TuttiApiRequestInit = {}) => {
      const url = requestUrl(input);
      const path = new URL(url).pathname;
      const method = init.method ?? "GET";
      const headers = headersFromInit(init.headers);
      requests.push({
        method,
        url,
        path,
        headers: recordHeaders(headers),
        ...(typeof init.body === "string" ? { body: init.body } : {}),
      });

      if (method === "POST" && path === "/api/v1/auth/email/start") {
        return Promise.resolve(
          jsonResponse({
            disposition: { kind: "otp_sent" },
            result: {
              challenge: {
                challenge_ref: "relay_auth_challenge_fixture",
                email_hint: "s***@example.test",
                expires_at: FIXED_NOW.toISOString(),
                resend_after: FIXED_NOW.toISOString(),
              },
            },
          }),
        );
      }
      if (method === "POST" && path === "/api/v1/auth/email/verify") {
        return Promise.resolve(
          jsonResponse(
            {
              command_id: "idem_login",
              disposition: { kind: "account_created" },
              result: {
                account: {
                  account_ref: "acct_smoke",
                  email: "smoke@example.test",
                  display_name: "Smoke",
                  avatar: { kind: "initials", initials: "SM", color: "green" },
                },
                account_session: {
                  account_session_ref: "accsess_smoke",
                  account_ref: "acct_smoke",
                  created_at: FIXED_NOW.toISOString(),
                  transport: "http_only_cookie",
                },
              },
            },
            {
              headers: {
                "set-cookie":
                  "tutti_relay_account_session=session-secret; HttpOnly; Path=/; SameSite=Lax",
              },
            },
          ),
        );
      }

      if (method === "GET" && path === "/api/v1/me") {
        return Promise.resolve(
          jsonResponse({
            account: {
              account_ref: "acct_smoke",
              email: "smoke@example.test",
              display_name: "Smoke",
              avatar: { kind: "initials", initials: "SM", color: "green" },
            },
            account_session: {
              account_session_ref: "accsess_smoke",
              account_ref: "acct_smoke",
              created_at: FIXED_NOW.toISOString(),
              transport: "http_only_cookie",
            },
          }),
        );
      }

      return Promise.resolve(
        jsonResponse(
          { error: { code: "not_found", message: path, retryable: false } },
          {
            status: 404,
          },
        ),
      );
    };

    const session = createE2ESmokeSession({
      relayBaseUrl: "http://127.0.0.1:4370",
      fetch,
      now: () => FIXED_NOW,
    });

    await loginRelaySmokeAccount(session, {
      readCode: () => Promise.resolve("123456"),
      email: "smoke@example.test",
      display_name: "Smoke",
    });
    await session.relay.getMe();

    const loginRequest = requests[0];
    expect(loginRequest).toMatchObject({
      method: "POST",
      path: "/api/v1/auth/email/start",
    });
    expect(loginRequest?.headers.origin).toBe("http://127.0.0.1:4370");
    const loginBody = JSON.parse(loginRequest?.body ?? "{}") as {
      command_id: string;
      issued_at: string;
      payload: unknown;
    };
    expect(loginBody.command_id).toMatch(/^idem_/u);
    expect(loginBody.issued_at).toBe(FIXED_NOW.toISOString());
    expect(loginBody.payload).toEqual({ email: "smoke@example.test" });

    const meRequest = requests[2];
    expect(meRequest?.headers.cookie).toBe("tutti_relay_account_session=session-secret");
    expect(meRequest?.headers.origin).toBe("http://127.0.0.1:4370");
  });

  it("runs login, join accept, project open, and returns a project-scoped Host client", async () => {
    const relayProjectRef = "relayproj_smoke" as RelayProjectRef;
    const logs: string[] = [];
    const requests: RecordedRequest[] = [];
    const fetch = (input: TuttiApiRequestInput, init: TuttiApiRequestInit = {}) => {
      const url = requestUrl(input);
      const path = new URL(url).pathname;
      const method = init.method ?? "GET";
      const headers = headersFromInit(init.headers);
      requests.push({
        method,
        url,
        path,
        headers: recordHeaders(headers),
        ...(typeof init.body === "string" ? { body: init.body } : {}),
      });

      if (method === "GET" && path === "/join/join_visible_secret") {
        return Promise.resolve(
          jsonResponse({
            token_state: "valid",
            relay_project: {
              relay_project_ref: relayProjectRef,
              display_name: "Smoke Project",
              host_status: "online",
            },
            next: { kind: "login_required" },
          }),
        );
      }

      if (method === "POST" && path === "/api/v1/auth/email/start") {
        return Promise.resolve(
          jsonResponse({
            disposition: { kind: "otp_sent" },
            result: {
              challenge: {
                challenge_ref: "relay_auth_challenge_fixture",
                email_hint: "s***@example.test",
                expires_at: FIXED_NOW.toISOString(),
                resend_after: FIXED_NOW.toISOString(),
              },
            },
          }),
        );
      }
      if (method === "POST" && path === "/api/v1/auth/email/verify") {
        return Promise.resolve(
          jsonResponse(
            {
              command_id: "idem_login",
              disposition: { kind: "account_created" },
              result: {
                account: {
                  account_ref: "acct_smoke",
                  email: "smoke@example.test",
                  display_name: "Smoke",
                  avatar: { kind: "initials", initials: "SM", color: "green" },
                },
                account_session: {
                  account_session_ref: "accsess_smoke",
                  account_ref: "acct_smoke",
                  created_at: FIXED_NOW.toISOString(),
                  transport: "http_only_cookie",
                },
              },
            },
            {
              headers: {
                "set-cookie":
                  "tutti_relay_account_session=session-secret; HttpOnly; Path=/; SameSite=Lax",
              },
            },
          ),
        );
      }

      if (method === "POST" && path === "/api/v1/join/join_visible_secret/accept") {
        return Promise.resolve(
          jsonResponse({
            command_id: "idem_accept",
            disposition: { kind: "joined" },
            result: {
              relay_project: {
                relay_project_ref: relayProjectRef,
                display_name: "Smoke Project",
                host_status: "online",
              },
              account: {
                account_ref: "acct_smoke",
                email: "smoke@example.test",
                display_name: "Smoke",
                avatar: { kind: "initials", initials: "SM", color: "green" },
              },
              membership: {
                membership_ref: "member_smoke",
                relay_project_ref: relayProjectRef,
                label: "owner",
                joined_at: FIXED_NOW.toISOString(),
              },
              client_session: {
                client_session_id: "client_smoke",
                relay_project_ref: relayProjectRef,
                account_ref: "acct_smoke",
                created_at: FIXED_NOW.toISOString(),
              },
            },
          }),
        );
      }

      if (method === "POST" && path === `/api/v1/projects/${relayProjectRef}/open`) {
        return Promise.resolve(
          jsonResponse({
            command_id: "idem_open",
            disposition: { kind: "opened" },
            result: {
              relay_project: {
                relay_project_ref: relayProjectRef,
                display_name: "Smoke Project",
                host_status: "online",
              },
              membership: {
                membership_ref: "member_smoke",
                relay_project_ref: relayProjectRef,
                label: "owner",
                joined_at: FIXED_NOW.toISOString(),
              },
              client_session: {
                client_session_id: "client_smoke",
                relay_project_ref: relayProjectRef,
                account_ref: "acct_smoke",
                created_at: FIXED_NOW.toISOString(),
              },
              open_url: `/projects/${relayProjectRef}/workspace`,
              presence: {
                online_count: 1,
                sample_members: [],
                members: [
                  {
                    account_ref: "acct_smoke",
                    display_name: "Smoke User",
                    avatar: { kind: "initials", initials: "SU", color: "green" },
                    membership_ref: "member_smoke",
                    label: "owner",
                    joined_at: FIXED_NOW.toISOString(),
                    online: true,
                  },
                ],
                observed_at: FIXED_NOW.toISOString(),
              },
            },
          }),
        );
      }

      if (method === "GET" && path === `/projects/${relayProjectRef}/host/api/v1/bootstrap`) {
        return Promise.resolve(
          jsonResponse({
            ok: true,
          }),
        );
      }

      return Promise.resolve(
        jsonResponse(
          { error: { code: "not_found", message: path, retryable: false } },
          {
            status: 404,
          },
        ),
      );
    };

    const session = createE2ESmokeSession({
      relayBaseUrl: "http://127.0.0.1:4370",
      fetch,
      now: () => FIXED_NOW,
      log: (line) => logs.push(line),
    });

    const workspace = await loginJoinAndOpenWorkspace(session, {
      joinToken: "join_visible_secret",
      login: {
        readCode: () => Promise.resolve("123456"),
        email: "smoke@example.test",
        display_name: "Smoke",
      },
    });
    const bootstrap = await workspace.host.getBootstrap();

    expect(workspace.relayProjectRef).toBe(relayProjectRef);
    expect(bootstrap).toEqual({ ok: true });
    expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      "GET /join/join_visible_secret",
      "POST /api/v1/auth/email/start",
      "POST /api/v1/auth/email/verify",
      "POST /api/v1/join/join_visible_secret/accept",
      `POST /api/v1/projects/${relayProjectRef}/open`,
      `GET /projects/${relayProjectRef}/host/api/v1/bootstrap`,
    ]);
    for (const request of requests.slice(1)) {
      expect(request.headers.origin).toBe("http://127.0.0.1:4370");
    }
    for (const request of requests.slice(3)) {
      expect(request.headers.cookie).toBe("tutti_relay_account_session=session-secret");
    }
    for (const request of requests.filter((item) => item.method === "POST")) {
      const body = JSON.parse(request.body ?? "{}") as { command_id: string };
      expect(body.command_id).toMatch(/^idem_/u);
    }

    expect(logs.length).toBe(4);
    for (const line of logs) {
      expect(line).not.toContain("join_visible_secret");
      const entry = JSON.parse(line) as {
        service: string;
        component: string;
        stage?: string;
      };
      expect(entry.service).toBe("tutti-smoke");
      expect(entry.component).toBe("e2e-client");
    }
  });

  it("polls typed projections with bounded structured output", async () => {
    const logs: string[] = [];
    let value = 0;

    const result = await pollE2ESmoke({
      label: "execution-idle",
      read: () => {
        value += 1;
        return Promise.resolve({ value });
      },
      predicate: (projection) => projection.value === 3,
      describe: (projection) => ({ value: projection.value }),
      sleep: () => Promise.resolve(),
      timeoutMs: 1_000,
      intervalMs: 1,
      now: () => FIXED_NOW,
      log: (line) => logs.push(line),
    });

    expect(result).toEqual({ value: 3 });
    expect(logs).toHaveLength(1);
    expect(JSON.parse(logs[0] ?? "{}")).toMatchObject({
      level: "info",
      service: "tutti-smoke",
      component: "e2e-client",
      message: "e2e smoke poll matched",
      label: "execution-idle",
      attempts: 3,
      value: 3,
    });
  });
});
