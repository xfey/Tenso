import { describe, expect, it } from "vitest";

import { CodexAppServerInvocationCoordinator } from "./invocation-coordinator.js";
import type { CodexAppServerAdmissionError } from "./invocation-coordinator.js";

describe("Codex app-server invocation coordinator", () => {
  it("admits one invocation and starts queued work in FIFO order", async () => {
    const coordinator = new CodexAppServerInvocationCoordinator();
    const first = await coordinator.acquire();
    const order: string[] = [];
    const secondPromise = coordinator.acquire().then((lease) => {
      order.push("second");
      return lease;
    });
    const thirdPromise = coordinator.acquire().then((lease) => {
      order.push("third");
      return lease;
    });

    expect(coordinator.activeCount).toBe(1);
    expect(coordinator.queuedCount).toBe(2);
    first.release();
    const second = await secondPromise;
    expect(order).toEqual(["second"]);
    second.release();
    const third = await thirdPromise;
    expect(order).toEqual(["second", "third"]);
    third.release();
    await coordinator.waitForIdle();
  });

  it("closes queue admission and invokes the active lifecycle closer", async () => {
    const coordinator = new CodexAppServerInvocationCoordinator();
    const active = await coordinator.acquire();
    let closeCount = 0;
    active.setCloser(() => {
      closeCount += 1;
      return Promise.resolve();
    });
    const queued = coordinator.acquire();

    coordinator.stopAccepting();
    await expect(queued).rejects.toMatchObject({
      code: "admission_closed",
    } satisfies Partial<CodexAppServerAdmissionError>);
    await coordinator.closeActive();
    expect(closeCount).toBe(1);

    active.release();
    await coordinator.waitForIdle();
    await expect(coordinator.acquire()).rejects.toMatchObject({ code: "admission_closed" });
  });

  it("rejects excess queued work with a stable error", async () => {
    const coordinator = new CodexAppServerInvocationCoordinator({ maxQueued: 1 });
    const active = await coordinator.acquire();
    const queued = coordinator.acquire();

    await expect(coordinator.acquire()).rejects.toMatchObject({ code: "queue_full" });
    active.release();
    const admitted = await queued;
    admitted.release();
  });
});
