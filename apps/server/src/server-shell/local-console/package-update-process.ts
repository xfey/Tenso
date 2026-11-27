import { spawn, type ChildProcess } from "node:child_process";

import {
  releasePackageUpdateLockForCurrentProcess,
  releasePackageUpdateLockForExpectedPid,
  transferPackageUpdateLockFromCurrentProcess,
} from "./package-update-lock.js";
import { PackageUpdateLogger, withPackageUpdateLogDescriptor } from "./package-update-log.js";
import {
  updatePackageUpdateRuntimeRecord,
  type PackageUpdateRuntimeRecord,
} from "./package-update-record.js";
import type { PackageUpdatePreparationLease } from "./package-update-service.js";
import {
  parsePackageUpdateWorkerInput,
  runPackageUpdateWorker,
  type PackageUpdateWorkerInput,
} from "./package-update-worker.js";
import { runPackageUpdateCompletion } from "./package-update-completion.js";

const HANDSHAKE_TIMEOUT_MS = 30_000;

type PackageUpdateProcessMessage = {
  kind?: unknown;
  role?: unknown;
  input?: unknown;
};

export type HiddenPackageUpdateProcessPlan = {
  executable: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  shell: false;
};

export function buildHiddenPackageUpdateProcessPlan(options: {
  input: PackageUpdateWorkerInput;
  role: "worker" | "completion";
}): HiddenPackageUpdateProcessPlan {
  return {
    executable: options.input.installation.nodeExecutable,
    args: [
      options.input.cli_entrypoint,
      "internal",
      options.role === "worker" ? "package-update-worker" : "package-update-complete",
    ],
    cwd: options.input.tutti_home,
    env: {
      ...options.input.completion_environment,
      TUTTI_HOME: options.input.tutti_home,
    },
    shell: false,
  };
}

function sendProcessMessage(message: PackageUpdateProcessMessage): Promise<void> {
  return new Promise((resolveSend, rejectSend) => {
    if (process.send === undefined) {
      rejectSend(new Error("Package update process IPC is unavailable."));
      return;
    }
    process.send(message, (error) => {
      if (error === null) {
        resolveSend();
      } else {
        rejectSend(error);
      }
    });
  });
}

function sendChildMessage(
  child: ChildProcess,
  message: PackageUpdateProcessMessage,
): Promise<void> {
  return new Promise((resolveSend, rejectSend) => {
    if (!child.connected || child.send === undefined) {
      rejectSend(new Error("Package update child IPC is unavailable."));
      return;
    }
    child.send(message, (error) => {
      if (error === null) {
        resolveSend();
      } else {
        rejectSend(error);
      }
    });
  });
}

function waitForChildMessage(child: ChildProcess): Promise<PackageUpdateProcessMessage> {
  return new Promise((resolveMessage, rejectMessage) => {
    const timeout = setTimeout(() => {
      cleanup();
      rejectMessage(new Error("Package update child handshake timed out."));
    }, HANDSHAKE_TIMEOUT_MS);
    const onMessage = (message: unknown) => {
      cleanup();
      resolveMessage(message as PackageUpdateProcessMessage);
    };
    const onError = (error: Error) => {
      cleanup();
      rejectMessage(error);
    };
    const onExit = () => {
      cleanup();
      rejectMessage(new Error("Package update child exited during handshake."));
    };
    const cleanup = () => {
      clearTimeout(timeout);
      child.off("message", onMessage);
      child.off("error", onError);
      child.off("exit", onExit);
    };
    child.once("message", onMessage);
    child.once("error", onError);
    child.once("exit", onExit);
  });
}

function waitForProcessMessage(): Promise<PackageUpdateProcessMessage> {
  return new Promise((resolveMessage, rejectMessage) => {
    const timeout = setTimeout(() => {
      cleanup();
      rejectMessage(new Error("Package update parent handshake timed out."));
    }, HANDSHAKE_TIMEOUT_MS);
    const onMessage = (message: unknown) => {
      cleanup();
      resolveMessage(message as PackageUpdateProcessMessage);
    };
    const onDisconnect = () => {
      cleanup();
      rejectMessage(new Error("Package update parent disconnected during handshake."));
    };
    const cleanup = () => {
      clearTimeout(timeout);
      process.off("message", onMessage);
      process.off("disconnect", onDisconnect);
    };
    process.once("message", onMessage);
    process.once("disconnect", onDisconnect);
  });
}

function spawnHiddenPackageUpdateProcess(options: {
  input: PackageUpdateWorkerInput;
  role: "worker" | "completion";
}): ChildProcess {
  const plan = buildHiddenPackageUpdateProcessPlan(options);
  return withPackageUpdateLogDescriptor(options.input.tutti_home, (descriptor) =>
    spawn(plan.executable, plan.args, {
      cwd: plan.cwd,
      detached: true,
      env: plan.env,
      shell: plan.shell,
      stdio: ["ignore", descriptor, descriptor, "ipc"],
    }),
  );
}

