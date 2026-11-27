import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { redactAndTruncateText } from "@tutti/shared/utils";

export const MAX_ARTIFACT_DIAGNOSTIC_CHARS = 8_000;

const MAX_RAW_DIAGNOSTIC_CHARS = MAX_ARTIFACT_DIAGNOSTIC_CHARS * 2;
const SAFE_ENV_NAMES = new Set(["PATH", "LANG", "LC_ALL", "LC_CTYPE", "TEMP", "TMP"]);

export type ArtifactPreviewProcessPlan = {
  command: "npm";
  args: ["run", "artifact:preview"];
  cwd: string;
  env: NodeJS.ProcessEnv;
  port: number;
};

export type ArtifactProcessRuntime = {
  root: string;
  home: string;
  temp: string;
};

export class ArtifactDiagnosticBuffer {
  private raw = "";

  append(source: "stdout" | "stderr", chunk: Buffer | string): void {
    const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    this.raw = `${this.raw}[${source}]\n${text}`.slice(-MAX_RAW_DIAGNOSTIC_CHARS);
  }

  read(sensitiveValues: readonly string[] = []): { text: string; truncated: boolean } {
    let redacted = this.raw;
    for (const value of sensitiveValues) {
      if (value.length >= 4) {
        redacted = redacted.replaceAll(value, "[REDACTED:runtime_value]");
      }
    }
    const truncated = redacted.length > MAX_ARTIFACT_DIAGNOSTIC_CHARS;
    return {
      text: redactAndTruncateText(redacted, MAX_ARTIFACT_DIAGNOSTIC_CHARS),
      truncated,
    };
  }
}

export function createArtifactProcessRuntime(): ArtifactProcessRuntime {
  const root = mkdtempSync(join(tmpdir(), "tutti-artifact-preview-"));
  const home = join(root, "home");
  const temp = join(root, "tmp");
  mkdirSync(home, { recursive: true });
  mkdirSync(temp, { recursive: true });
  return { root, home, temp };
}

export function cleanupArtifactProcessRuntime(runtime: ArtifactProcessRuntime): void {
  rmSync(runtime.root, { recursive: true, force: true });
}

export function createArtifactPreviewEnv(options: {
  sourceEnv: NodeJS.ProcessEnv;
  port: number;
  runtime: ArtifactProcessRuntime;
}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of SAFE_ENV_NAMES) {
    const value = options.sourceEnv[name];
    if (value !== undefined && value.trim() !== "") {
      env[name] = value;
    }
  }

  env.HOME = options.runtime.home;
  env.TMPDIR = options.runtime.temp;
  env.TEMP = options.runtime.temp;
  env.TMP = options.runtime.temp;
  env.HOST = "127.0.0.1";
  env.PORT = String(options.port);
  env.TUTTI_ARTIFACT_PREVIEW = "1";
  env.npm_config_update_notifier = "false";
  env.npm_config_fund = "false";
  env.npm_config_audit = "false";
  return env;
}

export function spawnArtifactPreviewProcess(
  plan: ArtifactPreviewProcessPlan,
): ChildProcessWithoutNullStreams {
  const child = spawn(plan.command, plan.args, {
    cwd: plan.cwd,
    env: plan.env,
    shell: false,
    detached: process.platform !== "win32",
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.end();
  return child;
}

export async function allocateArtifactPreviewPort(): Promise<number> {
  return await new Promise<number>((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("Could not allocate an Artifact preview port"));
        return;
      }
      server.close((error) => {
        if (error === undefined) {
          resolvePort(address.port);
        } else {
          reject(error);
        }
      });
    });
  });
}

function sendProcessSignal(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): void {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  if (process.platform !== "win32" && child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back to the direct child when a process group is already gone.
    }
  }
  child.kill(signal);
}

function waitForChildClose(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolveClosed) => {
    const timeout = setTimeout(() => {
      child.off("close", onClose);
      resolveClosed(false);
    }, timeoutMs);
    const onClose = (): void => {
      clearTimeout(timeout);
      resolveClosed(true);
    };
    child.once("close", onClose);
  });
}

export async function terminateArtifactProcessTree(
  child: ChildProcessWithoutNullStreams,
): Promise<void> {
  sendProcessSignal(child, "SIGTERM");
  if (await waitForChildClose(child, 1_000)) {
    return;
  }
  sendProcessSignal(child, "SIGKILL");
  await waitForChildClose(child, 500);
}
