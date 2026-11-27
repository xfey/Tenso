import { spawnSync } from "node:child_process";

import { HOST_MAINLINE_BRANCH } from "./constants.js";
import type { HostRepoProjection } from "./types.js";

const MAINLINE_TIMELINE_LIMIT = 30;

function runGit(args: readonly string[], cwd: string): string | null {
  const result = spawnSync("git", [...args], {
    cwd,
    encoding: "utf8",
    shell: false,
  });

  if (result.status !== 0) {
    return null;
  }

  return (result.stdout ?? "").trim();
}

function readMainlineTimeline(workspaceRoot: string): HostRepoProjection["mainline_timeline"] {
  const output = runGit(
    [
      "log",
      HOST_MAINLINE_BRANCH,
      `--max-count=${MAINLINE_TIMELINE_LIMIT}`,
      "--date=iso-strict",
      "--pretty=format:%H%x00%cI",
    ],
    workspaceRoot,
  );
  if (output === null || output.length === 0) {
    return { entries: [] };
  }

  return {
    entries: output
      .split("\n")
      .map((line) => {
        const [oid, committedAt] = line.split("\0");
        if (oid === undefined || committedAt === undefined) {
          return null;
        }

        return {
          oid,
          committed_at: committedAt,
        };
      })
      .filter((entry): entry is { oid: string; committed_at: string } => entry !== null),
  };
}

export function readHostRepoProjection(workspaceRoot: string): HostRepoProjection {
  const oid = runGit(["rev-parse", "--verify", HOST_MAINLINE_BRANCH], workspaceRoot);
  const status = runGit(["status", "--porcelain"], workspaceRoot);
  const repo: HostRepoProjection = {
    mainline_branch: HOST_MAINLINE_BRANCH,
    mainline_timeline: readMainlineTimeline(workspaceRoot),
    mainline_clean: status === "",
  };

  if (oid !== null && oid.length > 0) {
    repo.mainline_head = {
      oid,
      short_oid: oid.slice(0, 12),
    };
  }

  return repo;
}
