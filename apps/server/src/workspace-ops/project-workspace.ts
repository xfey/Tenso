import type { ActivityRef, TaskId } from "@tutti/shared/ids";
import { classifyRepositoryPathMetadata } from "@tutti/shared/utils";

import { WorkspaceOpsError } from "./errors.js";
import { AUTOMATED_COMMIT_CONFIG } from "./constants.js";
import {
  runGit,
  runGitRaw,
  runGitText,
  stagedChangesExist,
  summarizeGitFailure,
  tryGitText,
} from "./git.js";
import { requireMainlineBranch } from "./mainline.js";
import { assertReferenceCacheIsolation } from "./reference-cache-policy.js";
import type {
  AcceptedCheckpointRecoveryResult,
  AcceptedCheckpointResult,
  CreateAcceptedCheckpointOptions,
  ProjectWorkspaceInspection,
  RunDiffSummary,
} from "./types.js";

const MAX_RUN_DIFF_SUMMARY_BYTES = 32 * 1024;
const ACCEPTED_TAG_PREFIX = "tutti/accepted/";

function truncateText(text: string, maxBytes: number): string {
  const buffer = Buffer.from(text, "utf8");
  if (buffer.byteLength <= maxBytes) {
    return text;
  }

  return `${buffer.subarray(0, maxBytes).toString("utf8")}\n[truncated]`;
}

function parsePorcelainChangedPaths(output: Buffer): string[] {
  const entries = output
    .toString("utf8")
    .split("\0")
    .filter((entry) => entry.length > 0);
  const paths = new Set<string>();
  const addPath = (path: string): void => {
    const classification = classifyRepositoryPathMetadata(path);
    if (classification.kind === "allowed" && classification.path_kind === "project_relative") {
      paths.add(classification.normalized_path);
    }
  };

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry === undefined || entry.length < 4) {
      continue;
    }
    const status = entry.slice(0, 2);
    addPath(entry.slice(3));
    if (status.includes("R") || status.includes("C")) {
      const originalPath = entries[index + 1];
      if (originalPath !== undefined) {
        addPath(originalPath);
        index += 1;
      }
    }
  }

  return [...paths].sort((left, right) => left.localeCompare(right, "en"));
}

function requireGitCommandSuccess(
  args: readonly string[],
  workspaceRoot: string,
): ReturnType<typeof runGitRaw> {
  const result = runGitRaw(args, workspaceRoot);
  if (result.status !== 0) {
    throw new WorkspaceOpsError("git_failed", summarizeGitFailure(args, result));
  }
  return result;
}

export function collectProjectSourceDiff(workspaceRoot: string): RunDiffSummary {
  assertReferenceCacheIsolation(workspaceRoot);
  const status = requireGitCommandSuccess(["status", "--porcelain=v1", "-z"], workspaceRoot);
  const changedPaths = parsePorcelainChangedPaths(status.stdout);
  const summaryParts: string[] = [];
  const statusText = runGitText(["status", "--short"], workspaceRoot);
  if (statusText.length > 0) {
    summaryParts.push(statusText);
  }
  const unstagedStat = tryGitText(["diff", "--stat"], workspaceRoot);
  if (unstagedStat !== null && unstagedStat.length > 0) {
    summaryParts.push(unstagedStat);
  }
  const stagedStat = tryGitText(["diff", "--cached", "--stat"], workspaceRoot);
  if (stagedStat !== null && stagedStat.length > 0) {
    summaryParts.push(stagedStat);
  }

  return {
    has_changes: status.stdout.length > 0,
    changed_paths: changedPaths,
    summary: truncateText(summaryParts.join("\n\n"), MAX_RUN_DIFF_SUMMARY_BYTES),
  };
}

function acceptedTagName(workspaceRoot: string, activityRef: ActivityRef): string {
  const tagName = `${ACCEPTED_TAG_PREFIX}${activityRef}`;
  const check = runGitRaw(["check-ref-format", `refs/tags/${tagName}`], workspaceRoot);
  if (check.status !== 0) {
    throw new WorkspaceOpsError("validation_failed", "Accepted checkpoint tag is invalid", {
      reason_code: "accepted_tag_invalid",
    });
  }
  return tagName;
}

function nearestAcceptedCommit(workspaceRoot: string): string | null {
  const refs = requireGitCommandSuccess(
    ["for-each-ref", "--format=%(objectname) %(refname:short)", `refs/tags/${ACCEPTED_TAG_PREFIX}`],
    workspaceRoot,
  )
    .stdout.toString("utf8")
    .trim();
  if (refs.length === 0) {
    return null;
  }

  const acceptedCommits = new Set(
    refs
      .split("\n")
      .map((line) => line.trim().split(/\s+/u)[0])
      .filter((oid): oid is string => oid !== undefined && oid.length > 0),
  );
  const firstParent = runGitText(["rev-list", "--first-parent", "HEAD"], workspaceRoot);
  for (const oid of firstParent.split("\n")) {
    if (acceptedCommits.has(oid)) {
      return oid;
    }
  }

  return null;
}

function commitMessage(workspaceRoot: string, commitOid: string): string {
  return runGitText(["show", "-s", "--format=%B", commitOid], workspaceRoot);
}

function trailerValue(message: string, key: string): string | null {
  const prefix = `${key}:`;
  for (const line of message.split("\n").reverse()) {
    if (line.startsWith(prefix)) {
      const value = line.slice(prefix.length).trim();
      return value.length === 0 ? null : value;
    }
  }
  return null;
}

