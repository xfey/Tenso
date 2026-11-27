import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { ID_PREFIXES, isPrefixedId, type ProjectId } from "@tutti/shared/ids";

import { compareExactSemver, parseExactSemver } from "../package-installation/index.js";

const DEFAULT_MAX_RECORD_AGE_MS = 24 * 60 * 60 * 1_000;
const RECORD_KEYS = [
  "failure_reason_code",
  "phase",
  "restart_failure_count",
  "restore_project_ids",
  "schema_version",
  "source_version",
  "started_at",
  "target_version",
  "updated_at",
  "updater_pid",
] as const;

export type PackageUpdateRuntimePhase =
  | "preparing"
  | "stopping_hosts"
  | "installing"
  | "restarting"
  | "failed";

export type PackageUpdateRuntimeRecord = {
  schema_version: 1;
  source_version: string;
  target_version: string;
  phase: PackageUpdateRuntimePhase;
  restore_project_ids: ProjectId[];
  updater_pid: number;
  started_at: string;
  updated_at: string;
  failure_reason_code?: string;
  restart_failure_count?: number;
};

export type PackageUpdateRuntimeRecordRead =
  | { status: "missing" }
  | { status: "valid"; record: PackageUpdateRuntimeRecord }
  | { status: "invalid" };

export type PackageUpdateCompletionResult = {
  source_version: string;
  target_version: string;
  restart_failure_count: number;
};

export function packageUpdateRuntimeRecordPath(tuttiHome: string): string {
  return join(tuttiHome, "runtime", "package-update.json");
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isStableReason(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,79}$/u.test(value);
}

function parseRecord(value: unknown): PackageUpdateRuntimeRecord | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  if (Object.keys(candidate).some((key) => !RECORD_KEYS.includes(key as never))) {
    return null;
  }
  const source = parseExactSemver(candidate.source_version);
  const target = parseExactSemver(candidate.target_version);
  const phases: PackageUpdateRuntimePhase[] = [
    "preparing",
    "stopping_hosts",
    "installing",
    "restarting",
    "failed",
  ];
  if (
    candidate.schema_version !== 1 ||
    source === null ||
    target === null ||
    compareExactSemver(target, source) <= 0 ||
    !phases.includes(candidate.phase as PackageUpdateRuntimePhase) ||
    !Array.isArray(candidate.restore_project_ids) ||
    !candidate.restore_project_ids.every(
      (projectId) => typeof projectId === "string" && isPrefixedId(projectId, ID_PREFIXES.project),
    ) ||
    new Set(candidate.restore_project_ids).size !== candidate.restore_project_ids.length ||
    !Number.isInteger(candidate.updater_pid) ||
    (candidate.updater_pid as number) <= 0 ||
    !isIsoTimestamp(candidate.started_at) ||
    !isIsoTimestamp(candidate.updated_at) ||
    Date.parse(candidate.updated_at) < Date.parse(candidate.started_at) ||
    (candidate.failure_reason_code !== undefined &&
      !isStableReason(candidate.failure_reason_code)) ||
    (candidate.restart_failure_count !== undefined &&
      (!Number.isInteger(candidate.restart_failure_count) ||
        (candidate.restart_failure_count as number) < 0))
  ) {
    return null;
  }
  return {
    schema_version: 1,
    source_version: source,
    target_version: target,
    phase: candidate.phase as PackageUpdateRuntimePhase,
    restore_project_ids: [...candidate.restore_project_ids].sort(),
    updater_pid: candidate.updater_pid as number,
    started_at: candidate.started_at,
    updated_at: candidate.updated_at,
    ...(candidate.failure_reason_code === undefined
      ? {}
      : { failure_reason_code: candidate.failure_reason_code }),
    ...(candidate.restart_failure_count === undefined
      ? {}
      : { restart_failure_count: candidate.restart_failure_count as number }),
  };
}

export function readPackageUpdateRuntimeRecord(options: {
  tuttiHome: string;
  now?: () => number;
  maxAgeMs?: number;
}): PackageUpdateRuntimeRecordRead {
  const path = packageUpdateRuntimeRecordPath(options.tuttiHome);
  if (!existsSync(path)) {
    return { status: "missing" };
  }
  try {
    const record = parseRecord(JSON.parse(readFileSync(path, "utf8")));
    if (
      record === null ||
      (options.now ?? Date.now)() - Date.parse(record.updated_at) >
        (options.maxAgeMs ?? DEFAULT_MAX_RECORD_AGE_MS)
    ) {
      return { status: "invalid" };
    }
    return { status: "valid", record };
  } catch {
    return { status: "invalid" };
  }
}

export function writePackageUpdateRuntimeRecord(
  tuttiHome: string,
  record: PackageUpdateRuntimeRecord,
): void {
  const parsed = parseRecord(record);
  if (parsed === null) {
    throw new Error("Package update runtime record is invalid.");
  }
  const path = packageUpdateRuntimeRecordPath(tuttiHome);
  const directory = dirname(path);
  const temporaryPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(parsed)}\n`, { encoding: "utf8", mode: 0o600 });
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

export function deletePackageUpdateRuntimeRecord(options: {
  tuttiHome: string;
  expectedTargetVersion?: string;
  expectedUpdaterPid?: number;
}): boolean {
  const read = readPackageUpdateRuntimeRecord({ tuttiHome: options.tuttiHome });
  if (read.status === "missing") {
    return true;
  }
  if (
    read.status !== "valid" ||
    (options.expectedTargetVersion !== undefined &&
      read.record.target_version !== options.expectedTargetVersion) ||
    (options.expectedUpdaterPid !== undefined &&
      read.record.updater_pid !== options.expectedUpdaterPid)
  ) {
    return false;
  }
  try {
    unlinkSync(packageUpdateRuntimeRecordPath(options.tuttiHome));
    return true;
  } catch {
    return false;
  }
}

export function updatePackageUpdateRuntimeRecord(options: {
  tuttiHome: string;
  current: PackageUpdateRuntimeRecord;
  phase: PackageUpdateRuntimePhase;
  now?: () => Date;
  updaterPid?: number;
  failureReasonCode?: string;
  restartFailureCount?: number;
}): PackageUpdateRuntimeRecord {
  const updated: PackageUpdateRuntimeRecord = {
    ...options.current,
    phase: options.phase,
    updater_pid: options.updaterPid ?? options.current.updater_pid,
    updated_at: (options.now ?? (() => new Date()))().toISOString(),
    ...(options.failureReasonCode === undefined
      ? {}
      : { failure_reason_code: options.failureReasonCode }),
    ...(options.restartFailureCount === undefined
      ? {}
      : { restart_failure_count: options.restartFailureCount }),
  };
  writePackageUpdateRuntimeRecord(options.tuttiHome, updated);
  return updated;
}

export function consumePackageUpdateCompletion(options: {
  tuttiHome: string;
  currentVersion: string;
}): PackageUpdateCompletionResult | undefined {
  const read = readPackageUpdateRuntimeRecord({ tuttiHome: options.tuttiHome });
  if (
    read.status !== "valid" ||
    read.record.phase !== "restarting" ||
    read.record.target_version !== options.currentVersion ||
    read.record.restart_failure_count === undefined
  ) {
    return undefined;
  }
  if (
    !deletePackageUpdateRuntimeRecord({
      tuttiHome: options.tuttiHome,
      expectedTargetVersion: read.record.target_version,
    })
  ) {
    return undefined;
  }
  return {
    source_version: read.record.source_version,
    target_version: read.record.target_version,
    restart_failure_count: read.record.restart_failure_count,
  };
}
