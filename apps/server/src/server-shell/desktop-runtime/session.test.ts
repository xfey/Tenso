import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProjectId, type ProjectId } from "@tutti/shared/ids";
import { LocalConsoleOperationCoordinator } from "../local-console/operation-coordinator.js";
import {
  inspectPackageUpdateLock,
  tryAcquirePackageUpdateLock,
} from "../local-console/package-update-lock.js";
import { DesktopSessionService, readDesktopRestoreSet, writeDesktopRestoreSet } from "./session.js";
import { parseDesktopRequest } from "./protocol.js";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});
function fixture() {
  const tuttiHome = mkdtempSync(join(tmpdir(), "tenso-desktop-"));
  homes.push(tuttiHome);
  const operations = new LocalConsoleOperationCoordinator();
  const ids = [createProjectId(), createProjectId()];
  const inspect = vi.fn(() =>
    Promise.resolve({ status: "ready" as const, restore_project_ids: ids }),
  );
  const stop = vi.fn(() => Promise.resolve("stopped" as const));
  const restore = vi.fn(({ projectIds }: { projectIds: readonly ProjectId[] }) =>
    Promise.resolve({
      restored_project_ids: [...projectIds],
      failed_project_ids: [] as ProjectId[],
    }),
  );
  const service = new DesktopSessionService({
    tuttiHome,
    env: {},
    operations,
    inspect,
    stop,
    restore,
  });
  return { tuttiHome, operations, ids, inspect, stop, restore, service };
}

describe("native desktop lifecycle", () => {
  it("recovers a dead desktop lock while preserving a pending npm update lock", async () => {
    const f = fixture();
    const dead = tryAcquirePackageUpdateLock({
      tuttiHome: f.tuttiHome,
      purpose: "desktop",
      pid: 2147483000,
    });
    expect(dead.status).toBe("acquired");
    expect(await f.service.restore()).toEqual({ status: "ready", restore_failed: 0 });
    const npm = tryAcquirePackageUpdateLock({ tuttiHome: f.tuttiHome, pid: 2147483000 });
    expect(npm.status).toBe("acquired");
    expect(await f.service.restore()).toMatchObject({ status: "blocked" });
    if (npm.status === "acquired") npm.lease.release();
  });
  it("records only the running restore set before shutdown and holds both locks until Console closes", async () => {
    const f = fixture();
    f.stop.mockImplementation(() => {
      expect(readDesktopRestoreSet(f.tuttiHome)).toEqual(f.ids);
      expect(inspectPackageUpdateLock({ tuttiHome: f.tuttiHome }).status).toBe("active");
      return Promise.resolve("stopped");
    });
    expect(await f.service.prepareExit()).toEqual({ status: "stopped" });
    expect(f.operations.state()).toBe("package_update");
    await expect(f.operations.runProjectOperation(() => Promise.resolve())).rejects.toThrow();
    expect(await f.service.prepareExit()).toEqual({ status: "stopped" });
    expect(f.stop).toHaveBeenCalledTimes(2);
    expect(statSync(join(f.tuttiHome, "desktop/session.json")).mode & 0o777).toBe(0o600);
    f.service.dispose();
    expect(f.operations.state()).toBe("idle");
    expect(inspectPackageUpdateLock({ tuttiHome: f.tuttiHome }).status).toBe("unlocked");
  });

  it("does not stop Hosts while a Console operation is pending", async () => {
    const f = fixture();
    let done!: () => void;
    const pending = f.operations.runProjectOperation(
      () =>
        new Promise<void>((resolve) => {
          done = resolve;
        }),
    );
    await Promise.resolve();
    expect(await f.service.prepareExit()).toEqual({ status: "blocked", reason: "console_busy" });
    expect(f.stop).not.toHaveBeenCalled();
    done();
    await pending;
  });

  it("restores partially stopped services when a later Host becomes busy", async () => {
    const f = fixture();
    const stop = vi.fn().mockResolvedValueOnce("stopped").mockResolvedValueOnce("host_busy");
    const service = new DesktopSessionService({
      tuttiHome: f.tuttiHome,
      env: {},
      operations: f.operations,
      inspect: f.inspect,
      stop,
      restore: f.restore,
    });
    expect(await service.prepareExit()).toMatchObject({
      status: "blocked",
      reason: "host_busy",
      busy_project_ids: [f.ids[1]],
    });
    expect(f.restore).toHaveBeenCalledWith(expect.objectContaining({ projectIds: f.ids }));
    expect(readDesktopRestoreSet(f.tuttiHome)).toEqual([]);
    expect(f.operations.state()).toBe("idle");
  });

  it("resumes only saved project IDs and consumes the successful restore receipt", async () => {
    const f = fixture();
    writeDesktopRestoreSet(f.tuttiHome, [f.ids[1]!]);
    expect(await f.service.restore()).toEqual({ status: "ready", restore_failed: 0 });
    expect(f.restore).toHaveBeenCalledWith(expect.objectContaining({ projectIds: [f.ids[1]] }));
    expect(readDesktopRestoreSet(f.tuttiHome)).toEqual([]);
    expect(f.stop).not.toHaveBeenCalled();
  });

  it("preserves an invalid restore record for diagnosis instead of overwriting it", async () => {
    const f = fixture();
    writeDesktopRestoreSet(f.tuttiHome, []);
    writeFileSync(join(f.tuttiHome, "desktop/session.json"), "invalid-record");
    expect(await f.service.prepareExit()).toMatchObject({
      status: "blocked",
      reason: "recovery_required",
    });
    expect(readFileSync(join(f.tuttiHome, "desktop/session.json"), "utf8")).toBe("invalid-record");
    expect(f.stop).not.toHaveBeenCalled();
    expect(f.operations.state()).toBe("idle");
  });
});

