import { spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { describe, expect, it } from "vitest";

import { WORKSPACE_OPS_MAINLINE_BRANCH } from "../workspace-ops/index.js";
import {
  readLiveArtifactDeclaration,
  validateCandidateArtifact,
  type ArtifactPreviewProcessPlan,
} from "./index.js";

const CANDIDATE_TEST_TIMEOUT_MS = 20_000;

function git(repoRoot: string, args: readonly string[]): void {
  const result = spawnSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error(result.stderr);
  }
}

async function withCandidateRepo<T>(fn: (repoRoot: string) => T | Promise<T>): Promise<T> {
  const repoRoot = mkdtempSync(join(tmpdir(), "tutti-artifact-candidate-"));
  try {
    git(repoRoot, ["init", "-b", WORKSPACE_OPS_MAINLINE_BRANCH]);
    git(repoRoot, ["config", "user.email", "tutti@example.test"]);
    git(repoRoot, ["config", "user.name", "Tutti Test"]);
    writeFileSync(join(repoRoot, "README.md"), "# Candidate\n", "utf8");
    git(repoRoot, ["add", "."]);
    git(repoRoot, ["commit", "-m", "Initial candidate"]);
    return await fn(repoRoot);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
}

function writeStaticArtifact(repoRoot: string): void {
  mkdirSync(join(repoRoot, "dist"), { recursive: true });
  writeFileSync(join(repoRoot, "dist", "index.html"), "<!doctype html><h1>Ready</h1>\n");
  writeFileSync(
    join(repoRoot, "tutti.artifact.json"),
    JSON.stringify({
      version: 1,
      artifact: {
        title: "Static Candidate",
        kind: "static",
        root: "dist",
        entry: "index.html",
        network: false,
      },
    }),
  );
}

function writeServerArtifact(repoRoot: string, cwd = "."): void {
  writeFileSync(
    join(repoRoot, "tutti.artifact.json"),
    JSON.stringify({
      version: 1,
      artifact: {
        title: "Server Candidate",
        kind: "server",
        cwd,
        entry: "/app",
        network: false,
      },
    }),
  );
}

function writePreviewPackage(repoRoot: string): void {
  writeFileSync(
    join(repoRoot, "package.json"),
    JSON.stringify({ scripts: { "artifact:preview": "node server.js" } }),
  );
}

function createFakeChild(): ChildProcessWithoutNullStreams & { killSignals: string[] } {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    killed: boolean;
    killSignals: string[];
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
  return child as unknown as ChildProcessWithoutNullStreams & { killSignals: string[] };
}

function serverValidationOptions(
  overrides: {
    fetchImpl?: typeof fetch;
    spawnProcess?: (plan: ArtifactPreviewProcessPlan) => ChildProcessWithoutNullStreams;
  } = {},
) {
  const child = createFakeChild();
  const plans: ArtifactPreviewProcessPlan[] = [];
  let terminated = 0;
  return {
    child,
    plans,
    terminated: () => terminated,
    options: {
      baseEnv: {
        PATH: "/usr/bin",
        HOME: "/Users/example",
        OPENAI_API_KEY: "sk-proj-example-secret",
      },
      allocatePort: () => Promise.resolve(51234),
      fetchImpl:
        overrides.fetchImpl ??
        (() =>
          Promise.resolve(
            new Response("<!doctype html><h1>Ready</h1>", {
              status: 200,
              headers: { "content-type": "text/html; charset=utf-8" },
            }),
          )),
      spawnProcess:
        overrides.spawnProcess ??
        ((plan: ArtifactPreviewProcessPlan) => {
          plans.push(plan);
          return child;
        }),
      terminateProcess: (processChild: ChildProcessWithoutNullStreams) => {
        terminated += 1;
        processChild.kill("SIGTERM");
        return Promise.resolve();
      },
      readyTimeoutMs: 15,
      probeIntervalMs: 1,
      probeRequestTimeoutMs: 5,
    },
  };
}

describe("Artifact candidate validator", { timeout: CANDIDATE_TEST_TIMEOUT_MS }, () => {
  it(
    "shares the strict contract with the live preview declaration reader",
    async () => {
      await withCandidateRepo(async (repoRoot) => {
        writeStaticArtifact(repoRoot);
        git(repoRoot, ["add", "."]);
        git(repoRoot, ["commit", "-m", "Add static artifact"]);

        const live = readLiveArtifactDeclaration({ workspaceRoot: repoRoot });
        const candidate = await validateCandidateArtifact({ repoRoot });

        expect(live.status).toBe("declared");
        expect(candidate.status).toBe("valid");
        if (live.status === "declared" && candidate.status === "valid") {
          expect(candidate.declaration.runtime).toEqual(live.runtime);
        }
      });
    },
    CANDIDATE_TEST_TIMEOUT_MS,
  );

  it("reads an uncommitted candidate manifest and reports missing manifests explicitly", async () => {
    await withCandidateRepo(async (repoRoot) => {
      await expect(validateCandidateArtifact({ repoRoot })).resolves.toEqual({
        status: "not_declared",
      });

      writeStaticArtifact(repoRoot);
      await expect(validateCandidateArtifact({ repoRoot })).resolves.toMatchObject({
        status: "valid",
        declaration: { runtime: { kind: "static", entry_repo_path: "dist/index.html" } },
      });
    });
  });

  it("rejects invalid manifests and static symlink escape", async () => {
    await withCandidateRepo(async (repoRoot) => {
      writeFileSync(join(repoRoot, "tutti.artifact.json"), "{ nope");
      await expect(validateCandidateArtifact({ repoRoot })).resolves.toMatchObject({
        status: "invalid",
        failure: {
          reason_code: "artifact_manifest_invalid",
          diagnostic: { source: "manifest_parser" },
        },
      });

      const outsideRoot = mkdtempSync(join(tmpdir(), "tutti-artifact-outside-"));
      try {
        writeFileSync(join(outsideRoot, "index.html"), "<!doctype html><h1>Outside</h1>");
        symlinkSync(outsideRoot, join(repoRoot, "dist"));
        writeFileSync(
          join(repoRoot, "tutti.artifact.json"),
          JSON.stringify({
            version: 1,
            artifact: {
              title: "Escaped Static",
              kind: "static",
              root: "dist",
              entry: "index.html",
              network: false,
            },
          }),
        );
        const escaped = await validateCandidateArtifact({ repoRoot });
        expect(escaped).toMatchObject({
          status: "invalid",
          failure: { reason_code: "artifact_static_entry_invalid" },
        });
        expect(JSON.stringify(escaped)).not.toContain(outsideRoot);
      } finally {
        rmSync(outsideRoot, { recursive: true, force: true });
      }
    });
  });

  it("requires an in-repo npm package with artifact:preview", async () => {
    await withCandidateRepo(async (repoRoot) => {
      writeServerArtifact(repoRoot);
      writeFileSync(join(repoRoot, "package.json"), JSON.stringify({ scripts: {} }));
      await expect(validateCandidateArtifact({ repoRoot })).resolves.toMatchObject({
        status: "invalid",
        failure: {
          reason_code: "artifact_preview_script_missing",
          diagnostic: {
            source: "package_json",
            text: "package.json scripts.artifact:preview is required",
          },
        },
      });

      writeServerArtifact(repoRoot, "missing-package");
      const missingCwd = await validateCandidateArtifact({ repoRoot });
      expect(missingCwd).toMatchObject({
        status: "invalid",
        failure: { reason_code: "artifact_preview_script_missing" },
      });
      expect(JSON.stringify(missingCwd)).not.toContain(repoRoot);
    });
  });

  it(
    "starts a clean server preview, verifies HTML, and always terminates it",
    async () => {
      await withCandidateRepo(async (repoRoot) => {
        writeServerArtifact(repoRoot);
        writePreviewPackage(repoRoot);
        const harness = serverValidationOptions();

        const result = await validateCandidateArtifact({ repoRoot, ...harness.options });

        expect(result).toMatchObject({
          status: "valid",
          declaration: { runtime: { kind: "server" } },
        });
        expect(harness.plans).toHaveLength(1);
        expect(harness.plans[0]).toMatchObject({
          command: "npm",
          args: ["run", "artifact:preview"],
          cwd: realpathSync.native(repoRoot),
          port: 51234,
        });
        expect(harness.plans[0]?.env).toMatchObject({
          PATH: "/usr/bin",
          HOST: "127.0.0.1",
          PORT: "51234",
          TUTTI_ARTIFACT_PREVIEW: "1",
        });
        expect(harness.plans[0]?.env.HOME).not.toBe("/Users/example");
        expect(harness.plans[0]?.env.OPENAI_API_KEY).toBeUndefined();
        expect(harness.terminated()).toBe(1);
        expect(harness.child.killSignals).toEqual(["SIGTERM"]);
      });
    },
    CANDIDATE_TEST_TIMEOUT_MS,
  );

  it(
    "validates a real repo-outside npm preview process with injected HOST and PORT",
    async () => {
      await withCandidateRepo(async (repoRoot) => {
        writeServerArtifact(repoRoot);
        writeFileSync(
          join(repoRoot, "package.json"),
          JSON.stringify({
            private: true,
            scripts: { "artifact:preview": "node server.mjs" },
          }),
        );
        writeFileSync(
          join(repoRoot, "server.mjs"),
          `
import { createServer } from "node:http";
const host = process.env.HOST;
const port = Number(process.env.PORT);
const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://fixture.invalid");
  if (url.pathname === "/app") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end('<!doctype html><script src="/assets/app.js"></script><h1>Ready</h1>');
    return;
  }
  response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  response.end("missing");
});
server.listen(port, host);
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`.trimStart(),
        );

        await expect(
          validateCandidateArtifact({
            repoRoot,
            readyTimeoutMs: 10_000,
            probeIntervalMs: 25,
          }),
        ).resolves.toMatchObject({
          status: "valid",
          declaration: {
            runtime: {
              kind: "server",
              cwd_path: "",
              entry_path: "/app",
            },
          },
        });
      });
    },
    CANDIDATE_TEST_TIMEOUT_MS,
  );

  it.each([
    ["HTTP 404", () => Promise.resolve(new Response("missing", { status: 404 }))],
    [
      "JSON health response",
      () =>
        Promise.resolve(
          new Response('{"ok":true}', {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
    ],
  ] as const)(
    "rejects a server entry that returns %s",
    async (_label, fetchImpl) => {
      await withCandidateRepo(async (repoRoot) => {
        writeServerArtifact(repoRoot);
        writePreviewPackage(repoRoot);
        const harness = serverValidationOptions({ fetchImpl });
        await expect(
          validateCandidateArtifact({ repoRoot, ...harness.options }),
        ).resolves.toMatchObject({
          status: "invalid",
          failure: {
            reason_code: "artifact_preview_entry_invalid",
            diagnostic: { source: "ready_probe" },
          },
        });
        expect(harness.terminated()).toBe(1);
      });
    },
    CANDIDATE_TEST_TIMEOUT_MS,
  );

  it(
    "returns a bounded timeout diagnostic without exposing port or host paths",
    async () => {
      await withCandidateRepo(async (repoRoot) => {
        writeServerArtifact(repoRoot);
        writePreviewPackage(repoRoot);
        const harness = serverValidationOptions({
          fetchImpl: () => Promise.reject(new Error(`connect ECONNREFUSED ${repoRoot}:51234`)),
        });
        const result = await validateCandidateArtifact({ repoRoot, ...harness.options });
        expect(result).toMatchObject({
          status: "invalid",
          failure: {
            reason_code: "artifact_preview_not_ready",
            diagnostic: { source: "ready_probe", truncated: false },
          },
        });
        expect(JSON.stringify(result)).not.toContain(repoRoot);
        expect(JSON.stringify(result)).not.toContain("51234");
        expect(harness.terminated()).toBe(1);
      });
    },
    CANDIDATE_TEST_TIMEOUT_MS,
  );

  it(
    "keeps successful preview side effects in the live candidate workspace",
    async () => {
      await withCandidateRepo(async (repoRoot) => {
        writeServerArtifact(repoRoot);
        writePreviewPackage(repoRoot);
        const harness = serverValidationOptions({
          spawnProcess: (plan) => {
            harness.plans.push(plan);
            writeFileSync(join(repoRoot, "generated-by-preview.txt"), "unexpected\n");
            return harness.child;
          },
        });

        await expect(
          validateCandidateArtifact({ repoRoot, ...harness.options }),
        ).resolves.toMatchObject({
          status: "valid",
          declaration: { runtime: { kind: "server" } },
        });
        expect(harness.terminated()).toBe(1);
        expect(readFileSync(join(repoRoot, "generated-by-preview.txt"), "utf8")).toBe(
          "unexpected\n",
        );
      });
    },
    CANDIDATE_TEST_TIMEOUT_MS,
  );
});
