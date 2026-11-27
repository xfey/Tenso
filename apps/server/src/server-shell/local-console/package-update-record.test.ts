import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createProjectId } from "@tutti/shared/ids";

import {
  consumePackageUpdateCompletion,
  deletePackageUpdateRuntimeRecord,
  packageUpdateRuntimeRecordPath,
  readPackageUpdateRuntimeRecord,
  updatePackageUpdateRuntimeRecord,
  writePackageUpdateRuntimeRecord,
  type PackageUpdateRuntimeRecord,
} from "./package-update-record.js";

const roots: string[] = [];

function home(): string {
  const root = mkdtempSync(join(tmpdir(), "tutti-package-update-record-"));
  roots.push(root);
  return root;
}

function record(): PackageUpdateRuntimeRecord {
  const now = new Date().toISOString();
  return {
    schema_version: 1,
    source_version: "0.1.61",
    target_version: "0.1.62",
    phase: "preparing",
    restore_project_ids: [createProjectId()],
    updater_pid: 123,
    started_at: now,
    updated_at: now,
  };
}

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("package update runtime record", () => {
  it("round-trips the strict private record and guarded cleanup", () => {
    const tuttiHome = home();
    const value = record();
    writePackageUpdateRuntimeRecord(tuttiHome, value);
    const path = packageUpdateRuntimeRecordPath(tuttiHome);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
    expect(readPackageUpdateRuntimeRecord({ tuttiHome })).toEqual({
      status: "valid",
      record: value,
    });
    expect(
      deletePackageUpdateRuntimeRecord({
        tuttiHome,
        expectedTargetVersion: "9.9.9",
      }),
    ).toBe(false);
    expect(
      deletePackageUpdateRuntimeRecord({
        tuttiHome,
        expectedTargetVersion: "0.1.62",
      }),
    ).toBe(true);
  });

  it("updates phase without replacing immutable transaction context", () => {
    const tuttiHome = home();
    const value = record();
    writePackageUpdateRuntimeRecord(tuttiHome, value);
    const updated = updatePackageUpdateRuntimeRecord({
      tuttiHome,
      current: value,
      phase: "failed",
      now: () => new Date(Date.parse(value.updated_at) + 60_000),
      failureReasonCode: "npm_install_failed",
      restartFailureCount: 1,
    });
    expect(updated).toMatchObject({
      source_version: "0.1.61",
      target_version: "0.1.62",
      phase: "failed",
      failure_reason_code: "npm_install_failed",
      restart_failure_count: 1,
      updated_at: new Date(Date.parse(value.updated_at) + 60_000).toISOString(),
    });
  });

  it("consumes only a target-version completion with a bounded restore result", () => {
    const tuttiHome = home();
    const value = {
      ...record(),
      phase: "restarting" as const,
      restart_failure_count: 2,
    };
    writePackageUpdateRuntimeRecord(tuttiHome, value);
    expect(consumePackageUpdateCompletion({ tuttiHome, currentVersion: "0.1.61" })).toBeUndefined();
    expect(consumePackageUpdateCompletion({ tuttiHome, currentVersion: "0.1.62" })).toEqual({
      source_version: "0.1.61",
      target_version: "0.1.62",
      restart_failure_count: 2,
    });
    expect(readPackageUpdateRuntimeRecord({ tuttiHome })).toEqual({ status: "missing" });
  });

  it("rejects unknown fields, invalid versions, duplicate projects, and expired state", () => {
    const tuttiHome = home();
    const path = packageUpdateRuntimeRecordPath(tuttiHome);
    mkdirSync(dirname(path), { recursive: true });
    const projectId = createProjectId();
    const invalids = [
      { ...record(), unknown: true },
      { ...record(), target_version: "latest" },
      { ...record(), restore_project_ids: [projectId, projectId] },
    ];
    for (const invalid of invalids) {
      writeFileSync(path, JSON.stringify(invalid), "utf8");
      chmodSync(path, 0o600);
      expect(readPackageUpdateRuntimeRecord({ tuttiHome })).toEqual({ status: "invalid" });
    }

    const old = record();
    writeFileSync(path, JSON.stringify(old), "utf8");
    expect(
      readPackageUpdateRuntimeRecord({
        tuttiHome,
        now: () => Date.parse(old.updated_at) + 1_001,
        maxAgeMs: 1_000,
      }),
    ).toEqual({ status: "invalid" });
    expect(readFileSync(path, "utf8")).toContain("source_version");
  });
});
