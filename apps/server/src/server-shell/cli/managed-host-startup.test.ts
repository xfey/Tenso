import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createProjectId } from "@tutti/shared/ids";
import type * as ChildProcessModule from "node:child_process";
import { spawn } from "node:child_process";
import { spawnDetachedHost, waitForManagedHostReady } from "./managed-host.js";
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof ChildProcessModule>()),
  spawn: vi.fn(),
}));
afterEach(() => {
  vi.restoreAllMocks();
});
it.each(["relay_unavailable", "relay_registration_failed", "exit"] as const)(
  "stops waiting promptly after terminal %s and closes private startup IPC",
  async (failure) => {
    const home = mkdtempSync(join(tmpdir(), "tenso-startup-"));
    const child = Object.assign(new EventEmitter(), {
      pid: 123,
      connected: true,
      unref: vi.fn(),
      channel: { unref: vi.fn() },
      disconnect: vi.fn(),
    });
    vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);
    try {
      const projectId = createProjectId();
      const attempt = spawnDetachedHost({ tuttiHome: home, projectId, workspaceRoot: home });
      if (failure === "exit") child.emit("exit", 1);
      else child.emit("message", { startup_failure: failure });
      await expect(
        waitForManagedHostReady({
          tuttiHome: home,
          projectId,
          workspaceRoot: home,
          startupAttemptRef: attempt.startup_attempt_ref,
          timeoutMs: 1000,
        }),
      ).rejects.toMatchObject({ code: failure === "exit" ? "existing_server_unhealthy" : failure });
      expect(child.disconnect).toHaveBeenCalledOnce();
      expect(child.channel.unref).toHaveBeenCalledOnce();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);
