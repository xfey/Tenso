import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createProjectId, type ProjectId } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import { ensureMachineProjectBinding, getMachineProjectBindingPath } from "./machine-local.js";
import { LaunchError } from "./errors.js";
import {
  resolveExistingProjectContext,
  resolveLaunchWorkspacePath,
  resolveManagedProjectContext,
} from "./project-resolver.js";
import { writeProjectDisplayName, writeProjectIdentity } from "./project-identity.js";

function withTempDir<T>(fn: (tempDir: string) => T | Promise<T>): Promise<T> {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-project-resolver-"));
  return Promise.resolve(fn(tempDir)).finally(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });
}

function git(workspaceRoot: string, args: readonly string[]): void {
  const result = spawnSync("git", args, {
    cwd: workspaceRoot,
    encoding: "utf8",
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error(result.stderr);
  }
}

function createKnownProject(options: {
  tempDir: string;
  tuttiHome: string;
  directoryName: string;
  displayName?: string;
  projectId?: ProjectId;
}): { workspaceRoot: string; projectId: ProjectId } {
  const workspaceRoot = join(options.tempDir, options.directoryName);
  const projectId = options.projectId ?? createProjectId();
  mkdirSync(workspaceRoot, { recursive: true });
  writeFileSync(join(workspaceRoot, "README.md"), "# Target\n", "utf8");
  git(workspaceRoot, ["init", "-b", "tutti/mainline"]);
  writeProjectIdentity(workspaceRoot, projectId);
  if (options.displayName !== undefined) {
    writeProjectDisplayName(workspaceRoot, options.displayName);
  }
  ensureMachineProjectBinding({
    tuttiHome: options.tuttiHome,
    projectId,
    workspaceRoot,
    displayNameSnapshot: options.displayName ?? options.directoryName,
  });

  return { workspaceRoot, projectId };
}

function uniqueProjectIdPrefix(projectId: ProjectId, others: readonly ProjectId[]): string {
  for (let length = ID_PREFIX_LENGTH_MIN; length <= projectId.length; length += 1) {
    const prefix = projectId.slice(0, length);
    if (others.every((other) => !other.startsWith(prefix))) {
      return prefix;
    }
  }

  return projectId;
}

const ID_PREFIX_LENGTH_MIN = "prj_".length + 1;
const PROJECT_RESOLVER_TEST_TIMEOUT_MS = 60_000;

describe("project target resolver", () => {
  it(
    "resolves existing projects by project id, id prefix, display name, and workspace basename",
    async () => {
      await withTempDir((tempDir) => {
        const tuttiHome = join(tempDir, "home");
        const alpha = createKnownProject({
          tempDir,
          tuttiHome,
          directoryName: "alpha-workspace",
          displayName: "Alpha Room",
        });
        const beta = createKnownProject({
          tempDir,
          tuttiHome,
          directoryName: "beta-workspace",
        });
        const env = { TUTTI_HOME: tuttiHome };

        expect(resolveExistingProjectContext({ target: alpha.projectId, env }).workspace_root).toBe(
          alpha.workspaceRoot,
        );
        expect(
          resolveExistingProjectContext({
            target: uniqueProjectIdPrefix(alpha.projectId, [beta.projectId]),
            env,
          }).workspace_root,
        ).toBe(alpha.workspaceRoot);
        expect(resolveExistingProjectContext({ target: "Alpha Room", env }).project_id).toBe(
          alpha.projectId,
        );
        expect(resolveExistingProjectContext({ target: "beta-workspace", env }).project_id).toBe(
          beta.projectId,
        );
      });
    },
    PROJECT_RESOLVER_TEST_TIMEOUT_MS,
  );

  it(
    "prefers an existing path over a matching project name",
    async () => {
      await withTempDir((tempDir) => {
        const tuttiHome = join(tempDir, "home");
        const named = createKnownProject({
          tempDir,
          tuttiHome,
          directoryName: "named-workspace",
          displayName: "site",
        });
        const pathProject = createKnownProject({
          tempDir,
          tuttiHome,
          directoryName: "site",
        });

        expect(
          resolveExistingProjectContext({
            target: "site",
            cwd: tempDir,
            env: { TUTTI_HOME: tuttiHome },
          }).project_id,
        ).toBe(pathProject.projectId);
        expect(named.projectId).not.toBe(pathProject.projectId);
      });
    },
    PROJECT_RESOLVER_TEST_TIMEOUT_MS,
  );

  it(
    "reports ambiguous project names and asks for the project id",
    async () => {
      await withTempDir((tempDir) => {
        const tuttiHome = join(tempDir, "home");
        const first = createKnownProject({
          tempDir,
          tuttiHome,
          directoryName: "first-workspace",
          displayName: "Shared Name",
        });
        const second = createKnownProject({
          tempDir,
          tuttiHome,
          directoryName: "second-workspace",
          displayName: "Shared Name",
        });

        try {
          resolveExistingProjectContext({
            target: "Shared Name",
            env: { TUTTI_HOME: tuttiHome },
          });
          expect.fail("expected an ambiguous project target");
        } catch (error) {
          expect(error).toBeInstanceOf(LaunchError);
          expect(error).toMatchObject({ code: "project_target_ambiguous" });
          if (!(error instanceof LaunchError)) {
            return;
          }
          const matches = error.details.matches as string[];
          expect(matches).toEqual(
            expect.arrayContaining([
              `${first.projectId}  matching  Shared Name`,
              `${second.projectId}  matching  Shared Name`,
            ]),
          );
          expect(matches.join("\n")).not.toContain(first.workspaceRoot);
          expect(matches.join("\n")).not.toContain(second.workspaceRoot);
        }
      });
    },
    PROJECT_RESOLVER_TEST_TIMEOUT_MS,
  );

  it(
    "excludes a replaced record from aliases while retaining full-id diagnostics",
    async () => {
      await withTempDir((tempDir) => {
        const tuttiHome = join(tempDir, "home");
        const oldProject = createKnownProject({
          tempDir,
          tuttiHome,
          directoryName: "reused-workspace",
          displayName: "Reused Name",
        });
        rmSync(oldProject.workspaceRoot, { recursive: true, force: true });
        const currentProject = createKnownProject({
          tempDir,
          tuttiHome,
          directoryName: "reused-workspace",
          displayName: "Reused Name",
        });
        const env = { TUTTI_HOME: tuttiHome };

        expect(resolveManagedProjectContext({ target: "Reused Name", env }).project_id).toBe(
          currentProject.projectId,
        );
        expect(resolveManagedProjectContext({ target: oldProject.projectId, env })).toMatchObject({
          project_id: oldProject.projectId,
          workspace_root: oldProject.workspaceRoot,
          workspace_exists: true,
        });
        expect(
          resolveExistingProjectContext({ target: oldProject.workspaceRoot, env }).project_id,
        ).toBe(currentProject.projectId);
      });
    },
    PROJECT_RESOLVER_TEST_TIMEOUT_MS,
  );

  it(
    "ignores invalid machine-local records while resolving healthy projects",
    async () => {
      await withTempDir((tempDir) => {
        const tuttiHome = join(tempDir, "home");
        const healthy = createKnownProject({
          tempDir,
          tuttiHome,
          directoryName: "healthy-workspace",
          displayName: "Healthy",
        });
        const brokenProjectId = createProjectId();
        const bindingPath = getMachineProjectBindingPath(tuttiHome, brokenProjectId);
        mkdirSync(dirname(bindingPath), { recursive: true });
        writeFileSync(bindingPath, '{"project_id":"wrong"}\n', "utf8");

        expect(
          resolveExistingProjectContext({
            target: "Healthy",
            env: { TUTTI_HOME: tuttiHome },
          }).project_id,
        ).toBe(healthy.projectId);
      });
    },
    PROJECT_RESOLVER_TEST_TIMEOUT_MS,
  );

  it(
    "lets launch use an existing project target but falls back to path semantics for unknown names",
    async () => {
      await withTempDir((tempDir) => {
        const tuttiHome = join(tempDir, "home");
        const known = createKnownProject({
          tempDir,
          tuttiHome,
          directoryName: "known-workspace",
          displayName: "Known",
        });

        expect(
          resolveLaunchWorkspacePath({ target: "Known", env: { TUTTI_HOME: tuttiHome } }),
        ).toBe(known.workspaceRoot);
        expect(
          resolveLaunchWorkspacePath({
            target: "new-workspace",
            cwd: tempDir,
            env: { TUTTI_HOME: tuttiHome },
          }),
        ).toBe(join(tempDir, "new-workspace"));
      });
    },
    PROJECT_RESOLVER_TEST_TIMEOUT_MS,
  );

  it(
    "resolves management targets by project id after the workspace directory was deleted",
    async () => {
      await withTempDir((tempDir) => {
        const tuttiHome = join(tempDir, "home");
        const known = createKnownProject({
          tempDir,
          tuttiHome,
          directoryName: "deleted-workspace",
          displayName: "Deleted Workspace",
        });
        rmSync(known.workspaceRoot, { recursive: true, force: true });

        const context = resolveManagedProjectContext({
          target: known.projectId,
          env: { TUTTI_HOME: tuttiHome },
        });

        expect(context.project_id).toBe(known.projectId);
        expect(context.workspace_root).toBe(known.workspaceRoot);
        expect(context.workspace_exists).toBe(false);
      });
    },
    PROJECT_RESOLVER_TEST_TIMEOUT_MS,
  );
});
