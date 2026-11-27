import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 35_000;
const LOCK_POLL_MS = 100;

type LifecycleLockTiming = {
  staleMs: number;
  waitMs: number;
  pollMs: number;
};

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

function lockPath(tuttiHome: string): string {
  return join(tuttiHome, "runtime", "local-console.lock");
}

function ensurePrivateRuntimeDirectory(tuttiHome: string): void {
  const directory = dirname(lockPath(tuttiHome));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
}

function lockOwnerAlive(path: string): boolean {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as { pid?: unknown };
    if (!Number.isInteger(value.pid)) {
      return false;
    }
    process.kill(value.pid as number, 0);
    return true;
  } catch (error) {
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === "EPERM"
    );
  }
}

function removeStaleLock(path: string, now: () => number, staleMs: number): boolean {
  try {
    const age = now() - statSync(path).mtimeMs;
    if (age < staleMs || lockOwnerAlive(path)) {
      return false;
    }
    unlinkSync(path);
    return true;
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === "ENOENT"
    ) {
      return true;
    }
    return false;
  }
}

async function acquireLock(options: {
  tuttiHome: string;
  now?: () => number;
  timing?: LifecycleLockTiming;
}): Promise<() => void> {
  const now = options.now ?? Date.now;
  const timing = options.timing ?? {
    staleMs: LOCK_STALE_MS,
    waitMs: LOCK_WAIT_MS,
    pollMs: LOCK_POLL_MS,
  };
  const path = lockPath(options.tuttiHome);
  const deadline = now() + timing.waitMs;
  const ownerId = randomBytes(16).toString("base64url");
  ensurePrivateRuntimeDirectory(options.tuttiHome);

  while (now() < deadline) {
    try {
      const descriptor = openSync(
        path,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
        0o600,
      );
      try {
        writeFileSync(
          descriptor,
          `${JSON.stringify({
            pid: process.pid,
            owner_id: ownerId,
            acquired_at: new Date(now()).toISOString(),
          })}\n`,
          "utf8",
        );
      } finally {
        closeSync(descriptor);
      }
      chmodSync(path, 0o600);
      return () => {
        try {
          let record: { owner_id?: unknown };
          try {
            record = JSON.parse(readFileSync(path, "utf8")) as { owner_id?: unknown };
          } catch {
            return;
          }
          if (record.owner_id !== ownerId) {
            return;
          }
          unlinkSync(path);
        } catch (error) {
          if (
            typeof error !== "object" ||
            error === null ||
            !("code" in error) ||
            (error as { code?: unknown }).code !== "ENOENT"
          ) {
            throw error;
          }
        }
      };
    } catch (error) {
      if (
        typeof error !== "object" ||
        error === null ||
        !("code" in error) ||
        (error as { code?: unknown }).code !== "EEXIST"
      ) {
        throw error;
      }
      removeStaleLock(path, now, timing.staleMs);
      await delay(timing.pollMs);
    }
  }
  throw new Error("Timed out waiting for the Tenso service lifecycle lock.");
}

export async function withLocalConsoleLifecycleLock<T>(options: {
  tuttiHome: string;
  run: () => Promise<T>;
  now?: () => number;
  timing?: Partial<LifecycleLockTiming>;
}): Promise<T> {
  const timing =
    options.timing === undefined
      ? undefined
      : {
          staleMs: options.timing.staleMs ?? LOCK_STALE_MS,
          waitMs: options.timing.waitMs ?? LOCK_WAIT_MS,
          pollMs: options.timing.pollMs ?? LOCK_POLL_MS,
        };
  const release = await acquireLock({
    tuttiHome: options.tuttiHome,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(timing === undefined ? {} : { timing }),
  });
  try {
    return await options.run();
  } finally {
    release();
  }
}
