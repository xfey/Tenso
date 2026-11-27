import { accessSync, constants, existsSync, lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

import type { CliPackageIdentity } from "../cli/version.js";
import {
  collectNpmExecutableCandidates,
  createNpmCommandEnvironment,
  createPackageCommandPlan,
  runPackageCommandSync,
  type SyncPackageCommandRunner,
} from "./command.js";
import { parseExactSemver, semverMajor, type ExactSemver } from "./semver.js";

export const PUBLISHED_TUTTI_PACKAGE_NAME = "@xfey/tenso";
export const DEFAULT_NODE_ENGINE = ">=24 <26";
export const DEFAULT_NPM_ENGINE = ">=11 <12";

export type PackageInstallationUnavailableReason =
  | "installation_not_global"
  | "custom_home"
  | "npm_unavailable"
  | "npm_global_root_mismatch"
  | "npm_version_unsupported"
  | "global_prefix_read_only";

export type GlobalPackageInstallation = {
  packageName: typeof PUBLISHED_TUTTI_PACKAGE_NAME;
  currentVersion: ExactSemver;
  packageRoot: string;
  globalRoot: string;
  npmExecutable: string;
  nodeExecutable: string;
  npmEnvironment: NodeJS.ProcessEnv;
};

export type GlobalPackageInstallationResolution =
  | { status: "eligible"; installation: GlobalPackageInstallation }
  | { status: "unavailable"; reasonCode: PackageInstallationUnavailableReason };

function defaultTuttiHome(): string {
  return join(homedir(), ".tutti");
}

function isWritable(path: string): boolean {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function hasSupportedEngine(version: string, minimumMajor: number, maximumMajor: number): boolean {
  const exact = parseExactSemver(version.startsWith("v") ? version.slice(1) : version);
  if (exact === null) {
    return false;
  }
  const major = semverMajor(exact);
  return major !== null && major >= minimumMajor && major < maximumMajor;
}

function strictAbsoluteLine(value: string): string | null {
  const trimmed = value.trim();
  return trimmed !== "" && !trimmed.includes("\n") && !trimmed.includes("\r") && isAbsolute(trimmed)
    ? trimmed
    : null;
}

export function resolveGlobalPackageInstallation(options: {
  packageIdentity: CliPackageIdentity;
  tuttiHome: string;
  env: NodeJS.ProcessEnv;
  nodeExecutable?: string;
  nodeVersion?: string;
  defaultTuttiHome?: string;
  runner?: SyncPackageCommandRunner;
  pathWritable?: (path: string) => boolean;
}): GlobalPackageInstallationResolution {
  const packageRoot = resolve(options.packageIdentity.root);
  const currentVersion = parseExactSemver(options.packageIdentity.version);
  if (
    options.packageIdentity.name !== PUBLISHED_TUTTI_PACKAGE_NAME ||
    currentVersion === null ||
    !isAbsolute(packageRoot)
  ) {
    return { status: "unavailable", reasonCode: "installation_not_global" };
  }
  if (resolve(options.tuttiHome) !== resolve(options.defaultTuttiHome ?? defaultTuttiHome())) {
    return { status: "unavailable", reasonCode: "custom_home" };
  }

  const nodeExecutable = resolve(options.nodeExecutable ?? process.execPath);
  if (!hasSupportedEngine(options.nodeVersion ?? process.version, 24, 26)) {
    return { status: "unavailable", reasonCode: "npm_version_unsupported" };
  }
  const npmEnvironment = createNpmCommandEnvironment({ env: options.env, nodeExecutable });
  const candidates = collectNpmExecutableCandidates({
    env: options.env,
    nodeExecutable,
    packageRoot,
    packageName: PUBLISHED_TUTTI_PACKAGE_NAME,
  });
  if (candidates.length === 0) {
    return { status: "unavailable", reasonCode: "npm_unavailable" };
  }

  const runner = options.runner ?? runPackageCommandSync;
  let observedGlobalRoot = false;
  for (const npmExecutable of candidates) {
    const rootResult = runner(
      createPackageCommandPlan({
        executable: npmExecutable,
        args: ["root", "--global"],
        env: npmEnvironment,
      }),
    );
    const globalRoot = rootResult.status === 0 ? strictAbsoluteLine(rootResult.stdout) : null;
    if (globalRoot === null) {
      continue;
    }
    observedGlobalRoot = true;
    const expectedPackageRoot = join(globalRoot, ...PUBLISHED_TUTTI_PACKAGE_NAME.split("/"));
    if (!existsSync(expectedPackageRoot)) {
      continue;
    }
    try {
      const expectedRealpath = realpathSync(expectedPackageRoot);
      const packageRealpath = realpathSync(packageRoot);
      if (lstatSync(expectedPackageRoot).isSymbolicLink()) {
        if (expectedRealpath === packageRealpath) {
          return { status: "unavailable", reasonCode: "installation_not_global" };
        }
        continue;
      }
      if (expectedRealpath !== packageRealpath) {
        continue;
      }
    } catch {
      continue;
    }

    const versionResult = runner(
      createPackageCommandPlan({
        executable: npmExecutable,
        args: ["--version"],
        env: npmEnvironment,
      }),
    );
    if (versionResult.status !== 0 || !hasSupportedEngine(versionResult.stdout.trim(), 11, 12)) {
      return { status: "unavailable", reasonCode: "npm_version_unsupported" };
    }

    const pathWritable = options.pathWritable ?? isWritable;
    if (!pathWritable(globalRoot) || !pathWritable(dirname(expectedPackageRoot))) {
      return { status: "unavailable", reasonCode: "global_prefix_read_only" };
    }
    return {
      status: "eligible",
      installation: {
        packageName: PUBLISHED_TUTTI_PACKAGE_NAME,
        currentVersion,
        packageRoot,
        globalRoot,
        npmExecutable,
        nodeExecutable,
        npmEnvironment,
      },
    };
  }

  return {
    status: "unavailable",
    reasonCode: observedGlobalRoot ? "npm_global_root_mismatch" : "npm_unavailable",
  };
}
