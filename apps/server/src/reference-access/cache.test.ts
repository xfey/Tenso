import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ExternalReferenceCache } from "./cache.js";
import { runGit, runGitText } from "../workspace-ops/git.js";
import { assertReferenceCacheIsolation } from "../workspace-ops/reference-cache-policy.js";
import { createAcceptedCheckpoint } from "../workspace-ops/project-workspace.js";
import { createActivityRef, createTaskId } from "@tutti/shared/ids";

const fixtures: string[] = [];
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tutti-reference-cache-test-")));
  fixtures.push(root);
  const workspace = join(root, "repo");
  mkdirSync(workspace);
  runGit(["init", "-b", "tutti/mainline"], workspace);
  runGit(["config", "user.email", "test@example.test"], workspace);
  runGit(["config", "user.name", "Test"], workspace);
  writeFileSync(join(workspace, "README.md"), "project");
  runGit(["add", "README.md"], workspace);
  runGit(["commit", "-m", "init"], workspace);
  const options = { workspaceRoot: workspace, ledgerRoot: join(root, "private-cache") };
  return { root, workspace, options };
}
afterEach(() => {
  for (const root of fixtures.splice(0)) rmSync(root, { recursive: true, force: true });
});
const snapshot = (revision = "1", text = "source") => ({
  revision,
  media_type: "text/plain",
  content: Buffer.from(text),
});

