import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { createProjectId } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  ensureProjectIdentity,
  PROJECT_DESCRIPTION_GIT_CONFIG_KEY,
  PROJECT_DISPLAY_NAME_GIT_CONFIG_KEY,
  PROJECT_ID_GIT_CONFIG_KEY,
  readProjectDescription,
  readProjectDisplayName,
  readProjectIdentity,
  writeProjectDescription,
  writeProjectDisplayName,
  writeProjectIdentity,
} from "./project-identity.js";

const PROJECT_IDENTITY_TEST_TIMEOUT_MS = 20_000;

function withTempWorkspace<T>(fn: (workspaceRoot: string) => T): T {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "tutti-project-identity-"));
  try {
    return fn(workspaceRoot);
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

describe("project identity", () => {
  it("creates and reads the project id from local Git config", () => {
    withTempWorkspace((workspaceRoot) => {
      const projectId = createProjectId();
      git(workspaceRoot, ["init", "-b", "tutti/mainline"]);

      const created = ensureProjectIdentity(workspaceRoot, projectId);

      expect(created).toEqual({
        project_id: projectId,
        created: true,
        source: "git_config",
      });
      expect(readProjectIdentity(workspaceRoot)).toEqual({
        kind: "present",
        project_id: projectId,
        source: "git_config",
      });
      expect(git(workspaceRoot, ["config", "--local", "--get", PROJECT_ID_GIT_CONFIG_KEY])).toBe(
        projectId,
      );
      expect(ensureProjectIdentity(workspaceRoot, createProjectId())).toMatchObject({
        created: false,
        project_id: projectId,
      });
    });
  }, PROJECT_IDENTITY_TEST_TIMEOUT_MS);

  it("reads and writes the project display name from local Git config", () => {
    withTempWorkspace((workspaceRoot) => {
      git(workspaceRoot, ["init", "-b", "tutti/mainline"]);

      expect(readProjectDisplayName(workspaceRoot)).toBeNull();
      writeProjectDisplayName(workspaceRoot, "Launch Room");

      expect(readProjectDisplayName(workspaceRoot)).toBe("Launch Room");
      expect(
        git(workspaceRoot, ["config", "--local", "--get", PROJECT_DISPLAY_NAME_GIT_CONFIG_KEY]),
      ).toBe("Launch Room");
    });
  }, PROJECT_IDENTITY_TEST_TIMEOUT_MS);

  it("reads, writes, and clears the project description from local Git config", () => {
    withTempWorkspace((workspaceRoot) => {
      git(workspaceRoot, ["init", "-b", "tutti/mainline"]);

      expect(readProjectDescription(workspaceRoot)).toBeNull();
      writeProjectDescription(workspaceRoot, "Coordinate the launch work.");

      expect(readProjectDescription(workspaceRoot)).toBe("Coordinate the launch work.");
      expect(
        git(workspaceRoot, ["config", "--local", "--get", PROJECT_DESCRIPTION_GIT_CONFIG_KEY]),
      ).toBe("Coordinate the launch work.");

      writeProjectDescription(workspaceRoot, "");

      expect(readProjectDescription(workspaceRoot)).toBeNull();
    });
  }, PROJECT_IDENTITY_TEST_TIMEOUT_MS);

  it("ignores parent repository config when the workspace is a nested project candidate", () => {
    withTempWorkspace((parentRoot) => {
      const parentProjectId = createProjectId();
      git(parentRoot, ["init", "-b", "main"]);
      writeProjectIdentity(parentRoot, parentProjectId);
      const nestedRoot = join(parentRoot, "nested");
      mkdirSync(nestedRoot);

      expect(readProjectIdentity(nestedRoot)).toEqual({ kind: "missing" });
    });
  }, PROJECT_IDENTITY_TEST_TIMEOUT_MS);

  it("rejects invalid project ids in Git config", () => {
    withTempWorkspace((workspaceRoot) => {
      git(workspaceRoot, ["init", "-b", "tutti/mainline"]);
      git(workspaceRoot, ["config", "--local", PROJECT_ID_GIT_CONFIG_KEY, "project_123"]);

      expect(() => readProjectIdentity(workspaceRoot)).toThrow("prj_<ULID>");
    });
  }, PROJECT_IDENTITY_TEST_TIMEOUT_MS);
});
