import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildCodexCliProcessPlan } from "../codex-app-server.js";
import { createCodexSpawnEnv } from "./runtime-helpers.js";

const DEFAULT_PROBE_TIMEOUT_MS = 10_000;

export const CODEX_LINUX_SANDBOX_GUIDANCE =
  "Install bubblewrap. On Ubuntu 24.04, also install apparmor-profiles and apparmor-utils and load the distribution bwrap-userns-restrict profile. Then run `tenso doctor` again.";

export type CodexLinuxSandboxUnavailableReason =
  | "bubblewrap_unavailable"
  | "user_namespace_unavailable"
  | "probe_timed_out"
  | "probe_failed";

export type CodexLinuxSandboxReadiness =
  | { kind: "not_applicable"; platform: NodeJS.Platform }
  | { kind: "ready" }
  | {
      kind: "unavailable";
      reason: CodexLinuxSandboxUnavailableReason;
      summary: string;
      guidance: string;
    };

export type CodexLinuxSandboxProbePlan = {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
};

export type CodexLinuxSandboxProbeResult = {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  errorCode?: string;
};

export type CodexLinuxSandboxProbeRunner = (
  plan: CodexLinuxSandboxProbePlan,
) => CodexLinuxSandboxProbeResult;

function defaultProbeRunner(plan: CodexLinuxSandboxProbePlan): CodexLinuxSandboxProbeResult {
  const result = spawnSync(plan.command, plan.args, {
    cwd: plan.cwd,
    env: plan.env,
    encoding: "utf8",
    shell: false,
    timeout: plan.timeoutMs,
  });

  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    ...(result.error === undefined
      ? {}
      : { errorCode: (result.error as NodeJS.ErrnoException).code ?? result.error.name }),
  };
}

function unavailableReadiness(
  reason: CodexLinuxSandboxUnavailableReason,
): CodexLinuxSandboxReadiness {
  const summary = (() => {
    switch (reason) {
      case "bubblewrap_unavailable":
        return "Codex Linux sandbox could not start because bubblewrap is unavailable.";
      case "user_namespace_unavailable":
        return "Codex Linux sandbox could not create its required user namespace.";
      case "probe_timed_out":
        return "Codex Linux sandbox readiness check timed out.";
      case "probe_failed":
        return "Codex Linux sandbox readiness check failed.";
    }
  })();

  return {
    kind: "unavailable",
    reason,
    summary,
    guidance: CODEX_LINUX_SANDBOX_GUIDANCE,
  };
}

function classifyProbeResult(result: CodexLinuxSandboxProbeResult): CodexLinuxSandboxReadiness {
  if (result.status === 0) {
    return { kind: "ready" };
  }

  if (result.errorCode === "ETIMEDOUT" || result.signal === "SIGTERM") {
    return unavailableReadiness("probe_timed_out");
  }

  const diagnostic = `${result.stdout}\n${result.stderr}`.toLowerCase();
  if (
    diagnostic.includes("setting up uid map") ||
    diagnostic.includes("user namespace") ||
    diagnostic.includes("unprivileged userns") ||
    ((diagnostic.includes("bubblewrap") || diagnostic.includes("bwrap")) &&
      diagnostic.includes("permission denied"))
  ) {
    return unavailableReadiness("user_namespace_unavailable");
  }
  if (diagnostic.includes("bubblewrap") || diagnostic.includes("bwrap")) {
    return unavailableReadiness("bubblewrap_unavailable");
  }

  return unavailableReadiness("probe_failed");
}

export function inspectCodexLinuxSandboxReadiness(
  options: {
    platform?: NodeJS.Platform;
    codexCommand?: string;
    baseEnv?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    runProbe?: CodexLinuxSandboxProbeRunner;
  } = {},
): CodexLinuxSandboxReadiness {
  const platform = options.platform ?? process.platform;
  if (platform !== "linux") {
    return { kind: "not_applicable", platform };
  }

  const tempRoot = mkdtempSync(join(tmpdir(), "tutti-codex-sandbox-probe-"));
  try {
    const codexHome = join(tempRoot, "codex-home");
    mkdirSync(codexHome, { recursive: true, mode: 0o700 });
    const runProbe = options.runProbe ?? defaultProbeRunner;
    const processPlan = buildCodexCliProcessPlan({
      args: ["sandbox", "--", "/bin/true"],
      ...(options.codexCommand === undefined ? {} : { codexCommand: options.codexCommand }),
    });
    return classifyProbeResult(
      runProbe({
        ...processPlan,
        cwd: tempRoot,
        env: createCodexSpawnEnv(codexHome, options.baseEnv ?? process.env),
        timeoutMs: options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
      }),
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}
