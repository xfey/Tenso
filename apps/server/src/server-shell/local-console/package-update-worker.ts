import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import { ID_PREFIXES, isPrefixedId, type ProjectId } from "@tutti/shared/ids";

import { readCliPackageIdentity } from "../cli/version.js";
import {
  buildGlobalInstallPlan,
  createPackageCommandPlan,
  PUBLISHED_TUTTI_PACKAGE_NAME,
  runPackageCommand,
  compareExactSemver,
  parseExactSemver,
  type GlobalPackageInstallation,
  type PackageCommandRunner,
  type PublishedPackageTarget,
} from "../package-installation/index.js";
import { releasePackageUpdateLockForCurrentProcess } from "./package-update-lock.js";
import { PackageUpdateLogger } from "./package-update-log.js";
import {
  updatePackageUpdateRuntimeRecord,
  writePackageUpdateRuntimeRecord,
  type PackageUpdateRuntimeRecord,
} from "./package-update-record.js";
import {
  restorePackageUpdateHosts,
  stopPackageUpdateHost,
  type PackageUpdateHostStopResult,
} from "./package-update-hosts.js";

export type PackageUpdateWorkerInput = {
  schema_version: 1;
  tutti_home: string;
  cli_entrypoint: string;
  installation: GlobalPackageInstallation;
  target: PublishedPackageTarget;
  restore_project_ids: ProjectId[];
  completion_environment: NodeJS.ProcessEnv;
};

export type PackageUpdateWorkerResult =
  | { status: "handed_off" }
  | { status: "failed"; reason_code: string; restart_failure_count: number };

const WORKER_INPUT_KEYS = [
  "cli_entrypoint",
  "completion_environment",
  "installation",
  "restore_project_ids",
  "schema_version",
  "target",
  "tutti_home",
] as const;
const INSTALLATION_KEYS = [
  "currentVersion",
  "globalRoot",
  "nodeExecutable",
  "npmEnvironment",
  "npmExecutable",
  "packageName",
  "packageRoot",
] as const;
const NPM_ENV_KEYS = new Set([
  "HOME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LOGNAME",
  "NO_PROXY",
  "NPM_CONFIG_UPDATE_NOTIFIER",
  "PATH",
  "TMPDIR",
  "USER",
]);
const COMPLETION_ENV_KEYS = new Set([
  "HOME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LOGNAME",
  "NO_PROXY",
  "PATH",
  "TMPDIR",
  "TUTTI_HOME",
  "USER",
]);

function strictObject(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  return Object.keys(record).every((key) => keys.includes(key)) ? record : null;
}

function strictEnvironment(
  value: unknown,
  allowedKeys: ReadonlySet<string>,
): NodeJS.ProcessEnv | null {
  const record = strictObject(value, [...allowedKeys]);
  if (
    record === null ||
    Object.entries(record).some(
      ([key, nested]) => !allowedKeys.has(key) || typeof nested !== "string" || nested === "",
    )
  ) {
    return null;
  }
  return record as NodeJS.ProcessEnv;
}

