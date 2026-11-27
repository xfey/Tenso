import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { withLocalConsoleLifecycleLock } from "./lifecycle-lock.js";

const temporaryDirectories: string[] = [];

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "tutti-console-lock-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("Local Console lifecycle lock", () => {
  it("serializes concurrent lifecycle operations", async () => {
    const tuttiHome = temporaryDirectory();
    const order: string[] = [];
    let releaseFirst: () => void = () => undefined;
    const holdFirst = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const first = withLocalConsoleLifecycleLock({
      tuttiHome,
      run: async () => {
        order.push("first-start");
        await holdFirst;
        order.push("first-end");
      },
    });
    while (order.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const second = withLocalConsoleLifecycleLock({
      tuttiHome,
      run: () => {
        order.push("second");
        return Promise.resolve();
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(order).toEqual(["first-start"]);
    releaseFirst();
    await Promise.all([first, second]);
    expect(order).toEqual(["first-start", "first-end", "second"]);
  });

  it("does not steal an old lock while its owner process is alive", async () => {
    const tuttiHome = temporaryDirectory();
    let releaseFirst: () => void = () => undefined;
    const holdFirst = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const first = withLocalConsoleLifecycleLock({
      tuttiHome,
      run: async () => await holdFirst,
    });
    const path = join(tuttiHome, "runtime", "local-console.lock");
    while (!existsSync(path)) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const old = new Date(Date.now() - 60_000);
    utimesSync(path, old, old);

    await expect(
      withLocalConsoleLifecycleLock({
        tuttiHome,
        timing: { staleMs: 10, waitMs: 30, pollMs: 5 },
        run: () => Promise.resolve(),
      }),
    ).rejects.toThrow("Timed out waiting for the Tenso service lifecycle lock.");

    releaseFirst();
    await first;
  });

  it("only removes the lock record owned by the releasing operation", async () => {
    const tuttiHome = temporaryDirectory();
    const path = join(tuttiHome, "runtime", "local-console.lock");

    await withLocalConsoleLifecycleLock({
      tuttiHome,
      run: () => {
        writeFileSync(
          path,
          `${JSON.stringify({
            pid: process.pid,
            owner_id: "replacement-owner",
            acquired_at: new Date().toISOString(),
          })}\n`,
          "utf8",
        );
        return Promise.resolve();
      },
    });

    expect(existsSync(path)).toBe(true);
  });
});
