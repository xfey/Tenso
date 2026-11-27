import { describe, expect, it } from "vitest";

import {
  LocalConsoleOperationConflictError,
  LocalConsoleOperationCoordinator,
} from "./operation-coordinator.js";

describe("Local Console operation coordinator", () => {
  it("serializes the same project and keeps machine-wide operations as barriers", async () => {
    const coordinator = new LocalConsoleOperationCoordinator();
    const order: string[] = [];
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const first = coordinator.runProjectOperation(async () => {
      order.push("a-start");
      await held;
      order.push("a-end");
    }, "a");
    const same = coordinator.runProjectOperation(() => {
      order.push("a-next");
    }, "a");
    await coordinator.runProjectOperation(() => {
      order.push("b");
    }, "b");
    expect(order).toEqual(["a-start", "b"]);
    const barrier = coordinator.runProjectOperation(() => {
      order.push("machine");
    });
    const after = coordinator.runProjectOperation(() => {
      order.push("after");
    }, "c");
    expect(coordinator.tryBeginPackageUpdate()).toBeNull();
    finish();
    await Promise.all([first, same, barrier, after]);
    expect(order).toEqual(["a-start", "b", "a-end", "a-next", "machine", "after"]);
    expect(coordinator.state()).toBe("idle");
  });
  it("keeps project operations serialized and reports queued work as busy", async () => {
    const coordinator = new LocalConsoleOperationCoordinator();
    const order: string[] = [];
    let releaseFirst: () => void = () => undefined;
    const holdFirst = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const first = coordinator.runProjectOperation(async () => {
      order.push("first-start");
      await holdFirst;
      order.push("first-end");
    });
    const second = coordinator.runProjectOperation(() => {
      order.push("second");
      return Promise.resolve();
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(coordinator.state()).toBe("project_busy");
    expect(coordinator.tryBeginPackageUpdate()).toBeNull();
    expect(order).toEqual(["first-start"]);
    releaseFirst();
    await Promise.all([first, second]);
    expect(order).toEqual(["first-start", "first-end", "second"]);
    expect(coordinator.state()).toBe("idle");
  });

  it("rejects new project operations while the update lease is held", async () => {
    const coordinator = new LocalConsoleOperationCoordinator();
    const lease = coordinator.tryBeginPackageUpdate();
    expect(lease).not.toBeNull();
    expect(coordinator.state()).toBe("package_update");
    await expect(coordinator.runProjectOperation(() => Promise.resolve())).rejects.toBeInstanceOf(
      LocalConsoleOperationConflictError,
    );

    lease?.release();
    lease?.release();
    await expect(coordinator.runProjectOperation(() => Promise.resolve("ok"))).resolves.toBe("ok");
  });
});
