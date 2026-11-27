import {
  createPackageCommandPlan,
  runPackageCommand,
  type PackageCommandPlan,
  type PackageCommandRunner,
} from "./command.js";
import {
  PUBLISHED_TUTTI_PACKAGE_NAME,
  type GlobalPackageInstallation,
  type GlobalPackageInstallationResolution,
  type PackageInstallationUnavailableReason,
} from "./installation.js";
import { compareExactSemver, parseExactSemver, type ExactSemver } from "./semver.js";

const DEFAULT_DISCOVERY_CACHE_TTL_MS = 5 * 60 * 1_000;
const GLOBAL_INSTALL_TIMEOUT_MS = 5 * 60 * 1_000;

export type PublishedPackageTarget = {
  packageName: typeof PUBLISHED_TUTTI_PACKAGE_NAME;
  version: ExactSemver;
};

export type PackageUpdateDiscovery =
  | {
      status: "up_to_date";
      currentVersion: string;
      latestVersion: string;
    }
  | {
      status: "update_available";
      currentVersion: string;
      latestVersion: string;
      target: PublishedPackageTarget;
    }
  | {
      status: "unavailable";
      currentVersion: string;
      reasonCode: PackageInstallationUnavailableReason | "registry_unavailable";
    };

export type GlobalInstallPlan = PackageCommandPlan & {
  args: readonly [
    "install",
    "--global",
    `${typeof PUBLISHED_TUTTI_PACKAGE_NAME}@${string}`,
    "--no-audit",
    "--no-fund",
  ];
};

export async function discoverPublishedPackageUpdate(options: {
  installation: GlobalPackageInstallation;
  runner?: PackageCommandRunner;
}): Promise<PackageUpdateDiscovery> {
  const result = await (options.runner ?? runPackageCommand)(
    createPackageCommandPlan({
      executable: options.installation.npmExecutable,
      args: ["view", PUBLISHED_TUTTI_PACKAGE_NAME, "dist-tags.latest", "--json"],
      env: options.installation.npmEnvironment,
    }),
  );
  if (result.status !== 0) {
    return {
      status: "unavailable",
      currentVersion: options.installation.currentVersion,
      reasonCode: "registry_unavailable",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    parsed = null;
  }
  const latestVersion = parseExactSemver(parsed);
  if (latestVersion === null) {
    return {
      status: "unavailable",
      currentVersion: options.installation.currentVersion,
      reasonCode: "registry_unavailable",
    };
  }
  const comparison = compareExactSemver(latestVersion, options.installation.currentVersion);
  if (comparison < 0) {
    return {
      status: "unavailable",
      currentVersion: options.installation.currentVersion,
      reasonCode: "registry_unavailable",
    };
  }
  if (comparison === 0) {
    return {
      status: "up_to_date",
      currentVersion: options.installation.currentVersion,
      latestVersion,
    };
  }
  return {
    status: "update_available",
    currentVersion: options.installation.currentVersion,
    latestVersion,
    target: { packageName: PUBLISHED_TUTTI_PACKAGE_NAME, version: latestVersion },
  };
}

export function buildGlobalInstallPlan(options: {
  installation: GlobalPackageInstallation;
  target: PublishedPackageTarget;
}): GlobalInstallPlan {
  if (options.target.packageName !== PUBLISHED_TUTTI_PACKAGE_NAME) {
    throw new Error("The package update target is invalid.");
  }
  const version = parseExactSemver(options.target.version);
  if (version === null || compareExactSemver(version, options.installation.currentVersion) <= 0) {
    throw new Error("The package update target must be a newer exact version.");
  }
  const plan = createPackageCommandPlan({
    executable: options.installation.npmExecutable,
    args: [
      "install",
      "--global",
      `${PUBLISHED_TUTTI_PACKAGE_NAME}@${version}`,
      "--no-audit",
      "--no-fund",
    ],
    env: options.installation.npmEnvironment,
    timeoutMs: GLOBAL_INSTALL_TIMEOUT_MS,
  });
  return {
    ...plan,
    args: [
      "install",
      "--global",
      `${PUBLISHED_TUTTI_PACKAGE_NAME}@${version}`,
      "--no-audit",
      "--no-fund",
    ],
  };
}

export class PackageUpdateDiscoveryService {
  readonly #runner: PackageCommandRunner;
  readonly #now: () => number;
  readonly #cacheTtlMs: number;
  #cache: { key: string; expiresAt: number; result: PackageUpdateDiscovery } | undefined;
  #pending: { key: string; result: Promise<PackageUpdateDiscovery> } | undefined;

  constructor(
    options: {
      runner?: PackageCommandRunner;
      now?: () => number;
      cacheTtlMs?: number;
    } = {},
  ) {
    this.#runner = options.runner ?? runPackageCommand;
    this.#now = options.now ?? Date.now;
    this.#cacheTtlMs = options.cacheTtlMs ?? DEFAULT_DISCOVERY_CACHE_TTL_MS;
  }

  async discover(
    resolution: GlobalPackageInstallationResolution,
    options: { refresh?: boolean } = {},
  ): Promise<PackageUpdateDiscovery> {
    if (resolution.status === "unavailable") {
      return {
        status: "unavailable",
        currentVersion: "0.0.0",
        reasonCode: resolution.reasonCode,
      };
    }
    const installation = resolution.installation;
    const key = [
      installation.npmExecutable,
      installation.globalRoot,
      installation.currentVersion,
    ].join("\n");
    if (
      options.refresh !== true &&
      this.#cache?.key === key &&
      this.#cache.expiresAt > this.#now()
    ) {
      return this.#cache.result;
    }
    if (options.refresh !== true && this.#pending?.key === key) {
      return await this.#pending.result;
    }
    const result = discoverPublishedPackageUpdate({ installation, runner: this.#runner });
    this.#pending = { key, result };
    try {
      const discovered = await result;
      this.#cache = { key, expiresAt: this.#now() + this.#cacheTtlMs, result: discovered };
      return discovered;
    } finally {
      if (this.#pending?.result === result) {
        this.#pending = undefined;
      }
    }
  }

  clear(): void {
    this.#cache = undefined;
  }
}
