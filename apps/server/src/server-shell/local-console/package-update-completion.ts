import { dirname } from "node:path";

import { readCliVersion } from "../cli/version.js";
import { ensureLocalConsole } from "./managed-console.js";
import { openLocalConsoleBrowser } from "./browser-open.js";
import { releasePackageUpdateLockForCurrentProcess } from "./package-update-lock.js";
import { PackageUpdateLogger } from "./package-update-log.js";
import {
  readPackageUpdateRuntimeRecord,
  updatePackageUpdateRuntimeRecord,
  type PackageUpdateRuntimeRecord,
} from "./package-update-record.js";
import { restorePackageUpdateHosts } from "./package-update-hosts.js";

export type PackageUpdateCompletionResult = {
  status: "completed";
  restart_failure_count: number;
  browser_opened: boolean;
};

export async function runPackageUpdateCompletion(options: {
  tuttiHome: string;
  cliEntrypoint: string;
  env: NodeJS.ProcessEnv;
  currentVersion?: string;
  logger?: Pick<PackageUpdateLogger, "append">;
  restoreHosts?: (
    record: PackageUpdateRuntimeRecord,
  ) => Promise<{ restored_project_ids: string[]; failed_project_ids: string[] }>;
  ensureConsole?: () => Promise<{ url: string }>;
  openBrowser?: (url: string) => boolean;
  releaseLock?: () => boolean;
  now?: () => Date;
}): Promise<PackageUpdateCompletionResult> {
  const currentVersion = options.currentVersion ?? readCliVersion();
  const read = readPackageUpdateRuntimeRecord({ tuttiHome: options.tuttiHome });
  if (
    read.status !== "valid" ||
    read.record.phase !== "restarting" ||
    read.record.target_version !== currentVersion ||
    read.record.updater_pid !== process.pid
  ) {
    throw new Error("Package update completion record is unavailable or does not match this CLI.");
  }
  const logger =
    options.logger ??
    new PackageUpdateLogger({
      tuttiHome: options.tuttiHome,
      privatePaths: [options.tuttiHome],
      ...(options.now === undefined ? {} : { now: options.now }),
    });
  const releaseLock =
    options.releaseLock ?? (() => releasePackageUpdateLockForCurrentProcess(options.tuttiHome));
  const log = (entry: Parameters<PackageUpdateLogger["append"]>[0]) => {
    try {
      logger.append(entry);
    } catch {
      // Completion correctness must not depend on the diagnostic log remaining writable.
    }
  };
  try {
    const restored = await (
      options.restoreHosts ??
      ((record) =>
        restorePackageUpdateHosts({
          tuttiHome: options.tuttiHome,
          projectIds: record.restore_project_ids,
          env: options.env,
        }))
    )(read.record);
    updatePackageUpdateRuntimeRecord({
      tuttiHome: options.tuttiHome,
      current: read.record,
      phase: "restarting",
      updaterPid: process.pid,
      restartFailureCount: restored.failed_project_ids.length,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    const consoleResult = await (
      options.ensureConsole ??
      (() =>
        ensureLocalConsole({
          cwd: dirname(options.cliEntrypoint),
          env: options.env,
          source: "desktop",
        }))
    )();
    if (!releaseLock()) {
      throw new Error("Package update completion could not release its machine lock.");
    }
    const browserOpened = (options.openBrowser ?? openLocalConsoleBrowser)(consoleResult.url);
    log({
      level: restored.failed_project_ids.length === 0 ? "info" : "warn",
      message:
        restored.failed_project_ids.length === 0
          ? "Package update completed."
          : "Package update completed with Host restore failures.",
      phase: "restarting",
      ...(restored.failed_project_ids.length === 0 ? {} : { reasonCode: "host_restore_failed" }),
    });
    return {
      status: "completed",
      restart_failure_count: restored.failed_project_ids.length,
      browser_opened: browserOpened,
    };
  } catch (error) {
    updatePackageUpdateRuntimeRecord({
      tuttiHome: options.tuttiHome,
      current: read.record,
      phase: "failed",
      updaterPid: process.pid,
      failureReasonCode: "completion_failed",
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    releaseLock();
    log({
      level: "error",
      message: "Package update completion failed.",
      phase: "failed",
      reasonCode: "completion_failed",
    });
    throw error;
  }
}
