import { spawnSync } from "node:child_process";

import { WorkspaceOpsError } from "./errors.js";

export type GitCommandResult = {
  status: number | null;
  stdout: Buffer;
  stderr: string;
  error?: Error;
};

export function runGitRaw(
  args: readonly string[],
  workspaceRoot: string,
  maxBuffer = 10 * 1024 * 1024,
): GitCommandResult {
  const result = spawnSync("git", [...args], {
    cwd: workspaceRoot,
    encoding: "buffer",
    maxBuffer,
    shell: false,
  });

  return {
    status: result.status,
    stdout: Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout ?? ""),
    stderr: Buffer.isBuffer(result.stderr)
      ? result.stderr.toString("utf8")
      : String(result.stderr ?? ""),
    ...(result.error === undefined ? {} : { error: result.error }),
  };
}

export function summarizeGitFailure(args: readonly string[], result: GitCommandResult): string {
  const stderr = result.stderr.trim();
  if (stderr.length > 0) {
    return stderr;
  }
  if (result.error !== undefined) {
    return result.error.message;
  }

  return `git ${args.join(" ")} failed`;
}

export function runGitText(args: readonly string[], workspaceRoot: string): string {
  const result = runGitRaw(args, workspaceRoot);
  if (result.status !== 0) {
    throw new WorkspaceOpsError("git_failed", summarizeGitFailure(args, result));
  }

  return result.stdout.toString("utf8").trim();
}

export function runGit(args: readonly string[], workspaceRoot: string): void {
  const result = runGitRaw(args, workspaceRoot);
  if (result.status !== 0) {
    throw new WorkspaceOpsError("git_failed", summarizeGitFailure(args, result));
  }
}

export function tryGitText(args: readonly string[], workspaceRoot: string): string | null {
  const result = runGitRaw(args, workspaceRoot);
  if (result.status !== 0) {
    return null;
  }

  return result.stdout.toString("utf8").trim();
}

export function stagedChangesExist(workspaceRoot: string): boolean {
  const result = runGitRaw(["diff", "--cached", "--quiet"], workspaceRoot);
  return result.status !== 0;
}
