import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createProjectId } from "@tutti/shared/ids";

import { tryAcquirePackageUpdateLock } from "./package-update-lock.js";
import { PackageUpdateLogger } from "./package-update-log.js";
import {
  packageUpdateRuntimeRecordPath,
  readPackageUpdateRuntimeRecord,
  writePackageUpdateRuntimeRecord,
  type PackageUpdateRuntimeRecord,
} from "./package-update-record.js";
import { runPackageUpdateCompletion } from "./package-update-completion.js";

const roots: string[] = [];

function fixture() {
  const tuttiHome = mkdtempSync(join(tmpdir(), "tutti-package-update-completion-"));
  roots.push(tuttiHome);
  const lock = tryAcquirePackageUpdateLock({ tuttiHome });
  if (lock.status !== "acquired") {
    throw new Error("lock was not acquired");
  }
  const projectIds = [createProjectId(), createProjectId()];
  const updatedAt = new Date();
  const startedAt = new Date(updatedAt.getTime() - 60_000);
  const record: PackageUpdateRuntimeRecord = {
    schema_version: 1,
    source_version: "0.1.61",
    target_version: "0.1.62",
    phase: "restarting",
    restore_project_ids: projectIds,
    updater_pid: process.pid,
    started_at: startedAt.toISOString(),
    updated_at: updatedAt.toISOString(),
  };
  writePackageUpdateRuntimeRecord(tuttiHome, record);
  return { tuttiHome, projectIds, record };
}

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("package update completion", () => {
  it("restores Hosts, starts the new Console, releases the lock, and keeps a bounded result", async () => {
    const test = fixture();
    const result = await runPackageUpdateCompletion({
      tuttiHome: test.tuttiHome,
      cliEntrypoint: "/opt/npm/bin/tenso",
      env: { TUTTI_HOME: test.tuttiHome, PATH: "/opt/npm/bin" },
      currentVersion: "0.1.62",
      logger: new PackageUpdateLogger({ tuttiHome: test.tuttiHome }),
      restoreHosts: () =>
        Promise.resolve({
          restored_project_ids: [test.projectIds[0] as string],
          failed_project_ids: [test.projectIds[1] as string],
        }),
      ensureConsole: () => Promise.resolve({ url: "http://127.0.0.1:4444/console#token" }),
      openBrowser: () => false,
      now: () => new Date(Date.parse(test.record.updated_at) + 60_000),
    });
    expect(result).toEqual({
      status: "completed",
      restart_failure_count: 1,
      browser_opened: false,
    });
    expect(readPackageUpdateRuntimeRecord({ tuttiHome: test.tuttiHome })).toMatchObject({
      status: "valid",
      record: {
        phase: "restarting",
        restart_failure_count: 1,
        updater_pid: process.pid,
      },
    });
    expect(existsSync(join(test.tuttiHome, "runtime", "package-update.lock"))).toBe(false);
  });

  it("does not make a completed update depend on its diagnostic log", async () => {
    const test = fixture();
    await expect(
      runPackageUpdateCompletion({
        tuttiHome: test.tuttiHome,
        cliEntrypoint: "/opt/npm/bin/tenso",
        env: {},
        currentVersion: "0.1.62",
        logger: {
          append: () => {
            throw new Error("log unavailable");
          },
        },
        restoreHosts: () =>
          Promise.resolve({ restored_project_ids: test.projectIds, failed_project_ids: [] }),
        ensureConsole: () => Promise.resolve({ url: "http://127.0.0.1:4444/console#token" }),
        openBrowser: () => false,
      }),
    ).resolves.toMatchObject({ status: "completed", restart_failure_count: 0 });
    expect(existsSync(join(test.tuttiHome, "runtime", "package-update.lock"))).toBe(false);
  });

  it("rejects a record for another installed version without touching the lock", async () => {
    const test = fixture();
    await expect(
      runPackageUpdateCompletion({
        tuttiHome: test.tuttiHome,
        cliEntrypoint: "/opt/npm/bin/tenso",
        env: {},
        currentVersion: "0.1.63",
        ensureConsole: () => Promise.resolve({ url: "unused" }),
      }),
    ).rejects.toThrow("does not match this CLI");
    expect(existsSync(join(test.tuttiHome, "runtime", "package-update.lock"))).toBe(true);
  });

  it("records completion failure and releases the current lock", async () => {
    const test = fixture();
    await expect(
      runPackageUpdateCompletion({
        tuttiHome: test.tuttiHome,
        cliEntrypoint: "/opt/npm/bin/tenso",
        env: {},
        currentVersion: "0.1.62",
        logger: new PackageUpdateLogger({ tuttiHome: test.tuttiHome }),
        restoreHosts: () => Promise.resolve({ restored_project_ids: [], failed_project_ids: [] }),
        ensureConsole: () => Promise.reject(new Error("console failed")),
      }),
    ).rejects.toThrow("console failed");
    expect(readPackageUpdateRuntimeRecord({ tuttiHome: test.tuttiHome })).toMatchObject({
      status: "valid",
      record: { phase: "failed", failure_reason_code: "completion_failed" },
    });
    expect(existsSync(packageUpdateRuntimeRecordPath(test.tuttiHome))).toBe(true);
    expect(existsSync(join(test.tuttiHome, "runtime", "package-update.lock"))).toBe(false);
  });
});
