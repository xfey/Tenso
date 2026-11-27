import { describe, expect, it } from "vitest";

import {
  CODEX_APP_SERVER_COMMAND,
  CODEX_APP_SERVER_ENTRYPOINT,
} from "../codex-app-server.js";
import { inspectCodexLinuxSandboxReadiness } from "./linux-sandbox-readiness.js";

describe("Codex Linux sandbox readiness", () => {
  it("does not run a Linux probe on other platforms", () => {
    let called = false;
    const result = inspectCodexLinuxSandboxReadiness({
      platform: "darwin",
      runProbe: () => {
        called = true;
        return { status: 0, signal: null, stdout: "", stderr: "" };
      },
    });

    expect(result).toEqual({ kind: "not_applicable", platform: "darwin" });
    expect(called).toBe(false);
  });

  it("uses the repository-pinned Codex sandbox command as the readiness probe", () => {
    const plans: Array<{
      command: string;
      args: string[];
      timeoutMs: number;
      env: NodeJS.ProcessEnv;
    }> = [];
    const result = inspectCodexLinuxSandboxReadiness({
      platform: "linux",
      baseEnv: { PATH: "/usr/bin", HOME: "/home/test", TUTTI_API_KEY: "must-not-pass" },
      runProbe: (plan) => {
        plans.push({
          command: plan.command,
          args: plan.args,
          timeoutMs: plan.timeoutMs,
          env: plan.env,
        });
        return { status: 0, signal: null, stdout: "", stderr: "" };
      },
    });

    expect(result).toEqual({ kind: "ready" });
    expect(plans).toHaveLength(1);
    expect(plans[0]?.command).toBe(CODEX_APP_SERVER_COMMAND);
    expect(plans[0]?.args).toEqual([
      CODEX_APP_SERVER_ENTRYPOINT,
      "sandbox",
      "--",
      "/bin/true",
    ]);
    expect(plans[0]?.timeoutMs).toBe(10_000);
    expect(plans[0]?.env.PATH).toBe("/usr/bin");
    expect(plans[0]?.env.HOME).toBe("/home/test");
    expect(plans[0]?.env.CODEX_HOME).toBeDefined();
    expect(plans[0]?.env.TUTTI_API_KEY).toBeUndefined();
  });

  it("classifies missing bubblewrap without exposing raw diagnostics", () => {
    const result = inspectCodexLinuxSandboxReadiness({
      platform: "linux",
      runProbe: () => ({
        status: 1,
        signal: null,
        stdout: "",
        stderr: "bwrap executable was not found at /private/host/path",
      }),
    });

    expect(result).toMatchObject({
      kind: "unavailable",
      reason: "bubblewrap_unavailable",
    });
    expect(JSON.stringify(result)).not.toContain("/private/host/path");
  });

  it("classifies Ubuntu user namespace restrictions", () => {
    const result = inspectCodexLinuxSandboxReadiness({
      platform: "linux",
      runProbe: () => ({
        status: 1,
        signal: null,
        stdout: "",
        stderr: "bwrap: setting up uid map: Permission denied",
      }),
    });

    expect(result).toMatchObject({
      kind: "unavailable",
      reason: "user_namespace_unavailable",
    });
  });

  it("classifies bounded probe timeouts", () => {
    const result = inspectCodexLinuxSandboxReadiness({
      platform: "linux",
      runProbe: () => ({
        status: null,
        signal: "SIGTERM",
        stdout: "",
        stderr: "",
        errorCode: "ETIMEDOUT",
      }),
    });

    expect(result).toMatchObject({
      kind: "unavailable",
      reason: "probe_timed_out",
    });
  });

  it("does not misclassify a missing Codex command as missing bubblewrap", () => {
    const result = inspectCodexLinuxSandboxReadiness({
      platform: "linux",
      runProbe: () => ({
        status: null,
        signal: null,
        stdout: "",
        stderr: "spawn failed",
        errorCode: "ENOENT",
      }),
    });

    expect(result).toMatchObject({
      kind: "unavailable",
      reason: "probe_failed",
    });
  });
});
