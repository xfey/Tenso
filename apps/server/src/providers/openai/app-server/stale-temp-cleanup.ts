import { lstat, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { systemErrorCode } from "../../../process-tree.js";
import {
  CODEX_APP_SERVER_OWNER_MARKER_FILE,
  CODEX_APP_SERVER_TEMP_PREFIXES,
} from "./invocation-lifecycle.js";

type OwnerMarker = {
  version: 1;
  owner_pid: number;
  process_group_id: number | null;
  created_at: string;
  keep_temp?: boolean;
};

export type StaleCodexTempCleanupResult = {
  scanned_count: number;
  eligible_count: number;
  removed_count: number;
  failed_count: number;
};

const DEFAULT_MINIMUM_AGE_MS = 24 * 60 * 60 * 1_000;
const MAX_MARKER_BYTES = 4 * 1_024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseMarker(value: unknown): OwnerMarker | null {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    typeof value.owner_pid !== "number" ||
    !Number.isSafeInteger(value.owner_pid) ||
    value.owner_pid <= 0 ||
    !(
      value.process_group_id === null ||
      (typeof value.process_group_id === "number" &&
        Number.isSafeInteger(value.process_group_id) &&
        value.process_group_id > 0)
    ) ||
    typeof value.created_at !== "string" ||
    !Number.isFinite(new Date(value.created_at).getTime()) ||
    !(value.keep_temp === undefined || typeof value.keep_temp === "boolean")
  ) {
    return null;
  }
  return value as OwnerMarker;
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return systemErrorCode(error) !== "ESRCH";
  }
}

function processGroupIsAlive(processGroupId: number): boolean {
  if (process.platform === "win32") {
    return false;
  }
  try {
    process.kill(-processGroupId, 0);
    return true;
  } catch (error) {
    return systemErrorCode(error) !== "ESRCH";
  }
}

function hasManagedPrefix(name: string): boolean {
  return CODEX_APP_SERVER_TEMP_PREFIXES.some((prefix) => name.startsWith(prefix));
}

async function readOwnerMarker(root: string): Promise<OwnerMarker | null> {
  try {
    const markerPath = join(root, CODEX_APP_SERVER_OWNER_MARKER_FILE);
    const markerStat = await stat(markerPath);
    if (!markerStat.isFile() || markerStat.size > MAX_MARKER_BYTES) {
      return null;
    }
    return parseMarker(JSON.parse(await readFile(markerPath, "utf8")) as unknown);
  } catch {
    return null;
  }
}

export async function cleanupStaleCodexAppServerTempRoots(
  options: {
    tempDirectory?: string;
    minimumAgeMs?: number;
    now?: () => Date;
    removeTempRoot?: (root: string) => Promise<void>;
    onIncident?: (incident: { code: "stale_temp_cleanup_failed"; error_code: string }) => void;
  } = {},
): Promise<StaleCodexTempCleanupResult> {
  const tempDirectory = options.tempDirectory ?? tmpdir();
  const nowMs = (options.now ?? (() => new Date()))().getTime();
  const minimumAgeMs = options.minimumAgeMs ?? DEFAULT_MINIMUM_AGE_MS;
  const result: StaleCodexTempCleanupResult = {
    scanned_count: 0,
    eligible_count: 0,
    removed_count: 0,
    failed_count: 0,
  };
  let names: string[];
  try {
    names = await readdir(tempDirectory);
  } catch (error) {
    options.onIncident?.({
      code: "stale_temp_cleanup_failed",
      error_code: systemErrorCode(error),
    });
    return { ...result, failed_count: 1 };
  }

  for (const name of names) {
    if (!hasManagedPrefix(name)) {
      continue;
    }
    result.scanned_count += 1;
    const root = join(tempDirectory, name);
    let rootStat;
    try {
      rootStat = await lstat(root);
    } catch {
      continue;
    }
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      continue;
    }
    const marker = await readOwnerMarker(root);
    if (marker === null || marker.keep_temp === true) {
      continue;
    }
    const createdAtMs = new Date(marker.created_at).getTime();
    const lastTouchedMs = Math.max(createdAtMs, rootStat.mtimeMs);
    if (nowMs - lastTouchedMs < minimumAgeMs) {
      continue;
    }
    if (
      processIsAlive(marker.owner_pid) ||
      (marker.process_group_id !== null && processGroupIsAlive(marker.process_group_id))
    ) {
      continue;
    }

    result.eligible_count += 1;
    try {
      await (options.removeTempRoot ?? ((target) => rm(target, { recursive: true, force: true })))(
        root,
      );
      result.removed_count += 1;
    } catch (error) {
      result.failed_count += 1;
      options.onIncident?.({
        code: "stale_temp_cleanup_failed",
        error_code: systemErrorCode(error),
      });
    }
  }

  return result;
}
