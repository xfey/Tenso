import type { ChildProcess } from "node:child_process";

export type ManagedChildProcess<TChild extends ChildProcess = ChildProcess> = {
  child: TChild;
  processGroupId?: number;
  hasClosed: () => boolean;
  closed: Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>;
};

export type ProcessTreeTerminationOptions = {
  termGraceMs?: number;
  killGraceMs?: number;
  pollIntervalMs?: number;
};

export class ProcessTreeTerminationError extends Error {
  constructor(
    public readonly code: "process_tree_not_terminated",
    message: string,
  ) {
    super(message);
    this.name = "ProcessTreeTerminationError";
  }
}

const DEFAULT_TERM_GRACE_MS = 3_000;
const DEFAULT_KILL_GRACE_MS = 2_000;
const DEFAULT_POLL_INTERVAL_MS = 25;

export function systemErrorCode(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (typeof error.code === "string" || typeof error.code === "number")
  ) {
    return String(error.code);
  }
  return error instanceof Error && error.name !== "" ? error.name : "UnknownError";
}

export function createManagedChildProcess<TChild extends ChildProcess>(
  child: TChild,
): ManagedChildProcess<TChild> {
  let closedState = false;
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      let settled = false;
      const settle = (code: number | null, signal: NodeJS.Signals | null): void => {
        if (settled) {
          return;
        }
        settled = true;
        closedState = true;
        resolve({ code, signal });
      };

      if (child.exitCode !== null || child.signalCode !== null) {
        settle(child.exitCode, child.signalCode);
        return;
      }

      child.once("close", settle);
      child.once("error", () => settle(child.exitCode, child.signalCode));
    },
  );

  return {
    child,
    ...(process.platform === "win32" || child.pid === undefined
      ? {}
      : { processGroupId: child.pid }),
    hasClosed: () => closedState,
    closed,
  };
}

function processGroupIsAlive(processGroupId: number): boolean {
  try {
    process.kill(-processGroupId, 0);
    return true;
  } catch (error) {
    return systemErrorCode(error) !== "ESRCH";
  }
}

function childIsAlive(managedProcess: ManagedChildProcess): boolean {
  return (
    !managedProcess.hasClosed() &&
    managedProcess.child.exitCode === null &&
    managedProcess.child.signalCode === null
  );
}

function processTreeIsAlive(managedProcess: ManagedChildProcess): boolean {
  if (managedProcess.processGroupId !== undefined) {
    return processGroupIsAlive(managedProcess.processGroupId);
  }
  return childIsAlive(managedProcess);
}

function sendProcessTreeSignal(
  managedProcess: ManagedChildProcess,
  signal: NodeJS.Signals,
): void {
  if (managedProcess.processGroupId !== undefined) {
    try {
      process.kill(-managedProcess.processGroupId, signal);
      return;
    } catch (error) {
      if (systemErrorCode(error) === "ESRCH") {
        return;
      }
    }
  }

  if (childIsAlive(managedProcess)) {
    try {
      managedProcess.child.kill(signal);
    } catch {
      // The bounded wait below decides whether termination actually succeeded.
    }
  }
}

function wait(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

async function waitForProcessTreeExit(
  managedProcess: ManagedChildProcess,
  timeoutMs: number,
  pollIntervalMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (processTreeIsAlive(managedProcess)) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      return false;
    }
    await wait(Math.min(pollIntervalMs, remainingMs));
  }

  await Promise.race([managedProcess.closed.then(() => undefined), wait(pollIntervalMs)]);
  return !processTreeIsAlive(managedProcess);
}

export async function terminateManagedProcessTree(
  managedProcess: ManagedChildProcess,
  options: ProcessTreeTerminationOptions = {},
): Promise<{ forced: boolean }> {
  if (!processTreeIsAlive(managedProcess)) {
    await managedProcess.closed;
    return { forced: false };
  }

  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  sendProcessTreeSignal(managedProcess, "SIGTERM");
  if (
    await waitForProcessTreeExit(
      managedProcess,
      options.termGraceMs ?? DEFAULT_TERM_GRACE_MS,
      pollIntervalMs,
    )
  ) {
    return { forced: false };
  }

  sendProcessTreeSignal(managedProcess, "SIGKILL");
  if (
    await waitForProcessTreeExit(
      managedProcess,
      options.killGraceMs ?? DEFAULT_KILL_GRACE_MS,
      pollIntervalMs,
    )
  ) {
    return { forced: true };
  }

  throw new ProcessTreeTerminationError(
    "process_tree_not_terminated",
    "Child process tree did not terminate within the bounded shutdown window.",
  );
}
