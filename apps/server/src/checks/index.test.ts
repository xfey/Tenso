import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  CheckExecutionAbortedError,
  CheckProcessCoordinator,
  createNodeNpmCheckPlan,
  executeCheckPlan,
} from "./index.js";

function withTempWorkspace<T>(fn: (workspaceRoot: string) => Promise<T>): Promise<T> {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "tutti-checks-"));
  return fn(workspaceRoot).finally(() => {
    rmSync(workspaceRoot, { recursive: true, force: true });
  });
}

describe("checks executor", () => {
  it("discovers and runs safe npm validation scripts", async () => {
    await withTempWorkspace(async (workspaceRoot) => {
      writeFileSync(
        join(workspaceRoot, "package.json"),
        JSON.stringify({
          scripts: {
            test: 'node -e "process.exit(0)"',
            build: 'node -e "process.exit(0)"',
            dev: "vite --watch",
          },
        }),
        "utf8",
      );

      const plan = createNodeNpmCheckPlan({ workspaceRoot });
      expect(plan.commands.map((command) => command.id)).toEqual(["npm:test", "npm:build"]);
      const result = await executeCheckPlan({ workspaceRoot, plan, timeoutMs: 10_000 });

      expect(result.status).toBe("passed");
      expect(result.commands).toHaveLength(2);
    });
  }, 20_000);

  it("fails when a required validation command fails", async () => {
    await withTempWorkspace(async (workspaceRoot) => {
      writeFileSync(
        join(workspaceRoot, "package.json"),
        JSON.stringify({
          scripts: {
            test: 'node -e "process.exit(1)"',
          },
        }),
        "utf8",
      );

      const result = await executeCheckPlan({
        workspaceRoot,
        plan: createNodeNpmCheckPlan({ workspaceRoot }),
        timeoutMs: 10_000,
      });

      expect(result.status).toBe("failed");
      expect(result.commands[0]).toMatchObject({
        id: "npm:test",
        status: "failed",
        exit_code: 1,
      });
    });
  });

  it("force-terminates a timed out validation process group", async () => {
    await withTempWorkspace(async (workspaceRoot) => {
      writeFileSync(
        join(workspaceRoot, "package.json"),
        JSON.stringify({
          scripts: {
            test: `node -e "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"`,
          },
        }),
        "utf8",
      );

      const result = await executeCheckPlan({
        workspaceRoot,
        plan: createNodeNpmCheckPlan({ workspaceRoot }),
        timeoutMs: 100,
        termination: { termGraceMs: 30, killGraceMs: 1_000, pollIntervalMs: 10 },
      });

      expect(result.status).toBe("failed");
      expect(result.commands[0]).toMatchObject({
        id: "npm:test",
        status: "timed_out",
      });
    });
  });

  it("waits for a timed out wrapper's child process before returning", async () => {
    await withTempWorkspace(async (workspaceRoot) => {
      const childFinishedPath = join(workspaceRoot, "child-finished");
      const childScript = `
        const { writeFileSync } = require("node:fs");
        process.on("SIGTERM", () => {
          setTimeout(() => {
            writeFileSync(process.env.TUTTI_CHECK_CHILD_FINISHED, "finished");
            process.exit(0);
          }, 80);
        });
        process.stdout.write("ready\\n");
        setInterval(() => {}, 1000);
      `;
      const wrapperScript = `
        const { spawn } = require("node:child_process");
        const child = spawn(process.execPath, ["-e", ${JSON.stringify(childScript)}], {
          env: { ...process.env, TUTTI_CHECK_CHILD_FINISHED: ${JSON.stringify(childFinishedPath)} },
          stdio: ["ignore", "pipe", "ignore"],
        });
        child.stdout.once("data", () => process.stdout.write("ready\\n"));
        process.on("SIGTERM", () => process.exit(0));
        setInterval(() => {}, 1000);
      `;

      const result = await executeCheckPlan({
        workspaceRoot,
        plan: {
          commands: [
            {
              id: "wrapper-child",
              label: "wrapper child check",
              command: process.execPath,
              args: ["-e", wrapperScript],
              required: true,
            },
          ],
        },
        timeoutMs: 250,
        termination: { termGraceMs: 1_000, killGraceMs: 1_000, pollIntervalMs: 10 },
      });

      expect(result.commands[0]).toMatchObject({ status: "timed_out" });
      expect(existsSync(childFinishedPath)).toBe(true);
    });
  });

  it("terminates an active validation process during Host shutdown", async () => {
    await withTempWorkspace(async (workspaceRoot) => {
      const coordinator = new CheckProcessCoordinator();
      const execution = executeCheckPlan({
        workspaceRoot,
        plan: {
          commands: [
            {
              id: "shutdown",
              label: "shutdown check",
              command: process.execPath,
              args: ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"],
              required: true,
            },
          ],
        },
        timeoutMs: 10_000,
        processCoordinator: coordinator,
      });
      while (coordinator.activeCount === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }

      const aborted = expect(execution).rejects.toBeInstanceOf(CheckExecutionAbortedError);
      coordinator.stopAccepting();
      await coordinator.terminateActive({
        termGraceMs: 30,
        killGraceMs: 1_000,
        pollIntervalMs: 10,
      });
      await aborted;
      await coordinator.waitForIdle();
      expect(coordinator.activeCount).toBe(0);
    });
  });

  it("skips when no validation command is available", async () => {
    await withTempWorkspace(async (workspaceRoot) => {
      writeFileSync(join(workspaceRoot, "package.json"), JSON.stringify({ scripts: {} }), "utf8");

      const result = await executeCheckPlan({
        workspaceRoot,
        plan: createNodeNpmCheckPlan({ workspaceRoot }),
      });

      expect(result).toMatchObject({
        status: "skipped",
        skip_reason_code: "no_validation_command_found",
      });
    });
  });

  it("ignores the default npm test placeholder script", async () => {
    await withTempWorkspace(async (workspaceRoot) => {
      writeFileSync(
        join(workspaceRoot, "package.json"),
        JSON.stringify({
          scripts: {
            test: 'echo "Error: no test specified" && exit 1',
          },
        }),
        "utf8",
      );

      const plan = createNodeNpmCheckPlan({ workspaceRoot });
      expect(plan.commands).toEqual([]);
      expect(plan).toMatchObject({
        skip_reason_code: "no_validation_command_found",
      });
      await expect(executeCheckPlan({ workspaceRoot, plan })).resolves.toMatchObject({
        status: "skipped",
        skip_reason_code: "no_validation_command_found",
      });
    });
  });
});
