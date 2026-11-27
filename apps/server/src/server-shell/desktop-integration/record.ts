import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import type { DesktopPlatform } from "./platform.js";

export type DesktopIntegrationRecord = {
  schema_version: 1;
  state: "installed" | "removed";
  platform: DesktopPlatform;
  entry_path: string;
  protocol: "tenso";
  package_version: string;
  node_executable: string;
  cli_entrypoint: string;
  updated_at: string;
};

const RECORD_KEYS = [
  "schema_version",
  "state",
  "platform",
  "entry_path",
  "protocol",
  "package_version",
  "node_executable",
  "cli_entrypoint",
  "updated_at",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

export function parseDesktopIntegrationRecord(value: unknown): DesktopIntegrationRecord {
  if (!isRecord(value) || Object.keys(value).some((key) => !RECORD_KEYS.includes(key as never))) {
    throw new Error("The desktop integration record is invalid.");
  }
  if (
    value.schema_version !== 1 ||
    (value.state !== "installed" && value.state !== "removed") ||
    (value.platform !== "darwin" && value.platform !== "linux") ||
    value.protocol !== "tenso" ||
    !isNonEmptyString(value.entry_path) ||
    !isNonEmptyString(value.package_version) ||
    !isNonEmptyString(value.node_executable) ||
    !isNonEmptyString(value.cli_entrypoint) ||
    !isNonEmptyString(value.updated_at) ||
    Number.isNaN(Date.parse(value.updated_at))
  ) {
    throw new Error("The desktop integration record is invalid.");
  }
  return value as DesktopIntegrationRecord;
}

export function desktopIntegrationRecordPath(tuttiHome: string): string {
  return join(tuttiHome, "desktop", "tenso.json");
}

export function readDesktopIntegrationRecord(tuttiHome: string): DesktopIntegrationRecord | null {
  const path = desktopIntegrationRecordPath(tuttiHome);
  if (!existsSync(path)) {
    return null;
  }
  return parseDesktopIntegrationRecord(JSON.parse(readFileSync(path, "utf8")));
}

export function writeDesktopIntegrationRecord(
  tuttiHome: string,
  record: DesktopIntegrationRecord,
): void {
  const validated = parseDesktopIntegrationRecord(record);
  const path = desktopIntegrationRecordPath(tuttiHome);
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  const temporaryPath = join(directory, `.tenso-${process.pid}-${Date.now()}.tmp`);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporaryPath, "wx", 0o600);
    writeFileSync(descriptor, `${JSON.stringify(validated, null, 2)}\n`, "utf8");
    closeSync(descriptor);
    descriptor = undefined;
    chmodSync(temporaryPath, 0o600);
    renameSync(temporaryPath, path);
    chmodSync(path, 0o600);
  } finally {
    if (descriptor !== undefined) {
      closeSync(descriptor);
    }
    if (existsSync(temporaryPath)) {
      unlinkSync(temporaryPath);
    }
  }
}
