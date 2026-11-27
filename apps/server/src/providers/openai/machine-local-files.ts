import {
  chmodSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";

export type JsonFileReadResult =
  | {
      kind: "missing";
    }
  | {
      kind: "parse_failed";
    }
  | {
      kind: "loaded";
      value: unknown;
    };

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

export function ensurePrivateDirectory(directoryPath: string): void {
  mkdirSync(directoryPath, { recursive: true, mode: 0o700 });
  chmodSync(directoryPath, 0o700);
}

export function writePrivateJsonFile(filePath: string, value: unknown): void {
  ensurePrivateDirectory(dirname(filePath));
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  chmodSync(filePath, 0o600);
}

export function writePrivateTextFileAtomically(filePath: string, value: string): void {
  const directoryPath = dirname(filePath);
  ensurePrivateDirectory(directoryPath);
  const temporaryPath = join(
    directoryPath,
    `.${basename(filePath)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`,
  );
  let descriptor: number | undefined;

  try {
    descriptor = openSync(temporaryPath, "wx", 0o600);
    writeFileSync(descriptor, value, { encoding: "utf8" });
    closeSync(descriptor);
    descriptor = undefined;
    renameSync(temporaryPath, filePath);
  } catch (error) {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch {
        // Preserve the original write or close failure.
      }
    }
    try {
      unlinkSync(temporaryPath);
    } catch {
      // The temporary file may already have been renamed or never created.
    }
    throw error;
  }
}

export function readJsonFile(filePath: string): JsonFileReadResult {
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") {
      return { kind: "missing" };
    }

    throw error;
  }

  try {
    return { kind: "loaded", value: JSON.parse(raw) as unknown };
  } catch {
    return { kind: "parse_failed" };
  }
}

export function readTextFile(
  filePath: string,
): { kind: "missing" } | { kind: "loaded"; value: string } {
  try {
    return { kind: "loaded", value: readFileSync(filePath, "utf8") };
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") {
      return { kind: "missing" };
    }

    throw error;
  }
}
