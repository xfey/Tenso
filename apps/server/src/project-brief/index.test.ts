import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createActivityRef, createProjectId } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import { openHostProjectStore, type HostProjectStore } from "../store/index.js";
import { WORKSPACE_OPS_MAINLINE_BRANCH } from "../workspace-ops/index.js";

import {
  readProjectBriefProjection,
  readProjectBriefSourceDocuments,
  upsertProjectBriefProjection,
} from "./index.js";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));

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

function commitAll(workspaceRoot: string, message: string): void {
  git(workspaceRoot, ["add", "."]);
  git(workspaceRoot, ["commit", "-m", message]);
}

async function withGitWorkspace<T>(fn: (workspaceRoot: string) => T | Promise<T>): Promise<T> {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "tutti-project-brief-workspace-"));
  try {
    git(workspaceRoot, ["init", "-b", WORKSPACE_OPS_MAINLINE_BRANCH]);
    git(workspaceRoot, ["config", "user.email", "tutti@example.test"]);
    git(workspaceRoot, ["config", "user.name", "Tutti Test"]);
    return await fn(workspaceRoot);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}

function withTempStore<T>(fn: (store: HostProjectStore) => T): T {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-project-brief-store-"));
  const store = openHostProjectStore({
    localStoreRoot: join(tempDir, "store"),
    projectId: createProjectId(),
    migrationsDirectory,
    now: () => new Date("2026-07-01T00:00:00.000Z"),
  });

  try {
    return fn(store);
  } finally {
    store.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

const PROJECT_BRIEF_TEST_TIMEOUT_MS = 60_000;

describe("project brief projection", () => {
  it(
    "reads bounded Project Docs sources and stores a stale-aware brief",
    async () => {
      await withGitWorkspace((workspaceRoot) => {
        writeFileSync(
          join(workspaceRoot, "product.md"),
          "# Product\n\n## Purpose\nA demo app.\n",
          "utf8",
        );
        writeFileSync(join(workspaceRoot, "tech.md"), "# Tech\n\n## Frameworks\nReact.\n", "utf8");
        writeFileSync(
          join(workspaceRoot, "structure.md"),
          "# Structure\n\n## File Organization\nsrc/ owns the app.\n",
          "utf8",
        );
        writeFileSync(
          join(workspaceRoot, "architecture-principles.md"),
          "# Architecture Principles\n\n## Core Principles\nKeep changes small.\n",
          "utf8",
        );
        commitAll(workspaceRoot, "Initial project docs");

        const sourceDocs = readProjectBriefSourceDocuments({ workspaceRoot });
        expect(sourceDocs).toHaveLength(5);
        expect(sourceDocs.find((doc) => doc.doc_key === "development")?.status).toBe("missing");
        expect(sourceDocs.filter((doc) => doc.status === "available")).toHaveLength(4);
        expect(sourceDocs[0]?.doc_key).toBe("product");
        expect(sourceDocs[0]?.path).toBe("product.md");
        expect(sourceDocs[0]?.content).toContain("A demo app");

        withTempStore((store) => {
          const activityRef = createActivityRef();
          const brief = upsertProjectBriefProjection(store.db, {
            product_summary: "A demo app.",
            tech_summary: "React app.",
            structure_summary: "src owns the app.",
            principles_summary: "Keep changes small.",
            source_docs: sourceDocs,
            updated_by_activity_ref: activityRef,
            now: () => new Date("2026-07-01T00:01:00.000Z"),
          });

          expect(brief).toMatchObject({
            id: "current",
            state: "ready",
            updated_by_activity_ref: activityRef,
            updated_at: "2026-07-01T00:01:00.000Z",
          });
          expect(readProjectBriefProjection(store.db, sourceDocs).state).toBe("ready");

          const staleSources = sourceDocs.map((doc) =>
            doc.doc_key === "product" ? { ...doc, blob_oid: "changed" } : doc,
          );
          expect(readProjectBriefProjection(store.db, staleSources).state).toBe("stale");
        });
      });
    },
    PROJECT_BRIEF_TEST_TIMEOUT_MS,
  );
});
