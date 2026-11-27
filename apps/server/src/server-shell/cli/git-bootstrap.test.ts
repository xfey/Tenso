import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createProjectId } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  assertSafeProjectRoot,
  ensureGitBootstrap,
  TUTTI_MAINLINE_BRANCH,
} from "./git-bootstrap.js";
import { readProjectIdentity, writeProjectIdentity } from "./project-identity.js";

const GIT_BOOTSTRAP_TEST_TIMEOUT_MS = 20_000;

async function withTempWorkspace<T>(fn: (workspaceRoot: string) => T | Promise<T>): Promise<T> {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "tutti-git-bootstrap-"));
  try {
    return await fn(workspaceRoot);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}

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

describe("Git bootstrap for launch", () => {
  it(
    "initializes an empty directory on tutti/mainline and creates a bootstrap commit",
    async () => {
      await withTempWorkspace(async (workspaceRoot) => {
        const projectId = createProjectId();

        const result = await ensureGitBootstrap({
          workspaceRoot,
          projectId,
          projectSetup: "create",
          prepareBootstrapFiles: () => writeProjectIdentity(workspaceRoot, projectId),
        });

        expect(result).toEqual({
          branch: TUTTI_MAINLINE_BRANCH,
          mode: "bootstrap_baseline",
          initialized_git: true,
          baseline_commit_created: true,
        });
        expect(git(workspaceRoot, ["branch", "--show-current"])).toBe(TUTTI_MAINLINE_BRANCH);
        expect(git(workspaceRoot, ["log", "-1", "--format=%B"])).toContain(`Project: ${projectId}`);
        expect(readProjectIdentity(workspaceRoot)).toMatchObject({
          kind: "present",
          project_id: projectId,
        });
        expect(existsSync(join(workspaceRoot, ".tutti"))).toBe(false);
        const gitignorePath = join(workspaceRoot, ".gitignore");
        expect(existsSync(gitignorePath)).toBe(true);
        expect(readFileSync(gitignorePath, "utf8")).toContain(
          ["node_modules/", "dist/", "build/", "coverage/", ".next/", ".turbo/"].join("\n"),
        );
      });
    },
    GIT_BOOTSTRAP_TEST_TIMEOUT_MS,
  );

  it(
    "requires confirmation before bootstrapping a non-Git directory with existing files",
    async () => {
      await withTempWorkspace(async (workspaceRoot) => {
        const projectId = createProjectId();
        writeFileSync(join(workspaceRoot, "README.md"), "# Existing\n", "utf8");

        await expect(
          ensureGitBootstrap({ workspaceRoot, projectId, projectSetup: "create" }),
        ).rejects.toThrow("requires confirmation");
        await expect(
          ensureGitBootstrap({
            workspaceRoot,
            projectId,
            projectSetup: "create",
            confirm: (request) => request.kind === "non_git_non_empty",
            prepareBootstrapFiles: () => writeProjectIdentity(workspaceRoot, projectId),
          }),
        ).resolves.toMatchObject({
          branch: TUTTI_MAINLINE_BRANCH,
          mode: "bootstrap_baseline",
          initialized_git: true,
          baseline_commit_created: true,
        });
      });
    },
    GIT_BOOTSTRAP_TEST_TIMEOUT_MS,
  );

  it(
    "blocks obvious sensitive files from entering the bootstrap commit",
    async () => {
      await withTempWorkspace(async (workspaceRoot) => {
        const projectId = createProjectId();
        writeFileSync(join(workspaceRoot, "id_rsa"), "secret", "utf8");

        await expect(
          ensureGitBootstrap({
            workspaceRoot,
            projectId,
            projectSetup: "create",
            assumeYes: true,
          }),
        ).rejects.toThrow("Sensitive-like file would enter bootstrap commit");
      });
    },
    GIT_BOOTSTRAP_TEST_TIMEOUT_MS,
  );

  it(
    "adopts a dirty existing repository without applying bootstrap filename restrictions",
    async () => {
      await withTempWorkspace(async (workspaceRoot) => {
        const projectId = createProjectId();
        git(workspaceRoot, ["init", "-b", "main"]);
        writeFileSync(
          join(workspaceRoot, ".env.example"),
          "API_URL=https://example.test\n",
          "utf8",
        );
        git(workspaceRoot, ["add", ".env.example"]);
        git(workspaceRoot, [
          "-c",
          "user.name=Existing User",
          "-c",
          "user.email=existing@example.invalid",
          "commit",
          "-m",
          "Existing baseline",
        ]);
        const originalBranchHead = git(workspaceRoot, ["rev-parse", "main"]);
        writeFileSync(
          join(workspaceRoot, ".env.example"),
          "API_URL=https://updated.example.test\n",
          "utf8",
        );
        writeFileSync(join(workspaceRoot, "README.md"), "# Adopted project\n", "utf8");

        const result = await ensureGitBootstrap({
          workspaceRoot,
          projectId,
          projectSetup: "create",
          assumeYes: true,
          prepareBootstrapFiles: () => writeProjectIdentity(workspaceRoot, projectId),
        });

        expect(result).toMatchObject({
          branch: TUTTI_MAINLINE_BRANCH,
          mode: "adopt_existing",
          initialized_git: false,
          baseline_commit_created: true,
        });
        expect(git(workspaceRoot, ["branch", "--show-current"])).toBe(TUTTI_MAINLINE_BRANCH);
        expect(git(workspaceRoot, ["rev-parse", "main"])).toBe(originalBranchHead);
        expect(git(workspaceRoot, ["log", "-1", "--format=%s"])).toBe(
          "Tenso: adopt existing workspace",
        );
        expect(git(workspaceRoot, ["status", "--porcelain"])).toBe("");
        expect(git(workspaceRoot, ["ls-files", ".env.example"])).toBe(".env.example");
        expect(existsSync(join(workspaceRoot, ".gitignore"))).toBe(false);
      });
    },
    GIT_BOOTSTRAP_TEST_TIMEOUT_MS,
  );

  it(
    "does not absorb later working tree changes while resuming an existing project",
    async () => {
      await withTempWorkspace(async (workspaceRoot) => {
        const projectId = createProjectId();
        git(workspaceRoot, ["init", "-b", TUTTI_MAINLINE_BRANCH]);
        writeFileSync(join(workspaceRoot, "README.md"), "# Existing project\n", "utf8");
        git(workspaceRoot, ["add", "README.md"]);
        git(workspaceRoot, [
          "-c",
          "user.name=Existing User",
          "-c",
          "user.email=existing@example.invalid",
          "commit",
          "-m",
          "Existing baseline",
        ]);
        const originalHead = git(workspaceRoot, ["rev-parse", "HEAD"]);
        writeFileSync(join(workspaceRoot, "README.md"), "# Local work in progress\n", "utf8");
        writeFileSync(join(workspaceRoot, ".env.example"), "API_URL=http://localhost\n", "utf8");

        const result = await ensureGitBootstrap({
          workspaceRoot,
          projectId,
          projectSetup: "resume",
        });

        expect(result).toMatchObject({
          mode: "resume_existing",
          baseline_commit_created: false,
        });
        expect(git(workspaceRoot, ["rev-parse", "HEAD"])).toBe(originalHead);
        expect(git(workspaceRoot, ["status", "--porcelain"])).toContain("README.md");
        expect(git(workspaceRoot, ["status", "--porcelain"])).toContain(".env.example");
      });
    },
    GIT_BOOTSTRAP_TEST_TIMEOUT_MS,
  );

  it("blocks non-writable project roots before bootstrap writes", async () => {
    await withTempWorkspace((workspaceRoot) => {
      chmodSync(workspaceRoot, 0o500);
      try {
        expect(() => assertSafeProjectRoot(workspaceRoot)).toThrow("existing writable directory");
      } finally {
        chmodSync(workspaceRoot, 0o700);
      }
    });
  });
});
