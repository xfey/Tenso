import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";

import { createProjectId, createTaskId } from "@tutti/shared/ids";

import { CODEX_APP_SERVER_VERSION } from "../codex-app-server.js";
import { DEFAULT_OPENAI_MODEL } from "../model-config.js";
import { runCodexAppServerReadOnlyProcedure } from "./read-only-procedure.js";
import { resolveCodexAppServerSmokeProviderInput } from "./smoke-provider-input.js";
import {
  acquireCodexTaskSessionLock,
  createProviderFingerprint,
  markCodexTaskSessionArchived,
  openCodexTaskSession,
  recordCodexTaskSessionThread,
  type CodexTaskSession,
} from "./session-store.js";
import { runCodexAppServerWorkspaceWriteRun } from "./workspace-write-run.js";

const WRITE_SENTINEL = "TUTTI_DURABLE_WRITE";
const RESULT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    sentinel: { type: "string", enum: [WRITE_SENTINEL] },
    file_present: { type: "boolean" },
  },
  required: ["sentinel", "file_present"],
} as const;

type Result = {
  sentinel: typeof WRITE_SENTINEL;
  file_present: true;
};

function isResult(value: unknown): value is Result {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (value as Record<string, unknown>).sentinel === WRITE_SENTINEL &&
    (value as Record<string, unknown>).file_present === true
  );
}

function mode(path: string): number {
  return statSync(path).mode & 0o777;
}

function requireMode(path: string, expected: number): void {
  const actual = mode(path);
  if (actual !== expected) {
    throw new Error(
      `Durable session path has mode ${actual.toString(8)}; expected ${expected.toString(8)}.`,
    );
  }
}

function fingerprintPath(path: string): string {
  if (!existsSync(path)) {
    return "missing";
  }

  const hash = createHash("sha256");
  const visit = (current: string): void => {
    const entry = lstatSync(current);
    hash.update(
      JSON.stringify({
        path: relative(path, current),
        mode: entry.mode & 0o777,
        size: entry.size,
        modified_ms: entry.mtimeMs,
        type: entry.isDirectory() ? "directory" : entry.isSymbolicLink() ? "symlink" : "file",
      }),
    );
    if (!entry.isDirectory()) {
      return;
    }
    for (const child of readdirSync(current).sort()) {
      visit(join(current, child));
    }
  };
  visit(path);
  return hash.digest("hex");
}

function userCodexConfigurationFingerprint(): string {
  const root = join(homedir(), ".codex");
  const hash = createHash("sha256");
  for (const relativePath of ["auth.json", "config.toml", "plugins", "skills"]) {
    hash.update(relativePath);
    hash.update(fingerprintPath(join(root, relativePath)));
  }
  return hash.digest("hex");
}

async function withSessionLock<T>(session: CodexTaskSession, run: () => Promise<T>): Promise<T> {
  const release = acquireCodexTaskSessionLock(session);
  try {
    return await run();
  } finally {
    release();
  }
}