export function parsePackageUpdateWorkerInput(
  value: unknown,
  options: { defaultTuttiHome?: string } = {},
): PackageUpdateWorkerInput | null {
  const input = strictObject(value, WORKER_INPUT_KEYS);
  const installation = strictObject(input?.installation, INSTALLATION_KEYS);
  const target = strictObject(input?.target, ["packageName", "version"]);
  const sourceVersion = parseExactSemver(installation?.currentVersion);
  const targetVersion = parseExactSemver(target?.version);
  const npmEnvironment = strictEnvironment(installation?.npmEnvironment, NPM_ENV_KEYS);
  const completionEnvironment = strictEnvironment(
    input?.completion_environment,
    COMPLETION_ENV_KEYS,
  );
  const tuttiHome = input?.tutti_home;
  const packageRoot = installation?.packageRoot;
  const globalRoot = installation?.globalRoot;
  if (
    input?.schema_version !== 1 ||
    typeof tuttiHome !== "string" ||
    !isAbsolute(tuttiHome) ||
    resolve(tuttiHome) !== resolve(options.defaultTuttiHome ?? join(homedir(), ".tutti")) ||
    typeof input.cli_entrypoint !== "string" ||
    !isAbsolute(input.cli_entrypoint) ||
    installation?.packageName !== PUBLISHED_TUTTI_PACKAGE_NAME ||
    sourceVersion === null ||
    target?.packageName !== PUBLISHED_TUTTI_PACKAGE_NAME ||
    targetVersion === null ||
    compareExactSemver(targetVersion, sourceVersion) <= 0 ||
    typeof packageRoot !== "string" ||
    !isAbsolute(packageRoot) ||
    typeof globalRoot !== "string" ||
    !isAbsolute(globalRoot) ||
    typeof installation.npmExecutable !== "string" ||
    !isAbsolute(installation.npmExecutable) ||
    typeof installation.nodeExecutable !== "string" ||
    !isAbsolute(installation.nodeExecutable) ||
    npmEnvironment === null ||
    typeof npmEnvironment.PATH !== "string" ||
    completionEnvironment === null ||
    completionEnvironment.TUTTI_HOME !== tuttiHome ||
    typeof completionEnvironment.PATH !== "string" ||
    !Array.isArray(input.restore_project_ids) ||
    !input.restore_project_ids.every(
      (projectId) => typeof projectId === "string" && isPrefixedId(projectId, ID_PREFIXES.project),
    ) ||
    new Set(input.restore_project_ids).size !== input.restore_project_ids.length
  ) {
    return null;
  }
  try {
    if (
      realpathSync(join(globalRoot, ...PUBLISHED_TUTTI_PACKAGE_NAME.split("/"))) !==
      realpathSync(packageRoot)
    ) {
      return null;
    }
  } catch {
    return null;
  }
  return {
    schema_version: 1,
    tutti_home: resolve(tuttiHome),
    cli_entrypoint: resolve(input.cli_entrypoint),
    installation: {
      packageName: PUBLISHED_TUTTI_PACKAGE_NAME,
      currentVersion: sourceVersion,
      packageRoot: resolve(packageRoot),
      globalRoot: resolve(globalRoot),
      npmExecutable: resolve(installation.npmExecutable),
      nodeExecutable: resolve(installation.nodeExecutable),
      npmEnvironment,
    },
    target: { packageName: PUBLISHED_TUTTI_PACKAGE_NAME, version: targetVersion },
    restore_project_ids: [...input.restore_project_ids].sort(),
    completion_environment: completionEnvironment,
  };
}

export type PackageUpdateWorkerDependencies = {
  now?: () => Date;
  logger?: PackageUpdateLogger;
  commandRunner?: PackageCommandRunner;
  stopHost?: (projectId: ProjectId) => Promise<PackageUpdateHostStopResult>;
  restoreHosts?: (
    projectIds: readonly ProjectId[],
  ) => Promise<{ restored_project_ids: ProjectId[]; failed_project_ids: ProjectId[] }>;
  verifyPostInstall?: (input: PackageUpdateWorkerInput) => Promise<boolean>;
  startCompletion: (
    input: PackageUpdateWorkerInput,
    record: PackageUpdateRuntimeRecord,
  ) => Promise<void>;
  releaseLock?: () => boolean;
  writeRecord?: (record: PackageUpdateRuntimeRecord) => void;
  updateRecord?: (
    record: PackageUpdateRuntimeRecord,
    options: {
      phase: PackageUpdateRuntimeRecord["phase"];
      failureReasonCode?: string;
      restartFailureCount?: number;
    },
  ) => PackageUpdateRuntimeRecord;
};

export function createPackageUpdateWorkerInput(options: {
  tuttiHome: string;
  cliEntrypoint: string;
  installation: GlobalPackageInstallation;
  target: PublishedPackageTarget;
  restoreProjectIds: readonly ProjectId[];
  completionEnvironment: NodeJS.ProcessEnv;
}): PackageUpdateWorkerInput {
  if (!isAbsolute(options.tuttiHome) || !isAbsolute(options.cliEntrypoint)) {
    throw new Error("Package update worker paths must be absolute.");
  }
  return {
    schema_version: 1,
    tutti_home: resolve(options.tuttiHome),
    cli_entrypoint: resolve(options.cliEntrypoint),
    installation: options.installation,
    target: options.target,
    restore_project_ids: [...new Set(options.restoreProjectIds)].sort(),
    completion_environment: { ...options.completionEnvironment },
  };
}

export async function verifyPackageUpdatePostInstall(
  input: PackageUpdateWorkerInput,
  runner: PackageCommandRunner = runPackageCommand,
  readIdentity: typeof readCliPackageIdentity = readCliPackageIdentity,
): Promise<boolean> {
  try {
    const identity = readIdentity();
    if (
      identity.name !== PUBLISHED_TUTTI_PACKAGE_NAME ||
      identity.version !== input.target.version ||
      realpathSync(identity.root) !== realpathSync(input.installation.packageRoot) ||
      !existsSync(input.cli_entrypoint)
    ) {
      return false;
    }
    const result = await runner(
      createPackageCommandPlan({
        executable: input.installation.nodeExecutable,
        args: [input.cli_entrypoint, "--version"],
        env: input.completion_environment,
      }),
    );
    return result.status === 0 && result.stdout.trim() === input.target.version;
  } catch {
    return false;
  }
}

