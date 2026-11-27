import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  CodexAppServerInvocation,
  createManagedProcess,
  type CodexAppServerLifecycleIncident,
} from "./invocation-lifecycle.js";

const TEST_TIMEOUT_MS = 10_000;

function createTempRoot(): string {
  return mkdtempSync(join(tmpdir(), "tutti-app-server-lifecycle-test-"));
}

function spawnFixture(script: string, env: NodeJS.ProcessEnv = {}) {
  return createManagedProcess(
    spawn(process.execPath, ["-e", script], {
      detached: process.platform !== "win32",
      env: { ...process.env, ...env },
      stdio: "pipe",
    }),
  );
}

function waitForFixtureReady(managed: ReturnType<typeof spawnFixture>): Promise<void> {
  return new Promise((resolve, reject) => {
    managed.child.once("error", reject);
    managed.child.stdout.once("data", () => resolve());
  });
}

describe("Codex app-server invocation lifecycle", () => {
  it(
    "waits for the wrapper process group before deleting the temporary root",
    async () => {
      const tempRoot = createTempRoot();
      const delayedWritePath = join(tempRoot, "codex-home", ".tmp", "late-write");
      const nativeChildScript = `
        const { mkdirSync, writeFileSync } = require("node:fs");
        const { dirname } = require("node:path");
        const target = process.env.TUTTI_TEST_DELAYED_WRITE;
        process.on("SIGTERM", () => {
          setTimeout(() => {
            mkdirSync(dirname(target), { recursive: true });
            writeFileSync(target, "finished");
            process.exit(0);
          }, 80);
        });
        process.stdout.write("ready\\n");
        setInterval(() => {}, 1000);
      `;
      const managed = spawnFixture(
        `
          const { spawn } = require("node:child_process");
          const nativeChild = spawn(process.execPath, ["-e", ${JSON.stringify(nativeChildScript)}], {
            env: process.env,
            stdio: ["ignore", "pipe", "ignore"],
          });
          nativeChild.stdout.once("data", () => process.stdout.write("ready\\n"));
          process.on("SIGTERM", () => process.exit(0));
          setInterval(() => {}, 1000);
        `,
        { TUTTI_TEST_DELAYED_WRITE: delayedWritePath },
      );
      const invocation = new CodexAppServerInvocation({
        managedProcess: managed,
        tempRoot,
        closeProtocol: () => undefined,
        termination: { termGraceMs: 1_000, killGraceMs: 500, pollIntervalMs: 10 },
      });

      await waitForFixtureReady(managed);
      const result = await invocation.close();

      expect(result.forced).toBe(false);
      expect(result.cleanup_status).toBe("removed");
      expect(existsSync(tempRoot)).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "escalates to SIGKILL for a process group that ignores SIGTERM",
    async () => {
      const tempRoot = createTempRoot();
      const managed = spawnFixture(`
        process.on("SIGTERM", () => {});
        process.stdout.write("ready\\n");
        setInterval(() => {}, 1000);
      `);
      const invocation = new CodexAppServerInvocation({
        managedProcess: managed,
        tempRoot,
        closeProtocol: () => undefined,
        termination: { termGraceMs: 30, killGraceMs: 1_000, pollIntervalMs: 10 },
      });

      await waitForFixtureReady(managed);
      const result = await invocation.close();

      expect(result.forced).toBe(true);
      expect(result.cleanup_status).toBe("removed");
      expect(existsSync(tempRoot)).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  it("closes a partially initialized child that fails before receiving a pid", async () => {
    const tempRoot = createTempRoot();
    const managed = createManagedProcess(
      spawn(join(tempRoot, "missing-codex-command"), [], {
        detached: process.platform !== "win32",
        stdio: "pipe",
      }),
    );
    const invocation = new CodexAppServerInvocation({
      managedProcess: managed,
      tempRoot,
      closeProtocol: () => undefined,
      termination: { termGraceMs: 20, killGraceMs: 20, pollIntervalMs: 5 },
    });

    await managed.closed;
    await expect(invocation.close()).resolves.toEqual({
      forced: false,
      cleanup_status: "removed",
    });
    expect(existsSync(tempRoot)).toBe(false);
  });

  it("is idempotent and reports cleanup failure without rejecting a completed invocation", async () => {
    const tempRoot = createTempRoot();
    writeFileSync(join(tempRoot, "sentinel"), "keep");
    const managed = spawnFixture("setInterval(() => {}, 1000);");
    const incidents: CodexAppServerLifecycleIncident[] = [];
    const invocation = new CodexAppServerInvocation({
      managedProcess: managed,
      tempRoot,
      closeProtocol: () => undefined,
      removeTempRoot: () => {
        const error = new Error("Directory not empty: /private/secret/path") as NodeJS.ErrnoException;
        error.code = "ENOTEMPTY";
        return Promise.reject(error);
      },
      onIncident: (incident) => incidents.push(incident),
      termination: { termGraceMs: 1_000, killGraceMs: 500, pollIntervalMs: 10 },
    });

    const first = invocation.close();
    const second = invocation.close();

    await expect(first).resolves.toMatchObject({ cleanup_status: "failed" });
    await expect(second).resolves.toEqual(await first);
    expect(incidents).toEqual([
      expect.objectContaining({
        code: "temp_cleanup_failed",
        error_code: "ENOTEMPTY",
      }),
    ]);
    expect(JSON.stringify(incidents)).not.toContain("/private/secret/path");

    rmSync(tempRoot, { recursive: true, force: true });
  });
});
