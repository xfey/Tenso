import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createProjectId, type ProjectId } from "@tutti/shared/ids";

import type { MachineProjectInspection } from "../cli/machine-project-inspector.js";
import type { MachineProjectBindingRecord } from "../cli/machine-local.js";
import type { MachineRuntimeEndpointRecord } from "../cli/machine-local.js";
import {
  PUBLISHED_TUTTI_PACKAGE_NAME,
  parseExactSemver,
  type GlobalPackageInstallation,
  type PackageUpdateDiscovery,
} from "../package-installation/index.js";
import { LocalConsoleOperationCoordinator } from "./operation-coordinator.js";
import type { PackageUpdateLockInspection } from "./package-update-lock.js";
import type { PackageUpdateRuntimeRecordRead } from "./package-update-record.js";
import {
  inspectPackageUpdateHosts,
  LocalConsolePackageUpdateService,
} from "./package-update-service.js";

const roots: string[] = [];

function temporaryHome(): string {
  const root = mkdtempSync(join(tmpdir(), "tutti-package-update-service-"));
  roots.push(root);
  return root;
}

function exact(value: string) {
  const parsed = parseExactSemver(value);
  if (parsed === null) {
    throw new Error(`Invalid test SemVer: ${value}`);
  }
  return parsed;
}

function installation(): GlobalPackageInstallation {
  return {
    packageName: PUBLISHED_TUTTI_PACKAGE_NAME,
    currentVersion: exact("0.1.61"),
    packageRoot: "/opt/npm/lib/node_modules/@xfey/tenso",
    globalRoot: "/opt/npm/lib/node_modules",
    npmExecutable: "/opt/npm/bin/npm",
    nodeExecutable: "/opt/npm/bin/node",
    npmEnvironment: { PATH: "/opt/npm/bin" },
  };
}

function endpoint(projectId: ProjectId): MachineRuntimeEndpointRecord {
  return {
    project_id: projectId,
    pid: 123,
    base_url: "http://127.0.0.1:4371",
    token: `token-${projectId}`,
    workspace_root: `/workspace/${projectId}`,
    updated_at: "2026-08-11T00:00:00.000Z",
  };
}

function binding(projectId: ProjectId): MachineProjectBindingRecord {
  return {
    project_id: projectId,
    surface_profile: { kind: "standalone", version: 1 },
    workspace_root: `/workspace/${projectId}`,
    local_store_root: `/state/${projectId}`,
    updated_at: "2026-08-11T00:00:00.000Z",
  };
}

function runningProject(
  options: {
    projectId?: ProjectId;
    identityVerified?: boolean;
  } = {},
): MachineProjectInspection {
  const projectId = options.projectId ?? createProjectId();
  return {
    project_id: projectId,
    binding: { kind: "valid", record: binding(projectId) },
    endpoint: { kind: "valid", record: endpoint(projectId) },
    workspace: { kind: "matching" },
    workspace_root: `/workspace/${projectId}`,
    normalized_workspace_root: `/workspace/${projectId}`,
    display_name: "Test",
    host: {
      kind: "running",
      identity_verified: options.identityVerified ?? true,
      version: "0.1.61",
    },
    relay: "connected",
  };
}

function stoppedProject(): MachineProjectInspection {
  const projectId = createProjectId();
  return {
    project_id: projectId,
    binding: { kind: "valid", record: binding(projectId) },
    endpoint: { kind: "missing" },
    workspace: { kind: "matching" },
    workspace_root: `/workspace/${projectId}`,
    normalized_workspace_root: `/workspace/${projectId}`,
    display_name: "Stopped",
    host: { kind: "stopped" },
    relay: "unknown",
  };
}

function unavailableProject(): MachineProjectInspection {
  const project = runningProject();
  return {
    ...project,
    workspace: { kind: "missing" },
    display_name: "Unavailable",
  };
}

function updateAvailable(): PackageUpdateDiscovery {
  return {
    status: "update_available",
    currentVersion: "0.1.61",
    latestVersion: "0.1.62",
    target: { packageName: PUBLISHED_TUTTI_PACKAGE_NAME, version: exact("0.1.62") },
  };
}