describe("external Reference cache", () => {
  it("checks once per invocation, preserves pinned revisions and recovers pins after restart", async () => {
    const { workspace, options } = fixture();
    const cache = new ExternalReferenceCache(options);
    const fetch = vi.fn().mockResolvedValue(snapshot());
    const input = {
      sourceRef: "source_one",
      invocationRef: "turn_one",
      expiresAt: Date.now() + 60_000,
      fetch,
    };
    const [first, replay] = await Promise.all([cache.acquire(input), cache.acquire(input)]);
    expect(first.copy.revision).toBe("1");
    expect(replay.cache_hit).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    fetch.mockResolvedValue(snapshot("2")); // Revision-only change must not mutate old evidence.
    expect((await cache.acquire({ ...input, invocationRef: "turn_two" })).copy.revision).toBe("2");
    expect((await new ExternalReferenceCache(options).acquire(input)).copy.revision).toBe("1");
    expect(readFileSync(join(workspace, first.copy.path), "utf8")).toBe("source");
    runGit(["add", "-A"], workspace);
    expect(runGitText(["status", "--porcelain"], workspace)).toBe("");
    expect(runGitText(["ls-files", "docs/reference"], workspace)).toBe("");
    writeFileSync(join(workspace, "output.txt"), "formal output");
    const checkpoint = createAcceptedCheckpoint({
      workspaceRoot: workspace,
      taskId: createTaskId(),
      activityRef: createActivityRef(),
      summary: "Create output",
    });
    expect(checkpoint.disposition).toBe("created");
    expect(
      runGitText(["ls-tree", "-r", "--name-only", checkpoint.promoted_commit_oid], workspace),
    ).toBe("README.md\noutput.txt");
  }, 30_000);

  it("preserves dirty worktree and rejects force-added cache before checkpoint", async () => {
    const { workspace, options } = fixture();
    writeFileSync(join(workspace, "user.txt"), "unrelated");
    runGit(["add", "user.txt"], workspace);
    const cache = new ExternalReferenceCache(options);
    const result = await cache.acquire({
      sourceRef: "source",
      invocationRef: "turn",
      expiresAt: Date.now() + 60_000,
      fetch: () => Promise.resolve(snapshot()),
    });
    expect(runGitText(["diff", "--cached", "--name-only"], workspace)).toBe("user.txt");
    runGit(["add", "-f", result.copy.path], workspace);
    expect(() => assertReferenceCacheIsolation(workspace)).toThrow("Reference cache isolation");
    expect(runGitText(["ls-files", result.copy.path], workspace)).toBe(result.copy.path);
  }, 30_000);

  it("does not adopt an existing directory or follow symlink parents", () => {
    const { workspace, root, options } = fixture();
    mkdirSync(join(workspace, "docs/reference/.tutti-cache"), { recursive: true });
    writeFileSync(join(workspace, "docs/reference/.tutti-cache/user.txt"), "keep");
    expect(() => new ExternalReferenceCache(options)).toThrow();
    expect(readFileSync(join(workspace, "docs/reference/.tutti-cache/user.txt"), "utf8")).toBe(
      "keep",
    );
    const second = fixture();
    symlinkSync(root, join(second.workspace, "docs"));
    expect(() => new ExternalReferenceCache(second.options)).toThrow();
  }, 30_000);

  it("fails closed on access failure and rejects cached content replacement", async () => {
    const { workspace, options } = fixture();
    const cache = new ExternalReferenceCache(options);
    const input = {
      sourceRef: "source",
      invocationRef: "turn",
      expiresAt: Date.now() + 60_000,
      fetch: () => Promise.resolve(snapshot()),
    };
    const first = await cache.acquire(input);
    await expect(
      cache.acquire({
        ...input,
        invocationRef: "next",
        fetch: () => Promise.reject(new Error("access_denied")),
      }),
    ).rejects.toThrow("access_denied");
    writeFileSync(join(workspace, first.copy.path), "tamper");
    await expect(cache.acquire(input)).rejects.toThrow("reference_cache_invalid");
  }, 30_000);

  it("never evicts active versions and cleans only expired owned content", async () => {
    const { options, workspace } = fixture();
    let now = 1000;
    const cache = new ExternalReferenceCache({
      ...options,
      now: () => now,
      maxTotalBytes: 6,
      retentionMs: 1,
    });
    const input = {
      sourceRef: "source",
      invocationRef: "turn",
      expiresAt: 2000,
      fetch: () => Promise.resolve(snapshot()),
    };
    await cache.acquire(input);
    await expect(
      cache.acquire({
        ...input,
        invocationRef: "next",
        fetch: () => Promise.resolve(snapshot("2", "newest")),
      }),
    ).rejects.toThrow("reference_cache_capacity");
    writeFileSync(join(workspace, "docs/reference/.tutti-cache/unknown.txt"), "do not delete");
    now = 3000;
    expect(
      (
        await cache.acquire({
          ...input,
          invocationRef: "next",
          expiresAt: 4000,
          fetch: () => Promise.resolve(snapshot("2", "newest")),
        })
      ).copy.revision,
    ).toBe("2");
    expect(readFileSync(join(workspace, "docs/reference/.tutti-cache/unknown.txt"), "utf8")).toBe(
      "do not delete",
    );
  }, 30_000);

  it("rejects missing ownership and ignore drift without undoing user edits", async () => {
    const { options, workspace } = fixture();
    const cache = new ExternalReferenceCache(options);
    const input = {
      sourceRef: "source",
      invocationRef: "turn",
      expiresAt: Date.now() + 60_000,
      fetch: () => Promise.resolve(snapshot()),
    };
    const first = await cache.acquire(input);
    runGit(["config", "--local", "--unset", "tutti.reference-cache-path"], workspace);
    await expect(cache.acquire(input)).rejects.toThrow("Reference cache isolation");
    expect(() => assertReferenceCacheIsolation(workspace)).toThrow("Reference cache isolation");
    runGit(
      ["config", "--local", "tutti.reference-cache-path", "docs/reference/.tutti-cache"],
      workspace,
    );
    writeFileSync(join(workspace, ".git/info/exclude"), "# user edit\n");
    await expect(cache.acquire(input)).rejects.toThrow("Reference cache isolation");
    expect(readFileSync(join(workspace, ".git/info/exclude"), "utf8")).toBe("# user edit\n");
    expect(readFileSync(join(workspace, first.copy.path), "utf8")).toBe("source");
  }, 30_000);
});
