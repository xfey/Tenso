import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

import { createProjectId, ID_PREFIXES, isPrefixedId, type ProjectId } from "@tutti/shared/ids";

import { LaunchError } from "./errors.js";

export const PROJECT_ID_GIT_CONFIG_KEY = "tutti.project-id";
export const PROJECT_DISPLAY_NAME_GIT_CONFIG_KEY = "tutti.project-display-name";
export const PROJECT_DESCRIPTION_GIT_CONFIG_KEY = "tutti.project-description";

export type ProjectIdentityReadResult =
  | { kind: "missing" }
  | { kind: "present"; project_id: ProjectId; source: "git_config" };

type GitCommandResult = {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
};

function runGitRaw(args: readonly string[], cwd: string): GitCommandResult {
  const result = spawnSync("git", [...args], {
    cwd,
    encoding: "utf8",
    shell: false,
  });

  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    ...(result.error === undefined ? {} : { error: result.error }),
  };
}

function runGit(args: readonly string[], cwd: string): string {
  const result = runGitRaw(args, cwd);
  if (result.status !== 0) {
    const stderr = result.stderr.trim();
    throw new LaunchError(
      "git_bootstrap_failed",
      stderr.length > 0 ? stderr : `git ${args.join(" ")} failed`,
      "Resolve the Git error and run `tenso launch` again.",
    );
  }

  return result.stdout.trim();
}

function readGitTopLevel(workspaceRoot: string): string | null {
  const result = runGitRaw(["rev-parse", "--show-toplevel"], workspaceRoot);
  if (result.status !== 0) {
    return null;
  }

  return resolve(result.stdout.trim());
}

function resolvePhysicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

export function readProjectIdentity(workspaceRoot: string): ProjectIdentityReadResult {
  const resolvedWorkspaceRoot = resolve(workspaceRoot);
  const gitTopLevel = readGitTopLevel(resolvedWorkspaceRoot);
  if (
    gitTopLevel === null ||
    resolvePhysicalPath(gitTopLevel) !== resolvePhysicalPath(resolvedWorkspaceRoot)
  ) {
    return { kind: "missing" };
  }

  const result = runGitRaw(
    ["config", "--local", "--get", PROJECT_ID_GIT_CONFIG_KEY],
    resolvedWorkspaceRoot,
  );
  if (result.status !== 0) {
    return { kind: "missing" };
  }

  const projectId = result.stdout.trim();
  if (!isPrefixedId(projectId, ID_PREFIXES.project)) {
    throw new LaunchError(
      "unsupported_tutti_schema",
      "`tutti.project-id` must be a prj_<ULID> opaque id",
      "Fix the local Git config project identity before launching.",
    );
  }

  return {
    kind: "present",
    project_id: projectId,
    source: "git_config",
  };
}

export function writeProjectIdentity(workspaceRoot: string, projectId: ProjectId): void {
  runGit(["config", "--local", PROJECT_ID_GIT_CONFIG_KEY, projectId], resolve(workspaceRoot));
}

export function readProjectDisplayName(workspaceRoot: string): string | null {
  const result = runGitRaw(
    ["config", "--local", "--get", PROJECT_DISPLAY_NAME_GIT_CONFIG_KEY],
    resolve(workspaceRoot),
  );
  if (result.status !== 0) {
    return null;
  }

  const displayName = result.stdout.trim();
  return displayName.length === 0 ? null : displayName;
}

export function writeProjectDisplayName(workspaceRoot: string, displayName: string): void {
  runGit(
    ["config", "--local", PROJECT_DISPLAY_NAME_GIT_CONFIG_KEY, displayName],
    resolve(workspaceRoot),
  );
}

export function readProjectDescription(workspaceRoot: string): string | null {
  const result = runGitRaw(
    ["config", "--local", "--get", PROJECT_DESCRIPTION_GIT_CONFIG_KEY],
    resolve(workspaceRoot),
  );
  if (result.status !== 0) {
    return null;
  }

  const description = result.stdout.trim();
  return description.length === 0 ? null : description;
}

export function writeProjectDescription(workspaceRoot: string, description: string): void {
  const workspace = resolve(workspaceRoot);
  const trimmedDescription = description.trim();
  if (trimmedDescription.length === 0) {
    const result = runGitRaw(
      ["config", "--local", "--unset", PROJECT_DESCRIPTION_GIT_CONFIG_KEY],
      workspace,
    );
    if (result.status === 0 || result.status === 5) {
      return;
    }
    const stderr = result.stderr.trim();
    throw new LaunchError(
      "git_bootstrap_failed",
      stderr.length > 0
        ? stderr
        : `git config --local --unset ${PROJECT_DESCRIPTION_GIT_CONFIG_KEY} failed`,
      "Resolve the Git error and run `tenso launch` again.",
    );
  }

  runGit(["config", "--local", PROJECT_DESCRIPTION_GIT_CONFIG_KEY, trimmedDescription], workspace);
}

export function ensureProjectIdentity(
  workspaceRoot: string,
  projectId: ProjectId = createProjectId(),
): { project_id: ProjectId; created: boolean; source: "git_config" } {
  const existing = readProjectIdentity(workspaceRoot);
  if (existing.kind === "present") {
    return { project_id: existing.project_id, created: false, source: existing.source };
  }

  writeProjectIdentity(workspaceRoot, projectId);
  return { project_id: projectId, created: true, source: "git_config" };
}
