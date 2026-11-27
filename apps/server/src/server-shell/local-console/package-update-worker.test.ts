import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createProjectId, type ProjectId } from "@tutti/shared/ids";

import {
  PUBLISHED_TUTTI_PACKAGE_NAME,
  parseExactSemver,
  type PackageCommandRunner,
} from "../package-installation/index.js";
import { readCliPackageIdentity } from "../cli/version.js";
import { PackageUpdateLogger } from "./package-update-log.js";
import type { PackageUpdateRuntimeRecord } from "./package-update-record.js";
import {
  createPackageUpdateWorkerInput,
  parsePackageUpdateWorkerInput,
  runPackageUpdateWorker,
  verifyPackageUpdatePostInstall,
  type PackageUpdateWorkerDependencies,
} from "./package-update-worker.js";

const roots: string[] = [];

function exact(value: string) {
  const parsed = parseExactSemver(value);
  if (parsed === null) {
    throw new Error(`Invalid test SemVer: ${value}`);
  }
  return parsed;
}

function fixture(projectIds: ProjectId[] = [createProjectId(), createProjectId()]) {
  const tuttiHome = mkdtempSync(join(tmpdir(), "tutti-package-update-worker-"));
  roots.push(tuttiHome);
  const input = createPackageUpdateWorkerInput({
    tuttiHome,
    cliEntrypoint: "/opt/npm/bin/tenso",
    installation: {
      packageName: PUBLISHED_TUTTI_PACKAGE_NAME,
      currentVersion: exact("0.1.61"),
      packageRoot: "/opt/npm/lib/node_modules/@xfey/tenso",
      globalRoot: "/opt/npm/lib/node_modules",
      npmExecutable: "/opt/npm/bin/npm",
      nodeExecutable: "/opt/npm/bin/node",
      npmEnvironment: { PATH: "/opt/npm/bin" },
    },
    target: { packageName: PUBLISHED_TUTTI_PACKAGE_NAME, version: exact("0.1.62") },
    restoreProjectIds: projectIds,
    completionEnvironment: { PATH: "/opt/npm/bin", TUTTI_HOME: tuttiHome },
  });
  const records: PackageUpdateRuntimeRecord[] = [];
  const releases: number[] = [];
  const restored: ProjectId[][] = [];
  const completions: PackageUpdateRuntimeRecord[] = [];
  const commandRunner = vi.fn<PackageCommandRunner>(() =>
    Promise.resolve({ status: 0, stdout: "updated", stderr: "" }),
  );
  const dependencies: PackageUpdateWorkerDependencies = {
    now: () => new Date("2026-08-11T00:00:00.000Z"),
    logger: new PackageUpdateLogger({ tuttiHome }),
    commandRunner,
    stopHost: () => Promise.resolve("stopped" as const),
    restoreHosts: (ids: readonly ProjectId[]) => {
      restored.push([...ids]);
      return Promise.resolve({ restored_project_ids: [...ids], failed_project_ids: [] });
    },
    verifyPostInstall: () => Promise.resolve(true),
    startCompletion: (_input: typeof input, record: PackageUpdateRuntimeRecord) => {
      completions.push(record);
      return Promise.resolve();
    },
    releaseLock: () => {
      releases.push(1);
      return true;
    },
    writeRecord: (record: PackageUpdateRuntimeRecord) => {
      records.push(record);
    },
    updateRecord: (
      record: PackageUpdateRuntimeRecord,
      options: {
        phase: PackageUpdateRuntimeRecord["phase"];
        failureReasonCode?: string;
        restartFailureCount?: number;
      },
    ) => {
      const updated: PackageUpdateRuntimeRecord = {
        ...record,
        phase: options.phase,
        ...(options.failureReasonCode === undefined
          ? {}
          : { failure_reason_code: options.failureReasonCode }),
        ...(options.restartFailureCount === undefined
          ? {}
          : { restart_failure_count: options.restartFailureCount }),
      };
      records.push(updated);
      return updated;
    },
  };
  return {
    input,
    projectIds,
    records,
    releases,
    restored,
    completions,
    commandRunner,
    dependencies,
  };
}

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("package update worker", () => {
  it("strictly parses only default-Home internal input without secret environment fields", () => {
    const defaultHome = mkdtempSync(join(tmpdir(), "tutti-package-update-input-"));
    roots.push(defaultHome);
    const globalRoot = join(defaultHome, "prefix", "lib", "node_modules");
    const packageRoot = join(globalRoot, "@xfey", "tenso");
    mkdirSync(packageRoot, { recursive: true });
    const value = createPackageUpdateWorkerInput({
      tuttiHome: defaultHome,
      cliEntrypoint: join(defaultHome, "prefix", "bin", "tenso"),
      installation: {
        packageName: PUBLISHED_TUTTI_PACKAGE_NAME,
        currentVersion: exact("0.1.61"),
        packageRoot,
        globalRoot,
        npmExecutable: join(defaultHome, "prefix", "bin", "npm"),
        nodeExecutable: join(defaultHome, "prefix", "bin", "node"),
        npmEnvironment: { PATH: join(defaultHome, "prefix", "bin") },
      },
      target: { packageName: PUBLISHED_TUTTI_PACKAGE_NAME, version: exact("0.1.62") },
      restoreProjectIds: [createProjectId()],
      completionEnvironment: { TUTTI_HOME: defaultHome, PATH: "/usr/bin:/bin" },
    });
    expect(parsePackageUpdateWorkerInput(value, { defaultTuttiHome: defaultHome })).toEqual(value);
    expect(
      parsePackageUpdateWorkerInput(
        {
          ...value,
          completion_environment: {
            ...value.completion_environment,
            OPENAI_API_KEY: "sk-proj-example-secret",
          },
        },
        { defaultTuttiHome: defaultHome },
      ),
    ).toBeNull();
    expect(
      parsePackageUpdateWorkerInput(
        { ...value, target: { packageName: "attacker", version: "0.1.62" } },
        { defaultTuttiHome: defaultHome },
      ),
    ).toBeNull();
  });

  it("stops every recorded Host, installs the exact target, verifies, and hands off", async () => {
    const test = fixture();
    const stopped: ProjectId[] = [];
    test.dependencies.stopHost = (projectId) => {
      stopped.push(projectId);
      return Promise.resolve("stopped");
    };

    await expect(runPackageUpdateWorker(test.input, test.dependencies)).resolves.toEqual({
      status: "handed_off",
    });
    expect(stopped).toEqual(test.projectIds.sort());
    expect(test.records.map((record) => record.phase)).toEqual([
      "preparing",
      "stopping_hosts",
      "installing",
      "restarting",
    ]);
    expect(test.commandRunner).toHaveBeenCalledTimes(1);
    expect(test.commandRunner.mock.calls[0]?.[0]).toMatchObject({
      executable: "/opt/npm/bin/npm",
      args: ["install", "--global", "@xfey/tenso@0.1.62", "--no-audit", "--no-fund"],
      shell: false,
    });
    expect(test.completions).toHaveLength(1);
    expect(test.releases).toHaveLength(0);
  });

  it("verifies the installed package identity, entrypoint, and CLI version", async () => {
    const identity = readCliPackageIdentity();
    const tuttiHome = mkdtempSync(join(tmpdir(), "tutti-package-update-verification-"));
    roots.push(tuttiHome);
    const input = createPackageUpdateWorkerInput({
      tuttiHome,
      cliEntrypoint: fileURLToPath(import.meta.url),
      installation: {
        packageName: PUBLISHED_TUTTI_PACKAGE_NAME,
        currentVersion: exact("0.0.1"),
        packageRoot: identity.root,
        globalRoot: identity.root,
        npmExecutable: "/opt/npm/bin/npm",
        nodeExecutable: process.execPath,
        npmEnvironment: { PATH: "/usr/bin:/bin" },
      },
      target: {
        packageName: PUBLISHED_TUTTI_PACKAGE_NAME,
        version: exact(identity.version),
      },
      restoreProjectIds: [],
      completionEnvironment: { PATH: "/usr/bin:/bin", TUTTI_HOME: tuttiHome },
    });
    const runner = vi.fn<PackageCommandRunner>(() =>
      Promise.resolve({ status: 0, stdout: `${identity.version}\n`, stderr: "" }),
    );

    const readIdentity = () => ({ ...identity, name: PUBLISHED_TUTTI_PACKAGE_NAME });
    await expect(verifyPackageUpdatePostInstall(input, runner, readIdentity)).resolves.toBe(true);
    await expect(
      verifyPackageUpdatePostInstall(
        { ...input, cli_entrypoint: join(tuttiHome, "missing-tutti") },
        runner,
        readIdentity,
      ),
    ).resolves.toBe(false);
    expect(runner).toHaveBeenCalledTimes(1);
    expect(runner.mock.calls[0]?.[0]).toMatchObject({
      executable: process.execPath,
      args: [fileURLToPath(import.meta.url), "--version"],
      shell: false,
    });
  });

  it("aborts before npm and restores only Hosts already stopped when readiness changes", async () => {
    const test = fixture();
    let index = 0;
    test.dependencies.stopHost = () =>
      Promise.resolve(index++ === 0 ? ("stopped" as const) : ("host_busy" as const));

    await expect(runPackageUpdateWorker(test.input, test.dependencies)).resolves.toEqual({
      status: "failed",
      reason_code: "host_busy",
      restart_failure_count: 0,
    });
    expect(test.commandRunner).not.toHaveBeenCalled();
    expect(test.restored).toEqual([[test.input.restore_project_ids[0]]]);
    expect(test.records.at(-1)).toMatchObject({
      phase: "failed",
      failure_reason_code: "host_busy",
    });
    expect(test.releases).toHaveLength(1);
  });

  it("restores stopped Hosts when npm or post-install validation fails", async () => {
    const npmFailure = fixture();
    npmFailure.dependencies.commandRunner = () =>
      Promise.resolve({ status: 1, stdout: "", stderr: "permission denied" });
    await expect(
      runPackageUpdateWorker(npmFailure.input, npmFailure.dependencies),
    ).resolves.toMatchObject({ status: "failed", reason_code: "npm_install_failed" });
    expect(npmFailure.restored).toEqual([npmFailure.input.restore_project_ids]);

    const mismatch = fixture();
    mismatch.dependencies.verifyPostInstall = () => Promise.resolve(false);
    await expect(
      runPackageUpdateWorker(mismatch.input, mismatch.dependencies),
    ).resolves.toMatchObject({
      status: "failed",
      reason_code: "post_install_validation_failed",
    });
    expect(mismatch.restored).toEqual([mismatch.input.restore_project_ids]);
  });

  it("retains restart failure count when source-package recovery is partial", async () => {
    const test = fixture();
    test.dependencies.commandRunner = () =>
      Promise.resolve({ status: 1, stdout: "", stderr: "failed" });
    test.dependencies.restoreHosts = (ids) =>
      Promise.resolve({
        restored_project_ids: [ids[0] as ProjectId],
        failed_project_ids: [ids[1] as ProjectId],
      });
    await expect(runPackageUpdateWorker(test.input, test.dependencies)).resolves.toEqual({
      status: "failed",
      reason_code: "npm_install_failed",
      restart_failure_count: 1,
    });
    expect(test.records.at(-1)).toMatchObject({ restart_failure_count: 1 });
  });

  it("classifies unexpected worker errors and still restores the stopped Host set", async () => {
    const test = fixture();
    test.dependencies.commandRunner = () => Promise.reject(new Error("spawn failed"));

    await expect(runPackageUpdateWorker(test.input, test.dependencies)).resolves.toEqual({
      status: "failed",
      reason_code: "worker_crashed",
      restart_failure_count: 0,
    });
    expect(test.restored).toEqual([test.input.restore_project_ids]);
    expect(test.records.at(-1)).toMatchObject({
      phase: "failed",
      failure_reason_code: "worker_crashed",
    });
    expect(test.releases).toHaveLength(1);
  });
});
