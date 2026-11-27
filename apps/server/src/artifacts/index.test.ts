import { spawnSync } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { describe, expect, it } from "vitest";

import { WORKSPACE_OPS_MAINLINE_BRANCH } from "../workspace-ops/index.js";

import {
  ARTIFACT_PREVIEW_CSP,
  ArtifactPreviewManager,
  readLiveArtifactDeclaration,
  readArtifactStaticPreview,
  type ArtifactPreviewProcessPlan,
} from "./index.js";

const ARTIFACT_TEST_TIMEOUT_MS = 40_000;

function git(workspaceRoot: string, args: readonly string[]): string {
  const result = spawnSync("git", args, {
    cwd: workspaceRoot,
    encoding: "utf8",
    shell: false,
  });

  if (result.status !== 0) {
    throw new Error(result.stderr);
  }

  return result.stdout.trim();
}

async function withGitWorkspace<T>(fn: (workspaceRoot: string) => T | Promise<T>): Promise<T> {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "tutti-artifacts-"));
  try {
    git(workspaceRoot, ["init", "-b", WORKSPACE_OPS_MAINLINE_BRANCH]);
    git(workspaceRoot, ["config", "user.email", "tutti@example.test"]);
    git(workspaceRoot, ["config", "user.name", "Tutti Test"]);
    return await fn(workspaceRoot);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}

function commitAll(workspaceRoot: string, message: string): void {
  git(workspaceRoot, ["add", "."]);
  git(workspaceRoot, ["commit", "-m", message]);
}

function writeServerArtifactManifest(workspaceRoot: string): void {
  writeFileSync(join(workspaceRoot, "package.json"), "{}\n", "utf8");
  writeFileSync(
    join(workspaceRoot, "tutti.artifact.json"),
    JSON.stringify({
      version: 1,
      artifact: {
        title: "Dashboard",
        kind: "server",
        cwd: ".",
        entry: "/health",
        network: true,
      },
    }),
    "utf8",
  );
}

function createFakePreviewChild(): ChildProcessWithoutNullStreams & {
  killSignals: string[];
} {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    killSignals: string[];
    killed: boolean;
    kill: (signal?: NodeJS.Signals | number) => boolean;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.signalCode = null;
  child.killed = false;
  child.killSignals = [];
  child.kill = (signal?: NodeJS.Signals | number): boolean => {
    child.killed = true;
    child.killSignals.push(String(signal ?? "SIGTERM"));
    child.signalCode = typeof signal === "string" ? signal : "SIGTERM";
    return true;
  };

  return child as unknown as ChildProcessWithoutNullStreams & {
    killSignals: string[];
  };
}

async function flushPreviewRuntime(): Promise<void> {
  await new Promise<void>((resolveFlush) => setTimeout(resolveFlush, 0));
}

function fetchInputUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }

  return input.url;
}

function fetchBodyText(init: RequestInit | undefined): string {
  const body: unknown = init?.body;
  if (typeof body === "string") {
    return body;
  }
  if (body instanceof Uint8Array) {
    return Buffer.from(body).toString("utf8");
  }
  throw new Error("Expected a string or Uint8Array fetch body");
}

