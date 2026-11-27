import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const DEFAULT_STALE_MS = 30_000;

type PackageUpdateLockRecord = {
  schema_version: 1;
  pid: number;
  owner_id: string;
  acquired_at: string;
  updated_at: string;
};

export type PackageUpdateLockInspection =
  | { status: "unlocked" }
  | { status: "active" }
  | { status: "recovery_required" };

export type PackageUpdateLockLease = {
  path: string;
  transferTo: (pid: number) => void;
  release: () => void;
};

export type PackageUpdateLockAcquisition =
  | { status: "acquired"; lease: PackageUpdateLockLease }
  | { status: "active" | "recovery_required" };

export function packageUpdateLockPath(tuttiHome: string): string {
  return join(tuttiHome, "runtime", "package-update.lock");
}

function isPositiveInteger(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) > 0;
}

function parseRecord(path: string): PackageUpdateLockRecord | null {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    if (
      Object.keys(value).sort().join("\n") !==
        ["acquired_at", "owner_id", "pid", "schema_version", "updated_at"].join("\n") ||
      value.schema_version !== 1 ||
      !isPositiveInteger(value.pid) ||
      typeof value.owner_id !== "string" ||
      value.owner_id === "" ||
      typeof value.acquired_at !== "string" ||
      typeof value.updated_at !== "string" ||
      !Number.isFinite(Date.parse(value.acquired_at)) ||
      !Number.isFinite(Date.parse(value.updated_at))
    ) {
      return null;
    }
    return value as PackageUpdateLockRecord;
  } catch {
    return null;
  }
}

function defaultProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === "EPERM"
    );
  }
}

function fileAge(path: string, now: () => number): number | null {
  try {
    return Math.max(0, now() - statSync(path).mtimeMs);
  } catch {
    return null;
  }
}

export function inspectPackageUpdateLock(options: {
  tuttiHome: string;
  now?: () => number;
  staleMs?: number;
  processAlive?: (pid: number) => boolean;
}): PackageUpdateLockInspection {
  const path = packageUpdateLockPath(options.tuttiHome);
  const age = fileAge(path, options.now ?? Date.now);
  if (age === null) {
    return { status: "unlocked" };
  }
  const record = parseRecord(path);
  if (record === null) {
    return { status: "recovery_required" };
  }
  if ((options.processAlive ?? defaultProcessAlive)(record.pid)) {
    return { status: "active" };
  }
  return age < (options.staleMs ?? DEFAULT_STALE_MS)
    ? { status: "active" }
    : { status: "recovery_required" };
}

function ensurePrivateRuntimeDirectory(path: string): void {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
}

function writeRecord(path: string, record: PackageUpdateLockRecord): void {
  const temporaryPath = `${path}.${record.owner_id}.tmp`;
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
    chmodSync(temporaryPath, 0o600);
    renameSync(temporaryPath, path);
    chmodSync(path, 0o600);
  } finally {
    try {
      unlinkSync(temporaryPath);
    } catch {
      // Atomic rename normally removes the temporary path.
    }
  }
}

export function tryAcquirePackageUpdateLock(options: {
  tuttiHome: string;
  now?: () => number;
  pid?: number;
  staleMs?: number;
  processAlive?: (pid: number) => boolean;
  purpose?: "desktop";
}): PackageUpdateLockAcquisition {
  const path = packageUpdateLockPath(options.tuttiHome);
  const now = options.now ?? Date.now;
  ensurePrivateRuntimeDirectory(path);
  const ownerId = `${options.purpose === "desktop" ? "desktop-" : ""}${randomBytes(16).toString("base64url")}`;
  const timestamp = new Date(now()).toISOString();
  const record: PackageUpdateLockRecord = {
    schema_version: 1,
    pid: options.pid ?? process.pid,
    owner_id: ownerId,
    acquired_at: timestamp,
    updated_at: timestamp,
  };
  let descriptor: number;
  try {
    descriptor = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === "EEXIST"
    ) {
      const inspection = inspectPackageUpdateLock(options);
      return inspection.status === "unlocked" ? { status: "active" } : inspection;
    }
    throw error;
  }
  try {
    writeFileSync(descriptor, `${JSON.stringify(record)}\n`, "utf8");
  } finally {
    closeSync(descriptor);
  }
  chmodSync(path, 0o600);
  let released = false;
  return {
    status: "acquired",
    lease: {
      path,
      transferTo: (pid) => {
        if (released || !isPositiveInteger(pid)) {
          throw new Error("Package update lock transfer is invalid.");
        }
        const current = parseRecord(path);
        if (current?.owner_id !== ownerId) {
          throw new Error("Package update lock ownership changed before transfer.");
        }
        writeRecord(path, {
          ...current,
          pid,
          updated_at: new Date(now()).toISOString(),
        });
      },
      release: () => {
        if (released) {
          return;
        }
        released = true;
        if (parseRecord(path)?.owner_id !== ownerId) {
          return;
        }
        try {
          unlinkSync(path);
        } catch (error) {
          if (
            typeof error !== "object" ||
            error === null ||
            !("code" in error) ||
            (error as { code?: unknown }).code !== "ENOENT"
          ) {
            throw error;
          }
        }
      },
    },
  };
}

export function removeRecoverablePackageUpdateLock(options: {
  tuttiHome: string;
  now?: () => number;
  staleMs?: number;
  processAlive?: (pid: number) => boolean;
}): boolean {
  if (inspectPackageUpdateLock(options).status !== "recovery_required") {
    return false;
  }
  try {
    unlinkSync(packageUpdateLockPath(options.tuttiHome));
    return true;
  } catch {
    return false;
  }
}

/** Only native lifecycle locks with a proven dead owner; never a pending npm update. */
export function recoverDesktopPackageUpdateLock(tuttiHome: string): void {
  const path = packageUpdateLockPath(tuttiHome);
  const record = parseRecord(path);
  if (!record?.owner_id.startsWith("desktop-") || defaultProcessAlive(record.pid)) return;
  if (parseRecord(path)?.owner_id !== record.owner_id) return;
  try {
    unlinkSync(path);
  } catch {
    /* Another lifecycle process may have recovered it. */
  }
}

export function transferPackageUpdateLockFromCurrentProcess(options: {
  tuttiHome: string;
  nextPid: number;
  now?: () => number;
}): boolean {
  if (!isPositiveInteger(options.nextPid)) {
    return false;
  }
  const path = packageUpdateLockPath(options.tuttiHome);
  const record = parseRecord(path);
  if (record === null || record.pid !== process.pid) {
    return false;
  }
  writeRecord(path, {
    ...record,
    pid: options.nextPid,
    updated_at: new Date((options.now ?? Date.now)()).toISOString(),
  });
  return true;
}

export function releasePackageUpdateLockForCurrentProcess(tuttiHome: string): boolean {
  const path = packageUpdateLockPath(tuttiHome);
  const record = parseRecord(path);
  if (record === null || record.pid !== process.pid) {
    return false;
  }
  try {
    unlinkSync(path);
    return true;
  } catch {
    return false;
  }
}

export function releasePackageUpdateLockForExpectedPid(
  tuttiHome: string,
  expectedPid: number,
): boolean {
  const path = packageUpdateLockPath(tuttiHome);
  const record = parseRecord(path);
  if (record === null || record.pid !== expectedPid) {
    return false;
  }
  try {
    unlinkSync(path);
    return true;
  } catch {
    return false;
  }
}
