import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

export type LocalConsoleRuntimeEndpoint = {
  schema_version: 2;
  instance_id: string;
  pid: number;
  base_url: string;
  control_token: string;
  version: string;
  entrypoint: string;
  started_at: string;
};

export type LegacyLocalConsoleRuntimeEndpoint = {
  schema_version: 1;
  pid: number;
  base_url: string;
  control_token: string;
  started_at: string;
};

export type ReadableLocalConsoleRuntimeEndpoint =
  | LocalConsoleRuntimeEndpoint
  | LegacyLocalConsoleRuntimeEndpoint;

function endpointPath(tuttiHome: string): string {
  return join(tuttiHome, "runtime", "local-console.json");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasSharedEndpointFields(value: Record<string, unknown>): boolean {
  return (
    typeof value.pid === "number" &&
    Number.isInteger(value.pid) &&
    typeof value.base_url === "string" &&
    /^http:\/\/127\.0\.0\.1:\d+$/u.test(value.base_url) &&
    typeof value.control_token === "string" &&
    value.control_token.length >= 32 &&
    typeof value.started_at === "string"
  );
}

function isEndpoint(value: unknown): value is ReadableLocalConsoleRuntimeEndpoint {
  if (!isRecord(value) || !hasSharedEndpointFields(value)) {
    return false;
  }
  if (value.schema_version === 1) {
    return true;
  }
  return (
    value.schema_version === 2 &&
    typeof value.instance_id === "string" &&
    value.instance_id.length >= 16 &&
    typeof value.version === "string" &&
    value.version.trim() !== "" &&
    typeof value.entrypoint === "string" &&
    value.entrypoint.trim() !== ""
  );
}

export function createLocalConsoleSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function readLocalConsoleRuntimeEndpoint(
  tuttiHome: string,
): ReadableLocalConsoleRuntimeEndpoint | null {
  const path = endpointPath(tuttiHome);
  if (!existsSync(path)) {
    return null;
  }

  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return isEndpoint(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeLocalConsoleRuntimeEndpoint(options: {
  tuttiHome: string;
  instanceId: string;
  pid: number;
  baseUrl: string;
  controlToken: string;
  version: string;
  entrypoint: string;
  now?: () => Date;
}): LocalConsoleRuntimeEndpoint {
  const record: LocalConsoleRuntimeEndpoint = {
    schema_version: 2,
    instance_id: options.instanceId,
    pid: options.pid,
    base_url: options.baseUrl,
    control_token: options.controlToken,
    version: options.version,
    entrypoint: options.entrypoint,
    started_at: (options.now ?? (() => new Date()))().toISOString(),
  };
  if (!isEndpoint(record)) {
    throw new Error("Local Console runtime endpoint is invalid.");
  }

  const path = endpointPath(options.tuttiHome);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);
  const temporaryPath = `${path}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(record, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  chmodSync(temporaryPath, 0o600);
  renameSync(temporaryPath, path);
  chmodSync(path, 0o600);
  return record;
}

export function deleteLocalConsoleRuntimeEndpoint(options: {
  tuttiHome: string;
  expectedControlToken?: string;
}): void {
  const path = endpointPath(options.tuttiHome);
  if (!existsSync(path)) {
    return;
  }
  if (options.expectedControlToken !== undefined) {
    const current = readLocalConsoleRuntimeEndpoint(options.tuttiHome);
    if (current === null || current.control_token !== options.expectedControlToken) {
      return;
    }
  }

  unlinkSync(path);
}
