import { describe, expect, it, vi } from "vitest";

import type { PackageCommandRunner } from "./command.js";
import {
  buildGlobalInstallPlan,
  discoverPublishedPackageUpdate,
  PackageUpdateDiscoveryService,
  type PublishedPackageTarget,
} from "./discovery.js";
import { PUBLISHED_TUTTI_PACKAGE_NAME, type GlobalPackageInstallation } from "./installation.js";
import { parseExactSemver } from "./semver.js";

function exact(value: string) {
  const version = parseExactSemver(value);
  if (version === null) {
    throw new Error(`Invalid test SemVer: ${value}`);
  }
  return version;
}

function installation(version = "0.1.61"): GlobalPackageInstallation {
  return {
    packageName: PUBLISHED_TUTTI_PACKAGE_NAME,
    currentVersion: exact(version),
    packageRoot: "/opt/npm/lib/node_modules/@xfey/tenso",
    globalRoot: "/opt/npm/lib/node_modules",
    npmExecutable: "/opt/npm/bin/npm",
    nodeExecutable: "/opt/npm/bin/node",
    npmEnvironment: { PATH: "/opt/npm/bin", HOME: "/Users/test" },
  };
}

function registryRunner(output: string, status = 0): PackageCommandRunner {
  return () => Promise.resolve({ status, stdout: output, stderr: "" });
}

describe("published package update discovery", () => {
  it("discovers a newer exact latest version with a bounded no-shell query", async () => {
    const plans: Parameters<PackageCommandRunner>[0][] = [];
    const result = await discoverPublishedPackageUpdate({
      installation: installation(),
      runner: (plan) => {
        plans.push(plan);
        return Promise.resolve({ status: 0, stdout: '"0.1.62"\n', stderr: "" });
      },
    });

    expect(result).toEqual({
      status: "update_available",
      currentVersion: "0.1.61",
      latestVersion: "0.1.62",
      target: { packageName: "@xfey/tenso", version: "0.1.62" },
    });
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({
      executable: "/opt/npm/bin/npm",
      args: ["view", "@xfey/tenso", "dist-tags.latest", "--json"],
      shell: false,
      timeoutMs: 10_000,
      maxOutputBytes: 16 * 1024,
    });
  });

  it("classifies equal, lower, invalid, malformed, and failed registry results", async () => {
    await expect(
      discoverPublishedPackageUpdate({
        installation: installation(),
        runner: registryRunner('"0.1.61"'),
      }),
    ).resolves.toEqual({
      status: "up_to_date",
      currentVersion: "0.1.61",
      latestVersion: "0.1.61",
    });

    for (const [output, status] of [
      ['"0.1.60"', 0],
      ['"01.2.3"', 0],
      ["not-json", 0],
      ['"0.1.62"', 1],
    ] as const) {
      await expect(
        discoverPublishedPackageUpdate({
          installation: installation(),
          runner: registryRunner(output, status),
        }),
      ).resolves.toEqual({
        status: "unavailable",
        currentVersion: "0.1.61",
        reasonCode: "registry_unavailable",
      });
    }
  });

  it("coalesces concurrent discovery and honors cache refresh / expiry", async () => {
    let now = 1_000;
    const runner = vi.fn<PackageCommandRunner>(() =>
      Promise.resolve({
        status: 0,
        stdout: '"0.1.62"',
        stderr: "",
      }),
    );
    const service = new PackageUpdateDiscoveryService({
      runner,
      now: () => now,
      cacheTtlMs: 100,
    });
    const resolution = { status: "eligible" as const, installation: installation() };

    await Promise.all([service.discover(resolution), service.discover(resolution)]);
    await service.discover(resolution);
    expect(runner).toHaveBeenCalledTimes(1);

    await service.discover(resolution, { refresh: true });
    expect(runner).toHaveBeenCalledTimes(2);
    now += 101;
    await service.discover(resolution);
    expect(runner).toHaveBeenCalledTimes(3);
  });

  it("does not query the registry for an ineligible installation", async () => {
    const runner = vi.fn<PackageCommandRunner>();
    const service = new PackageUpdateDiscoveryService({ runner });
    await expect(
      service.discover({ status: "unavailable", reasonCode: "custom_home" }),
    ).resolves.toEqual({
      status: "unavailable",
      currentVersion: "0.0.0",
      reasonCode: "custom_home",
    });
    expect(runner).not.toHaveBeenCalled();
  });

  it("builds only the fixed exact-version global install command", () => {
    const current = installation();
    const plan = buildGlobalInstallPlan({
      installation: current,
      target: { packageName: PUBLISHED_TUTTI_PACKAGE_NAME, version: exact("0.1.62") },
    });
    expect(plan).toMatchObject({
      executable: "/opt/npm/bin/npm",
      args: ["install", "--global", "@xfey/tenso@0.1.62", "--no-audit", "--no-fund"],
      shell: false,
      timeoutMs: 5 * 60 * 1_000,
    });
    expect(plan.args).not.toContain("--registry");

    expect(() =>
      buildGlobalInstallPlan({
        installation: current,
        target: {
          packageName: "attacker-package",
          version: exact("0.1.62"),
        } as unknown as PublishedPackageTarget,
      }),
    ).toThrow("target is invalid");
    expect(() =>
      buildGlobalInstallPlan({
        installation: current,
        target: {
          packageName: PUBLISHED_TUTTI_PACKAGE_NAME,
          version: "latest --registry evil" as PublishedPackageTarget["version"],
        },
      }),
    ).toThrow("newer exact version");
  });
});