async function main(): Promise<void> {
  const provider = resolveCodexAppServerSmokeProviderInput();
  const model = provider.defaultModel ?? DEFAULT_OPENAI_MODEL;
  const smokeRoot = mkdtempSync(join(tmpdir(), "tutti-codex-durable-session-smoke-"));
  const tuttiHome = join(smokeRoot, "tutti-home");
  const workspaceRoot = join(smokeRoot, "repo");
  const projectId = createProjectId();
  const taskId = createTaskId();
  const userCodexBefore = userCodexConfigurationFingerprint();
  let session = openCodexTaskSession({
    tuttiHome,
    projectId,
    taskId,
    compatibility: {
      codexVersion: CODEX_APP_SERVER_VERSION,
      model,
      providerFingerprint: createProviderFingerprint({
        providerKind: "openai",
        ...(provider.apiBaseUrl === undefined ? {} : { apiBaseUrl: provider.apiBaseUrl }),
      }),
    },
  });

  try {
    execFileSync("git", ["init", workspaceRoot], { stdio: "ignore" });
    execFileSync("git", [
      "-C",
      workspaceRoot,
      "config",
      "user.email",
      "tutti-smoke@example.invalid",
    ]);
    execFileSync("git", ["-C", workspaceRoot, "config", "user.name", "Tutti Smoke"]);

    const common = {
      apiKey: provider.apiKey,
      ...(provider.apiBaseUrl === undefined ? {} : { apiBaseUrl: provider.apiBaseUrl }),
      defaultModel: model,
      workspaceRoot,
      networkAccess: false,
      strictLeakCheck: true,
    } as const;

    const execute = await withSessionLock(
      session,
      async () =>
        await runCodexAppServerWorkspaceWriteRun<string>({
          ...common,
          approvalPolicy: "never",
          prompt:
            `Create durable-smoke.txt in the workspace root with exactly one line: ${WRITE_SENTINEL}. ` +
            "Do not modify any other file. Then briefly report completion.",
          session: {
            codexHome: session.codexHome,
            onThreadReady: (threadId) => {
              session = recordCodexTaskSessionThread(session, threadId);
            },
          },
        }),
    );
    if (readFileSync(join(workspaceRoot, "durable-smoke.txt"), "utf8") !== `${WRITE_SENTINEL}\n`) {
      throw new Error("Workspace-write turn did not create the exact durable smoke fixture.");
    }
    const threadId = session.metadata.thread_id;
    if (threadId === undefined) {
      throw new Error("Workspace-write turn did not persist a durable thread id.");
    }

    const finalize = await withSessionLock(
      session,
      async () =>
        await runCodexAppServerReadOnlyProcedure<Result>({
          ...common,
          prompt:
            "Read durable-smoke.txt and return the supplied JSON shape. " +
            `Use sentinel ${WRITE_SENTINEL} and set file_present to true.`,
          outputSchema: RESULT_SCHEMA,
          validateOutput: isResult,
          session: {
            codexHome: session.codexHome,
            threadId,
            archiveAfterTurn: () => true,
            onThreadArchived: () => {
              session = markCodexTaskSessionArchived(session);
            },
          },
        }),
    );
    if (session.metadata.lifecycle !== "archived") {
      throw new Error("Durable smoke thread was not archived after the read-only turn.");
    }

    const recovery = await withSessionLock(
      session,
      async () =>
        await runCodexAppServerReadOnlyProcedure<Result>({
          ...common,
          prompt:
            "After resuming this archived thread, read durable-smoke.txt and return the supplied " +
            `JSON shape with sentinel ${WRITE_SENTINEL} and file_present true.`,
          outputSchema: RESULT_SCHEMA,
          validateOutput: isResult,
          session: {
            codexHome: session.codexHome,
            threadId,
            unarchive: true,
            onThreadReady: (threadId) => {
              session = recordCodexTaskSessionThread(session, threadId);
            },
            archiveAfterTurn: () => true,
            onThreadArchived: () => {
              session = markCodexTaskSessionArchived(session);
            },
          },
        }),
    );

    const authPath = join(session.codexHome, "auth.json");
    const sessionIndexPath = join(
      tuttiHome,
      "projects",
      projectId,
      "codex-sessions",
      "task-index",
      `${taskId}.json`,
    );
    requireMode(session.root, 0o700);
    requireMode(session.codexHome, 0o700);
    requireMode(session.metadataPath, 0o600);
    requireMode(sessionIndexPath, 0o600);
    requireMode(authPath, 0o600);

    const codexHomeEntries = readdirSync(session.codexHome);
    const repoSessionPaths = readdirSync(workspaceRoot).filter(
      (entry) => entry === ".codex" || entry === "codex-sessions" || entry === "auth.json",
    );
    if (repoSessionPaths.length > 0) {
      throw new Error("Durable session state was written into the target repository.");
    }
    if (userCodexConfigurationFingerprint() !== userCodexBefore) {
      throw new Error("The durable smoke changed user-level Codex configuration.");
    }
    if (execute.thread_id !== finalize.thread_id || finalize.thread_id !== recovery.thread_id) {
      throw new Error("Durable smoke turns did not resume the same app-server thread.");
    }
    if (!execute.usage || !finalize.usage || !recovery.usage) {
      throw new Error("Durable smoke did not observe complete per-invocation token usage.");
    }

    console.log(
      JSON.stringify(
        {
          provider_source: provider.source,
          status: "passed",
          codex_version: CODEX_APP_SERVER_VERSION,
          model,
          same_thread_across_processes: true,
          per_turn_output_schema: true,
          workspace_write_then_read_only: true,
          archive_then_unarchive: true,
          final_lifecycle: session.metadata.lifecycle,
          private_session_root_mode: mode(session.root).toString(8),
          private_codex_home_mode: mode(session.codexHome).toString(8),
          private_metadata_mode: mode(session.metadataPath).toString(8),
          private_auth_json_mode: mode(authPath).toString(8),
          auth_json_in_private_home: true,
          plugin_cache_in_private_home: existsSync(join(session.codexHome, ".tmp", "plugins")),
          state_store_in_private_home: codexHomeEntries.some((entry) =>
            /^state_\d+\.sqlite$/u.test(entry),
          ),
          shell_snapshots_in_private_home: existsSync(join(session.codexHome, "shell_snapshots")),
          user_codex_configuration_unchanged: true,
          repo_session_files: 0,
          invocation_usage: {
            execute: execute.usage,
            finalize: finalize.usage,
            recovery: recovery.usage,
          },
        },
        null,
        2,
      ),
    );
  } finally {
    rmSync(smokeRoot, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(
    JSON.stringify(
      {
        status: "failed",
        message,
      },
      null,
      2,
    ),
  );
  process.exitCode = 1;
});
