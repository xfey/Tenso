import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createActivityRef, createProjectId, createTaskId } from "@tutti/shared/ids";
import { expect, it } from "vitest";
import { ensureGitBootstrap } from "../server-shell/cli/git-bootstrap.js";
import { initializeProjectDocs } from "./project-docs.js";
import { createAcceptedCheckpoint } from "./project-workspace.js";

it("saves a new user's project without Git identity or a signing key, preserving config", async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "tenso-automated-commits-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: workspaceRoot, encoding: "utf8" }).trim();
  try {
    git("init", "-b", "tutti/mainline");
    // Local empty values shadow any developer-machine global identity.
    git("config", "user.name", "");
    git("config", "user.email", "");
    git("config", "user.useConfigOnly", "true");
    git("config", "commit.gpgsign", "true");
    git("config", "gpg.program", "/nonexistent-tenso-test-signing-program");
    const before = readFileSync(join(workspaceRoot, ".git/config"), "utf8");
    await ensureGitBootstrap({
      workspaceRoot,
      projectId: createProjectId(),
      projectSetup: "create",
      assumeYes: true,
    });
    expect(git("log", "-1", "--format=%an <%ae>")).toBe("Tenso <tenso@example.invalid>");
    expect(
      initializeProjectDocs({ workspaceRoot, projectName: "Weekend" }).created_paths,
    ).toHaveLength(2);
    expect(git("log", "-1", "--format=%an <%ae>")).toBe("Tenso <tenso@example.invalid>");
    writeFileSync(join(workspaceRoot, "index.html"), "<h1>Weekend</h1>\n");
    const checkpoint = createAcceptedCheckpoint({
      workspaceRoot,
      taskId: createTaskId(),
      activityRef: createActivityRef(),
      summary: "Create a page",
    });
    expect(checkpoint.promoted_commit_oid).toBe(git("rev-parse", "HEAD"));
    expect(git("log", "-1", "--format=%an <%ae>")).toBe("Tenso <tenso@example.invalid>");
    expect(git("status", "--porcelain")).toBe("");
    expect(readFileSync(join(workspaceRoot, ".git/config"), "utf8")).toBe(before);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}, 30_000);
