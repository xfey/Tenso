import { writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import {
  createManagedChildProcess,
  ProcessTreeTerminationError,
  systemErrorCode,
  terminateManagedProcessTree,
  type ManagedChildProcess,
  type ProcessTreeTerminationOptions,
} from "../../../process-tree.js";

export type ManagedCodexAppServerProcess = ManagedChildProcess;
export type CodexAppServerTerminationOptions = ProcessTreeTerminationOptions;
export const createManagedProcess = createManagedChildProcess;

export type CodexAppServerLifecycleIncident =
  | {
      code: "protocol_close_failed";
      error_code: string;
    }
  | {
      code: "temp_cleanup_failed";
      error_code: string;
    }
  | {
      code: "process_termination_failed";
      error_code: string;
    };

export type CodexAppServerInvocationCloseResult = {
  forced: boolean;
  cleanup_status: "removed" | "kept" | "failed";
};

export class CodexAppServerLifecycleError extends Error {
  constructor(
    public readonly code: "process_tree_not_terminated",
    message: string,
  ) {
    super(message);
    this.name = "CodexAppServerLifecycleError";
  }
}

const TEMP_ROOT_CLEANUP_MAX_RETRIES = 4;
const TEMP_ROOT_CLEANUP_RETRY_DELAY_MS = 50;
export const CODEX_APP_SERVER_OWNER_MARKER_FILE = ".tutti-app-server-owner.json";
export const CODEX_APP_SERVER_TEMP_PREFIXES = [
  "tutti-codex-readonly-procedure-",
  "tutti-codex-workspace-write-run-",
  "tutti-codex-app-server-smoke-",
] as const;

export async function terminateCodexAppServerProcessTree(
  managedProcess: ManagedCodexAppServerProcess,
  options: CodexAppServerTerminationOptions = {},
): Promise<{ forced: boolean }> {
  try {
    return await terminateManagedProcessTree(managedProcess, options);
  } catch (error) {
    if (error instanceof ProcessTreeTerminationError) {
      throw new CodexAppServerLifecycleError(
        "process_tree_not_terminated",
        "Codex app-server process tree did not terminate within the bounded shutdown window.",
      );
    }
    throw error;
  }
}

async function removeTempRootWithRetries(tempRoot: string): Promise<void> {
  await rm(tempRoot, {
    recursive: true,
    force: true,
    maxRetries: TEMP_ROOT_CLEANUP_MAX_RETRIES,
    retryDelay: TEMP_ROOT_CLEANUP_RETRY_DELAY_MS,
  });
}

export class CodexAppServerInvocation {
  private closePromise: Promise<CodexAppServerInvocationCloseResult> | undefined;

  constructor(
    private readonly options: {
      managedProcess: ManagedCodexAppServerProcess;
      tempRoot: string;
      closeProtocol: () => void | Promise<void>;
      keepTemp?: boolean;
      termination?: CodexAppServerTerminationOptions;
      removeTempRoot?: (tempRoot: string) => Promise<void>;
      onIncident?: (incident: CodexAppServerLifecycleIncident) => void;
    },
  ) {
    try {
      writeFileSync(
        join(options.tempRoot, CODEX_APP_SERVER_OWNER_MARKER_FILE),
        JSON.stringify({
          version: 1,
          owner_pid: process.pid,
          process_group_id: options.managedProcess.processGroupId ?? null,
          created_at: new Date().toISOString(),
          keep_temp: options.keepTemp === true,
        }),
        { encoding: "utf8", mode: 0o600 },
      );
    } catch {
      // The marker is defense-in-depth for later stale cleanup, not an invocation prerequisite.
    }
  }

  close(): Promise<CodexAppServerInvocationCloseResult> {
    this.closePromise ??= this.closeOnce();
    return this.closePromise;
  }

  reportProcessTerminationFailure(error: unknown): void {
    this.emitIncident({
      code: "process_termination_failed",
      error_code: systemErrorCode(error),
    });
  }

  private emitIncident(incident: CodexAppServerLifecycleIncident): void {
    try {
      this.options.onIncident?.(incident);
    } catch {
      // Diagnostic hooks must never change provider lifecycle semantics.
    }
  }

  private async closeOnce(): Promise<CodexAppServerInvocationCloseResult> {
    try {
      await this.options.closeProtocol();
    } catch (error) {
      this.emitIncident({
        code: "protocol_close_failed",
        error_code: systemErrorCode(error),
      });
    }

    const termination = await terminateCodexAppServerProcessTree(
      this.options.managedProcess,
      this.options.termination,
    );
    if (this.options.keepTemp === true) {
      return { forced: termination.forced, cleanup_status: "kept" };
    }

    try {
      await (this.options.removeTempRoot ?? removeTempRootWithRetries)(this.options.tempRoot);
      return { forced: termination.forced, cleanup_status: "removed" };
    } catch (error) {
      this.emitIncident({
        code: "temp_cleanup_failed",
        error_code: systemErrorCode(error),
      });
      return { forced: termination.forced, cleanup_status: "failed" };
    }
  }
}
