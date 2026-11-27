import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createActivityRef, createIdempotencyKey, createTaskId } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  MAX_REFERENCE_UPLOAD_BYTES,
  REFERENCE_FILES_DIRECTORY_PATH,
  REFERENCE_IMAGE_ASSET_CACHE_VERSION,
  REFERENCE_IMAGES_DIRECTORY_PATH,
  REFERENCE_INDEX_PATH,
  VIEWER_ASSET_READ_LIMIT_BYTES,
  VIEWER_HARD_READ_LIMIT_BYTES,
  WORKSPACE_OPS_MAINLINE_BRANCH,
  WorkspaceOpsError,
  collectProjectSourceDiff,
  createAcceptedCheckpoint,
  inspectProjectWorkspace,
  isReferenceFilePath,
  recoverAcceptedCheckpoint,
  readReferenceFileEntries,
  readViewerAsset,
  readViewerFile,
  readViewerSnapshot,
  readViewerTree,
  readReferenceSummaryIndex,
  readReferenceSummaryTargets,
  initializeProjectDocs,
  referenceFileCategoryForPath,
  referenceFolderGroupForPath,
  referenceSummaryProjectionForEntry,
  syncProjectDocs,
  updateReferenceSummaries,
  uploadReferenceFile,
  writeManagedReferenceSnapshot,
} from "./index.js";

const GIT_TEST_TIMEOUT_MS = 20_000;
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAE0lEQVQImWP4z8DwnwGM/zMwAAAf7gP9qS/A4gAAAABJRU5ErkJggg==",
  "base64",
);

