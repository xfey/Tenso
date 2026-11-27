import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { CliPackageIdentity } from "../cli/version.js";
import type { PackageCommandPlan, SyncPackageCommandRunner } from "./command.js";
import { collectNpmExecutableCandidates } from "./command.js";
import { resolveGlobalPackageInstallation } from "./installation.js";

const roots: string[] = [];

type Fixture = ReturnType<typeof createFixture>;

function executable(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "#!/bin/sh\n", "utf8");
  chmodSync(path, 0o755);
}

function createFixture(options: { standardPrefix?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "tutti-package-installation-"));
  roots.push(root);
  const prefix = join(root, "prefix");
  const globalRoot = options.standardPrefix
    ? join(prefix, "lib", "node_modules")
    : join(root, "global", "node_modules");
  const packageRoot = join(globalRoot, "@xfey", "tenso");
  const defaultHome = join(root, "home", ".tutti");
  const nodeExecutable = join(root, "node", "bin", "node");
  const npmExecutable = options.standardPrefix
    ? join(prefix, "bin", "npm")
    : join(root, "npm", "bin", "npm");
  mkdirSync(packageRoot, { recursive: true });
  mkdirSync(defaultHome, { recursive: true });
  executable(nodeExecutable);
  executable(npmExecutable);
  const packageIdentity: CliPackageIdentity = {
    name: "@xfey/tenso",
    version: "0.1.61",
    root: packageRoot,
  };
  const plans: PackageCommandPlan[] = [];
  const runner: SyncPackageCommandRunner = (plan) => {
    plans.push(plan);
    if (plan.args[0] === "root") {
      return { status: 0, stdout: `${globalRoot}\n`, stderr: "" };
    }
    return { status: 0, stdout: "11.8.0\n", stderr: "" };
  };
  return {
    root,
    prefix,
    globalRoot,
    packageRoot,
    defaultHome,
    nodeExecutable,
    npmExecutable,
    packageIdentity,
    plans,
    runner,
  };
}

