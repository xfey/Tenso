import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createLocalConsoleServer } from "../local-console/server.js";
import { LocalConsoleOperationCoordinator } from "../local-console/operation-coordinator.js";

describe("native Console control", () => {
  it("rejects browser authority and unknown actions, keeps exit idle-only", async () => {
    const home = mkdtempSync(join(tmpdir(), "tenso-desktop-control-"));
    const operations = new LocalConsoleOperationCoordinator();
    const shutdown = vi.fn();
    const token = "control-token-long-enough-for-desktop-tests";
    const app = createLocalConsoleServer({
      cwd: home,
      tuttiHome: home,
      controlToken: token,
      operationCoordinator: operations,
      onShutdown: shutdown,
      webStaticRoot: false,
    });
    const url = "/local-console/v1/control/desktop-session";
    const headers = { host: "127.0.0.1:4399", authorization: `Bearer ${token}` };
    try {
      expect(
        (
          await app.inject({
            method: "POST",
            url,
            headers: { host: headers.host, origin: "http://127.0.0.1:4399" },
            payload: { action: "exit" },
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: "POST",
            url,
            headers,
            payload: { action: "exec", command: "ignored" },
          })
        ).statusCode,
      ).toBe(400);
      const busy = operations.tryBeginPackageUpdate()!;
      expect(
        (await app.inject({ method: "POST", url, headers, payload: { action: "exit" } })).json(),
      ).toEqual({ status: "blocked", reason: "console_busy" });
      expect(shutdown).not.toHaveBeenCalled();
      busy.release();
      expect(
        (await app.inject({ method: "POST", url, headers, payload: { action: "restore" } })).json(),
      ).toEqual({ status: "ready", restore_failed: 0 });
      expect(
        (await app.inject({ method: "POST", url, headers, payload: { action: "exit" } })).json(),
      ).toEqual({ status: "stopped" });
      await new Promise((resolve) => setImmediate(resolve));
      expect(shutdown).toHaveBeenCalledOnce();
    } finally {
      await app.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