describe("persistent project workspace checkpoints", () => {
  it(
    "collects tracked, staged, deleted, renamed, and untracked source while excluding ignored state",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, ".gitignore"), "runtime-cache/\n", "utf8");
        writeFileSync(join(workspaceRoot, "tracked.txt"), "before\n", "utf8");
        writeFileSync(join(workspaceRoot, "staged.txt"), "before\n", "utf8");
        writeFileSync(join(workspaceRoot, "deleted.txt"), "delete me\n", "utf8");
        writeFileSync(join(workspaceRoot, "rename-from.txt"), "rename me\n", "utf8");
        commitAll(workspaceRoot, "Initial source matrix");

        writeFileSync(join(workspaceRoot, "tracked.txt"), "after\n", "utf8");
        writeFileSync(join(workspaceRoot, "staged.txt"), "staged after\n", "utf8");
        git(workspaceRoot, ["add", "staged.txt"]);
        rmSync(join(workspaceRoot, "deleted.txt"));
        git(workspaceRoot, ["mv", "rename-from.txt", "rename-to.txt"]);
        writeFileSync(join(workspaceRoot, "untracked.txt"), "new\n", "utf8");
        mkdirSync(join(workspaceRoot, "runtime-cache"), { recursive: true });
        writeFileSync(join(workspaceRoot, "runtime-cache", "state.bin"), "ignored before\n");

        const diff = collectProjectSourceDiff(workspaceRoot);
        expect(diff.changed_paths).toEqual([
          "deleted.txt",
          "rename-from.txt",
          "rename-to.txt",
          "staged.txt",
          "tracked.txt",
          "untracked.txt",
        ]);
        writeFileSync(join(workspaceRoot, "runtime-cache", "state.bin"), "ignored after\n");

        createAcceptedCheckpoint({
          workspaceRoot,
          taskId: createTaskId(),
          activityRef: createActivityRef(),
          summary: "Accept source matrix",
        });

        const acceptedPaths = git(workspaceRoot, ["ls-tree", "-r", "--name-only", "HEAD"]);
        expect(acceptedPaths).toContain("rename-to.txt");
        expect(acceptedPaths).toContain("untracked.txt");
        expect(acceptedPaths).not.toContain("rename-from.txt");
        expect(acceptedPaths).not.toContain("deleted.txt");
        expect(acceptedPaths).not.toContain("runtime-cache");
        expect(readFileSync(join(workspaceRoot, "runtime-cache", "state.bin"), "utf8")).toBe(
          "ignored after\n",
        );
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "accepts every Git-visible source change while preserving ignored runtime state",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, ".gitignore"), "node_modules/\n", "utf8");
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial commit");
        mkdirSync(join(workspaceRoot, "node_modules", ".bin"), { recursive: true });
        writeFileSync(join(workspaceRoot, "node_modules", ".bin", "preview"), "runtime\n");
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n\nUpdated\n", "utf8");
        writeFileSync(join(workspaceRoot, "new-file.txt"), "candidate\n", "utf8");
        git(workspaceRoot, ["add", "README.md"]);

        const taskId = createTaskId();
        const activityRef = createActivityRef();
        const diff = collectProjectSourceDiff(workspaceRoot);
        const checkpoint = createAcceptedCheckpoint({
          workspaceRoot,
          taskId,
          activityRef,
          summary: "Accept persistent workspace",
        });

        expect(diff.has_changes).toBe(true);
        expect(diff.changed_paths).toEqual(["new-file.txt", "README.md"]);
        expect(checkpoint.disposition).toBe("created");
        expect(checkpoint.accepted_tag).toBe(`tutti/accepted/${activityRef}`);
        expect(git(workspaceRoot, ["rev-parse", checkpoint.accepted_tag])).toBe(
          checkpoint.promoted_commit_oid,
        );
        expect(git(workspaceRoot, ["status", "--short"])).toBe("");
        expect(readFileSync(join(workspaceRoot, "node_modules", ".bin", "preview"), "utf8")).toBe(
          "runtime\n",
        );
        expect(git(workspaceRoot, ["ls-tree", "-r", "--name-only", "HEAD"])).not.toContain(
          "node_modules",
        );
        const message = git(workspaceRoot, ["show", "-s", "--format=%B", "HEAD"]);
        expect(message).toContain(`Task: ${taskId}`);
        expect(message).toContain(`Activity: ${activityRef}`);
        expect(message).toContain("Previous-Accepted: none");
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "recovers an accepted commit when the tag write was interrupted",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial commit");
        const taskId = createTaskId();
        const activityRef = createActivityRef();
        writeFileSync(join(workspaceRoot, "result.txt"), "accepted\n", "utf8");
        const created = createAcceptedCheckpoint({
          workspaceRoot,
          taskId,
          activityRef,
          summary: "Accept result",
        });
        git(workspaceRoot, ["tag", "-d", created.accepted_tag]);

        const recovered = recoverAcceptedCheckpoint({ workspaceRoot, taskId, activityRef });

        expect(recovered).toMatchObject({
          kind: "recovered",
          recovered_from: "head_trailer",
          commit_oid: created.promoted_commit_oid,
          accepted_tag: created.accepted_tag,
          changed_paths: ["result.txt"],
        });
        expect(git(workspaceRoot, ["rev-parse", created.accepted_tag])).toBe(
          created.promoted_commit_oid,
        );
        expect(
          createAcceptedCheckpoint({
            workspaceRoot,
            taskId,
            activityRef,
            summary: "Accept result",
          }),
        ).toMatchObject({
          disposition: "already_accepted",
          promoted_commit_oid: created.promoted_commit_oid,
        });
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "rejects an empty checkpoint and a moved accepted tag",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial commit");
        const taskId = createTaskId();
        const activityRef = createActivityRef();

        expect(() =>
          createAcceptedCheckpoint({
            workspaceRoot,
            taskId,
            activityRef,
            summary: "Accept result",
          }),
        ).toThrow(WorkspaceOpsError);

        git(workspaceRoot, ["tag", `tutti/accepted/${activityRef}`, "HEAD"]);
        expect(() => recoverAcceptedCheckpoint({ workspaceRoot, taskId, activityRef })).toThrow(
          WorkspaceOpsError,
        );
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "allows inspection of a dirty mainline and links consecutive accepted checkpoints",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial commit");
        const firstTaskId = createTaskId();
        const firstActivityRef = createActivityRef();
        writeFileSync(join(workspaceRoot, "first.txt"), "first\n", "utf8");

        const inspection = inspectProjectWorkspace(workspaceRoot);
        expect(inspection.previous_accepted_commit_oid).toBeNull();
        const first = createAcceptedCheckpoint({
          workspaceRoot,
          taskId: firstTaskId,
          activityRef: firstActivityRef,
          summary: "First checkpoint",
        });
        writeFileSync(join(workspaceRoot, "second.txt"), "second\n", "utf8");
        expect(inspectProjectWorkspace(workspaceRoot).previous_accepted_commit_oid).toBe(
          first.promoted_commit_oid,
        );

        createAcceptedCheckpoint({
          workspaceRoot,
          taskId: createTaskId(),
          activityRef: createActivityRef(),
          summary: "Second checkpoint",
        });

        expect(git(workspaceRoot, ["show", "-s", "--format=%B", "HEAD"])).toContain(
          `Previous-Accepted: ${first.promoted_commit_oid}`,
        );
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );
});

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

async function withGitWorkspace<T>(fn: (workspaceRoot: string) => T | Promise<T>): Promise<T> {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "tutti-workspace-ops-"));
  try {
    git(workspaceRoot, ["init", "-b", WORKSPACE_OPS_MAINLINE_BRANCH]);
    git(workspaceRoot, ["config", "user.email", "tutti@example.test"]);
    git(workspaceRoot, ["config", "user.name", "Tutti Test"]);
    return await fn(workspaceRoot);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}

function commitAll(workspaceRoot: string, message: string): void {
  git(workspaceRoot, ["add", "."]);
  git(workspaceRoot, ["commit", "-m", message]);
}

