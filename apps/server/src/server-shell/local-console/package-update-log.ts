import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { redactAndTruncateText, serializeRuntimeLogLine } from "@tutti/shared/utils";

const PACKAGE_UPDATE_LOG_MAX_BYTES = 2 * 1024 * 1024;
const PACKAGE_UPDATE_OUTPUT_MAX_CHARS = 16 * 1024;

export function packageUpdateLogPath(tuttiHome: string): string {
  return join(tuttiHome, "logs", "package-update.log");
}

function preparePackageUpdateLog(tuttiHome: string): string {
  const path = packageUpdateLogPath(tuttiHome);
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  if (existsSync(path) && statSync(path).size >= PACKAGE_UPDATE_LOG_MAX_BYTES) {
    const previous = `${path}.1`;
    if (existsSync(previous)) {
      unlinkSync(previous);
    }
    renameSync(path, previous);
  }
  return path;
}

export function withPackageUpdateLogDescriptor<T>(
  tuttiHome: string,
  run: (descriptor: number) => T,
): T {
  const path = preparePackageUpdateLog(tuttiHome);
  const descriptor = openSync(path, "a", 0o600);
  chmodSync(path, 0o600);
  try {
    return run(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

export function redactPackageUpdateOutput(value: string, privatePaths: readonly string[]): string {
  let redacted = redactAndTruncateText(value, PACKAGE_UPDATE_OUTPUT_MAX_CHARS);
  for (const path of [...privatePaths, tmpdir()].filter((entry) => entry !== "")) {
    redacted = redacted.replaceAll(path, "[REDACTED:local_path]");
  }
  return redacted.replace(
    /(^|[\s"'`=:(])(?:\/tmp\/|\/private\/tmp\/)[^\s"',)]+/gu,
    "$1[REDACTED:local_path]",
  );
}

export class PackageUpdateLogger {
  readonly #tuttiHome: string;
  readonly #privatePaths: readonly string[];
  readonly #now: () => Date;

  constructor(options: { tuttiHome: string; privatePaths?: readonly string[]; now?: () => Date }) {
    this.#tuttiHome = options.tuttiHome;
    this.#privatePaths = options.privatePaths ?? [];
    this.#now = options.now ?? (() => new Date());
  }

  append(options: {
    level: "info" | "warn" | "error";
    message: string;
    phase?: string;
    reasonCode?: string;
    stdout?: string;
    stderr?: string;
  }): void {
    const path = preparePackageUpdateLog(this.#tuttiHome);
    const fields = {
      ...(options.phase === undefined ? {} : { phase: options.phase }),
      ...(options.reasonCode === undefined ? {} : { reason_code: options.reasonCode }),
      ...(options.stdout === undefined
        ? {}
        : { stdout: redactPackageUpdateOutput(options.stdout, this.#privatePaths) }),
      ...(options.stderr === undefined
        ? {}
        : { stderr: redactPackageUpdateOutput(options.stderr, this.#privatePaths) }),
    };
    const line = serializeRuntimeLogLine({
      level: options.level,
      service: "tutti-package-update",
      component: "worker",
      message: options.message,
      fields,
      now: this.#now,
    });
    appendFileSync(path, `${line}\n`, { encoding: "utf8", mode: 0o600 });
    chmodSync(path, 0o600);
  }
}