function resolveFixture(
  fixture: Fixture,
  options: {
    env?: NodeJS.ProcessEnv;
    packageIdentity?: CliPackageIdentity;
    runner?: SyncPackageCommandRunner;
    tuttiHome?: string;
    nodeVersion?: string;
    pathWritable?: (path: string) => boolean;
  } = {},
) {
  return resolveGlobalPackageInstallation({
    packageIdentity: options.packageIdentity ?? fixture.packageIdentity,
    tuttiHome: options.tuttiHome ?? fixture.defaultHome,
    defaultTuttiHome: fixture.defaultHome,
    env: options.env ?? { PATH: dirname(fixture.npmExecutable), OPENAI_API_KEY: "not-inherited" },
    nodeExecutable: fixture.nodeExecutable,
    nodeVersion: options.nodeVersion ?? "v24.12.0",
    runner: options.runner ?? fixture.runner,
    ...(options.pathWritable === undefined ? {} : { pathWritable: options.pathWritable }),
  });
}

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("global Tenso package installation", () => {
  it("rejects the previous package identity without querying npm", () => {
    const fixture = createFixture();
    expect(
      resolveFixture(fixture, {
        packageIdentity: { ...fixture.packageIdentity, name: "@xfey/tutti" },
      }),
    ).toEqual({ status: "unavailable", reasonCode: "installation_not_global" });
    expect(fixture.plans).toHaveLength(0);
  });

  it("proves one exact global root with absolute no-shell npm commands", () => {
    const fixture = createFixture();
    const result = resolveFixture(fixture);

    expect(result).toMatchObject({
      status: "eligible",
      installation: {
        currentVersion: "0.1.61",
        globalRoot: fixture.globalRoot,
        npmExecutable: fixture.npmExecutable,
      },
    });
    expect(fixture.plans.map((plan) => plan.args)).toEqual([["root", "--global"], ["--version"]]);
    expect(fixture.plans.every((plan) => plan.shell === false)).toBe(true);
    expect(fixture.plans[0]?.env.PATH?.split(delimiter)[0]).toBe(dirname(fixture.nodeExecutable));
    expect(fixture.plans[0]?.env.OPENAI_API_KEY).toBeUndefined();
  });

  it("finds the package-prefix npm without an invocation PATH", () => {
    const fixture = createFixture({ standardPrefix: true });
    const candidates = collectNpmExecutableCandidates({
      env: {},
      nodeExecutable: fixture.nodeExecutable,
      packageRoot: fixture.packageRoot,
      packageName: "@xfey/tenso",
    });
    expect(candidates).toEqual([fixture.npmExecutable]);
    expect(resolveFixture(fixture, { env: {} }).status).toBe("eligible");
  });

  it("rejects source, local/npx, and symlink package identities", () => {
    const source = createFixture();
    expect(
      resolveFixture(source, {
        packageIdentity: { ...source.packageIdentity, name: "@tutti/server" },
      }),
    ).toEqual({ status: "unavailable", reasonCode: "installation_not_global" });
    expect(source.plans).toHaveLength(0);

    const local = createFixture();
    const localPackage = join(local.root, "npx", "node_modules", "@xfey", "tenso");
    mkdirSync(localPackage, { recursive: true });
    expect(
      resolveFixture(local, {
        packageIdentity: { ...local.packageIdentity, root: localPackage },
      }),
    ).toEqual({ status: "unavailable", reasonCode: "npm_global_root_mismatch" });

    const linked = createFixture();
    const linkedTarget = join(linked.root, "linked-target");
    mkdirSync(linkedTarget, { recursive: true });
    rmSync(linked.packageRoot, { recursive: true });
    symlinkSync(linkedTarget, linked.packageRoot, "dir");
    expect(
      resolveFixture(linked, {
        packageIdentity: { ...linked.packageIdentity, root: linkedTarget },
      }),
    ).toEqual({ status: "unavailable", reasonCode: "installation_not_global" });
  });

  it("uses only the npm candidate whose reported root owns the running package", () => {
    const fixture = createFixture();
    const wrongNpm = join(fixture.root, "wrong", "bin", "npm");
    executable(wrongNpm);
    const used: string[] = [];
    const runner: SyncPackageCommandRunner = (plan) => {
      used.push(plan.executable);
      if (plan.args[0] === "root") {
        return {
          status: 0,
          stdout:
            plan.executable === wrongNpm
              ? `${join(fixture.root, "wrong-global")}\n`
              : `${fixture.globalRoot}\n`,
          stderr: "",
        };
      }
      return { status: 0, stdout: "11.8.0\n", stderr: "" };
    };
    const result = resolveFixture(fixture, {
      env: { PATH: [dirname(wrongNpm), dirname(fixture.npmExecutable)].join(delimiter) },
      runner,
    });
    expect(result).toMatchObject({
      status: "eligible",
      installation: { npmExecutable: fixture.npmExecutable },
    });
    expect(used).toEqual([wrongNpm, fixture.npmExecutable, fixture.npmExecutable]);
  });

  it("classifies unavailable npm, root mismatch, custom Home, engines, and permissions", () => {
    const missing = createFixture();
    expect(resolveFixture(missing, { env: {} })).toEqual({
      status: "unavailable",
      reasonCode: "npm_unavailable",
    });

    const mismatch = createFixture();
    expect(
      resolveFixture(mismatch, {
        runner: (plan) =>
          plan.args[0] === "root"
            ? { status: 0, stdout: `${join(mismatch.root, "elsewhere")}\n`, stderr: "" }
            : { status: 0, stdout: "11.8.0\n", stderr: "" },
      }),
    ).toEqual({ status: "unavailable", reasonCode: "npm_global_root_mismatch" });

    const customHome = createFixture();
    expect(resolveFixture(customHome, { tuttiHome: join(customHome.root, "custom") })).toEqual({
      status: "unavailable",
      reasonCode: "custom_home",
    });

    const node = createFixture();
    expect(resolveFixture(node, { nodeVersion: "v22.0.0" })).toEqual({
      status: "unavailable",
      reasonCode: "npm_version_unsupported",
    });

    const npm = createFixture();
    expect(
      resolveFixture(npm, {
        runner: (plan) =>
          plan.args[0] === "root"
            ? { status: 0, stdout: `${npm.globalRoot}\n`, stderr: "" }
            : { status: 0, stdout: "10.9.0\n", stderr: "" },
      }),
    ).toEqual({ status: "unavailable", reasonCode: "npm_version_unsupported" });

    const readOnly = createFixture();
    expect(resolveFixture(readOnly, { pathWritable: () => false })).toEqual({
      status: "unavailable",
      reasonCode: "global_prefix_read_only",
    });
  });
});