describe("workspace-ops read-only viewer", () => {
  it(
    "reads committed mainline tree and ignores uncommitted working tree content",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "src"), { recursive: true });
        writeFileSync(join(workspaceRoot, "README.md"), "# Demo\n", "utf8");
        writeFileSync(
          join(workspaceRoot, "src", "index.ts"),
          "export const demo = true;\n",
          "utf8",
        );
        commitAll(workspaceRoot, "Initial commit");
        writeFileSync(join(workspaceRoot, "uncommitted.txt"), "not in viewer\n", "utf8");

        const tree = readViewerTree({
          workspaceRoot,
          now: () => new Date("2026-05-20T00:00:00.000Z"),
        });

        expect(tree.snapshot).toMatchObject({
          source: "mainline",
          branch: WORKSPACE_OPS_MAINLINE_BRANCH,
          mainline_clean: false,
          generated_at: "2026-05-20T00:00:00.000Z",
        });
        expect(tree.root).toMatchObject({ path: "", name: "", kind: "directory" });
        expect(tree.items.map((entry) => entry.path)).toEqual(["src", "README.md"]);
        expect(tree.items.find((entry) => entry.path === "uncommitted.txt")).toBeUndefined();
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "reads nested directories with bounded depth and filters restricted children",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "docs", "reference"), { recursive: true });
        writeFileSync(join(workspaceRoot, "docs", "guide.md"), "# Guide\n", "utf8");
        writeFileSync(join(workspaceRoot, "docs", "reference", "brief.txt"), "brief\n", "utf8");
        writeFileSync(join(workspaceRoot, ".env"), "SECRET=1\n", "utf8");
        commitAll(workspaceRoot, "Docs");

        const tree = readViewerTree({ workspaceRoot, path: "docs", depth: 2 });

        expect(tree.root).toMatchObject({ path: "docs", name: "docs", kind: "directory" });
        expect(tree.items.map((entry) => entry.path)).toEqual([
          "docs/reference",
          "docs/reference/brief.txt",
          "docs/guide.md",
        ]);
        expect(() => readViewerTree({ workspaceRoot, path: ".env" })).toThrow(WorkspaceOpsError);
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "continues large UTF-8 documents without loss and rejects changed snapshots",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        const body = "中🙂文\n".repeat(40_000) + "最后一条要求";
        writeFileSync(join(workspaceRoot, "notes.txt"), body, "utf8");
        commitAll(workspaceRoot, "Long document");
        let offset = 0,
          reconstructed = "",
          oid: string | undefined;
        for (;;) {
          const result = readViewerFile({
            workspaceRoot,
            path: "notes.txt",
            maxBytes: 256 * 1024,
            offsetBytes: offset,
            ...(oid ? { expectedBlobOid: oid } : {}),
          });
          oid ??= result.file.blob_oid;
          if (result.content.kind !== "text") throw new Error("Expected UTF-8 text");
          reconstructed += result.content.text;
          expect(result.content.bytes_returned).toBeGreaterThan(0);
          offset += result.content.bytes_returned;
          if (!result.content.truncated) break;
        }
        expect(reconstructed).toBe(body);
        expect(offset).toBe(Buffer.byteLength(body));
        expect(() => readViewerFile({ workspaceRoot, path: "notes.txt", offsetBytes: 1 })).toThrow(
          "UTF-8 boundary",
        );
        expect(() => readViewerFile({ workspaceRoot, path: "notes.txt", maxBytes: 1 })).toThrow(
          "must fit",
        );
        writeFileSync(join(workspaceRoot, "notes.txt"), "changed", "utf8");
        commitAll(workspaceRoot, "Changed document");
        expect(() =>
          readViewerFile({ workspaceRoot, path: "notes.txt", expectedBlobOid: oid }),
        ).toThrow("file changed");
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "returns UTF-8 file content, truncation metadata, and omitted binary content",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "notes.txt"), "line one\nline two\n", "utf8");
        writeFileSync(join(workspaceRoot, "binary.dat"), Buffer.from([0, 1, 2, 3]));
        commitAll(workspaceRoot, "Files");

        const text = readViewerFile({ workspaceRoot, path: "notes.txt", maxBytes: 8 });
        const binary = readViewerFile({ workspaceRoot, path: "binary.dat" });

        expect(text.file).toMatchObject({
          path: "notes.txt",
          name: "notes.txt",
          kind: "file",
          extension: "txt",
        });
        expect(text.content).toEqual({
          kind: "text",
          encoding: "utf-8",
          text: "line one",
          truncated: true,
          bytes_returned: 8,
          total_bytes: 18,
          line_count: 1,
        });
        expect(binary.content).toEqual({
          kind: "omitted",
          reason: "binary",
          total_bytes: 4,
        });
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "reports snapshot unavailable before mainline has a commit",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        expect(() => readViewerSnapshot({ workspaceRoot })).toThrow(WorkspaceOpsError);
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "rejects missing file paths and directories requested as files",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "src"), { recursive: true });
        writeFileSync(join(workspaceRoot, "src", "index.ts"), "export {};\n", "utf8");
        commitAll(workspaceRoot, "Source");

        expect(() => readViewerFile({ workspaceRoot, path: "missing.ts" })).toThrow(
          WorkspaceOpsError,
        );
        expect(() => readViewerFile({ workspaceRoot, path: "src" })).toThrow(WorkspaceOpsError);
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "uploads reference files to docs/reference/files and creates a mainline commit",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial commit");
        const commandId = createIdempotencyKey();

        const result = uploadReferenceFile({
          workspaceRoot,
          commandId,
          fileName: "Product Brief.md",
          content: Buffer.from("# Brief\n", "utf8"),
          note: "Initial human reference",
          now: () => new Date("2026-05-20T00:00:00.000Z"),
        });

        expect(result.index_path).toBe(REFERENCE_INDEX_PATH);
        expect(result.category).toBe("file");
        expect(result.file.path).toBe("docs/reference/files/Product Brief.md");
        const uploadedContent = readViewerFile({ workspaceRoot, path: result.file.path }).content;
        expect(uploadedContent.kind).toBe("text");
        if (uploadedContent.kind === "text") {
          expect(uploadedContent.text).toBe("# Brief\n");
        }
        const indexContent = readViewerFile({ workspaceRoot, path: REFERENCE_INDEX_PATH }).content;
        expect(indexContent.kind).toBe("text");
        if (indexContent.kind === "text") {
          expect(indexContent.text).toContain(result.file.name);
          expect(indexContent.text).toContain("## Files");
          expect(indexContent.text).toContain("## Images");
          expect(indexContent.text).toContain("./files/Product%20Brief.md");
        }
        expect(git(workspaceRoot, ["log", "-1", "--format=%B"])).toContain(
          `Add reference file: ${result.file.name}`,
        );
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "preserves safe Unicode reference names and writes Markdown-safe index links",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial commit");

        const result = uploadReferenceFile({
          workspaceRoot,
          commandId: createIdempotencyKey(),
          fileName: "03-Cafe\u0301 日程与[场地].XLSX",
          content: Buffer.from("schedule", "utf8"),
        });

        expect(result.file.name).toBe("03-Café 日程与[场地].XLSX");
        expect(result.file.path).toBe("docs/reference/files/03-Café 日程与[场地].XLSX");
        const indexContent = readViewerFile({ workspaceRoot, path: REFERENCE_INDEX_PATH }).content;
        expect(indexContent.kind).toBe("text");
        if (indexContent.kind === "text") {
          expect(indexContent.text).toContain("[03-Café 日程与\\[场地\\].XLSX]");
          expect(indexContent.text).toContain(
            "./files/03-Caf%C3%A9%20%E6%97%A5%E7%A8%8B%E4%B8%8E%5B%E5%9C%BA%E5%9C%B0%5D.XLSX",
          );
        }
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "recursively enumerates the shared Reference space without assigning permanent provenance",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        for (const path of [
          "docs/reference/files",
          "docs/reference/images",
          "docs/reference/reports/weekly/final",
          "docs/reference/tutti/legacy",
        ]) {
          mkdirSync(join(workspaceRoot, ...path.split("/")), { recursive: true });
        }
        writeFileSync(join(workspaceRoot, "docs/reference/README.md"), "# References\n", "utf8");
        writeFileSync(join(workspaceRoot, "docs/reference/root.pdf"), "root\n", "utf8");
        writeFileSync(join(workspaceRoot, "docs/reference/files/brief.md"), "brief\n", "utf8");
        writeFileSync(
          join(workspaceRoot, "docs/reference/reports/weekly/final/summary.md"),
          "summary\n",
          "utf8",
        );
        writeFileSync(
          join(workspaceRoot, "docs/reference/tutti/legacy/archive.md"),
          "legacy\n",
          "utf8",
        );
        commitAll(workspaceRoot, "Shared references");

        expect(readReferenceFileEntries({ workspaceRoot }).map((entry) => entry.path)).toEqual([
          "docs/reference/files/brief.md",
          "docs/reference/README.md",
          "docs/reference/reports/weekly/final/summary.md",
          "docs/reference/root.pdf",
          "docs/reference/tutti/legacy/archive.md",
        ]);
        expect(isReferenceFilePath("docs/reference/README.md")).toBe(false);
        expect(isReferenceFilePath("docs/reference/root.pdf")).toBe(true);
        expect(referenceFileCategoryForPath("docs/reference/reports/cover.png")).toBe("file");
        expect(referenceFolderGroupForPath("docs/reference/reports/weekly/summary.md")).toBe(
          "reports",
        );
        expect(referenceFolderGroupForPath("docs/reference/tutti/legacy/archive.md")).toBe("tutti");
        expect(readReferenceSummaryTargets({ workspaceRoot }).map((target) => target.path)).toEqual(
          [
            "docs/reference/files/brief.md",
            "docs/reference/reports/weekly/final/summary.md",
            "docs/reference/root.pdf",
            "docs/reference/tutti/legacy/archive.md",
          ],
        );
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "adds a stable suffix only for different-content reference name conflicts",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial commit");

        const original = uploadReferenceFile({
          workspaceRoot,
          commandId: createIdempotencyKey(),
          fileName: "schedule.xlsx",
          content: Buffer.from("first", "utf8"),
        });
        const identical = uploadReferenceFile({
          workspaceRoot,
          commandId: createIdempotencyKey(),
          fileName: "schedule.xlsx",
          content: Buffer.from("first", "utf8"),
        });
        const conflicting = uploadReferenceFile({
          workspaceRoot,
          commandId: createIdempotencyKey(),
          fileName: "schedule.xlsx",
          content: Buffer.from("second", "utf8"),
        });

        expect(original.file.path).toBe("docs/reference/files/schedule.xlsx");
        expect(identical.file.path).toBe(original.file.path);
        expect(conflicting.file.path).toMatch(
          /^docs\/reference\/files\/schedule-[a-z0-9]{8}\.xlsx$/u,
        );
        expect(
          readFileSync(join(workspaceRoot, "docs", "reference", "files", "schedule.xlsx"), "utf8"),
        ).toBe("first");
        expect(readFileSync(join(workspaceRoot, ...conflicting.file.path.split("/")), "utf8")).toBe(
          "second",
        );
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "rejects unsafe or non-portable reference file names",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial commit");

        for (const fileName of [
          " ../brief.md",
          "../brief.md",
          "nested/brief.md",
          "nested\\brief.md",
          "CON.txt",
          "bad?.txt",
          "trailing.",
          ".env",
          "unsafe\u0000name.txt",
          `${"a".repeat(241)}.txt`,
        ]) {
          expect(() =>
            uploadReferenceFile({
              workspaceRoot,
              commandId: createIdempotencyKey(),
              fileName,
              content: Buffer.from("unsafe", "utf8"),
            }),
          ).toThrow(WorkspaceOpsError);
        }
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "serves reference image assets above the text viewer read limit",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial commit");
        const image = Buffer.alloc(6 * 1024 * 1024, 0);
        TINY_PNG.copy(image);

        const result = uploadReferenceFile({
          workspaceRoot,
          commandId: createIdempotencyKey(),
          fileName: "Large Mockup.png",
          content: image,
          mediaType: "image/png",
        });

        expect(result.category).toBe("image");
        expect(image.byteLength).toBeGreaterThan(VIEWER_HARD_READ_LIMIT_BYTES);
        expect(image.byteLength).toBeLessThan(VIEWER_ASSET_READ_LIMIT_BYTES);
        const asset = await readViewerAsset({
          workspaceRoot,
          assetCacheRoot: join(workspaceRoot, ".tutti-test-cache", "viewer-assets"),
          path: result.file.path,
          variant: "original",
          version: result.file.blob_oid,
        });
        expect(asset.media_type).toBe("image/png");
        expect(asset.variant).toBe("original");
        expect(asset.content.byteLength).toBe(image.byteLength);
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "uploads bitmap images to docs/reference/images and serves them as viewer assets",
    async () => {
      await withGitWorkspace(async (workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial commit");

        const result = uploadReferenceFile({
          workspaceRoot,
          commandId: createIdempotencyKey(),
          fileName: "Mockup.png",
          content: TINY_PNG,
          mediaType: "image/png",
        });

        expect(result.category).toBe("image");
        expect(result.file.path).toBe("docs/reference/images/Mockup.png");
        expect(result.file.path.startsWith(`${REFERENCE_IMAGES_DIRECTORY_PATH}/`)).toBe(true);
        expect(result.file.path.startsWith(`${REFERENCE_FILES_DIRECTORY_PATH}/`)).toBe(false);
        const assetCacheRoot = join(workspaceRoot, ".tutti-test-cache", "viewer-assets");
        const asset = await readViewerAsset({
          workspaceRoot,
          assetCacheRoot,
          path: result.file.path,
          variant: "thumbnail",
          version: result.file.blob_oid,
        });
        expect(asset.media_type).toBe("image/webp");
        expect(asset.variant).toBe("thumbnail");
        expect(asset.cache_version).toBe(REFERENCE_IMAGE_ASSET_CACHE_VERSION);
        expect(asset.content.equals(TINY_PNG)).toBe(false);
        expect(asset.content.subarray(0, 4).toString("ascii")).toBe("RIFF");
        expect(
          readFileSync(
            join(
              assetCacheRoot,
              REFERENCE_IMAGE_ASSET_CACHE_VERSION,
              result.file.blob_oid,
              "thumbnail.webp",
            ),
          ).equals(asset.content),
        ).toBe(true);
        const indexContent = readViewerFile({ workspaceRoot, path: REFERENCE_INDEX_PATH }).content;
        expect(indexContent.kind).toBe("text");
        if (indexContent.kind === "text") {
          expect(indexContent.text).toContain(`./images/${result.file.name}`);
        }
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "stores reference summaries in the reference index and marks changed files stale",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial commit");
        const uploaded = uploadReferenceFile({
          workspaceRoot,
          commandId: createIdempotencyKey(),
          fileName: "Product Brief.md",
          content: Buffer.from("# Brief\nOriginal reference body\n", "utf8"),
          mediaType: "text/markdown",
          now: () => new Date("2026-05-20T00:00:00.000Z"),
        });

        expect(readReferenceSummaryTargets({ workspaceRoot })).toMatchObject([
          {
            path: uploaded.file.path,
            summary: { status: "missing" },
          },
        ]);

        const updated = updateReferenceSummaries({
          workspaceRoot,
          now: () => new Date("2026-05-20T00:01:00.000Z"),
          summaries: [
            {
              path: uploaded.file.path,
              status: "available",
              generated_at: "2026-05-20T00:01:00.000Z",
              source_blob_oid: uploaded.file.blob_oid,
              summary: "Brief captures original product reference context. -->",
              read_paths: [
                uploaded.file.path,
                "/tmp/local-path",
                "../escape",
                "docs/reference/files/../escape",
                "docs\\reference\\files\\brief.md",
              ],
            },
          ],
        });

        expect(updated.updated_paths).toEqual([uploaded.file.path]);
        expect(updated.commit_oid).toMatch(/^[a-f0-9]{40}$/u);
        const index = readFileSync(join(workspaceRoot, REFERENCE_INDEX_PATH), "utf8");
        expect(index).toContain("<!-- tutti-reference-summaries:v1");
        expect(index).toContain("Brief captures original product reference context. ->");
        expect(index).not.toContain("context. -->");
        expect(index).toContain(`- \`${uploaded.file.path}\``);
        expect(index).not.toContain("/tmp/local-path");
        expect(index).not.toContain("../escape");
        expect(index).not.toContain("docs\\\\reference");
        expect(readReferenceSummaryTargets({ workspaceRoot })).toEqual([]);

        const summaryIndex = readReferenceSummaryIndex({ workspaceRoot });
        expect(
          referenceSummaryProjectionForEntry({
            entry: uploaded.file,
            summaries: summaryIndex,
          }),
        ).toMatchObject({
          status: "available",
          text: "Brief captures original product reference context. ->",
          source_blob_oid: uploaded.file.blob_oid,
          read_paths: [uploaded.file.path],
        });

        writeFileSync(
          join(workspaceRoot, uploaded.file.path),
          "# Brief\nUpdated reference body\n",
          "utf8",
        );
        commitAll(workspaceRoot, "Update reference body");

        expect(readReferenceSummaryTargets({ workspaceRoot })).toMatchObject([
          {
            path: uploaded.file.path,
            summary: {
              status: "stale",
              text: "Brief captures original product reference context. ->",
            },
          },
        ]);
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "writes managed Reference snapshots at a stable path with committed blob compare-and-set",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial commit");
        const path = "docs/reference/cloud/project-brief.md";

        const created = writeManagedReferenceSnapshot({
          workspaceRoot,
          path,
          content: Buffer.from("# Project brief\n\nInitial direction.\n", "utf8"),
          note: "Managed external document snapshot",
        });
        expect(created).toMatchObject({
          disposition: "created",
          category: "file",
          index_path: REFERENCE_INDEX_PATH,
          file: { path },
        });
        expect(created.commit_oid).toMatch(/^[a-f0-9]{40}$/u);
        expect(readFileSync(join(workspaceRoot, REFERENCE_INDEX_PATH), "utf8")).toContain(
          "[project-brief.md](./cloud/project-brief.md) - Managed external document snapshot",
        );

        expect(() =>
          writeManagedReferenceSnapshot({
            workspaceRoot,
            path,
            content: Buffer.from("# Project brief\n\nUncoordinated replacement.\n", "utf8"),
          }),
        ).toThrowError(
          expect.objectContaining({
            code: "conflict",
            details: { reason_code: "managed_reference_snapshot_exists" },
          }),
        );
        expect(() =>
          writeManagedReferenceSnapshot({
            workspaceRoot,
            path,
            content: Buffer.from("# Project brief\n\nStale replacement.\n", "utf8"),
            expectedBlobOid: "0".repeat(40),
          }),
        ).toThrowError(
          expect.objectContaining({
            code: "conflict",
            details: { reason_code: "managed_reference_snapshot_stale" },
          }),
        );

        const updated = writeManagedReferenceSnapshot({
          workspaceRoot,
          path,
          content: Buffer.from("# Project brief\n\nCurrent direction.\n", "utf8"),
          expectedBlobOid: created.file.blob_oid,
        });
        expect(updated).toMatchObject({
          disposition: "updated",
          previous_blob_oid: created.file.blob_oid,
          file: { path },
        });
        expect(updated.file.blob_oid).not.toBe(created.file.blob_oid);

        const unchanged = writeManagedReferenceSnapshot({
          workspaceRoot,
          path,
          content: Buffer.from("# Project brief\n\nCurrent direction.\n", "utf8"),
          expectedBlobOid: updated.file.blob_oid,
        });
        expect(unchanged).toMatchObject({
          disposition: "unchanged",
          previous_blob_oid: updated.file.blob_oid,
          file: { blob_oid: updated.file.blob_oid, path },
        });

        for (const invalidPath of [
          "docs/reference/README.md",
          "docs/reference/cloud/../escape.md",
          "docs/reference/cloud/.env",
          "docs/project-brief.md",
        ]) {
          expect(() =>
            writeManagedReferenceSnapshot({
              workspaceRoot,
              path: invalidPath,
              content: Buffer.from("unsafe", "utf8"),
            }),
          ).toThrow(WorkspaceOpsError);
        }
        expect(() =>
          writeManagedReferenceSnapshot({
            workspaceRoot,
            path: "docs/reference/cloud/oversized.md",
            content: Buffer.alloc(MAX_REFERENCE_UPLOAD_BYTES + 1),
          }),
        ).toThrow(WorkspaceOpsError);

        mkdirSync(join(workspaceRoot, "outside-managed-reference"), { recursive: true });
        symlinkSync(
          join(workspaceRoot, "outside-managed-reference"),
          join(workspaceRoot, "docs", "reference", "linked-cloud"),
          "dir",
        );
        commitAll(workspaceRoot, "Add managed Reference symlink fixture");
        expect(() =>
          writeManagedReferenceSnapshot({
            workspaceRoot,
            path: "docs/reference/linked-cloud/escape.md",
            content: Buffer.from("must not escape", "utf8"),
          }),
        ).toThrowError(
          expect.objectContaining({
            code: "forbidden",
            details: { reason_code: "managed_reference_snapshot_symlink" },
          }),
        );
        expect(() =>
          readFileSync(join(workspaceRoot, "outside-managed-reference", "escape.md"), "utf8"),
        ).toThrow();
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "initializes missing project docs with a single mainline commit",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial commit");

        const initialized = initializeProjectDocs({
          workspaceRoot,
          projectName: "Launch Room",
        });
        const second = initializeProjectDocs({
          workspaceRoot,
          projectName: "Launch Room",
        });

        expect(initialized.created_paths).toEqual(["product.md", "development.md"]);
        expect(initialized.commit_oid).toMatch(/^[a-f0-9]{40}$/u);
        expect(second.created_paths).toEqual([]);
        expect(git(workspaceRoot, ["log", "-1", "--format=%B"])).toContain(
          "Initialize project docs",
        );
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "uses model-provided project docs only for missing baseline context file paths",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial commit");

        const initialized = initializeProjectDocs({
          workspaceRoot,
          projectName: "Launch Room",
          documents: [
            {
              path: "development.md",
              content: "# Tech\n\n## Frameworks\n\n- Model selected framework.\n",
            },
            {
              path: "../escape.md",
              content: "# Escape\n",
            },
          ],
        });

        expect(initialized.created_paths).toEqual(["product.md", "development.md"]);
        expect(readFileSync(join(workspaceRoot, "development.md"), "utf8")).toBe(
          "# Tech\n\n## Frameworks\n\n- Model selected framework.\n",
        );
        expect(readFileSync(join(workspaceRoot, "product.md"), "utf8")).toContain("Launch Room");
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "initializes project docs with Scratchpad and repo hints when provided",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "src"));
        writeFileSync(join(workspaceRoot, "package.json"), '{"scripts":{}}\n', "utf8");
        writeFileSync(join(workspaceRoot, "src", "main.ts"), "export {}\n", "utf8");
        commitAll(workspaceRoot, "Initial app");

        const initialized = initializeProjectDocs({
          workspaceRoot,
          projectName: "Recipe Planner",
          context: {
            source: "scratchpad_submit",
            scratchpad: {
              topic: "Family recipe planner MVP",
              background_summary: "Plan meals from pantry ingredients.",
              current_consensus: ["Track ingredients", "Generate shopping lists"],
              open_questions: ["Which UI stack?"],
              task_changes: ["Create the first MVP task list"],
            },
          },
        });

        expect(initialized.created_paths).toContain("product.md");
        expect(readFileSync(join(workspaceRoot, "product.md"), "utf8")).toContain(
          "Plan meals from pantry ingredients.",
        );
        expect(readFileSync(join(workspaceRoot, "product.md"), "utf8")).toContain(
          "Generate shopping lists",
        );
        expect(readFileSync(join(workspaceRoot, "development.md"), "utf8")).toContain(
          "`src/main.ts`",
        );
        expect(readFileSync(join(workspaceRoot, "development.md"), "utf8")).toContain(
          "npm-compatible JavaScript package metadata",
        );
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "syncs existing project docs, README files, and existing Markdown docs with a controlled mainline commit",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "src"));
        mkdirSync(join(workspaceRoot, "docs"));
        writeFileSync(join(workspaceRoot, "tech.md"), "# Tech\n\nOld stack\n", "utf8");
        writeFileSync(join(workspaceRoot, "docs", "api.md"), "# API\n\nOld contract\n", "utf8");
        writeFileSync(
          join(workspaceRoot, "src", "README.md"),
          "# Source\n\nOld structure\n",
          "utf8",
        );
        writeFileSync(join(workspaceRoot, "src", "index.ts"), "export {}\n", "utf8");
        commitAll(workspaceRoot, "Initial docs");

        const synced = syncProjectDocs({
          workspaceRoot,
          updates: [
            {
              path: "tech.md",
              content: "# Tech\n\n## Frameworks\n\n- TypeScript\n",
            },
            {
              path: "src/README.md",
              content: "# Source\n\nSource entrypoints live here.\n",
            },
            {
              path: "docs/api.md",
              content: "# API\n\nCurrent contract lives here.\n",
            },
          ],
        });

        expect(synced.updated_paths).toEqual(["tech.md", "src/README.md", "docs/api.md"]);
        expect(synced.commit_oid).toMatch(/^[a-f0-9]{40}$/u);
        expect(readFileSync(join(workspaceRoot, "tech.md"), "utf8")).toContain("- TypeScript");
        expect(readFileSync(join(workspaceRoot, "src", "README.md"), "utf8")).toContain(
          "Source entrypoints live here.",
        );
        expect(readFileSync(join(workspaceRoot, "docs", "api.md"), "utf8")).toContain(
          "Current contract lives here.",
        );
        expect(git(workspaceRoot, ["log", "-1", "--format=%B"])).toContain("Sync project docs");
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "creates optional project notes only on explicit maintenance without changing legacy docs",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "tech.md"), "# Existing human notes\n", "utf8");
        commitAll(workspaceRoot, "Initial commit");
        const result = syncProjectDocs({
          workspaceRoot,
          updates: [
            { path: "product.md", content: "# A small report project\n" },
            { path: "development.md", content: "# Development\nRun node report.mjs.\n" },
          ],
        });
        expect(result.updated_paths).toEqual(["product.md", "development.md"]);
        expect(readFileSync(join(workspaceRoot, "tech.md"), "utf8")).toBe(
          "# Existing human notes\n",
        );
        expect(git(workspaceRoot, ["status", "--porcelain"])).toBe("");
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "rejects context sync attempts to create arbitrary Markdown docs",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial commit");

        expect(() =>
          syncProjectDocs({
            workspaceRoot,
            updates: [
              {
                path: "docs/api.md",
                content: "# API\n\nNew docs.\n",
              },
            ],
          }),
        ).toThrow(WorkspaceOpsError);
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "commits only reference-owned paths while preserving unrelated dirty and staged source",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        commitAll(workspaceRoot, "Initial commit");
        writeFileSync(join(workspaceRoot, "draft.md"), "dirty\n", "utf8");
        writeFileSync(join(workspaceRoot, "staged.txt"), "staged\n", "utf8");
        git(workspaceRoot, ["add", "staged.txt"]);

        const uploaded = uploadReferenceFile({
          workspaceRoot,
          commandId: createIdempotencyKey(),
          fileName: "brief.md",
          content: Buffer.from("brief\n", "utf8"),
        });

        expect(uploaded.commit_oid).toMatch(/^[a-f0-9]{40}$/u);
        expect(git(workspaceRoot, ["show", "--format=", "--name-only", "HEAD"])).toContain(
          uploaded.file.path,
        );
        expect(git(workspaceRoot, ["show", "--format=", "--name-only", "HEAD"])).not.toContain(
          "draft.md",
        );
        expect(git(workspaceRoot, ["show", "--format=", "--name-only", "HEAD"])).not.toContain(
          "staged.txt",
        );
        expect(git(workspaceRoot, ["status", "--short"])).toContain("?? draft.md");
        expect(git(workspaceRoot, ["status", "--short"])).toContain("A  staged.txt");
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "rejects a system write when its owned path already has unaccepted changes",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        mkdirSync(join(workspaceRoot, "docs", "reference"), { recursive: true });
        writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
        writeFileSync(
          join(workspaceRoot, REFERENCE_INDEX_PATH),
          "# Reference Files\n\n## Files\n\n## Images\n",
          "utf8",
        );
        commitAll(workspaceRoot, "Initial commit");
        writeFileSync(
          join(workspaceRoot, REFERENCE_INDEX_PATH),
          "# Reference Files\n\nUnaccepted change.\n",
          "utf8",
        );

        expect(() =>
          uploadReferenceFile({
            workspaceRoot,
            commandId: createIdempotencyKey(),
            fileName: "brief.md",
            content: Buffer.from("brief\n", "utf8"),
          }),
        ).toThrow(WorkspaceOpsError);
        expect(readFileSync(join(workspaceRoot, REFERENCE_INDEX_PATH), "utf8")).toContain(
          "Unaccepted change.",
        );
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );
});