function service(options: {
  tuttiHome?: string;
  operations?: LocalConsoleOperationCoordinator;
  projects?: MachineProjectInspection[];
  readReadiness?: (project: MachineProjectInspection) => Promise<"ready" | "busy" | "unsupported">;
  discover?: () => Promise<PackageUpdateDiscovery>;
  inspectLock?: () => PackageUpdateLockInspection;
  readRecord?: () => PackageUpdateRuntimeRecordRead;
  currentVersion?: string;
  clearFailedRecord?: (
    record: Extract<PackageUpdateRuntimeRecordRead, { status: "valid" }>["record"],
  ) => boolean;
}) {
  const currentInstallation = installation();
  return new LocalConsolePackageUpdateService({
    tuttiHome: options.tuttiHome ?? temporaryHome(),
    currentVersion: options.currentVersion ?? "0.1.61",
    ...(options.operations === undefined ? {} : { operations: options.operations }),
    resolveInstallation: () => ({ status: "eligible", installation: currentInstallation }),
    discover: options.discover ?? (() => Promise.resolve(updateAvailable())),
    inspectProjects: () => Promise.resolve(options.projects ?? []),
    readReadiness: options.readReadiness ?? (() => Promise.resolve("ready")),
    ...(options.inspectLock === undefined ? {} : { inspectLock: options.inspectLock }),
    ...(options.readRecord === undefined ? {} : { readRecord: options.readRecord }),
    ...(options.clearFailedRecord === undefined
      ? {}
      : { clearFailedRecord: options.clearFailedRecord }),
  });
}

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("package update Host readiness", () => {
  it("records only verified running and ready Hosts for restore", async () => {
    const first = runningProject();
    const second = runningProject();
    const unavailable = unavailableProject();
    const readReadiness = vi.fn(() => Promise.resolve<"ready">("ready"));
    await expect(
      inspectPackageUpdateHosts({
        projects: [stoppedProject(), unavailable, first, second],
        readReadiness,
      }),
    ).resolves.toEqual({
      status: "ready",
      restore_project_ids: [first.project_id, second.project_id].sort(),
    });
    expect(readReadiness).toHaveBeenCalledTimes(2);
  });

  it("blocks for active background work and unverified managed Hosts", async () => {
    const activeScratchpad = runningProject();
    await expect(
      inspectPackageUpdateHosts({
        projects: [activeScratchpad],
        readReadiness: () => Promise.resolve("busy"),
      }),
    ).resolves.toEqual({ status: "blocked", reason_code: "host_busy" });

    await expect(
      inspectPackageUpdateHosts({
        projects: [runningProject()],
        readReadiness: () => Promise.resolve("unsupported"),
      }),
    ).resolves.toEqual({ status: "blocked", reason_code: "host_identity_unverified" });

    await expect(
      inspectPackageUpdateHosts({
        projects: [runningProject({ identityVerified: false }), activeScratchpad],
        readReadiness: () => Promise.resolve("busy"),
      }),
    ).resolves.toEqual({ status: "blocked", reason_code: "host_identity_unverified" });
  });
});

