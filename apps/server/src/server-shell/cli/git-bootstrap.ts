import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  readdirSync,
  statSync,
  writeFileSync,
  type Dirent,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, parse, relative, resolve } from "node:path";

import type { ProjectId } from "@tutti/shared/ids";

import { LaunchError } from "./errors.js";
import { AUTOMATED_COMMIT_CONFIG } from "../../workspace-ops/constants.js";

export const TUTTI_MAINLINE_BRANCH = "tutti/mainline" as const;

export type LaunchConfirmationKind =
  | "non_git_non_empty"
  | "nested_git_repository"
  | "uncommitted_changes"
  | "takeover_existing_server";

export type LaunchConfirmationRequest = {
  kind: LaunchConfirmationKind;
  message: string;
};

export type LaunchConfirmationHandler = (
  request: LaunchConfirmationRequest,
) => boolean | Promise<boolean>;

export type GitBootstrapOptions = {
  workspaceRoot: string;
  projectId: ProjectId;
  projectSetup: "create" | "resume";
  assumeYes?: boolean;
  confirm?: LaunchConfirmationHandler;
  prepareBootstrapFiles?: () => void;
};

export type GitBootstrapResult = {
  branch: typeof TUTTI_MAINLINE_BRANCH;
  mode: "bootstrap_baseline" | "adopt_existing" | "resume_existing";
  initialized_git: boolean;
  baseline_commit_created: boolean;
};

type GitCommandResult = {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
};

type GitRepositoryPreparation = {
  initializedGit: boolean;
  hadHead: boolean;
};

type BaselineCommitKind = "bootstrap" | "adoption";

const MINIMAL_GITIGNORE = [
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
  ".DS_Store",
  "node_modules/",
  "dist/",
  "build/",
  "coverage/",
  ".next/",
  ".turbo/",
  ".tutti-dev/",
  "",
].join("\n");

const SENSITIVE_FILE_PATTERNS = [
  /^\.env(?:\.|$)/u,
  /^id_rsa$/u,
  /^id_dsa$/u,
  /^id_ecdsa$/u,
  /^id_ed25519$/u,
  /\.pem$/iu,
  /\.key$/iu,
];

const WALK_SKIP_DIRECTORY_NAMES = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  ".turbo",
]);

const BOOTSTRAP_INFRASTRUCTURE_FILENAMES = new Set([".gitignore"]);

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

function summarizeGitFailure(args: readonly string[], result: GitCommandResult): string {
  const stderr = result.stderr.trim();
  if (stderr.length > 0) {
    return stderr;
  }

  if (result.error !== undefined) {
    return result.error.message;
  }

  return `git ${args.join(" ")} failed`;
}

function runGit(args: readonly string[], cwd: string): string {
  const result = runGitRaw(args, cwd);
  if (result.status !== 0) {
    throw new LaunchError(
      "git_bootstrap_failed",
      summarizeGitFailure(args, result),
      "Resolve the Git error and run `tenso launch` again.",
    );
  }

  return result.stdout.trim();
}

function tryGit(args: readonly string[], cwd: string): GitCommandResult {
  return runGitRaw(args, cwd);
}

function directoryEntries(workspaceRoot: string): Dirent[] {
  return readdirSync(workspaceRoot, { withFileTypes: true }).filter((entry) => entry.name !== ".");
}

function isDirectoryEmpty(workspaceRoot: string): boolean {
  return directoryEntries(workspaceRoot).every((entry) =>
    BOOTSTRAP_INFRASTRUCTURE_FILENAMES.has(entry.name),
  );
}

function hasRootGitDirectory(workspaceRoot: string): boolean {
  return existsSync(join(workspaceRoot, ".git"));
}

function readGitTopLevel(workspaceRoot: string): string | null {
  const result = tryGit(["rev-parse", "--show-toplevel"], workspaceRoot);
  if (result.status !== 0) {
    return null;
  }

  return resolve(result.stdout.trim());
}

function hasHead(workspaceRoot: string): boolean {
  return tryGit(["rev-parse", "--verify", "HEAD"], workspaceRoot).status === 0;
}

