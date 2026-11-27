import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { CheckSkipReasonCode } from "@tutti/shared/schemas/api";
import { redactText } from "@tutti/shared/utils/redaction";

import {
  createManagedChildProcess,
  terminateManagedProcessTree,
  type ProcessTreeTerminationOptions,
} from "../process-tree.js";

export type CheckCommand = {
  id: string;
  label: string;
  command: string;
  args: string[];
  required: boolean;
};

export type CheckPlan = {
  commands: CheckCommand[];
  skip_reason_code?: CheckSkipReasonCode;
  skip_reason_summary?: string;
};

export type CheckCommandResult = {
  id: string;
  label: string;
  command: string;
  args: string[];
  status: "passed" | "failed" | "timed_out";
  exit_code?: number;
  duration_ms: number;
  stdout: string;
  stderr: string;
};

export type ChecksExecutionResult =
  | {
      status: "passed";
      commands: CheckCommandResult[];
    }
  | {
      status: "failed";
      commands: CheckCommandResult[];
    }
  | {
      status: "skipped";
      commands: CheckCommandResult[];
      skip_reason_code: CheckSkipReasonCode;
      skip_reason_summary: string;
    };

export type CreateNodeNpmCheckPlanOptions = {
  workspaceRoot: string;
};

export type ExecuteCheckPlanOptions = {
  workspaceRoot: string;
  plan: CheckPlan;
  timeoutMs?: number;
  termination?: ProcessTreeTerminationOptions;
  processCoordinator?: CheckProcessCoordinator;
};

type ActiveCheckProcess = {
  markAborted: () => void;
  terminate: (options?: ProcessTreeTerminationOptions) => Promise<unknown>;
};

export class CheckExecutionAbortedError extends Error {
  constructor() {
    super("Project checks were stopped because the Host is shutting down.");
    this.name = "CheckExecutionAbortedError";
  }
}

export class CheckProcessCoordinator {
  private accepting = true;
  private readonly active = new Set<ActiveCheckProcess>();
  private readonly idleWaiters = new Set<() => void>();

  get activeCount(): number {
    return this.active.size;
  }

  register(active: ActiveCheckProcess): (() => void) | null {
    if (!this.accepting) {
      active.markAborted();
      return null;
    }
    this.active.add(active);
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.active.delete(active);
      this.resolveIdleIfNeeded();
    };
  }

  stopAccepting(): void {
    this.accepting = false;
  }

  async terminateActive(options: ProcessTreeTerminationOptions = {}): Promise<void> {
    const active = [...this.active];
    for (const entry of active) {
      entry.markAborted();
    }
    await Promise.all(active.map((entry) => entry.terminate(options)));
  }

  waitForIdle(): Promise<void> {
    if (this.active.size === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => this.idleWaiters.add(resolve));
  }

  private resolveIdleIfNeeded(): void {
    if (this.active.size !== 0) {
      return;
    }
    for (const resolve of this.idleWaiters) {
      resolve();
    }
    this.idleWaiters.clear();
  }
}

const DEFAULT_CHECK_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_OUTPUT_BYTES = 16 * 1024;
const DEFAULT_SKIP_REASON: CheckSkipReasonCode = "no_validation_command_found";

function truncateOutput(text: string): string {
  const redacted = redactText(text);
  const buffer = Buffer.from(redacted, "utf8");
  if (buffer.byteLength <= MAX_OUTPUT_BYTES) {
    return redacted;
  }

  return `${buffer.subarray(0, MAX_OUTPUT_BYTES / 2).toString("utf8")}\n[truncated]\n${buffer.subarray(-MAX_OUTPUT_BYTES / 2).toString("utf8")}`;
}

function readPackageScripts(workspaceRoot: string): Record<string, string> {
  const packageJsonPath = join(workspaceRoot, "package.json");
  if (!existsSync(packageJsonPath)) {
    return {};
  }

  const parsed = JSON.parse(readFileSync(packageJsonPath, "utf8")) as unknown;
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed) ||
    typeof (parsed as { scripts?: unknown }).scripts !== "object" ||
    (parsed as { scripts?: unknown }).scripts === null ||
    Array.isArray((parsed as { scripts?: unknown }).scripts)
  ) {
    return {};
  }

  const scripts = (parsed as { scripts: Record<string, unknown> }).scripts;
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(scripts)) {
    if (typeof value === "string") {
      result[key] = value;
    }
  }

  return result;
}

function isSafeValidationScript(script: string): boolean {
  const normalized = script.toLowerCase();
  return !/\b(watch|dev|serve|start|publish|deploy|push|release)\b/u.test(normalized);
}

