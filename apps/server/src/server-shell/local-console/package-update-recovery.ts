import type { ProjectId } from "@tutti/shared/ids";

import { readCliVersion } from "../cli/version.js";
import { ensureLocalConsole } from "./managed-console.js";
import { runPackageUpdateCompletion } from "./package-update-completion.js";
import { restorePackageUpdateHosts } from "./package-update-hosts.js";
import {
  inspectPackageUpdateLock,
  removeRecoverablePackageUpdateLock,
  tryAcquirePackageUpdateLock,
  type PackageUpdateLockAcquisition,
  type PackageUpdateLockInspection,
} from "./package-update-lock.js";
import { PackageUpdateLogger } from "./package-update-log.js";
import {
  deletePackageUpdateRuntimeRecord,
  readPackageUpdateRuntimeRecord,
  updatePackageUpdateRuntimeRecord,
  type PackageUpdateRuntimeRecord,
  type PackageUpdateRuntimeRecordRead,
} from "./package-update-record.js";

export type PackageUpdateStartupRecoveryResult =
  | { status: "continue" }
  | {
      status: "completed";
      url: string;
      restart_failure_count: number;
    };

type HostRestoreResult = {
  restored_project_ids: ProjectId[];
  failed_project_ids: ProjectId[];
};

export async function recoverPackageUpdateForConsoleStartup(options: {
  tuttiHome: string;
  cliEntrypoint: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  source: "terminal" | "desktop";
  currentVersion?: string;
  readRecord?: () => PackageUpdateRuntimeRecordRead;
  inspectLock?: () => PackageUpdateLockInspection;
  removeRecoverableLock?: () => boolean;
  acquireLock?: () => PackageUpdateLockAcquisition;
  restoreHosts?: (record: PackageUpdateRuntimeRecord) => Promise<HostRestoreResult>;
  deleteRecord?: (record: PackageUpdateRuntimeRecord) => boolean;
  ensureConsole?: () => Promise<{ url: string }>;
  now?: () => Date;
}): Promise<PackageUpdateStartupRecoveryResult> {
  const currentVersion = options.currentVersion ?? readCliVersion();
  const readRecord =
    options.readRecord ?? (() => readPackageUpdateRuntimeRecord({ tuttiHome: options.tuttiHome }));
  const initialRecord = readRecord();
  if (initialRecord.status !== "valid" || initialRecord.record.phase === "failed") {
    return { status: "continue" };
  }

  const inspectLock =
    options.inspectLock ?? (() => inspectPackageUpdateLock({ tuttiHome: options.tuttiHome }));
  const lockState = inspectLock();
  if (lockState.status === "active") {
    return { status: "continue" };
  }
  if (lockState.status === "recovery_required") {
    const removed = (
      options.removeRecoverableLock ??
      (() => removeRecoverablePackageUpdateLock({ tuttiHome: options.tuttiHome }))
    )();
    if (!removed) {
      return { status: "continue" };
    }
  }

  const acquisition = (
    options.acquireLock ?? (() => tryAcquirePackageUpdateLock({ tuttiHome: options.tuttiHome }))
  )();
  if (acquisition.status !== "acquired") {
    return { status: "continue" };
  }

  const logger = new PackageUpdateLogger({
    tuttiHome: options.tuttiHome,
    privatePaths: [options.tuttiHome],
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const log = (entry: Parameters<PackageUpdateLogger["append"]>[0]) => {
    try {
      logger.append(entry);
    } catch {
      // Recovery correctness must not depend on the diagnostic log.
    }
  };
  let lockReleased = false;
  const releaseLock = () => {
    if (!lockReleased) {
      lockReleased = true;
      acquisition.lease.release();
    }
    return true;
  };

  const current = readRecord();
  if (current.status !== "valid" || current.record.phase === "failed") {
    releaseLock();
    return { status: "continue" };
  }
  const record = current.record;
  const restoreHosts =
    options.restoreHosts ??
    ((value: PackageUpdateRuntimeRecord) =>
      restorePackageUpdateHosts({
        tuttiHome: options.tuttiHome,
        projectIds: value.restore_project_ids,
        env: options.env,
      }));

  if (record.source_version === currentVersion) {
    let restored: HostRestoreResult;
    try {
      restored = await restoreHosts(record);
    } catch {
      restored = {
        restored_project_ids: [],
        failed_project_ids: [...record.restore_project_ids],
      };
    }
    const deleted = (
      options.deleteRecord ??
      ((value: PackageUpdateRuntimeRecord) =>
        deletePackageUpdateRuntimeRecord({
          tuttiHome: options.tuttiHome,
          expectedTargetVersion: value.target_version,
          expectedUpdaterPid: value.updater_pid,
        }))
    )(record);
    releaseLock();
    const recoveryIncomplete = restored.failed_project_ids.length > 0 || !deleted;
    log({
      level: restored.failed_project_ids.length === 0 && deleted ? "info" : "warn",
      message:
        restored.failed_project_ids.length === 0 && deleted
          ? "Recovered an interrupted package update using the source CLI."
          : "Package update source recovery requires follow-up.",
      ...(recoveryIncomplete ? { reasonCode: "update_recovery_required" } : {}),
    });
    return { status: "continue" };
  }

  if (record.target_version !== currentVersion) {
    releaseLock();
    return { status: "continue" };
  }

  const completionRecord = updatePackageUpdateRuntimeRecord({
    tuttiHome: options.tuttiHome,
    current: record,
    phase: "restarting",
    updaterPid: process.pid,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  let consoleUrl: string | undefined;
  try {
    const completion = await runPackageUpdateCompletion({
      tuttiHome: options.tuttiHome,
      cliEntrypoint: options.cliEntrypoint,
      env: options.env,
      currentVersion,
      logger,
      restoreHosts: async () => await restoreHosts(completionRecord),
      ensureConsole: async () => {
        const result = await (
          options.ensureConsole ??
          (() =>
            ensureLocalConsole({
              cwd: options.cwd,
              env: options.env,
              source: options.source,
            }))
        )();
        consoleUrl = result.url;
        return result;
      },
      openBrowser: () => false,
      releaseLock,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    if (consoleUrl === undefined) {
      throw new Error("Recovered package update did not start a Local Console.");
    }
    return {
      status: "completed",
      url: consoleUrl,
      restart_failure_count: completion.restart_failure_count,
    };
  } catch {
    releaseLock();
    return { status: "continue" };
  }
}