function hasBranch(workspaceRoot: string, branch: string): boolean {
  return (
    tryGit(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], workspaceRoot).status === 0
  );
}

function hasUncommittedChanges(workspaceRoot: string): boolean {
  return runGit(["status", "--porcelain"], workspaceRoot).length > 0;
}

export function assertSafeProjectRoot(workspaceRoot: string): void {
  const resolvedRoot = resolve(workspaceRoot);
  if (!existsSync(resolvedRoot) || !statSync(resolvedRoot).isDirectory()) {
    throw new LaunchError(
      "unsafe_project_root",
      "Workspace path must be an existing writable directory",
      "Create or choose a project directory before running `tenso launch`.",
    );
  }

  try {
    accessSync(resolvedRoot, constants.W_OK);
  } catch {
    throw new LaunchError(
      "unsafe_project_root",
      "Workspace path must be an existing writable directory",
      "Choose a writable project directory before running `tenso launch`.",
    );
  }

  const filesystemRoot = parse(resolvedRoot).root;
  const userHome = homedir();
  const blockedExactRoots = new Set([
    filesystemRoot,
    userHome,
    join(userHome, "Desktop"),
    "/System",
    "/Library",
    "/Applications",
    "/bin",
    "/sbin",
    "/usr",
    "/etc",
  ]);

  if (blockedExactRoots.has(resolvedRoot)) {
    throw new LaunchError(
      "unsafe_project_root",
      "Workspace path is too broad to be treated as a Tenso project root",
      "Choose a dedicated project directory.",
    );
  }
}

async function requireConfirmation(
  request: LaunchConfirmationRequest,
  options: GitBootstrapOptions,
): Promise<void> {
  if (options.assumeYes === true) {
    return;
  }

  const accepted = (await options.confirm?.(request)) ?? false;
  if (!accepted) {
    throw new LaunchError(
      "git_bootstrap_failed",
      "Git bootstrap requires confirmation",
      "Re-run with `--yes` or confirm the bootstrap prompt in an interactive terminal.",
    );
  }
}

function switchToTuttiMainline(workspaceRoot: string): void {
  if (hasBranch(workspaceRoot, TUTTI_MAINLINE_BRANCH)) {
    runGit(["switch", TUTTI_MAINLINE_BRANCH], workspaceRoot);
    return;
  }

  if (hasHead(workspaceRoot)) {
    runGit(["switch", "-c", TUTTI_MAINLINE_BRANCH], workspaceRoot);
    return;
  }

  runGit(["switch", "-c", TUTTI_MAINLINE_BRANCH], workspaceRoot);
}

function ensureMinimalGitignore(workspaceRoot: string): void {
  const gitignorePath = join(workspaceRoot, ".gitignore");
  if (existsSync(gitignorePath)) {
    return;
  }

  writeFileSync(gitignorePath, MINIMAL_GITIGNORE, { encoding: "utf8", mode: 0o644 });
}

function isSensitiveFilename(filename: string): boolean {
  return SENSITIVE_FILE_PATTERNS.some((pattern) => pattern.test(filename));
}

function walkFiles(root: string, current: string, output: string[]): void {
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const fullPath = join(current, entry.name);
    if (entry.isDirectory()) {
      if (!WALK_SKIP_DIRECTORY_NAMES.has(entry.name)) {
        walkFiles(root, fullPath, output);
      }
      continue;
    }

    if (entry.isFile()) {
      output.push(relative(root, fullPath));
    }
  }
}

function isGitIgnored(workspaceRoot: string, relativePath: string): boolean {
  return tryGit(["check-ignore", "-q", "--", relativePath], workspaceRoot).status === 0;
}

export function listSensitiveBootstrapCandidates(workspaceRoot: string): string[] {
  const files: string[] = [];
  walkFiles(workspaceRoot, workspaceRoot, files);

  return files
    .filter((file) => isSensitiveFilename(basename(file)))
    .filter((file) => !isGitIgnored(workspaceRoot, file))
    .sort();
}