function disconnectAndUnref(child: ChildProcess): void {
  child.unref();
  child.channel?.unref();
  if (child.connected) {
    child.disconnect();
  }
}

export async function spawnPackageUpdateWorkerProcess(options: {
  input: PackageUpdateWorkerInput;
  lease: PackageUpdatePreparationLease;
}): Promise<{ pid: number }> {
  const child = spawnHiddenPackageUpdateProcess({ input: options.input, role: "worker" });
  let handedOff = false;
  try {
    const ready = await waitForChildMessage(child);
    if (ready.kind !== "ready" || ready.role !== "worker") {
      throw new Error("Package update worker returned an invalid readiness message.");
    }
    await sendChildMessage(child, { kind: "input", input: options.input });
    const accepted = await waitForChildMessage(child);
    if (accepted.kind !== "accepted" || accepted.role !== "worker") {
      throw new Error("Package update worker rejected its internal input.");
    }
    if (child.pid === undefined) {
      throw new Error("Package update worker did not expose a process id.");
    }
    options.lease.handoffTo(child.pid);
    handedOff = true;
    await sendChildMessage(child, { kind: "start" });
    options.lease.release();
    disconnectAndUnref(child);
    return { pid: child.pid };
  } catch (error) {
    try {
      child.kill("SIGTERM");
    } catch {
      // The worker already exited.
    }
    if (handedOff) {
      options.lease.cancel();
    } else {
      options.lease.release();
    }
    throw error;
  }
}

async function startInstalledCompletion(
  input: PackageUpdateWorkerInput,
  record: PackageUpdateRuntimeRecord,
): Promise<void> {
  const child = spawnHiddenPackageUpdateProcess({ input, role: "completion" });
  let transferred = false;
  try {
    const ready = await waitForChildMessage(child);
    if (ready.kind !== "ready" || ready.role !== "completion" || child.pid === undefined) {
      throw new Error("Installed package completion did not become ready.");
    }
    updatePackageUpdateRuntimeRecord({
      tuttiHome: input.tutti_home,
      current: record,
      phase: "restarting",
      updaterPid: child.pid,
    });
    if (
      !transferPackageUpdateLockFromCurrentProcess({
        tuttiHome: input.tutti_home,
        nextPid: child.pid,
      })
    ) {
      throw new Error("Package update lock could not be handed to completion.");
    }
    transferred = true;
    await sendChildMessage(child, { kind: "start" });
    disconnectAndUnref(child);
  } catch (error) {
    try {
      child.kill("SIGTERM");
    } catch {
      // The completion process already exited.
    }
    if (transferred && child.pid !== undefined) {
      releasePackageUpdateLockForExpectedPid(input.tutti_home, child.pid);
    }
    throw error;
  }
}

export async function runPackageUpdateWorkerProtocol(): Promise<void> {
  await sendProcessMessage({ kind: "ready", role: "worker" });
  let input: PackageUpdateWorkerInput | null = null;
  try {
    const message = await waitForProcessMessage();
    input = message.kind === "input" ? parsePackageUpdateWorkerInput(message.input) : null;
    if (input === null) {
      await sendProcessMessage({ kind: "rejected", role: "worker" });
      return;
    }
    await sendProcessMessage({ kind: "accepted", role: "worker" });
    const start = await waitForProcessMessage();
    if (start.kind !== "start") {
      throw new Error("Package update worker did not receive its start signal.");
    }
    await runPackageUpdateWorker(input, {
      startCompletion: startInstalledCompletion,
    });
  } catch (error) {
    if (input !== null) {
      new PackageUpdateLogger({
        tuttiHome: input.tutti_home,
        privatePaths: [input.tutti_home, input.installation.packageRoot],
      }).append({
        level: "error",
        message: "Package update worker crashed.",
        reasonCode: "worker_crashed",
      });
      releasePackageUpdateLockForCurrentProcess(input.tutti_home);
    }
    throw error;
  }
}

export async function runPackageUpdateCompletionProtocol(): Promise<void> {
  await sendProcessMessage({ kind: "ready", role: "completion" });
  const start = await waitForProcessMessage();
  if (start.kind !== "start") {
    throw new Error("Package update completion did not receive its start signal.");
  }
  const tuttiHome = process.env.TUTTI_HOME;
  const cliEntrypoint = process.argv[1];
  if (tuttiHome === undefined || cliEntrypoint === undefined) {
    throw new Error("Package update completion environment is unavailable.");
  }
  await runPackageUpdateCompletion({
    tuttiHome,
    cliEntrypoint,
    env: process.env,
  });
}