function isDefaultNoTestScript(script: string): boolean {
  return /^echo\s+["']Error: no test specified["']\s*&&\s*exit\s+1$/u.test(script.trim());
}

export function createNodeNpmCheckPlan(options: CreateNodeNpmCheckPlanOptions): CheckPlan {
  const scripts = readPackageScripts(options.workspaceRoot);
  const commands: CheckCommand[] = [];
  for (const scriptName of ["typecheck", "lint", "test", "build"]) {
    const script = scripts[scriptName];
    if (script === undefined || !isSafeValidationScript(script)) {
      continue;
    }
    if (scriptName === "test" && isDefaultNoTestScript(script)) {
      continue;
    }
    commands.push({
      id: `npm:${scriptName}`,
      label: `npm ${scriptName}`,
      command: "npm",
      args: scriptName === "test" ? ["test"] : ["run", scriptName],
      required: true,
    });
  }

  if (commands.length === 0) {
    return {
      commands: [],
      skip_reason_code: DEFAULT_SKIP_REASON,
      skip_reason_summary: "No safe npm validation scripts were found.",
    };
  }

  return { commands };
}

function commandEnvironment(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    CI: "true",
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
    npm_config_audit: "false",
  };
}

function runCheckCommand(options: {
  workspaceRoot: string;
  command: CheckCommand;
  timeoutMs: number;
  termination?: ProcessTreeTerminationOptions;
  processCoordinator?: CheckProcessCoordinator;
}): Promise<CheckCommandResult> {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(options.command.command, options.command.args, {
      cwd: options.workspaceRoot,
      detached: process.platform !== "win32",
      env: commandEnvironment(),
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const managedProcess = createManagedChildProcess(child);
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let terminationPromise: Promise<unknown> | undefined;
    const terminate = (termination?: ProcessTreeTerminationOptions): Promise<unknown> => {
      terminationPromise ??= terminateManagedProcessTree(
        managedProcess,
        termination ?? options.termination,
      );
      return terminationPromise;
    };
    const release = options.processCoordinator?.register({
      markAborted: () => {
        aborted = true;
      },
      terminate,
    });
    const finish = (result: CheckCommandResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      release?.();
      if (aborted) {
        reject(new CheckExecutionAbortedError());
        return;
      }
      resolve(result);
    };
    const failTermination = (error: unknown): void => {
      if (settled) {
        return;
      }
      settled = true;
      reject(
        error instanceof Error
          ? error
          : new Error("Check process termination failed without a structured error."),
      );
    };
    const finishAfterTermination = (result: CheckCommandResult): void => {
      if (terminationPromise === undefined) {
        finish(result);
        return;
      }
      void terminationPromise.then(
        () => finish(result),
        (error) => failTermination(error),
      );
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      void terminate().catch(failTermination);
    }, options.timeoutMs);

    if (release === null) {
      void terminate().catch(failTermination);
    }

    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (error) => {
      clearTimeout(timeout);
      finishAfterTermination({
        id: options.command.id,
        label: options.command.label,
        command: options.command.command,
        args: options.command.args,
        status: "failed",
        duration_ms: Date.now() - startedAt,
        stdout: truncateOutput(Buffer.concat(stdout).toString("utf8")),
        stderr: truncateOutput(`${Buffer.concat(stderr).toString("utf8")}\n${error.message}`),
      });
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      finishAfterTermination({
        id: options.command.id,
        label: options.command.label,
        command: options.command.command,
        args: options.command.args,
        status: timedOut ? "timed_out" : code === 0 ? "passed" : "failed",
        ...(typeof code === "number" ? { exit_code: code } : {}),
        duration_ms: Date.now() - startedAt,
        stdout: truncateOutput(Buffer.concat(stdout).toString("utf8")),
        stderr: truncateOutput(Buffer.concat(stderr).toString("utf8")),
      });
    });
  });
}

export async function executeCheckPlan(
  options: ExecuteCheckPlanOptions,
): Promise<ChecksExecutionResult> {
  if (options.plan.commands.length === 0) {
    return {
      status: "skipped",
      commands: [],
      skip_reason_code: options.plan.skip_reason_code ?? DEFAULT_SKIP_REASON,
      skip_reason_summary:
        options.plan.skip_reason_summary ?? "No validation commands were available.",
    };
  }

  const commands: CheckCommandResult[] = [];
  for (const command of options.plan.commands) {
    commands.push(
      await runCheckCommand({
        workspaceRoot: options.workspaceRoot,
        command,
        timeoutMs: options.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS,
        ...(options.termination === undefined ? {} : { termination: options.termination }),
        ...(options.processCoordinator === undefined
          ? {}
          : { processCoordinator: options.processCoordinator }),
      }),
    );
  }

  const requiredCommands = options.plan.commands.filter((command) => command.required);
  const requiredResults = commands.filter((result) =>
    requiredCommands.some((command) => command.id === result.id),
  );
  if (requiredResults.length === 0) {
    return {
      status: "skipped",
      commands,
      skip_reason_code: options.plan.skip_reason_code ?? DEFAULT_SKIP_REASON,
      skip_reason_summary:
        options.plan.skip_reason_summary ?? "No required validation commands were available.",
    };
  }
  if (requiredResults.some((result) => result.status !== "passed")) {
    return {
      status: "failed",
      commands,
    };
  }

  return {
    status: "passed",
    commands,
  };
}
