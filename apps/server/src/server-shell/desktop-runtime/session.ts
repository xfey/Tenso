import { randomUUID } from "node:crypto";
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

import type { ProjectId } from "@tutti/shared/ids";

import { inspectMachineProjects } from "../cli/machine-project-inspector.js";
import { readHostLocalPackageUpdateReadiness } from "../cli/local-control-client.js";
import type { LocalConsoleOperationCoordinator } from "../local-console/operation-coordinator.js";
import {
  inspectPackageUpdateHosts,
  type PackageUpdateHostReadiness,
} from "../local-console/package-update-service.js";
import {
  restorePackageUpdateHosts,
  stopPackageUpdateHost,
} from "../local-console/package-update-hosts.js";
import {
  tryAcquirePackageUpdateLock,
  recoverDesktopPackageUpdateLock,
  type PackageUpdateLockAcquisition,
} from "../local-console/package-update-lock.js";

export type DesktopResult = {
  status: "ready" | "blocked" | "stopped";
  reason?:
    | "host_busy"
    | "host_identity_unverified"
    | "console_busy"
    | "update_in_progress"
    | "recovery_required";
  running_projects?: number;
  busy_project_ids?: ProjectId[];
  restore_failed?: number;
};

export function readDesktopRestoreSet(tuttiHome: string): ProjectId[] {
  const path = join(tuttiHome, "desktop", "session.json");
  if (!existsSync(path)) return [];
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("desktop_record_invalid");
  const record = value as Record<string, unknown>;
  if (
    record.schema_version !== 1 ||
    Object.keys(record).sort().join() !== "restore_project_ids,schema_version" ||
    !Array.isArray(record.restore_project_ids) ||
    record.restore_project_ids.length > 10000 ||
    !record.restore_project_ids.every(
      (id) => typeof id === "string" && /^prj_[0-9A-HJKMNP-TV-Z]{26}$/u.test(id),
    )
  ) {
    throw new Error("desktop_record_invalid");
  }
  return [...new Set(record.restore_project_ids)] as ProjectId[];
}