describe("native pipe boundary", () => {
  it("accepts fixed actions and rejects executable/path/authority input", () => {
    expect(parseDesktopRequest('{"id":1,"action":"open"}')).toEqual({ id: 1, action: "open" });
    for (const input of [
      { id: 1, action: "run", command: "touch /tmp/pwn" },
      { id: 1, action: "open", path: "/tmp/project" },
      { id: 1, action: "quit", force: true },
      { id: 1, action: "open", relay: "https://example.org" },
      { id: 0, action: "open" },
    ])
      expect(() => parseDesktopRequest(JSON.stringify(input))).toThrow();
  });
});

function tick() {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

describe("background desktop restore", () => {
  it("restores two at a time, prioritizes the selected project and opens ready projects while another is slow", async () => {
    const f = fixture();
    const ids = [...f.ids, createProjectId(), createProjectId()];
    writeDesktopRestoreSet(f.tuttiHome, ids);
    const finishes = new Map<ProjectId, () => void>();
    const started: ProjectId[] = [];
    f.restore.mockImplementation(async ({ projectIds }) => {
      const id = projectIds[0]!;
      started.push(id);
      await new Promise<void>((resolve) => finishes.set(id, resolve));
      return { restored_project_ids: [id], failed_project_ids: [] };
    });
    expect(f.service.startBackgroundRestore()).toEqual({ status: "ready" });
    f.service.startBackgroundRestore();
    await tick();
    expect(started).toEqual(ids.slice(0, 2));
    expect(f.service.projectRestoreState(ids[0]!)).toBe("restoring");
    expect(f.service.projectRestoreState(ids[3]!)).toBe("queued");
    expect(f.operations.tryBeginPackageUpdate()).toBeNull();
    expect(await f.service.prepareExit()).toEqual({ status: "blocked", reason: "console_busy" });
    expect(inspectPackageUpdateLock({ tuttiHome: f.tuttiHome }).status).toBe("active");
    f.service.prioritizeRestore(ids[3]!);
    f.service.prioritizeRestore(ids[3]!);
    f.service.prioritizeRestore(createProjectId());
    finishes.get(ids[1]!)!();
    await tick();
    expect(started).toEqual([ids[0], ids[1], ids[3]]);
    expect(f.service.projectRestoreState(ids[1]!)).toBeUndefined();
    expect(readDesktopRestoreSet(f.tuttiHome)).toEqual([ids[0], ids[2], ids[3]]);
    expect(await f.operations.runProjectOperation(() => "opened", ids[1])).toBe("opened");
    finishes.get(ids[3]!)!();
    await tick();
    expect(started).toEqual([ids[0], ids[1], ids[3], ids[2]]);
    finishes.get(ids[2]!)!();
    await tick();
    expect(f.operations.tryBeginPackageUpdate()).toBeNull();
    let closed = false;
    const close = f.service.close().then(() => {
      closed = true;
    });
    await tick();
    expect(closed).toBe(false);
    finishes.get(ids[0]!)!();
    await close;
    expect(readDesktopRestoreSet(f.tuttiHome)).toEqual([]);
    expect(f.operations.state()).toBe("idle");
    expect(inspectPackageUpdateLock({ tuttiHome: f.tuttiHome }).status).toBe("unlocked");
  });

  it("retains both rejected and failed restore receipts while continuing other projects", async () => {
    const f = fixture();
    const ids = [...f.ids, createProjectId()];
    writeDesktopRestoreSet(f.tuttiHome, ids);
    f.restore
      .mockRejectedValueOnce(new Error("startup failed"))
      .mockImplementationOnce(({ projectIds }) =>
        Promise.resolve({
          restored_project_ids: [],
          failed_project_ids: [...projectIds],
        }),
      );
    f.service.startBackgroundRestore();
    await f.service.close();
    expect(f.restore).toHaveBeenCalledTimes(3);
    expect(readDesktopRestoreSet(f.tuttiHome)).toEqual(ids.slice(0, 2));
    expect(f.operations.state()).toBe("idle");
  });

  it("does not resume a queued project the user chose to stop", async () => {
    const f = fixture();
    const skipped = createProjectId();
    writeDesktopRestoreSet(f.tuttiHome, [...f.ids, skipped]);
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    f.restore.mockImplementation(async ({ projectIds }) => {
      await held;
      return { restored_project_ids: [...projectIds], failed_project_ids: [] };
    });
    f.service.startBackgroundRestore();
    await tick();
    await f.operations.runProjectOperation(() => {
      f.operations.skipBackgroundRestore(skipped);
    }, skipped);
    finish();
    await f.service.close();
    expect(f.restore).toHaveBeenCalledTimes(2);
    expect(readDesktopRestoreSet(f.tuttiHome)).toEqual([]);
  });

  it("does not let a foreground waiter on a slow project block another project", async () => {
    const f = fixture();
    writeDesktopRestoreSet(f.tuttiHome, [f.ids[0]!]);
    let finish!: () => void;
    f.restore.mockImplementationOnce(async ({ projectIds }) => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return { restored_project_ids: [...projectIds], failed_project_ids: [] };
    });
    f.service.startBackgroundRestore();
    await tick();
    const sameProject = vi.fn(() => "same");
    const pending = f.operations.runProjectOperation(sameProject, f.ids[0]);
    expect(await f.operations.runProjectOperation(() => "unrelated", f.ids[1])).toBe("unrelated");
    expect(sameProject).not.toHaveBeenCalled();
    finish();
    expect(await pending).toBe("same");
    await f.service.close();
  });

  it("honors a stop requested while the selected project's recovery is still waiting", async () => {
    const f = fixture();
    writeDesktopRestoreSet(f.tuttiHome, [f.ids[0]!]);
    let finish!: () => void;
    f.restore.mockImplementationOnce(async ({ projectIds }) => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return { restored_project_ids: [], failed_project_ids: [...projectIds] };
    });
    f.service.startBackgroundRestore();
    await tick();
    f.operations.skipBackgroundRestore(f.ids[0]!);
    const stop = vi.fn();
    const pending = f.operations.runProjectOperation(stop, f.ids[0]);
    expect(stop).not.toHaveBeenCalled();
    finish();
    await pending;
    await f.service.close();
    expect(stop).toHaveBeenCalledOnce();
    expect(readDesktopRestoreSet(f.tuttiHome)).toEqual([]);
  });
});