function requireCheckpointIdentity(options: {
  workspaceRoot: string;
  commitOid: string;
  taskId: TaskId;
  activityRef: ActivityRef;
}): void {
  const message = commitMessage(options.workspaceRoot, options.commitOid);
  if (
    trailerValue(message, "Task") !== options.taskId ||
    trailerValue(message, "Activity") !== options.activityRef
  ) {
    throw new WorkspaceOpsError(
      "conflict",
      "Accepted checkpoint Git identity does not match the Run activity",
      { reason_code: "accepted_tag_conflict" },
    );
  }
}

function resolveTagCommit(workspaceRoot: string, tagName: string): string | null {
  return tryGitText(["rev-parse", "--verify", `${tagName}^{commit}`], workspaceRoot);
}

function createAcceptedTag(options: {
  workspaceRoot: string;
  tagName: string;
  commitOid: string;
}): void {
  const existing = resolveTagCommit(options.workspaceRoot, options.tagName);
  if (existing !== null) {
    if (existing !== options.commitOid) {
      throw new WorkspaceOpsError(
        "conflict",
        "Accepted checkpoint tag already points to another commit",
        { reason_code: "accepted_tag_conflict" },
      );
    }
    return;
  }

  runGit(["tag", options.tagName, options.commitOid], options.workspaceRoot);
}

function changedPathsForCommit(workspaceRoot: string, commitOid: string): string[] {
  const result = requireGitCommandSuccess(
    ["diff-tree", "--root", "--no-commit-id", "--name-only", "-r", "-z", commitOid],
    workspaceRoot,
  );
  const paths = new Set<string>();
  for (const path of result.stdout.toString("utf8").split("\0")) {
    if (path.length === 0) {
      continue;
    }
    const classification = classifyRepositoryPathMetadata(path);
    if (classification.kind === "allowed" && classification.path_kind === "project_relative") {
      paths.add(classification.normalized_path);
    }
  }
  return [...paths].sort((left, right) => left.localeCompare(right, "en"));
}

export function inspectProjectWorkspace(workspaceRoot: string): ProjectWorkspaceInspection {
  requireMainlineBranch(workspaceRoot);
  return {
    workspace_root: workspaceRoot,
    head_ref: runGitText(["rev-parse", "--verify", "HEAD"], workspaceRoot),
    previous_accepted_commit_oid: nearestAcceptedCommit(workspaceRoot),
  };
}

export function recoverAcceptedCheckpoint(options: {
  workspaceRoot: string;
  taskId: TaskId;
  activityRef: ActivityRef;
}): AcceptedCheckpointRecoveryResult {
  const inspection = inspectProjectWorkspace(options.workspaceRoot);
  const tagName = acceptedTagName(options.workspaceRoot, options.activityRef);
  const taggedCommit = resolveTagCommit(options.workspaceRoot, tagName);
  if (taggedCommit !== null) {
    requireCheckpointIdentity({
      workspaceRoot: options.workspaceRoot,
      commitOid: taggedCommit,
      taskId: options.taskId,
      activityRef: options.activityRef,
    });
    return {
      kind: "recovered",
      recovered_from: "accepted_tag",
      commit_oid: taggedCommit,
      accepted_tag: tagName,
      changed_paths: changedPathsForCommit(options.workspaceRoot, taggedCommit),
    };
  }

  const headMessage = commitMessage(options.workspaceRoot, inspection.head_ref);
  if (trailerValue(headMessage, "Activity") !== options.activityRef) {
    return { kind: "not_found" };
  }
  requireCheckpointIdentity({
    workspaceRoot: options.workspaceRoot,
    commitOid: inspection.head_ref,
    taskId: options.taskId,
    activityRef: options.activityRef,
  });
  createAcceptedTag({
    workspaceRoot: options.workspaceRoot,
    tagName,
    commitOid: inspection.head_ref,
  });

  return {
    kind: "recovered",
    recovered_from: "head_trailer",
    commit_oid: inspection.head_ref,
    accepted_tag: tagName,
    changed_paths: changedPathsForCommit(options.workspaceRoot, inspection.head_ref),
  };
}

export function createAcceptedCheckpoint(
  options: CreateAcceptedCheckpointOptions,
): AcceptedCheckpointResult {
  const recovered = recoverAcceptedCheckpoint(options);
  if (recovered.kind === "recovered") {
    return {
      promoted_commit_oid: recovered.commit_oid,
      accepted_tag: recovered.accepted_tag,
      disposition: "already_accepted",
    };
  }

  const inspection = inspectProjectWorkspace(options.workspaceRoot);
  assertReferenceCacheIsolation(options.workspaceRoot);
  runGit(["add", "-A"], options.workspaceRoot);
  assertReferenceCacheIsolation(options.workspaceRoot);
  if (!stagedChangesExist(options.workspaceRoot)) {
    throw new WorkspaceOpsError(
      "validation_failed",
      "Accepted checkpoint has no staged source changes",
      { reason_code: "accepted_checkpoint_candidate_missing" },
    );
  }

  const previousAccepted = inspection.previous_accepted_commit_oid ?? "none";
  runGit(
    [
      ...AUTOMATED_COMMIT_CONFIG,
      "commit",
      "-m",
      options.summary.trim().length === 0 ? "Complete Tenso task" : options.summary.trim(),
      "-m",
      [
        `Task: ${options.taskId}`,
        `Activity: ${options.activityRef}`,
        `Previous-Accepted: ${previousAccepted}`,
      ].join("\n"),
    ],
    options.workspaceRoot,
  );
  const commitOid = runGitText(["rev-parse", "--verify", "HEAD"], options.workspaceRoot);
  const tagName = acceptedTagName(options.workspaceRoot, options.activityRef);
  createAcceptedTag({ workspaceRoot: options.workspaceRoot, tagName, commitOid });

  return {
    promoted_commit_oid: commitOid,
    accepted_tag: tagName,
    disposition: "created",
  };
}