export async function runPackageUpdateWorker(
  input: PackageUpdateWorkerInput,
  dependencies: PackageUpdateWorkerDependencies,
): Promise<PackageUpdateWorkerResult> {
  const now = dependencies.now ?? (() => new Date());
  const logger =
    dependencies.logger ??
    new PackageUpdateLogger({
      tuttiHome: input.tutti_home,
      privatePaths: [
        input.installation.packageRoot,
        input.installation.globalRoot,
        input.tutti_home,
      ],
      now,
    });
  const writeRecord =
    dependencies.writeRecord ??
    ((record: PackageUpdateRuntimeRecord) =>
      writePackageUpdateRuntimeRecord(input.tutti_home, record));
  const updateRecord =
    dependencies.updateRecord ??
    ((record, options) =>
      updatePackageUpdateRuntimeRecord({
        tuttiHome: input.tutti_home,
        current: record,
        phase: options.phase,
        now,
        ...(options.failureReasonCode === undefined
          ? {}
          : { failureReasonCode: options.failureReasonCode }),
        ...(options.restartFailureCount === undefined
          ? {}
          : { restartFailureCount: options.restartFailureCount }),
      }));
  const releaseLock =
    dependencies.releaseLock ?? (() => releasePackageUpdateLockForCurrentProcess(input.tutti_home));
  const restoreHosts =
    dependencies.restoreHosts ??
    ((projectIds) =>
      restorePackageUpdateHosts({
        tuttiHome: input.tutti_home,
        projectIds,
        env: input.completion_environment,
      }));
  const stopHost =
    dependencies.stopHost ??
    ((projectId) => stopPackageUpdateHost({ tuttiHome: input.tutti_home, projectId }));
  const startedAt = now().toISOString();
  let record: PackageUpdateRuntimeRecord = {
    schema_version: 1,
    source_version: input.installation.currentVersion,
    target_version: input.target.version,
    phase: "preparing",
    restore_project_ids: [...input.restore_project_ids],
    updater_pid: process.pid,
    started_at: startedAt,
    updated_at: startedAt,
  };
  writeRecord(record);
  const log = (entry: Parameters<PackageUpdateLogger["append"]>[0]) => {
    try {
      logger.append(entry);
    } catch {
      // Update correctness must not depend on the diagnostic log remaining writable.
    }
  };
  log({ level: "info", message: "Package update worker accepted.", phase: record.phase });

  const fail = async (
    reasonCode: string,
    stoppedProjectIds: readonly ProjectId[],
  ): Promise<PackageUpdateWorkerResult> => {
    let restartFailureCount = stoppedProjectIds.length;
    try {
      const restored = await restoreHosts(stoppedProjectIds);
      restartFailureCount = restored.failed_project_ids.length;
    } catch {
      // Every Host in the stopped set remains conservatively classified as not restored.
    }
    try {
      record = updateRecord(record, {
        phase: "failed",
        failureReasonCode: reasonCode,
        restartFailureCount,
      });
    } catch {
      // A prior valid phase record is left for startup recovery to classify.
    }
    log({
      level: "error",
      message: "Package update stopped before completion.",
      phase: record.phase,
      reasonCode,
    });
    releaseLock();
    return {
      status: "failed",
      reason_code: reasonCode,
      restart_failure_count: restartFailureCount,
    };
  };

  const stoppedProjectIds: ProjectId[] = [];
  try {
    record = updateRecord(record, { phase: "stopping_hosts" });
    for (const projectId of input.restore_project_ids) {
      const result = await stopHost(projectId);
      if (result !== "stopped") {
        return await fail(result, stoppedProjectIds);
      }
      stoppedProjectIds.push(projectId);
    }

    record = updateRecord(record, { phase: "installing" });
    const install = await (dependencies.commandRunner ?? runPackageCommand)(
      buildGlobalInstallPlan({ installation: input.installation, target: input.target }),
    );
    log({
      level: install.status === 0 ? "info" : "error",
      message: install.status === 0 ? "npm install completed." : "npm install failed.",
      phase: record.phase,
      ...(install.stdout === "" ? {} : { stdout: install.stdout }),
      ...(install.stderr === "" ? {} : { stderr: install.stderr }),
    });
    if (install.status !== 0) {
      return await fail("npm_install_failed", stoppedProjectIds);
    }

    const verified = await (dependencies.verifyPostInstall ?? verifyPackageUpdatePostInstall)(
      input,
    );
    if (!verified) {
      return await fail("post_install_validation_failed", stoppedProjectIds);
    }

    record = updateRecord(record, { phase: "restarting" });
    await dependencies.startCompletion(input, record);
    log({
      level: "info",
      message: "Package update handed off to the installed CLI.",
      phase: record.phase,
    });
    return { status: "handed_off" };
  } catch {
    return await fail(
      record.phase === "restarting" ? "completion_start_failed" : "worker_crashed",
      stoppedProjectIds,
    );
  }
}