describe("artifact manifest projection", () => {
  it(
    "returns starting immediately and tolerates a four-minute cold start",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        writeServerArtifactManifest(workspaceRoot);
        commitAll(workspaceRoot, "Slow preview");
        let clock = 0;
        let probes = 0;
        const manager = new ArtifactPreviewManager({
          clockMs: () => clock,
          readyProbeIntervalMs: 1,
          allocatePort: () => 51290,
          spawnProcess: () => createFakePreviewChild(),
          terminateProcess: (child) => {
            child.kill();
            return Promise.resolve();
          },
          fetchImpl: () => {
            if (++probes < 5) {
              clock += 60_000;
              manager.renewLease({ viewerId: "viewer", workspaceRoot });
              return Promise.reject(new Error("not ready"));
            }
            return Promise.resolve(
              new Response("<!doctype html><h1>Ready</h1>", {
                headers: { "content-type": "text/html" },
              }),
            );
          },
        });
        try {
          manager.renewLease({ viewerId: "viewer", workspaceRoot });
          expect(manager.readProjection().artifact).toMatchObject({
            preview: { status: "starting" },
          });
          for (let i = 0; i < 30 && probes < 5; i++) await flushPreviewRuntime();
          expect(probes).toBe(5);
          expect(manager.readProjection().artifact).toMatchObject({ preview: { status: "ready" } });
        } finally {
          await manager.stopAll();
        }
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );

  it("keeps the preview CSP usable without granting same-origin API fetch", () => {
    expect(ARTIFACT_PREVIEW_CSP).toContain(
      "script-src 'self' https: 'unsafe-inline' 'unsafe-eval' blob:",
    );
    expect(ARTIFACT_PREVIEW_CSP).toContain("style-src 'self' https: 'unsafe-inline'");
    expect(ARTIFACT_PREVIEW_CSP).toContain("connect-src https: wss:");
    expect(ARTIFACT_PREVIEW_CSP).toContain("worker-src 'self' blob:");
    expect(ARTIFACT_PREVIEW_CSP).toContain("frame-src https:");
    expect(ARTIFACT_PREVIEW_CSP).toContain("object-src 'none'");
    expect(ARTIFACT_PREVIEW_CSP).not.toContain("connect-src 'self'");
  });

  it(
    "returns not_declared when the live workspace manifest is missing",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial project");

        expect(readLiveArtifactDeclaration({ workspaceRoot })).toEqual({
          status: "not_declared",
          projection: { status: "not_declared" },
        });
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );

  it(
    "reads an uncommitted artifact manifest from the live workspace",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial project");
        writeFileSync(
          join(workspaceRoot, "tutti.artifact.json"),
          JSON.stringify({
            version: 1,
            artifact: {
              title: "Draft",
              kind: "static",
              root: "dist",
              entry: "index.html",
              network: false,
            },
          }),
          "utf8",
        );
        mkdirSync(join(workspaceRoot, "dist"), { recursive: true });
        writeFileSync(join(workspaceRoot, "dist", "index.html"), "<h1>Draft</h1>\n", "utf8");

        expect(readLiveArtifactDeclaration({ workspaceRoot })).toMatchObject({
          status: "declared",
          runtime: { kind: "static", entry_repo_path: "dist/index.html" },
        });
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );

  it(
    "reads a valid static artifact declaration from the live workspace",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "dist"), { recursive: true });
        writeFileSync(join(workspaceRoot, "dist", "index.html"), "<h1>Artifact</h1>\n", "utf8");
        writeFileSync(
          join(workspaceRoot, "tutti.artifact.json"),
          JSON.stringify({
            version: 1,
            artifact: {
              title: "Landing Page",
              kind: "static",
              root: "dist",
              entry: "index.html",
              network: true,
            },
          }),
          "utf8",
        );
        commitAll(workspaceRoot, "Add artifact");

        const declaration = readLiveArtifactDeclaration({ workspaceRoot });

        expect(declaration.status).toBe("declared");
        if (declaration.status !== "declared") {
          throw new Error("Expected declared artifact");
        }
        expect(declaration.runtime).toEqual({
          kind: "static",
          root_path: "dist",
          entry_path: "index.html",
          entry_repo_path: "dist/index.html",
        });
        expect(declaration.manifest.artifact).toMatchObject({
          title: "Landing Page",
          kind: "static",
          network: true,
        });
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );

  it(
    "rewrites root-relative static artifact resource URLs to relative paths",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "dist", "assets"), { recursive: true });
        writeFileSync(
          join(workspaceRoot, "dist", "index.html"),
          [
            '<link rel="stylesheet" href="/assets/index.css">',
            "<script type=\"module\" src='/assets/index.js'></script>",
            '<img src="//cdn.example.test/logo.png">',
          ].join("\n"),
          "utf8",
        );
        writeFileSync(
          join(workspaceRoot, "dist", "assets", "index.css"),
          '@import "/assets/theme.css"; body { background: url(/assets/bg.png); }',
          "utf8",
        );
        writeFileSync(join(workspaceRoot, "dist", "assets", "index.js"), "export {};\n", "utf8");
        writeFileSync(
          join(workspaceRoot, "tutti.artifact.json"),
          JSON.stringify({
            version: 1,
            artifact: {
              title: "Landing Page",
              kind: "static",
              root: "dist",
              entry: "index.html",
              network: false,
            },
          }),
          "utf8",
        );
        commitAll(workspaceRoot, "Add artifact");

        const html = readArtifactStaticPreview({ workspaceRoot, path: "index.html" });
        const css = readArtifactStaticPreview({ workspaceRoot, path: "assets/index.css" });

        expect(html.content.toString("utf8")).toContain('href="assets/index.css"');
        expect(html.content.toString("utf8")).toContain("src='assets/index.js'");
        expect(html.content.toString("utf8")).toContain('src="//cdn.example.test/logo.png"');
        expect(css.content.toString("utf8")).toContain('@import "theme.css"');
        expect(css.content.toString("utf8")).toContain("url(bg.png)");
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );

  it(
    "returns bounded invalid projections for bad JSON, schema, and unsafe paths",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "tutti.artifact.json"), "{ nope", "utf8");
        commitAll(workspaceRoot, "Bad JSON");
        expect(readLiveArtifactDeclaration({ workspaceRoot })).toMatchObject({
          status: "invalid",
          projection: { error: { code: "invalid_json" } },
        });

        writeFileSync(
          join(workspaceRoot, "tutti.artifact.json"),
          JSON.stringify({
            version: 1,
            artifact: {
              title: "Legacy Script",
              kind: "server",
              cwd: ".",
              entry: "/",
              network: false,
              script: "artifact:preview",
            },
          }),
          "utf8",
        );
        commitAll(workspaceRoot, "Bad schema");
        expect(readLiveArtifactDeclaration({ workspaceRoot })).toMatchObject({
          status: "invalid",
          projection: {
            error: {
              code: "invalid_schema",
              message: 'server artifact field "script" is not allowed',
            },
          },
        });

        writeFileSync(
          join(workspaceRoot, "tutti.artifact.json"),
          JSON.stringify({
            version: 1,
            artifact: {
              title: "Missing Network",
              kind: "server",
              cwd: ".",
              entry: "/",
            },
          }),
          "utf8",
        );
        commitAll(workspaceRoot, "Missing server network");
        expect(readLiveArtifactDeclaration({ workspaceRoot })).toMatchObject({
          status: "invalid",
          projection: {
            error: {
              code: "invalid_schema",
              message: "server artifact network is required",
            },
          },
        });

        writeFileSync(
          join(workspaceRoot, "tutti.artifact.json"),
          JSON.stringify({
            version: 1,
            artifact: {
              kind: "static",
              root: "dist",
              entry: "index.html",
              network: false,
            },
          }),
          "utf8",
        );
        commitAll(workspaceRoot, "Missing artifact title");
        expect(readLiveArtifactDeclaration({ workspaceRoot })).toMatchObject({
          status: "invalid",
          projection: {
            error: {
              code: "invalid_schema",
              message: "artifact.title is required",
            },
          },
        });

        mkdirSync(join(workspaceRoot, "dist", ".hidden"), { recursive: true });
        writeFileSync(join(workspaceRoot, "dist", ".hidden", "index.html"), "<h1>Hidden</h1>\n");
        writeFileSync(
          join(workspaceRoot, "tutti.artifact.json"),
          JSON.stringify({
            version: 1,
            artifact: {
              title: "Hidden",
              kind: "static",
              root: "dist/.hidden",
              entry: "index.html",
              network: false,
            },
          }),
          "utf8",
        );
        commitAll(workspaceRoot, "Unsafe path");
        expect(readLiveArtifactDeclaration({ workspaceRoot })).toMatchObject({
          status: "invalid",
          projection: { error: { code: "invalid_path" } },
        });
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );
});

