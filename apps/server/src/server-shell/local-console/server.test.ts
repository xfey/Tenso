import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PUBLISHED_TUTTI_PACKAGE_NAME, parseExactSemver } from "../package-installation/index.js";
import type { BeginLocalConsolePackageUpdateResult } from "./package-update-service.js";
import { createLocalConsoleServer } from "./server.js";
import { getHostLogFilePath } from "../cli/machine-local.js";
import { LocalConsoleOperationCoordinator } from "./operation-coordinator.js";

const temporaryDirectories: string[] = [];

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "tutti-local-console-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("Local Console HTTP boundary", () => {
  it.each(["prepare", "authorize"])(
    "logs safe managed %s diagnostics for authentication and parser failures",
    async (operation) => {
      const cwd = temporaryDirectory(),
        tuttiHome = join(cwd, "home");
      const app = createLocalConsoleServer({
        controlToken: "control-token-long-enough-for-tests",
        cwd,
        env: { ...process.env, TUTTI_HOME: tuttiHome },
        webStaticRoot: false,
      });
      try {
        const path = `/local-console/v1/managed-projects/${operation}`;
        const headers = { host: "127.0.0.1:4399", "content-type": "application/json" };
        const unauthenticated = await app.inject({
          method: "POST",
          url: path,
          headers,
          payload: {},
        });
        const malformed = await app.inject({
          method: "POST",
          url: path,
          headers,
          payload: '{"secret-fixture":"private-parser-fixture"',
        });
        expect(unauthenticated.statusCode).toBe(401);
        expect(malformed.statusCode).toBe(400);
        const first = String(unauthenticated.headers["x-tutti-request-id"]),
          second = String(malformed.headers["x-tutti-request-id"]);
        expect(first).not.toBe(second);
        const log = readFileSync(getHostLogFilePath(tuttiHome), "utf8");
        expect(log).toContain(first);
        expect(log).toContain(second);
        expect(log).toContain("managed-creation");
        expect(log).toContain("session_required");
        expect(log).not.toContain("private-parser-fixture");
        expect(log).not.toContain("secret-fixture");
        expect(malformed.body).not.toContain("private-parser-fixture");
      } finally {
        await app.close();
      }
    },
  );
  it("exchanges one-time access for an HttpOnly session and enforces CSRF", async () => {
    const cwd = realpathSync(temporaryDirectory());
    const defaultDirectory = join(cwd, "Tenso");
    const operations = new LocalConsoleOperationCoordinator();
    const app = createLocalConsoleServer({
      operationCoordinator: operations,
      controlToken: "control-token-that-is-long-enough-for-tests",
      cwd,
      defaultProjectsDirectory: defaultDirectory,
      env: { ...process.env, TUTTI_HOME: join(cwd, ".tutti") },
      webStaticRoot: false,
      runtime: {
        instanceId: "instance-id-long-enough-for-tests",
        version: "0.1.75",
        entrypoint: "/tmp/tutti-test.js",
        startedAt: "2026-08-14T00:00:00.000Z",
        pid: 123,
      },
      packageUpdateCompletion: {
        source_version: "0.1.61",
        target_version: "0.1.62",
        restart_failure_count: 1,
      },
    });
    const host = "127.0.0.1:4399";
    const origin = `http://${host}`;

    const unauthorized = await app.inject({
      method: "POST",
      url: "/local-console/v1/access-tokens",
      headers: { host },
      payload: { source: "terminal", current_directory: cwd },
    });
    expect(unauthorized.statusCode).toBe(401);

    const accessResponse = await app.inject({
      method: "POST",
      url: "/local-console/v1/access-tokens",
      headers: {
        host,
        authorization: "Bearer control-token-that-is-long-enough-for-tests",
      },
      payload: { source: "terminal", current_directory: cwd },
    });
    expect(accessResponse.statusCode).toBe(200);
    const accessToken = accessResponse.json<{ access_token: string }>().access_token;

    const sessionResponse = await app.inject({
      method: "POST",
      url: "/local-console/v1/session",
      headers: { host, origin, "sec-fetch-site": "same-origin" },
      payload: { access_token: accessToken, account_display_name: "Spoofed account" },
    });
    expect(sessionResponse.statusCode).toBe(200);
    expect(sessionResponse.headers["set-cookie"]).toContain("HttpOnly");
    expect(sessionResponse.headers["set-cookie"]).toContain("SameSite=Strict");
    const cookie = String(sessionResponse.headers["set-cookie"]).split(";", 1)[0] as string;
    const exchanged = sessionResponse.json<{ csrf_token: string; context_token: string }>();
    const csrfToken = exchanged.csrf_token;
    const contextToken = exchanged.context_token;

    const readProjects = () =>
      app.inject({
        method: "GET",
        url: "/local-console/v1/projects",
        headers: { host, cookie, "x-local-console-context": contextToken },
      });
    expect((await readProjects()).json()).toEqual({ projects: [], restoring: false });
    const restore = operations.tryBeginBackgroundRestore()!;
    try {
      expect((await readProjects()).json()).toEqual({ projects: [], restoring: true });
    } finally {
      restore.release();
    }
    // A completed or failed restore releases the lease; other operations must not
    // leave the UI claiming that projects are still being resumed.
    await operations.runProjectOperation(async () => {
      expect((await readProjects()).json()).toEqual({ projects: [], restoring: false });
    });

    const reused = await app.inject({
      method: "POST",
      url: "/local-console/v1/session",
      headers: { host, origin },
      payload: { access_token: accessToken },
    });
    expect(reused.statusCode).toBe(401);

    const bootstrap = await app.inject({
      method: "GET",
      url: "/local-console/v1/bootstrap",
      headers: { host, cookie, "x-local-console-context": contextToken },
    });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.json()).toMatchObject({
      account_gate: { status: "required" },
      csrf_token: csrfToken,
      version: "0.1.75",
      invocation: { source: "terminal", current_directory: cwd },
    });
    expect(bootstrap.json()).not.toHaveProperty("package_update_completion");

    expect(
      bootstrap.json<{ default_projects_directory: string }>().default_projects_directory,
    ).toBe(defaultDirectory);
    expect(existsSync(defaultDirectory)).toBe(false);
    const folderPayload = {
      request_ref: "idem_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      display_name: "My project",
    };
    const folderHeaders = {
      host,
      origin,
      cookie,
      "x-local-console-context": contextToken,
      "x-local-console-csrf": csrfToken,
    };
    const accountRequired = await app.inject({
      method: "POST",
      url: "/local-console/v1/folders/create",
      headers: folderHeaders,
      payload: folderPayload,
    });
    expect(accountRequired.statusCode).toBe(403);
    expect(existsSync(defaultDirectory)).toBe(false);

    const rejectedContinuation = await app.inject({
      method: "POST",
      url: "/local-console/v1/account-continuations",
      headers: {
        host,
        origin,
        cookie,
        "x-local-console-context": contextToken,
        "x-local-console-csrf": "wrong",
      },
    });
    expect(rejectedContinuation.statusCode).toBe(403);

    const continuation = await app.inject({
      method: "POST",
      url: "/local-console/v1/account-continuations",
      headers: {
        host,
        origin,
        cookie,
        "x-local-console-context": contextToken,
        "x-local-console-csrf": csrfToken,
      },
    });
    expect(continuation.statusCode).toBe(200);
    const continuationAccessToken = continuation.json<{ access_token: string }>().access_token;

    const continuedSession = await app.inject({
      method: "POST",
      url: "/local-console/v1/session",
      headers: { host, origin, "sec-fetch-site": "same-origin" },
      payload: { access_token: continuationAccessToken, account_display_name: " Ada " },
    });
    expect(continuedSession.statusCode).toBe(200);
    expect(String(continuedSession.headers["set-cookie"]).split(";", 1)[0]).toBe(cookie);
    const continuedContextToken = continuedSession.json<{ context_token: string }>().context_token;
    const continuedBootstrap = await app.inject({
      method: "GET",
      url: "/local-console/v1/bootstrap",
      headers: { host, cookie, "x-local-console-context": continuedContextToken },
    });
    expect(continuedBootstrap.json()).toMatchObject({
      account_gate: { status: "ready", account: { display_name: "Ada" } },
      invocation: { source: "terminal", current_directory: cwd },
      package_update_completion: {
        source_version: "0.1.61",
        target_version: "0.1.62",
        restart_failure_count: 1,
      },
    });

    const readyFolderHeaders = {
      ...folderHeaders,
      "x-local-console-context": continuedContextToken,
    };
    for (const [operation, payload] of [
      ["visibility", { hidden: true }],
      [
        "custom-endpoint",
        {
          base_url: "https://models.example.test/v1",
          api_key: "private-key-fixture",
          model: "test-model",
        },
      ],
      ["relocate", { workspace_path: cwd, expected_path: cwd }],
    ] as const) {
      const url = `/local-console/v1/projects/prj_UNKNOWN/${operation}`;
      expect(
        (await app.inject({ method: "POST", url, headers: { host, origin }, payload })).statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: "POST",
            url,
            headers: { ...readyFolderHeaders, "x-local-console-csrf": "wrong" },
            payload,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: "POST",
            url,
            headers: { ...readyFolderHeaders, origin: "https://evil.test" },
            payload,
          })
        ).statusCode,
      ).toBe(403);
      if (operation === "custom-endpoint") {
        const notReady = await app.inject({ method: "POST", url, headers: folderHeaders, payload });
        expect(notReady.statusCode).toBe(403);
        expect(notReady.body).not.toContain("private-key-fixture");
        const invalid = await app.inject({
          method: "POST",
          url,
          headers: readyFolderHeaders,
          payload: { ...payload, unknown: "private-key-fixture" },
        });
        expect(invalid.statusCode).toBe(400);
        expect(invalid.body).not.toContain("private-key-fixture");
      }
      const result = await app.inject({
        method: "POST",
        url,
        headers: readyFolderHeaders,
        payload,
      });
      expect(result.statusCode).toBe(operation === "custom-endpoint" ? 422 : 409);
      expect(result.json<{ error: { code: string } }>().error.code).toBe(
        operation === "custom-endpoint" ? "project_target_not_found" : "project_not_found",
      );
    }

    for (const overrides of [
      { "x-local-console-csrf": "wrong" },
      { origin: "https://evil.test" },
    ]) {
      const denied = await app.inject({
        method: "POST",
        url: "/local-console/v1/folders/create",
        headers: { ...readyFolderHeaders, ...overrides },
        payload: folderPayload,
      });
      expect(denied.statusCode).toBe(403);
      expect(existsSync(defaultDirectory)).toBe(false);
    }
    const allocate = () =>
      app.inject({
        method: "POST",
        url: "/local-console/v1/folders/create",
        headers: readyFolderHeaders,
        payload: folderPayload,
      });
    const allocated = await allocate();
    expect(allocated.statusCode).toBe(200);
    expect(allocated.json()).toEqual({ workspace_path: join(defaultDirectory, "My project") });
    expect((await allocate()).json()).toEqual(allocated.json());
    expect(existsSync(join(defaultDirectory, "My project", ".git"))).toBe(false);

    const repeatedBootstrap = await app.inject({
      method: "GET",
      url: "/local-console/v1/bootstrap",
      headers: { host, cookie, "x-local-console-context": continuedContextToken },
    });
    expect(repeatedBootstrap.statusCode).toBe(200);
    expect(repeatedBootstrap.json()).not.toHaveProperty("package_update_completion");

    const missingFeishuSetup = await app.inject({
      method: "GET",
      url: "/local-console/v1/projects/prj_missing/feishu-setup",
      headers: { host, cookie, "x-local-console-context": continuedContextToken },
    });
    expect(missingFeishuSetup.statusCode).toBe(404);
    expect(missingFeishuSetup.json()).toMatchObject({
      error: { code: "project_not_found", retryable: false },
    });

    const replayedContinuation = await app.inject({
      method: "POST",
      url: "/local-console/v1/session",
      headers: { host, origin },
      payload: { access_token: continuationAccessToken },
    });
    expect(replayedContinuation.statusCode).toBe(401);

    const rejectedMutation = await app.inject({
      method: "POST",
      url: "/local-console/v1/projects/launch",
      headers: {
        host,
        origin,
        cookie,
        "x-local-console-context": contextToken,
        "x-local-console-csrf": "wrong",
      },
      payload: { workspace_path: join(cwd, "missing") },
    });
    expect(rejectedMutation.statusCode).toBe(403);

    const rejectedOpen = await app.inject({
      method: "POST",
      url: "/local-console/v1/projects/prj_missing/open",
      headers: {
        host,
        origin,
        cookie,
        "x-local-console-context": contextToken,
        "x-local-console-csrf": "wrong",
      },
    });
    expect(rejectedOpen.statusCode).toBe(403);

    const acceptedMutation = await app.inject({
      method: "POST",
      url: "/local-console/v1/projects/launch",
      headers: {
        host,
        origin,
        cookie,
        "x-local-console-context": contextToken,
        "x-local-console-csrf": csrfToken,
      },
      payload: { workspace_path: join(cwd, "missing") },
    });
    expect(acceptedMutation.statusCode).toBe(422);
    expect(acceptedMutation.json()).toMatchObject({
      error: { code: "project_folder_invalid" },
    });

    const invalidProjectMetadata = await app.inject({
      method: "POST",
      url: "/local-console/v1/projects/launch",
      headers: {
        host,
        origin,
        cookie,
        "x-local-console-context": contextToken,
        "x-local-console-csrf": csrfToken,
      },
      payload: {
        workspace_path: cwd,
        project: { display_name: "   ", description: "Optional description" },
      },
    });
    expect(invalidProjectMetadata.statusCode).toBe(422);
    expect(invalidProjectMetadata.json()).toMatchObject({
      error: { code: "project_display_name_invalid" },
    });

    const acceptedOpen = await app.inject({
      method: "POST",
      url: "/local-console/v1/projects/prj_missing/open",
      headers: {
        host,
        origin,
        cookie,
        "x-local-console-context": contextToken,
        "x-local-console-csrf": csrfToken,
      },
    });
    expect(acceptedOpen.statusCode).toBe(404);
    expect(acceptedOpen.json()).toMatchObject({ error: { code: "project_not_found" } });

    await app.close();
  });

  it("reuses browser authentication while keeping each CLI invocation context independent", async () => {
    const firstCwd = temporaryDirectory();
    const secondCwd = temporaryDirectory();
    const app = createLocalConsoleServer({
      controlToken: "control-token-that-is-long-enough-for-tests",
      cwd: firstCwd,
      env: { TUTTI_HOME: join(firstCwd, ".tutti") },
      webStaticRoot: false,
    });
    const host = "127.0.0.1:4399";
    const origin = `http://${host}`;
    const issueAccess = async (currentDirectory: string, relayUrl: string) => {
      const response = await app.inject({
        method: "POST",
        url: "/local-console/v1/access-tokens",
        headers: {
          host,
          authorization: "Bearer control-token-that-is-long-enough-for-tests",
        },
        payload: {
          source: "terminal",
          current_directory: currentDirectory,
          environment: { TUTTI_RELAY_URL: relayUrl },
        },
      });
      return response.json<{ access_token: string }>().access_token;
    };

    const firstSession = await app.inject({
      method: "POST",
      url: "/local-console/v1/session",
      headers: { host, origin },
      payload: { access_token: await issueAccess(firstCwd, "https://first.example") },
    });
    const cookie = String(firstSession.headers["set-cookie"]).split(";", 1)[0] as string;
    const first = firstSession.json<{ csrf_token: string; context_token: string }>();

    const secondSession = await app.inject({
      method: "POST",
      url: "/local-console/v1/session",
      headers: { host, origin, cookie },
      payload: { access_token: await issueAccess(secondCwd, "https://second.example") },
    });
    expect(secondSession.headers["set-cookie"]).toBeUndefined();
    const second = secondSession.json<{ csrf_token: string; context_token: string }>();
    expect(second.csrf_token).toBe(first.csrf_token);

    const firstBootstrap = await app.inject({
      method: "GET",
      url: "/local-console/v1/bootstrap",
      headers: { host, cookie, "x-local-console-context": first.context_token },
    });
    const secondBootstrap = await app.inject({
      method: "GET",
      url: "/local-console/v1/bootstrap",
      headers: { host, cookie, "x-local-console-context": second.context_token },
    });
    expect(firstBootstrap.json()).toMatchObject({
      invocation: { source: "terminal", current_directory: firstCwd },
    });
    expect(secondBootstrap.json()).toMatchObject({
      invocation: { source: "terminal", current_directory: secondCwd },
    });
    await app.close();
  });

  it("keeps package update discovery read-only and starts only a server-owned target", async () => {
    const cwd = temporaryDirectory();
    const tuttiHome = join(cwd, ".tutti");
    const sourceVersion = parseExactSemver("0.1.61");
    const targetVersion = parseExactSemver("0.1.62");
    if (sourceVersion === null || targetVersion === null) {
      throw new Error("Test versions are invalid.");
    }
    const update = {
      current_version: sourceVersion,
      latest_version: targetVersion,
      status: "ready" as const,
      can_update: true,
    };
    let blocked = true;
    const getStatus = vi.fn(() => Promise.resolve(update));
    const beginUpdate = vi.fn<() => Promise<BeginLocalConsolePackageUpdateResult>>(() => {
      if (blocked) {
        return Promise.resolve({
          status: "blocked",
          update: {
            ...update,
            status: "blocked",
            can_update: false,
            reason_code: "host_busy",
          },
        });
      }
      return Promise.resolve({
        status: "ready",
        preparation: {
          installation: {
            packageName: PUBLISHED_TUTTI_PACKAGE_NAME,
            currentVersion: sourceVersion,
            packageRoot: "/opt/npm/lib/node_modules/@xfey/tenso",
            globalRoot: "/opt/npm/lib/node_modules",
            npmExecutable: "/opt/npm/bin/npm",
            nodeExecutable: "/opt/npm/bin/node",
            npmEnvironment: { PATH: "/opt/npm/bin" },
          },
          target: {
            packageName: PUBLISHED_TUTTI_PACKAGE_NAME,
            version: targetVersion,
          },
          restore_project_ids: [],
          lease: {
            handoffTo: () => undefined,
            release: () => undefined,
            cancel: () => undefined,
          },
        },
      });
    });
    const startPackageUpdate = vi.fn(() => Promise.resolve({ pid: 456 }));
    let shutdownRequested = false;
    const app = createLocalConsoleServer({
      controlToken: "control-token-that-is-long-enough-for-tests",
      cwd,
      env: { TUTTI_HOME: tuttiHome },
      webStaticRoot: false,
      packageUpdateService: { getStatus, beginUpdate },
      startPackageUpdate,
      onShutdown: () => {
        shutdownRequested = true;
      },
    });
    const host = "127.0.0.1:4399";
    const origin = `http://${host}`;
    const access = await app.inject({
      method: "POST",
      url: "/local-console/v1/access-tokens",
      headers: {
        host,
        authorization: "Bearer control-token-that-is-long-enough-for-tests",
      },
      payload: { source: "terminal", current_directory: cwd },
    });
    const session = await app.inject({
      method: "POST",
      url: "/local-console/v1/session",
      headers: { host, origin },
      payload: { access_token: access.json<{ access_token: string }>().access_token },
    });
    const cookie = String(session.headers["set-cookie"]).split(";", 1)[0] as string;
    const credentials = session.json<{ csrf_token: string; context_token: string }>();
    const sessionHeaders = {
      host,
      cookie,
      "x-local-console-context": credentials.context_token,
    };

    const status = await app.inject({
      method: "GET",
      url: "/local-console/v1/package-update?refresh=true",
      headers: sessionHeaders,
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toEqual(update);
    expect(getStatus).toHaveBeenCalledWith({ refresh: true });

    const blockedStart = await app.inject({
      method: "POST",
      url: "/local-console/v1/package-update",
      headers: {
        ...sessionHeaders,
        origin,
        "x-local-console-csrf": credentials.csrf_token,
      },
    });
    expect(blockedStart.statusCode).toBe(409);
    expect(blockedStart.json()).toMatchObject({ error: { code: "host_busy" } });
    expect(startPackageUpdate).not.toHaveBeenCalled();

    const injectedTarget = await app.inject({
      method: "POST",
      url: "/local-console/v1/package-update",
      headers: {
        ...sessionHeaders,
        origin,
        "content-type": "application/json",
        "x-local-console-csrf": credentials.csrf_token,
      },
      payload: { target_version: "9.9.9" },
    });
    expect(injectedTarget.statusCode).toBe(400);

    blocked = false;
    const accepted = await app.inject({
      method: "POST",
      url: "/local-console/v1/package-update",
      headers: {
        ...sessionHeaders,
        origin,
        "x-local-console-csrf": credentials.csrf_token,
      },
    });
    expect(accepted.statusCode).toBe(202);
    expect(accepted.json()).toEqual({
      current_version: "0.1.61",
      latest_version: "0.1.62",
      status: "updating",
      can_update: false,
      phase: "preparing",
    });
    expect(startPackageUpdate).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setImmediate(resolve));
    expect(shutdownRequested).toBe(true);
    await app.close();
  });

  it("keeps desktop invocation explicit without inventing a current directory", async () => {
    const cwd = temporaryDirectory();
    const app = createLocalConsoleServer({
      controlToken: "control-token-that-is-long-enough-for-tests",
      cwd,
      env: { TUTTI_HOME: join(cwd, ".tutti") },
      webStaticRoot: false,
    });
    const host = "127.0.0.1:4399";
    const origin = `http://${host}`;
    const access = await app.inject({
      method: "POST",
      url: "/local-console/v1/access-tokens",
      headers: {
        host,
        authorization: "Bearer control-token-that-is-long-enough-for-tests",
      },
      payload: { source: "desktop", environment: {} },
    });
    const session = await app.inject({
      method: "POST",
      url: "/local-console/v1/session",
      headers: { host, origin },
      payload: { access_token: access.json<{ access_token: string }>().access_token },
    });
    const cookie = String(session.headers["set-cookie"]).split(";", 1)[0] as string;
    const contextToken = session.json<{ context_token: string }>().context_token;
    const bootstrap = await app.inject({
      method: "GET",
      url: "/local-console/v1/bootstrap",
      headers: { host, cookie, "x-local-console-context": contextToken },
    });

    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.json()).toMatchObject({ invocation: { source: "desktop" } });
    expect(bootstrap.body).not.toContain("current_directory");
    await app.close();
  });

  it("issues one stable browser session when first-time exchanges arrive together", async () => {
    const cwd = temporaryDirectory();
    const app = createLocalConsoleServer({
      controlToken: "control-token-that-is-long-enough-for-tests",
      cwd,
      webStaticRoot: false,
    });
    const host = "127.0.0.1:4399";
    const origin = `http://${host}`;
    const issue = async () => {
      const access = await app.inject({
        method: "POST",
        url: "/local-console/v1/access-tokens",
        headers: {
          host,
          authorization: "Bearer control-token-that-is-long-enough-for-tests",
        },
        payload: { source: "terminal", current_directory: cwd },
      });
      return await app.inject({
        method: "POST",
        url: "/local-console/v1/session",
        headers: { host, origin },
        payload: { access_token: access.json<{ access_token: string }>().access_token },
      });
    };

    const [first, second] = await Promise.all([issue(), issue()]);
    expect(first.headers["set-cookie"]).toBe(second.headers["set-cookie"]);
    expect(first.json<{ csrf_token: string }>().csrf_token).toBe(
      second.json<{ csrf_token: string }>().csrf_token,
    );
    await app.close();
  });

  it("protects service status and graceful shutdown with the control token", async () => {
    const cwd = temporaryDirectory();
    let shutdownRequested = false;
    const app = createLocalConsoleServer({
      controlToken: "control-token-that-is-long-enough-for-tests",
      cwd,
      webStaticRoot: false,
      runtime: {
        instanceId: "instance-id-long-enough-for-tests",
        version: "0.1.34",
        entrypoint: "/tmp/tutti.js",
        startedAt: "2026-07-27T00:00:00.000Z",
        pid: 123,
      },
      onShutdown: () => {
        shutdownRequested = true;
      },
    });
    const host = "127.0.0.1:4399";
    const unauthorized = await app.inject({
      method: "GET",
      url: "/local-console/v1/control/status",
      headers: { host },
    });
    expect(unauthorized.statusCode).toBe(401);

    const status = await app.inject({
      method: "GET",
      url: "/local-console/v1/control/status",
      headers: {
        host,
        authorization: "Bearer control-token-that-is-long-enough-for-tests",
      },
    });
    expect(status.json()).toMatchObject({
      status: "running",
      protocol_version: 2,
      instance_id: "instance-id-long-enough-for-tests",
      version: "0.1.34",
      pid: 123,
    });

    const shutdown = await app.inject({
      method: "POST",
      url: "/local-console/v1/control/shutdown",
      headers: {
        host,
        authorization: "Bearer control-token-that-is-long-enough-for-tests",
      },
    });
    expect(shutdown.json()).toEqual({ status: "stopping" });
    await new Promise((resolve) => setImmediate(resolve));
    expect(shutdownRequested).toBe(true);
    await app.close();
  });

  it("rejects non-loopback Host headers", async () => {
    const cwd = temporaryDirectory();
    const app = createLocalConsoleServer({
      controlToken: "control-token-that-is-long-enough-for-tests",
      cwd,
      webStaticRoot: false,
    });
    const response = await app.inject({
      method: "GET",
      url: "/local-console/v1/health",
      headers: { host: "localhost:4399" },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("normalizes request validation failures without reflecting secret input", async () => {
    const cwd = temporaryDirectory();
    const app = createLocalConsoleServer({
      controlToken: "control-token-that-is-long-enough-for-tests",
      cwd,
      webStaticRoot: false,
    });
    const response = await app.inject({
      method: "POST",
      url: "/local-console/v1/access-tokens",
      headers: {
        host: "127.0.0.1:4399",
        authorization: "Bearer control-token-that-is-long-enough-for-tests",
      },
      payload: { unexpected_secret: "sk-proj-example-secret" },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: {
        code: "bad_request",
        message: "Local Console request is invalid.",
        retryable: false,
        request_id: response.headers["x-tutti-request-id"],
      },
    });
    expect(response.body).not.toContain("sk-proj-example-secret");
    expect(response.headers["x-tutti-request-id"]).toMatch(/^idem_/);
    await app.close();
  });
});
