import { describe, expect, it } from "vitest";

import { HostProjectRuntimeLifecycle } from "./host-project-runtime-lifecycle.js";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((innerResolve) => {
    resolve = innerResolve;
  });
  return { promise, resolve };
}

describe("Host project runtime lifecycle", () => {
  it("stops admission, forces active process owners, and disposes approvals last", async () => {
    const order: string[] = [];
    const controlIdle = deferred();
    const chatIdle = deferred();
    const invocationIdle = deferred();
    const checksIdle = deferred();
    const lifecycle = new HostProjectRuntimeLifecycle({
      controlPlane: {
        beginShutdown: () => order.push("control:stop"),
        waitForIdle: () => controlIdle.promise,
      },
      chatAssistant: {
        stopAccepting: () => order.push("chat:stop"),
        waitForIdle: () => chatIdle.promise,
      },
      invocationCoordinator: {
        stopAccepting: () => order.push("invocation:stop"),
        closeActive: () => {
          order.push("invocation:close");
          invocationIdle.resolve();
          controlIdle.resolve();
          chatIdle.resolve();
          return Promise.resolve();
        },
        waitForIdle: () => invocationIdle.promise,
      },
      checkProcessCoordinator: {
        stopAccepting: () => order.push("checks:stop"),
        terminateActive: () => {
          order.push("checks:terminate");
          checksIdle.resolve();
          return Promise.resolve();
        },
        waitForIdle: () => checksIdle.promise,
      },
      approvalManager: {
        clearPending: () => order.push("approval:cancel"),
        dispose: () => order.push("approval:dispose"),
      },
      gracefulDrainMs: 0,
      forcedDrainMs: 100,
    });

    const first = lifecycle.close();
    const second = lifecycle.close();
    expect(second).toBe(first);
    await first;

    expect(order.slice(0, 5)).toEqual([
      "control:stop",
      "chat:stop",
      "invocation:stop",
      "checks:stop",
      "approval:cancel",
    ]);
    expect(order).toContain("invocation:close");
    expect(order).toContain("checks:terminate");
    expect(order.at(-1)).toBe("approval:dispose");
  });

  it("keeps the graceful path free of forced termination", async () => {
    const forced: string[] = [];
    const lifecycle = new HostProjectRuntimeLifecycle({
      controlPlane: {
        beginShutdown() {},
        waitForIdle: () => Promise.resolve(),
      },
      chatAssistant: {
        stopAccepting() {},
        waitForIdle: () => Promise.resolve(),
      },
      invocationCoordinator: {
        stopAccepting() {},
        closeActive: () => {
          forced.push("invocation");
          return Promise.resolve();
        },
        waitForIdle: () => Promise.resolve(),
      },
      checkProcessCoordinator: {
        stopAccepting() {},
        terminateActive: () => {
          forced.push("checks");
          return Promise.resolve();
        },
        waitForIdle: () => Promise.resolve(),
      },
      approvalManager: {
        clearPending() {},
        dispose() {},
      },
    });

    await lifecycle.close();
    expect(forced).toEqual([]);
  });
});
