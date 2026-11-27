import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CODEX_APP_SERVER_OWNER_MARKER_FILE } from "./invocation-lifecycle.js";
import { cleanupStaleCodexAppServerTempRoots } from "./stale-temp-cleanup.js";

const OLD_DATE = new Date("2026-08-10T00:00:00.000Z");
const NOW = new Date("2026-08-14T00:00:00.000Z");
const DEAD_PID = 2_147_000_000;

function createCandidate(
  scanRoot: string,
  name: string,
  marker: { ownerPid?: number; keepTemp?: boolean; createdAt?: Date } | null,
): string {
  const root = join(scanRoot, name);
  mkdirSync(root);
  if (marker !== null) {
    writeFileSync(
      join(root, CODEX_APP_SERVER_OWNER_MARKER_FILE),
      JSON.stringify({
        version: 1,
        owner_pid: marker.ownerPid ?? DEAD_PID,
        process_group_id: null,
        created_at: (marker.createdAt ?? OLD_DATE).toISOString(),
        keep_temp: marker.keepTemp ?? false,
      }),
      "utf8",
    );
  }
  utimesSync(root, OLD_DATE, OLD_DATE);
  return root;
}

describe("stale Codex app-server temp cleanup", () => {
  it("removes only old marked roots with no live owner", async () => {
    const scanRoot = mkdtempSync(join(tmpdir(), "tutti-stale-temp-scan-"));
    try {
      const stale = createCandidate(
        scanRoot,
        "tutti-codex-readonly-procedure-stale",
        {},
      );
      const live = createCandidate(
        scanRoot,
        "tutti-codex-workspace-write-run-live",
        { ownerPid: process.pid },
      );
      const kept = createCandidate(
        scanRoot,
        "tutti-codex-app-server-smoke-kept",
        { keepTemp: true },
      );
      const unmarked = createCandidate(
        scanRoot,
        "tutti-codex-readonly-procedure-unmarked",
        null,
      );
      const unrelated = createCandidate(scanRoot, "unrelated-directory", {});

      const result = await cleanupStaleCodexAppServerTempRoots({
        tempDirectory: scanRoot,
        now: () => NOW,
        minimumAgeMs: 24 * 60 * 60 * 1_000,
      });

      expect(result).toEqual({
        scanned_count: 4,
        eligible_count: 1,
        removed_count: 1,
        failed_count: 0,
      });
      expect(existsSync(stale)).toBe(false);
      expect(existsSync(live)).toBe(true);
      expect(existsSync(kept)).toBe(true);
      expect(existsSync(unmarked)).toBe(true);
      expect(existsSync(unrelated)).toBe(true);
    } finally {
      rmSync(scanRoot, { recursive: true, force: true });
    }
  });

  it("keeps young roots and never follows a managed-prefix symlink", async () => {
    const scanRoot = mkdtempSync(join(tmpdir(), "tutti-stale-temp-scan-"));
    const outside = mkdtempSync(join(tmpdir(), "tutti-stale-temp-outside-"));
    try {
      const young = createCandidate(
        scanRoot,
        "tutti-codex-readonly-procedure-young",
        { createdAt: NOW },
      );
      symlinkSync(outside, join(scanRoot, "tutti-codex-readonly-procedure-link"));

      const result = await cleanupStaleCodexAppServerTempRoots({
        tempDirectory: scanRoot,
        now: () => NOW,
        minimumAgeMs: 24 * 60 * 60 * 1_000,
      });

      expect(result.removed_count).toBe(0);
      expect(existsSync(young)).toBe(true);
      expect(existsSync(outside)).toBe(true);
    } finally {
      rmSync(scanRoot, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("reports cleanup failure without exposing the candidate path", async () => {
    const scanRoot = mkdtempSync(join(tmpdir(), "tutti-stale-temp-scan-"));
    try {
      createCandidate(scanRoot, "tutti-codex-readonly-procedure-failure", {});
      const incidents: Array<{ code: string; error_code: string }> = [];
      const result = await cleanupStaleCodexAppServerTempRoots({
        tempDirectory: scanRoot,
        now: () => NOW,
        minimumAgeMs: 0,
        removeTempRoot: () => Promise.reject(Object.assign(new Error("private path"), { code: "EIO" })),
        onIncident: (incident) => incidents.push(incident),
      });

      expect(result.failed_count).toBe(1);
      expect(incidents).toEqual([{ code: "stale_temp_cleanup_failed", error_code: "EIO" }]);
      expect(JSON.stringify(incidents)).not.toContain(scanRoot);
    } finally {
      rmSync(scanRoot, { recursive: true, force: true });
    }
  });
});
