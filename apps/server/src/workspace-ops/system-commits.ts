import { classifyRepositoryPathMetadata } from "@tutti/shared/utils";

import { WorkspaceOpsError } from "./errors.js";
import { AUTOMATED_COMMIT_CONFIG } from "./constants.js";
import { runGit, runGitRaw, runGitText, summarizeGitFailure } from "./git.js";
import { requireMainlineBranch } from "./mainline.js";

function requireOwnedPaths(paths: readonly string[]): string[] {
  if (paths.length === 0) {
    throw new WorkspaceOpsError(
      "validation_failed",
      "Owned path commit requires at least one path",
    );
  }

  const normalized = paths.map((path) => {
    const classification = classifyRepositoryPathMetadata(path);
    if (classification.kind !== "allowed" || classification.path_kind !== "project_relative") {
      throw new WorkspaceOpsError("forbidden", "Owned path commit contains an invalid repo path");
    }
    return classification.normalized_path;
  });
  return [...new Set(normalized)];
}

export function requireOwnedPathsWriteReady(workspaceRoot: string, paths: readonly string[]): void {
  requireMainlineBranch(workspaceRoot);
  const ownedPaths = requireOwnedPaths(paths);
  const status = runGitRaw(["status", "--porcelain=v1", "-z", "--", ...ownedPaths], workspaceRoot);
  if (status.status !== 0) {
    throw new WorkspaceOpsError(
      "git_failed",
      summarizeGitFailure(["status", "--", ...ownedPaths], status),
    );
  }
  if (status.stdout.length > 0) {
    throw new WorkspaceOpsError(
      "conflict",
      "System write conflicts with existing unaccepted changes on an owned path",
      { reason_code: "owned_path_commit_conflict" },
    );
  }
}

export function commitOwnedPaths(options: {
  workspaceRoot: string;
  paths: readonly string[];
  message: string;
}): string | null {
  requireMainlineBranch(options.workspaceRoot);
  const ownedPaths = requireOwnedPaths(options.paths);
  runGit(["add", "-A", "--", ...ownedPaths], options.workspaceRoot);
  const staged = runGitRaw(
    ["diff", "--cached", "--quiet", "--", ...ownedPaths],
    options.workspaceRoot,
  );
  if (staged.status === 0) {
    return null;
  }
  if (staged.status !== 1) {
    throw new WorkspaceOpsError(
      "git_failed",
      summarizeGitFailure(["diff", "--cached", "--", ...ownedPaths], staged),
    );
  }

  runGit(
    [...AUTOMATED_COMMIT_CONFIG, "commit", "--only", "-m", options.message, "--", ...ownedPaths],
    options.workspaceRoot,
  );
  return runGitText(["rev-parse", "--verify", "HEAD"], options.workspaceRoot);
}