function commitBaselineIfNeeded(
  workspaceRoot: string,
  projectId: ProjectId,
  kind: BaselineCommitKind,
): boolean {
  if (!hasUncommittedChanges(workspaceRoot)) {
    return false;
  }

  runGit(["add", "--all"], workspaceRoot);
  const title =
    kind === "adoption" ? "Tenso: adopt existing workspace" : "Tenso: initialize project";
  runGit(
    [
      ...AUTOMATED_COMMIT_CONFIG,
      "commit",
      "-m",
      `${title}\n\nProject: ${projectId}\nBranch: ${TUTTI_MAINLINE_BRANCH}`,
    ],
    workspaceRoot,
  );

  return true;
}

async function ensureGitRepository(
  options: GitBootstrapOptions,
): Promise<GitRepositoryPreparation> {
  const workspaceRoot = resolve(options.workspaceRoot);
  const gitTopLevel = readGitTopLevel(workspaceRoot);
  const rootHasGitDirectory = hasRootGitDirectory(workspaceRoot);

  if (gitTopLevel === null) {
    if (!isDirectoryEmpty(workspaceRoot)) {
      await requireConfirmation(
        {
          kind: "non_git_non_empty",
          message:
            "This directory is not a Git repo. Tenso will initialize Git here and create an initial baseline commit.",
        },
        options,
      );
    }

    runGit(["init", "-b", TUTTI_MAINLINE_BRANCH], workspaceRoot);
    return { initializedGit: true, hadHead: false };
  }

  if (!rootHasGitDirectory && gitTopLevel !== workspaceRoot) {
    await requireConfirmation(
      {
        kind: "nested_git_repository",
        message:
          "This directory appears to be inside another Git repository. Tenso will initialize a nested Git repository here.",
      },
      options,
    );
    runGit(["init", "-b", TUTTI_MAINLINE_BRANCH], workspaceRoot);
    return { initializedGit: true, hadHead: false };
  }

  const repositoryHadHead = hasHead(workspaceRoot);
  if (options.projectSetup === "create" && hasUncommittedChanges(workspaceRoot)) {
    await requireConfirmation(
      {
        kind: "uncommitted_changes",
        message:
          "Current repository has uncommitted changes. Tenso can commit the current working tree as the initial Tenso baseline.",
      },
      options,
    );
  }

  switchToTuttiMainline(workspaceRoot);
  return { initializedGit: false, hadHead: repositoryHadHead };
}

export async function ensureGitBootstrap(
  options: GitBootstrapOptions,
): Promise<GitBootstrapResult> {
  const workspaceRoot = resolve(options.workspaceRoot);
  assertSafeProjectRoot(workspaceRoot);

  const repository = await ensureGitRepository({ ...options, workspaceRoot });
  const createsBootstrapBaseline = repository.initializedGit || !repository.hadHead;
  const adoptsExistingRepository = repository.hadHead && options.projectSetup === "create";
  const mode: GitBootstrapResult["mode"] = createsBootstrapBaseline
    ? "bootstrap_baseline"
    : adoptsExistingRepository
      ? "adopt_existing"
      : "resume_existing";

  if (createsBootstrapBaseline) {
    ensureMinimalGitignore(workspaceRoot);

    const sensitiveCandidates = listSensitiveBootstrapCandidates(workspaceRoot);
    if (sensitiveCandidates.length > 0) {
      throw new LaunchError(
        "sensitive_file_detected",
        `Sensitive-like file would enter bootstrap commit: ${sensitiveCandidates[0]}`,
        "Move or ignore sensitive files before launching. `--yes` cannot bypass this check.",
      );
    }
  }

  options.prepareBootstrapFiles?.();

  return {
    branch: TUTTI_MAINLINE_BRANCH,
    mode,
    initialized_git: repository.initializedGit,
    baseline_commit_created:
      createsBootstrapBaseline || adoptsExistingRepository
        ? commitBaselineIfNeeded(
            workspaceRoot,
            options.projectId,
            adoptsExistingRepository ? "adoption" : "bootstrap",
          )
        : false,
  };
}
