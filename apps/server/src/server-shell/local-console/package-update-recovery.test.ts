import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createProjectId } from "@tutti/shared/ids";

import { tryAcquirePackageUpdateLock } from "./package-update-lock.js";
import {
  readPackageUpdateRuntimeRecord,
  writePackageUpdateRuntimeRecord,
  type PackageUpdateRuntimeRecord,
} from "./package-update-record.js";
import { recoverPackageUpdateForConsoleStartup } from "./package-update-recovery.js";

const roots: string[] = [];

function fixture() {
  const tuttiHome = mkdtempSync(join(tmpdir(), "tutti-package-update-recovery-"));
  roots.push(tuttiHome);
  const updatedAt = new Date();
  const startedAt = new Date(updatedAt.getTime() - 60_000);
  const record: PackageUpdateRuntimeRecord = {
    schema_version: 1,
    source_version: "0.1.61",
    target_version: "0.1.62",
    phase: "installing",
    restore_project_ids: [createProjectId(), createProjectId()],
    updater_pid: 999_999,
    started_at: startedAt.toISOString(),
    updated_at: updatedAt.toISOString(),
  };
  writePackageUpdateRuntimeRecord(tuttiHome, record);
  return { tuttiHome, record };
}

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("package update startup recovery", () => {
  it("does not compete with an active updater", async () => {
    const test = fixture();
    const acquireLock = vi.fn(() => tryAcquirePackageUpdateLock({ tuttiHome: test.tuttiHome }));
    await expect(
      recoverPackageUpdateForConsoleStartup({
        tuttiHome: test.tuttiHome,
        cliEntrypoint: "/opt/npm/bin/tenso",
        cwd: "/opt/npm/bin",
        env: { PATH: "/opt/npm/bin", TUTTI_HOME: test.tuttiHome },
        source: "terminal",
        currentVersion: "0.1.61",
        inspectLock: () => ({ status: "active" }),
        acquireLock,
      }),
    ).resolves.toEqual({ status: "continue" });
    expect(acquireLock).not.toHaveBeenCalled();
  });

  it("restores Hosts and clears an interrupted transaction when source remains installed", async () => {
    const test = fixture();
    const restoreHosts = vi.fn(() =>
      Promise.resolve({
        restored_project_ids: [...test.record.restore_project_ids],
        failed_project_ids: [],
      }),
    );
    await expect(
      recoverPackageUpdateForConsoleStartup({
        tuttiHome: test.tuttiHome,
        cliEntrypoint: "/opt/npm/bin/tenso",
        cwd: "/opt/npm/bin",
        env: { PATH: "/opt/npm/bin", TUTTI_HOME: test.tuttiHome },
        source: "terminal",
        currentVersion: "0.1.61",
        inspectLock: () => ({ status: "unlocked" }),
        restoreHosts,
      }),
    ).resolves.toEqual({ status: "continue" });
    expect(restoreHosts).toHaveBeenCalledWith({
      ...test.record,
      restore_project_ids: [...test.record.restore_project_ids].sort(),
    });
    expect(readPackageUpdateRuntimeRecord({ tuttiHome: test.tuttiHome })).toEqual({
      status: "missing",
    });
    expect(existsSync(join(test.tuttiHome, "runtime", "package-update.lock"))).toBe(false);
  });

  it("continues target-version completion and returns the new Console URL", async () => {
    const test = fixture();
    const ensureConsole = vi.fn(() =>
      Promise.resolve({ url: "http://127.0.0.1:4444/console#access" }),
    );
    await expect(
      recoverPackageUpdateForConsoleStartup({
        tuttiHome: test.tuttiHome,
        cliEntrypoint: "/opt/npm/bin/tenso",
        cwd: "/opt/npm/bin",
        env: { PATH: "/opt/npm/bin", TUTTI_HOME: test.tuttiHome },
        source: "desktop",
        currentVersion: "0.1.62",
        inspectLock: () => ({ status: "unlocked" }),
        restoreHosts: () =>
          Promise.resolve({
            restored_project_ids: [test.record.restore_project_ids[0]!],
            failed_project_ids: [test.record.restore_project_ids[1]!],
          }),
        ensureConsole,
        now: () => new Date(Date.parse(test.record.updated_at) + 60_000),
      }),
    ).resolves.toEqual({
      status: "completed",
      url: "http://127.0.0.1:4444/console#access",
      restart_failure_count: 1,
    });
    expect(ensureConsole).toHaveBeenCalledTimes(1);
    expect(readPackageUpdateRuntimeRecord({ tuttiHome: test.tuttiHome })).toMatchObject({
      status: "valid",
      record: {
        phase: "restarting",
        target_version: "0.1.62",
        restart_failure_count: 1,
      },
    });
  });

  it("leaves unknown installed versions for explicit manual recovery", async () => {
    const test = fixture();
    await expect(
      recoverPackageUpdateForConsoleStartup({
        tuttiHome: test.tuttiHome,
        cliEntrypoint: "/opt/npm/bin/tenso",
        cwd: "/opt/npm/bin",
        env: { PATH: "/opt/npm/bin", TUTTI_HOME: test.tuttiHome },
        source: "terminal",
        currentVersion: "0.1.63",
        inspectLock: () => ({ status: "unlocked" }),
      }),
    ).resolves.toEqual({ status: "continue" });
    expect(readPackageUpdateRuntimeRecord({ tuttiHome: test.tuttiHome })).toMatchObject({
      status: "valid",
    });
    expect(existsSync(join(test.tuttiHome, "runtime", "package-update.lock"))).toBe(false);
  });
});
