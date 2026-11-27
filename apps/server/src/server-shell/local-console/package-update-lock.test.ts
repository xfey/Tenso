import { chmodSync, existsSync, mkdtempSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  inspectPackageUpdateLock,
  packageUpdateLockPath,
  releasePackageUpdateLockForCurrentProcess,
  removeRecoverablePackageUpdateLock,
  transferPackageUpdateLockFromCurrentProcess,
  tryAcquirePackageUpdateLock,
} from "./package-update-lock.js";

const roots: string[] = [];

function temporaryHome(): string {
  const root = mkdtempSync(join(tmpdir(), "tutti-package-update-lock-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("package update lock", () => {
  it("acquires a private singleton lock and releases only its own record", () => {
    const tuttiHome = temporaryHome();
    const acquired = tryAcquirePackageUpdateLock({ tuttiHome });
    expect(acquired.status).toBe("acquired");
    if (acquired.status !== "acquired") {
      return;
    }
    const path = packageUpdateLockPath(tuttiHome);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
    expect(tryAcquirePackageUpdateLock({ tuttiHome }).status).toBe("active");

    writeFileSync(
      path,
      `${JSON.stringify({
        schema_version: 1,
        pid: process.pid,
        owner_id: "replacement",
        acquired_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })}\n`,
      "utf8",
    );
    acquired.lease.release();
    expect(existsSync(path)).toBe(true);
  });

  it("transfers ownership to a worker pid without changing the owner token", () => {
    const tuttiHome = temporaryHome();
    const acquired = tryAcquirePackageUpdateLock({ tuttiHome, pid: 101 });
    if (acquired.status !== "acquired") {
      throw new Error("lock was not acquired");
    }
    acquired.lease.transferTo(202);
    expect(inspectPackageUpdateLock({ tuttiHome, processAlive: (pid) => pid === 202 })).toEqual({
      status: "active",
    });
    acquired.lease.release();
    expect(existsSync(packageUpdateLockPath(tuttiHome))).toBe(false);
  });

  it("allows a current worker to hand the lock to completion and only its successor to release", () => {
    const tuttiHome = temporaryHome();
    const acquired = tryAcquirePackageUpdateLock({ tuttiHome });
    if (acquired.status !== "acquired") {
      throw new Error("lock was not acquired");
    }
    expect(
      transferPackageUpdateLockFromCurrentProcess({ tuttiHome, nextPid: process.pid + 1 }),
    ).toBe(true);
    expect(releasePackageUpdateLockForCurrentProcess(tuttiHome)).toBe(false);

    acquired.lease.transferTo(process.pid);
    expect(releasePackageUpdateLockForCurrentProcess(tuttiHome)).toBe(true);
  });

  it("classifies dead old and malformed locks as recovery-required", () => {
    const tuttiHome = temporaryHome();
    const acquired = tryAcquirePackageUpdateLock({ tuttiHome, pid: 999_999 });
    if (acquired.status !== "acquired") {
      throw new Error("lock was not acquired");
    }
    const path = packageUpdateLockPath(tuttiHome);
    const old = new Date(Date.now() - 60_000);
    utimesSync(path, old, old);
    expect(
      inspectPackageUpdateLock({
        tuttiHome,
        staleMs: 10,
        processAlive: () => false,
      }),
    ).toEqual({ status: "recovery_required" });
    expect(
      removeRecoverablePackageUpdateLock({
        tuttiHome,
        staleMs: 10,
        processAlive: () => false,
      }),
    ).toBe(true);

    const invalidPath = packageUpdateLockPath(tuttiHome);
    writeFileSync(invalidPath, "not-json", "utf8");
    chmodSync(invalidPath, 0o600);
    expect(inspectPackageUpdateLock({ tuttiHome })).toEqual({ status: "recovery_required" });
  });
});