describe("artifact server preview runtime", () => {
  it(
    "starts npm artifact preview with a clean env and projects ready status",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        writeServerArtifactManifest(workspaceRoot);
        commitAll(workspaceRoot, "Add server artifact");

        const plans: ArtifactPreviewProcessPlan[] = [];
        const manager = new ArtifactPreviewManager({
          baseEnv: {
            PATH: "/usr/bin",
            HOME: "/Users/example",
            OPENAI_API_KEY: "sk-proj-example-secret",
            TUTTI_API_KEY: "example-token",
            COOKIE: "tutti_session=example-session",
          },
          allocatePort: () => 51234,
          spawnProcess: (plan) => {
            plans.push(plan);
            return createFakePreviewChild();
          },
          fetchImpl: () =>
            Promise.resolve(
              new Response("<!doctype html><h1>Ready</h1>", {
                status: 200,
                headers: { "content-type": "text/html" },
              }),
            ),
        });

        manager.renewLease({ viewerId: "viewer-one", workspaceRoot });
        await flushPreviewRuntime();
        const projected = manager.readProjection();

        expect(plans).toHaveLength(1);
        expect(plans[0]).toMatchObject({
          command: "npm",
          args: ["run", "artifact:preview"],
          cwd: realpathSync.native(workspaceRoot),
          port: 51234,
        });
        expect(plans[0]?.env).toMatchObject({
          PATH: "/usr/bin",
          HOST: "127.0.0.1",
          PORT: "51234",
          TUTTI_ARTIFACT_PREVIEW: "1",
        });
        expect(plans[0]?.env.HOME).not.toBe("/Users/example");
        expect(existsSync(plans[0]?.env.HOME ?? "")).toBe(true);
        expect(plans[0]?.env.OPENAI_API_KEY).toBeUndefined();
        expect(plans[0]?.env.TUTTI_API_KEY).toBeUndefined();
        expect(plans[0]?.env.COOKIE).toBeUndefined();
        expect(projected.artifact).toMatchObject({
          status: "declared",
          artifact: {
            kind: "server",
            network: true,
          },
          preview: {
            status: "ready",
          },
        });
        expect(
          projected.artifact.status === "declared" ? projected.artifact.preview.url : undefined,
        ).toMatch(/^\/artifacts\/preview\/health\?/u);
        await manager.stopAll();
        expect(existsSync(plans[0]?.env.HOME ?? "")).toBe(false);
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );

  it(
    "renews an existing viewer lease without rereading the Artifact declaration",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        writeServerArtifactManifest(workspaceRoot);
        commitAll(workspaceRoot, "Add server artifact");

        const children: ReturnType<typeof createFakePreviewChild>[] = [];
        const manager = new ArtifactPreviewManager({
          allocatePort: () => 51235,
          spawnProcess: () => {
            const child = createFakePreviewChild();
            children.push(child);
            return child;
          },
          fetchImpl: () =>
            Promise.resolve(
              new Response("<!doctype html><h1>Ready</h1>", {
                status: 200,
                headers: { "content-type": "text/html" },
              }),
            ),
        });

        manager.renewLease({ viewerId: "viewer-one", workspaceRoot });
        await flushPreviewRuntime();

        expect(() =>
          manager.renewLease({
            viewerId: "viewer-one",
            workspaceRoot: join(workspaceRoot, "missing-workspace"),
          }),
        ).not.toThrow();
        expect(children).toHaveLength(1);
        await manager.stopAll();
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );

  it(
    "shares one process across viewer leases and stops only after the final lease expires",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        writeServerArtifactManifest(workspaceRoot);
        commitAll(workspaceRoot, "Add server artifact");

        const children: ReturnType<typeof createFakePreviewChild>[] = [];
        const manager = new ArtifactPreviewManager({
          idleStopTtlMs: 40,
          allocatePort: () => 51235,
          spawnProcess: () => {
            const child = createFakePreviewChild();
            children.push(child);
            return child;
          },
          fetchImpl: () =>
            Promise.resolve(
              new Response("<!doctype html><h1>Ready</h1>", {
                headers: { "content-type": "text/html" },
              }),
            ),
        });

        manager.renewLease({ viewerId: "viewer-one", workspaceRoot });
        manager.renewLease({ viewerId: "viewer-two", workspaceRoot });
        await flushPreviewRuntime();
        expect(children).toHaveLength(1);

        await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 25));
        manager.renewLease({ viewerId: "viewer-two", workspaceRoot });
        await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 25));
        expect(children[0]?.killSignals).toEqual([]);

        await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 30));
        expect(children[0]?.killSignals).toEqual(["SIGTERM"]);
        await manager.stopAll();
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );

  it(
    "keeps a failed generation sticky until the next Run lifecycle settles",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        writeServerArtifactManifest(workspaceRoot);
        commitAll(workspaceRoot, "Add server artifact");

        const children: ReturnType<typeof createFakePreviewChild>[] = [];
        const manager = new ArtifactPreviewManager({
          idleStopTtlMs: 20,
          allocatePort: () => 51235 + children.length,
          spawnProcess: () => {
            const child = createFakePreviewChild();
            children.push(child);
            return child;
          },
          fetchImpl: () =>
            Promise.resolve(
              children.length === 1
                ? new Response("not found", { status: 404 })
                : new Response("<!doctype html><h1>Ready</h1>", {
                    headers: { "content-type": "text/html" },
                  }),
            ),
        });

        manager.renewLease({ viewerId: "viewer-one", workspaceRoot });
        await flushPreviewRuntime();
        expect(manager.readProjection()).toMatchObject({
          artifact: {
            status: "declared",
            preview: { status: "failed", error_code: "artifact_preview_entry_invalid" },
          },
        });

        await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 25));
        manager.renewLease({ viewerId: "viewer-two", workspaceRoot });
        await flushPreviewRuntime();
        expect(children).toHaveLength(1);

        manager.beginWorkspaceUpdate();
        manager.settleWorkspaceUpdate({ workspaceRoot });
        await flushPreviewRuntime();
        expect(children).toHaveLength(2);
        expect(manager.readProjection()).toMatchObject({
          artifact: { status: "declared", preview: { status: "ready" } },
        });
        await manager.stopAll();
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );

  it(
    "proxies ready server previews without forwarding credential response headers",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        writeServerArtifactManifest(workspaceRoot);
        commitAll(workspaceRoot, "Add server artifact");

        const requestedUrls: string[] = [];
        const manager = new ArtifactPreviewManager({
          allocatePort: () => 51236,
          spawnProcess: () => createFakePreviewChild(),
          fetchImpl: (input) => {
            requestedUrls.push(fetchInputUrl(input));
            return Promise.resolve(
              new Response('<link rel="stylesheet" href="/assets/index.css"><h1>Preview</h1>', {
                status: 200,
                headers: {
                  "content-type": "text/html; charset=utf-8",
                  "set-cookie": "secret=value",
                  "www-authenticate": "Bearer secret",
                },
              }),
            );
          },
        });

        manager.renewLease({ viewerId: "viewer-one", workspaceRoot });
        await flushPreviewRuntime();
        const projection = manager.readProjection();
        if (projection.artifact.status !== "declared") {
          throw new Error("Expected declared Artifact projection");
        }
        const response = await manager.fetchServerPreview({
          workspaceRoot,
          path: "dashboard",
          method: "GET",
          query: `g=${projection.artifact.preview_generation}&tab=one`,
          headers: {
            accept: "text/html",
            "accept-language": "en-US",
            cookie: "should-not-forward",
          },
        });

        expect(requestedUrls.at(-1)).toBe("http://127.0.0.1:51236/dashboard?tab=one");
        expect(response.status_code).toBe(200);
        expect(response.content.toString("utf8")).toContain("Preview");
        expect(response.content.toString("utf8")).toContain('href="assets/index.css"');
        expect(response.headers["content-type"]).toBe("text/html; charset=utf-8");
        expect(response.headers["set-cookie"]).toBeUndefined();
        expect(response.headers["www-authenticate"]).toBeUndefined();
        await expect(
          manager.fetchServerPreview({
            workspaceRoot,
            path: "dashboard",
            method: "GET",
            query: "g=stale-generation",
          }),
        ).rejects.toThrow("generation is stale");
        await manager.stopAll();
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );

  it(
    "forwards bounded POST and OPTIONS requests while stripping credentials in both directions",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        writeServerArtifactManifest(workspaceRoot);
        commitAll(workspaceRoot, "Add server artifact");

        const forwarded: Array<{
          method: string;
          headers: Headers;
          body?: string;
        }> = [];
        const manager = new ArtifactPreviewManager({
          allocatePort: () => 51237,
          spawnProcess: () => createFakePreviewChild(),
          fetchImpl: (input, init) => {
            if (new URL(fetchInputUrl(input)).pathname === "/health") {
              return Promise.resolve(
                new Response("<!doctype html><h1>Ready</h1>", {
                  status: 200,
                  headers: { "content-type": "text/html" },
                }),
              );
            }
            const method = init?.method ?? "GET";
            forwarded.push({
              method,
              headers: new Headers(init?.headers),
              ...(init?.body === undefined ? {} : { body: fetchBodyText(init) }),
            });
            if (method === "OPTIONS") {
              return Promise.resolve(new Response(null, { status: 204 }));
            }
            return Promise.resolve(
              new Response('{"saved":true}', {
                status: 200,
                headers: {
                  "content-type": "application/json",
                  "set-cookie": "preview_session=secret",
                  "x-api-token": "secret-token",
                },
              }),
            );
          },
        });

        manager.renewLease({ viewerId: "viewer-one", workspaceRoot });
        await flushPreviewRuntime();
        const response = await manager.fetchServerPreview({
          workspaceRoot,
          path: "/api/items",
          method: "POST",
          query: "g=artifact_preview_1",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            origin: "https://tenso.work",
            cookie: "tutti_account=secret",
            authorization: "Bearer secret",
            "x-tutti-account-ref": "account_secret",
          },
          body: Buffer.from('{"name":"demo"}', "utf8"),
        });
        const optionsResponse = await manager.fetchServerPreview({
          workspaceRoot,
          path: "/api/items",
          method: "OPTIONS",
          query: "g=artifact_preview_1",
          headers: { origin: "https://tenso.work" },
        });

        expect(forwarded[0]).toMatchObject({
          method: "POST",
          body: '{"name":"demo"}',
        });
        expect(forwarded[0]?.headers.get("accept")).toBe("application/json");
        expect(forwarded[0]?.headers.get("content-type")).toBe("application/json");
        expect(forwarded[0]?.headers.get("origin")).toBe("http://127.0.0.1:51237");
        expect(forwarded[0]?.headers.get("cookie")).toBeNull();
        expect(forwarded[0]?.headers.get("authorization")).toBeNull();
        expect(forwarded[0]?.headers.get("x-tutti-account-ref")).toBeNull();
        expect(response.content.toString("utf8")).toBe('{"saved":true}');
        expect(response.headers["set-cookie"]).toBeUndefined();
        expect(response.headers["x-api-token"]).toBeUndefined();
        expect(optionsResponse.status_code).toBe(204);
        expect(forwarded[1]?.method).toBe("OPTIONS");
        await manager.stopAll();
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );

  it(
    "rewrites only same-instance redirects and never exposes the loopback port",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        writeServerArtifactManifest(workspaceRoot);
        commitAll(workspaceRoot, "Add server artifact");
        const manager = new ArtifactPreviewManager({
          allocatePort: () => 51238,
          spawnProcess: () => createFakePreviewChild(),
          fetchImpl: (input) => {
            const path = new URL(fetchInputUrl(input)).pathname;
            if (path === "/health") {
              return Promise.resolve(
                new Response("<!doctype html><h1>Ready</h1>", {
                  headers: { "content-type": "text/html" },
                }),
              );
            }
            return Promise.resolve(
              new Response(null, {
                status: 302,
                headers: {
                  location:
                    path === "/redirect" ? "/login?next=/" : "http://127.0.0.1:59999/private",
                },
              }),
            );
          },
        });

        manager.renewLease({ viewerId: "viewer-one", workspaceRoot });
        await flushPreviewRuntime();
        const response = await manager.fetchServerPreview({
          workspaceRoot,
          path: "/redirect",
          method: "GET",
          query: "g=artifact_preview_1",
        });

        expect(response.headers.location).toContain("/artifacts/preview/login?");
        expect(response.headers.location).toContain("g=artifact_preview_1");
        expect(response.headers.location).not.toContain("51238");
        await expect(
          manager.fetchServerPreview({
            workspaceRoot,
            path: "/unsafe-redirect",
            method: "GET",
            query: "g=artifact_preview_1",
          }),
        ).rejects.toThrow("left the managed preview instance");
        await manager.stopAll();
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );

  it(
    "rejects oversized request and response bodies",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        writeServerArtifactManifest(workspaceRoot);
        commitAll(workspaceRoot, "Add server artifact");
        const manager = new ArtifactPreviewManager({
          allocatePort: () => 51239,
          spawnProcess: () => createFakePreviewChild(),
          requestBodyLimitBytes: 8,
          responseBodyLimitBytes: 64,
          fetchImpl: (input) =>
            Promise.resolve(
              new URL(fetchInputUrl(input)).pathname === "/health"
                ? new Response("<!doctype html><h1>Ready</h1>", {
                    headers: { "content-type": "text/html" },
                  })
                : new Response("x".repeat(65), { status: 200 }),
            ),
        });

        manager.renewLease({ viewerId: "viewer-one", workspaceRoot });
        await flushPreviewRuntime();
        const projection = manager.readProjection();
        if (projection.artifact.status !== "declared") {
          throw new Error("Expected declared Artifact projection");
        }
        await expect(
          manager.fetchServerPreview({
            workspaceRoot,
            path: "/api/items",
            method: "POST",
            body: Buffer.from("123456789", "utf8"),
          }),
        ).rejects.toThrow("request is too large");
        await expect(
          manager.fetchServerPreview({
            workspaceRoot,
            path: "/large.js",
            method: "GET",
            query: `g=${projection.artifact.preview_generation}`,
          }),
        ).rejects.toThrow("response is too large");
        await manager.stopAll();
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );

  it(
    "does not treat 404 or JSON entry responses as ready",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        writeServerArtifactManifest(workspaceRoot);
        commitAll(workspaceRoot, "Add server artifact");
        for (const response of [
          new Response("not found", { status: 404 }),
          new Response('{"ok":true}', {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ]) {
          const manager = new ArtifactPreviewManager({
            allocatePort: () => 51240,
            spawnProcess: () => createFakePreviewChild(),
            fetchImpl: () => Promise.resolve(response.clone()),
          });
          manager.renewLease({ viewerId: "viewer-one", workspaceRoot });
          await flushPreviewRuntime();
          expect(manager.readProjection()).toMatchObject({
            artifact: {
              status: "declared",
              preview: { status: "failed" },
            },
          });
          await manager.stopAll();
        }
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );

  it(
    "reallocates the dynamic port once when the preview process reports EADDRINUSE",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        writeServerArtifactManifest(workspaceRoot);
        commitAll(workspaceRoot, "Add server artifact");
        const plans: ArtifactPreviewProcessPlan[] = [];
        const manager = new ArtifactPreviewManager({
          allocatePort: () => 51250 + plans.length,
          spawnProcess: (plan) => {
            plans.push(plan);
            const child = createFakePreviewChild();
            if (plans.length === 1) {
              queueMicrotask(() => {
                child.stderr.emit("data", Buffer.from("listen EADDRINUSE", "utf8"));
                (child as unknown as { exitCode: number | null }).exitCode = 1;
                child.emit("close", 1, null);
              });
            }
            return child;
          },
          fetchImpl: () =>
            Promise.resolve(
              new Response("<!doctype html><h1>Ready</h1>", {
                headers: { "content-type": "text/html" },
              }),
            ),
        });

        manager.renewLease({ viewerId: "viewer-one", workspaceRoot });
        await flushPreviewRuntime();
        expect(plans.map((plan) => plan.port)).toEqual([51250, 51251]);
        expect(manager.readProjection()).toMatchObject({
          artifact: { status: "declared", preview: { status: "ready" } },
        });
        await manager.stopAll();
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );

  it(
    "refreshes a server preview only across an explicit Run lifecycle",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        writeServerArtifactManifest(workspaceRoot);
        writeFileSync(join(workspaceRoot, "app.js"), "export const version = 1;\n", "utf8");
        commitAll(workspaceRoot, "Add server artifact");
        const children: ReturnType<typeof createFakePreviewChild>[] = [];
        const manager = new ArtifactPreviewManager({
          allocatePort: () => 51260 + children.length,
          spawnProcess: () => {
            const child = createFakePreviewChild();
            children.push(child);
            return child;
          },
          fetchImpl: () =>
            Promise.resolve(
              new Response("<!doctype html><h1>Ready</h1>", {
                headers: { "content-type": "text/html" },
              }),
            ),
        });

        manager.renewLease({ viewerId: "viewer-one", workspaceRoot });
        await flushPreviewRuntime();
        const first = manager.readProjection();
        writeFileSync(join(workspaceRoot, "app.js"), "export const version = 2;\n", "utf8");
        commitAll(workspaceRoot, "Accept updated server source");

        expect(manager.readProjection()).toMatchObject({
          artifact: { status: "declared", preview: { status: "ready" } },
        });
        expect(children).toHaveLength(1);

        manager.beginWorkspaceUpdate();
        expect(manager.readProjection()).toMatchObject({
          artifact: { status: "declared", preview: { status: "idle" } },
        });
        manager.settleWorkspaceUpdate({ workspaceRoot });
        await flushPreviewRuntime();
        const second = manager.readProjection();

        expect(first.artifact).toMatchObject({
          status: "declared",
          preview: { status: "ready" },
        });
        expect(second.artifact).toMatchObject({
          status: "declared",
          preview: { status: "ready" },
        });
        if (first.artifact.status !== "declared" || second.artifact.status !== "declared") {
          throw new Error("Expected declared artifacts");
        }
        expect(second.artifact.preview.url).not.toBe(first.artifact.preview.url);
        expect(children).toHaveLength(2);
        await manager.stopAll();
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );

  it(
    "refreshes the declared projection after Run settle without starting a preview when no lease exists",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "dist"), { recursive: true });
        writeFileSync(join(workspaceRoot, "dist", "index.html"), "<h1>One</h1>\n", "utf8");
        const writeManifest = (title: string) =>
          writeFileSync(
            join(workspaceRoot, "tutti.artifact.json"),
            JSON.stringify({
              version: 1,
              artifact: {
                title,
                kind: "static",
                root: "dist",
                entry: "index.html",
                network: false,
              },
            }),
            "utf8",
          );
        writeManifest("First preview");
        commitAll(workspaceRoot, "Add static artifact");

        const manager = new ArtifactPreviewManager();
        manager.initializeWorkspace({ workspaceRoot });
        expect(manager.readProjection()).toMatchObject({
          artifact: {
            status: "declared",
            artifact: { title: "First preview" },
            preview: { status: "idle" },
          },
        });

        writeManifest("Second preview");
        expect(manager.readProjection()).toMatchObject({
          artifact: { status: "declared", artifact: { title: "First preview" } },
        });
        manager.beginWorkspaceUpdate();
        manager.settleWorkspaceUpdate({ workspaceRoot });
        expect(manager.readProjection()).toMatchObject({
          artifact: {
            status: "declared",
            artifact: { title: "Second preview" },
            preview: { status: "idle" },
          },
        });
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );

  it(
    "invalidates old generation URLs after workspace refresh and fails closed after process exit",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        writeServerArtifactManifest(workspaceRoot);
        commitAll(workspaceRoot, "Add server artifact");
        const children: ReturnType<typeof createFakePreviewChild>[] = [];
        const manager = new ArtifactPreviewManager({
          allocatePort: () => 51241 + children.length,
          spawnProcess: () => {
            const child = createFakePreviewChild();
            children.push(child);
            return child;
          },
          fetchImpl: () =>
            Promise.resolve(
              new Response("<!doctype html><h1>Ready</h1>", {
                headers: { "content-type": "text/html" },
              }),
            ),
        });

        manager.renewLease({ viewerId: "viewer-one", workspaceRoot });
        await flushPreviewRuntime();
        manager.beginWorkspaceUpdate();
        manager.settleWorkspaceUpdate({ workspaceRoot });
        await flushPreviewRuntime();
        await expect(
          manager.fetchServerPreview({
            workspaceRoot,
            path: "/",
            method: "GET",
            query: "g=artifact_preview_1",
          }),
        ).rejects.toThrow("generation is stale");

        const current = children.at(-1);
        if (current === undefined) {
          throw new Error("Expected a current preview child");
        }
        (current as unknown as { exitCode: number | null }).exitCode = 1;
        current.emit("close", 1, null);
        await expect(
          manager.fetchServerPreview({
            workspaceRoot,
            path: "/",
            method: "GET",
            query: "g=artifact_preview_2",
          }),
        ).rejects.toThrow("not ready");
        await manager.stopAll();
      });
    },
    ARTIFACT_TEST_TIMEOUT_MS,
  );
});