export function writeDesktopRestoreSet(tuttiHome: string, ids: readonly ProjectId[]): void {
  const path = join(tuttiHome, "desktop", "session.json");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(
      temporary,
      JSON.stringify({ schema_version: 1, restore_project_ids: [...new Set(ids)] }) + "\n",
      { mode: 0o600, flag: "wx" },
    );
    renameSync(temporary, path);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

type DesktopSessionOptions = {
  tuttiHome: string;
  env: NodeJS.ProcessEnv;
  operations: LocalConsoleOperationCoordinator;
  inspect?: () => Promise<PackageUpdateHostReadiness>;
  stop?: typeof stopPackageUpdateHost;
  restore?: typeof restorePackageUpdateHosts;
  acquireLock?: () => PackageUpdateLockAcquisition;
};

export class DesktopSessionService {
  readonly #options: DesktopSessionOptions;
  #release: (() => void) | undefined;
  #stopped = false;
  #restoring: Promise<void> | undefined;
  #restoreQueue: ProjectId[] = [];
  #activeRestores = new Set<ProjectId>();
  #busyProjects: ProjectId[] = [];
  constructor(options: DesktopSessionOptions) {
    this.#options = options;
  }

  async #inspect(): Promise<PackageUpdateHostReadiness> {
    this.#busyProjects = [];
    if (this.#options.inspect) return this.#options.inspect();
    return inspectPackageUpdateHosts({
      projects: await inspectMachineProjects({ tuttiHome: this.#options.tuttiHome }),
      readReadiness: async (project) => {
        const readiness =
          project.endpoint.kind === "valid"
            ? await readHostLocalPackageUpdateReadiness({ endpoint: project.endpoint.record })
            : "unsupported";
        if (readiness === "busy") this.#busyProjects.push(project.project_id);
        return readiness;
      },
    });
  }

  async status(): Promise<DesktopResult> {
    if (this.#stopped) return { status: "stopped" };
    if (this.#options.operations.state() !== "idle")
      return { status: "blocked", reason: "console_busy" };
    const result = await this.#inspect();
    return result.status === "ready"
      ? { status: "ready", running_projects: result.restore_project_ids.length }
      : {
          status: "blocked",
          reason: result.reason_code,
          ...(this.#busyProjects.length ? { busy_project_ids: this.#busyProjects.sort() } : {}),
        };
  }

  #acquire(background = false): DesktopResult | null {
    const operation = background
      ? this.#options.operations.tryBeginBackgroundRestore()
      : this.#options.operations.tryBeginPackageUpdate();
    if (!operation) return { status: "blocked", reason: "console_busy" };
    let lock: PackageUpdateLockAcquisition;
    try {
      recoverDesktopPackageUpdateLock(this.#options.tuttiHome);
      lock =
        this.#options.acquireLock?.() ??
        tryAcquirePackageUpdateLock({ tuttiHome: this.#options.tuttiHome, purpose: "desktop" });
    } catch {
      operation.release();
      return { status: "blocked", reason: "recovery_required" };
    }
    if (lock.status !== "acquired") {
      operation.release();
      return {
        status: "blocked",
        reason: lock.status === "active" ? "update_in_progress" : "recovery_required",
      };
    }
    this.#release = () => {
      lock.lease.release();
      operation.release();
    };
    return null;
  }

  startBackgroundRestore(): DesktopResult {
    if (this.#restoring) return { status: "ready" };
    const blocked = this.#acquire(true);
    if (blocked) return blocked;
    let remaining: ProjectId[];
    try {
      remaining = readDesktopRestoreSet(this.#options.tuttiHome);
    } catch {
      this.dispose();
      return { status: "blocked", reason: "recovery_required" };
    }
    this.#restoreQueue = [...remaining];
    const worker = async () => {
      let projectId: ProjectId | undefined;
      while ((projectId = this.#restoreQueue.shift()) !== undefined) {
        const id = projectId;
        this.#activeRestores.add(id);
        try {
          await this.#options.operations.runBackgroundProjectOperation(id, async () => {
            const result = this.#options.operations.shouldSkipBackgroundRestore(id)
              ? { failed_project_ids: [] as ProjectId[] }
              : await this.#restore([id]);
            if (
              !result.failed_project_ids.includes(id) ||
              this.#options.operations.shouldSkipBackgroundRestore(id)
            ) {
              const next = remaining.filter((item) => item !== id);
              writeDesktopRestoreSet(this.#options.tuttiHome, next);
              remaining = next;
            }
          });
        } catch {
          // Keep this project's durable receipt; other projects can still recover.
        } finally {
          this.#activeRestores.delete(id);
        }
      }
    };
    // Limit simultaneous launches, but never make an unrelated ready project wait.
    this.#restoring = Promise.allSettled([worker(), worker()])
      .then(() => undefined)
      .finally(() => {
        this.#restoring = undefined;
        this.dispose();
      });
    return { status: "ready" };
  }

  projectRestoreState(projectId: string): "queued" | "restoring" | undefined {
    if (this.#activeRestores.has(projectId as ProjectId)) return "restoring";
    if (this.#restoreQueue.includes(projectId as ProjectId)) return "queued";
    return undefined;
  }

  prioritizeRestore(projectId: string): void {
    const index = this.#restoreQueue.indexOf(projectId as ProjectId);
    if (index > 0) this.#restoreQueue.unshift(...this.#restoreQueue.splice(index, 1));
  }

  async restore(): Promise<DesktopResult> {
    const blocked = this.#acquire();
    if (blocked) return blocked;
    try {
      const ids = readDesktopRestoreSet(this.#options.tuttiHome);
      const result = await this.#restore(ids);
      writeDesktopRestoreSet(this.#options.tuttiHome, result.failed_project_ids);
      return { status: "ready", restore_failed: result.failed_project_ids.length };
    } finally {
      this.dispose();
    }
  }

  #restore(projectIds: readonly ProjectId[]) {
    return (this.#options.restore ?? restorePackageUpdateHosts)({
      tuttiHome: this.#options.tuttiHome,
      projectIds,
      env: this.#options.env,
    });
  }

  async prepareExit(): Promise<DesktopResult> {
    if (this.#stopped) return { status: "stopped" };
    const blocked = this.#acquire();
    if (blocked) return blocked;
    const stopped: ProjectId[] = [];
    let previous: ProjectId[];
    let recoveryWritten = false;
    try {
      const readiness = await this.#inspect();
      if (readiness.status === "blocked")
        return {
          status: "blocked",
          reason: readiness.reason_code,
          ...(this.#busyProjects.length ? { busy_project_ids: this.#busyProjects.sort() } : {}),
        };
      try {
        previous = readDesktopRestoreSet(this.#options.tuttiHome);
      } catch {
        return { status: "blocked", reason: "recovery_required" };
      }
      // Persist before stopping the first Host, so a crash can restore partial progress.
      writeDesktopRestoreSet(this.#options.tuttiHome, [
        ...previous,
        ...readiness.restore_project_ids,
      ]);
      recoveryWritten = true;
      for (const projectId of readiness.restore_project_ids) {
        const result = await (this.#options.stop ?? stopPackageUpdateHost)({
          tuttiHome: this.#options.tuttiHome,
          projectId,
        });
        if (result !== "stopped") {
          // A rejected response may follow an accepted shutdown whose response was lost.
          // Reconcile the attempted Host as well; restore skips verified running Hosts.
          const restored = await this.#restore([...stopped, projectId]);
          writeDesktopRestoreSet(this.#options.tuttiHome, [
            ...previous,
            ...restored.failed_project_ids,
          ]);
          return {
            status: "blocked",
            reason: result,
            ...(result === "host_busy" ? { busy_project_ids: [projectId] } : {}),
            restore_failed: restored.failed_project_ids.length,
          };
        }
        stopped.push(projectId);
      }
      this.#stopped = true;
      // Hold both leases until Console closes, preventing a new Launch during quit/update.
      return { status: "stopped" };
    } catch {
      if (!recoveryWritten) return { status: "blocked", reason: "recovery_required" };
      const restored = await this.#restore(readDesktopRestoreSet(this.#options.tuttiHome));
      writeDesktopRestoreSet(this.#options.tuttiHome, restored.failed_project_ids);
      return {
        status: "blocked",
        reason: "recovery_required",
        restore_failed: restored.failed_project_ids.length,
      };
    } finally {
      if (!this.#stopped) this.dispose();
    }
  }

  async close(): Promise<void> {
    await this.#restoring;
    this.dispose();
  }

  dispose(): void {
    this.#release?.();
    this.#release = undefined;
  }
}