describe("Local Console package update status", () => {
  it("is ready only after installation, target, Console, and Host gates pass", async () => {
    const result = await service({}).getStatus();
    expect(result).toEqual({
      current_version: "0.1.61",
      latest_version: "0.1.62",
      status: "ready",
      can_update: true,
    });
  });

  it("reports Console work without losing the verified latest version", async () => {
    const operations = new LocalConsoleOperationCoordinator();
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const operation = operations.runProjectOperation(async () => await hold);
    const updater = service({ operations });
    expect(await updater.getStatus()).toEqual({
      current_version: "0.1.61",
      latest_version: "0.1.62",
      status: "blocked",
      can_update: false,
      reason_code: "console_busy",
    });
    release();
    await operation;
  });

  it("rechecks Host readiness inside the update lock", async () => {
    const project = runningProject();
    let readiness: "ready" | "busy" = "ready";
    const updater = service({
      projects: [project],
      readReadiness: () => Promise.resolve(readiness),
    });
    expect((await updater.getStatus()).can_update).toBe(true);

    readiness = "busy";
    const begin = await updater.beginUpdate();
    expect(begin).toEqual({
      status: "blocked",
      update: {
        current_version: "0.1.61",
        latest_version: "0.1.62",
        status: "blocked",
        can_update: false,
        reason_code: "host_busy",
      },
    });
  });

  it("holds one machine lock and Console lease across update preparation", async () => {
    const tuttiHome = temporaryHome();
    const operations = new LocalConsoleOperationCoordinator();
    const firstService = service({ tuttiHome, operations });
    const secondService = service({ tuttiHome, operations });
    const first = await firstService.beginUpdate();
    expect(first.status).toBe("ready");
    expect(operations.state()).toBe("package_update");

    const second = await secondService.beginUpdate();
    expect(second).toEqual({
      status: "blocked",
      update: {
        current_version: "0.1.61",
        status: "blocked",
        can_update: false,
        reason_code: "update_in_progress",
      },
    });
    if (first.status === "ready") {
      first.preparation.lease.release();
    }
    expect(operations.state()).toBe("idle");
  });

  it("keeps the Console mutation gate closed after ownership moves to the worker", async () => {
    const tuttiHome = temporaryHome();
    const operations = new LocalConsoleOperationCoordinator();
    const updater = service({ tuttiHome, operations });
    const begin = await updater.beginUpdate();
    expect(begin.status).toBe("ready");
    if (begin.status === "ready") {
      begin.preparation.lease.handoffTo(process.pid);
      begin.preparation.lease.release();
    }
    expect(operations.state()).toBe("package_update");
  });

  it("projects active runtime phases without querying the registry", async () => {
    const discover = vi.fn<() => Promise<PackageUpdateDiscovery>>(() =>
      Promise.resolve(updateAvailable()),
    );
    const updater = service({
      discover,
      inspectLock: () => ({ status: "active" }),
      readRecord: () => ({
        status: "valid",
        record: {
          schema_version: 1,
          source_version: "0.1.61",
          target_version: "0.1.62",
          phase: "installing",
          restore_project_ids: [],
          updater_pid: 321,
          started_at: "2026-08-11T00:00:00.000Z",
          updated_at: "2026-08-11T00:01:00.000Z",
        },
      }),
    });

    await expect(updater.getStatus()).resolves.toEqual({
      current_version: "0.1.61",
      latest_version: "0.1.62",
      status: "updating",
      can_update: false,
      phase: "installing",
    });
    expect(discover).not.toHaveBeenCalled();
  });

  it("requires recovery for invalid, stale, or version-mismatched transactions", async () => {
    await expect(
      service({ readRecord: () => ({ status: "invalid" }) }).getStatus(),
    ).resolves.toMatchObject({ status: "blocked", reason_code: "update_recovery_required" });

    await expect(
      service({
        inspectLock: () => ({ status: "recovery_required" }),
        readRecord: () => ({
          status: "valid",
          record: {
            schema_version: 1,
            source_version: "0.1.61",
            target_version: "0.1.62",
            phase: "stopping_hosts",
            restore_project_ids: [],
            updater_pid: 321,
            started_at: "2026-08-11T00:00:00.000Z",
            updated_at: "2026-08-11T00:01:00.000Z",
          },
        }),
      }).getStatus(),
    ).resolves.toMatchObject({ status: "blocked", reason_code: "update_recovery_required" });

    await expect(
      service({
        readRecord: () => ({
          status: "valid",
          record: {
            schema_version: 1,
            source_version: "0.1.59",
            target_version: "0.1.60",
            phase: "failed",
            restore_project_ids: [],
            updater_pid: 321,
            started_at: "2026-08-11T00:00:00.000Z",
            updated_at: "2026-08-11T00:01:00.000Z",
          },
        }),
      }).getStatus(),
    ).resolves.toMatchObject({ status: "blocked", reason_code: "update_recovery_required" });
  });

  it("projects stable failure and completed restore outcomes", async () => {
    const failedRecord = {
      schema_version: 1 as const,
      source_version: "0.1.61",
      target_version: "0.1.62",
      restore_project_ids: [],
      updater_pid: 321,
      started_at: "2026-08-11T00:00:00.000Z",
      updated_at: "2026-08-11T00:01:00.000Z",
    };
    await expect(
      service({
        readRecord: () => ({
          status: "valid",
          record: {
            ...failedRecord,
            phase: "failed",
            failure_reason_code: "npm_install_failed",
          },
        }),
      }).getStatus(),
    ).resolves.toEqual({
      current_version: "0.1.61",
      latest_version: "0.1.62",
      status: "failed",
      can_update: false,
      reason_code: "npm_install_failed",
    });

    const completed = service({
      currentVersion: "0.1.62",
      inspectLock: () => ({ status: "unlocked" }),
      readRecord: () => ({
        status: "valid",
        record: {
          ...failedRecord,
          phase: "restarting",
          restart_failure_count: 2,
        },
      }),
    });
    await expect(completed.getStatus()).resolves.toEqual({
      current_version: "0.1.62",
      latest_version: "0.1.62",
      status: "failed",
      can_update: false,
      reason_code: "host_restore_failed",
    });
  });

  it("clears a settled failure only on an explicit refresh before reevaluating", async () => {
    const clearFailedRecord = vi.fn(() => true);
    const updater = service({
      inspectLock: () => ({ status: "unlocked" }),
      clearFailedRecord,
      readRecord: () => ({
        status: "valid",
        record: {
          schema_version: 1,
          source_version: "0.1.61",
          target_version: "0.1.62",
          phase: "failed",
          restore_project_ids: [],
          updater_pid: 321,
          started_at: "2026-08-11T00:00:00.000Z",
          updated_at: "2026-08-11T00:01:00.000Z",
          failure_reason_code: "npm_install_failed",
        },
      }),
    });
    await expect(updater.getStatus()).resolves.toMatchObject({
      status: "failed",
      reason_code: "npm_install_failed",
    });
    expect(clearFailedRecord).not.toHaveBeenCalled();
    await expect(updater.getStatus({ refresh: true })).resolves.toMatchObject({
      status: "ready",
      can_update: true,
    });
    expect(clearFailedRecord).toHaveBeenCalledTimes(1);
  });
});
