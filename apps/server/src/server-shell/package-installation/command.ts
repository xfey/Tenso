import { execFile, spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";

const DEFAULT_COMMAND_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_OUTPUT_BYTES = 16 * 1024;
const MAX_NPM_CANDIDATES = 12;

export type PackageCommandPlan = {
  executable: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  maxOutputBytes: number;
  shell: false;
};

export type PackageCommandResult = {
  status: number | null;
  stdout: string;
  stderr: string;
  errorCode?: "spawn_failed" | "timeout" | "output_limit";
};

export type SyncPackageCommandRunner = (plan: PackageCommandPlan) => PackageCommandResult;
export type PackageCommandRunner = (plan: PackageCommandPlan) => Promise<PackageCommandResult>;

function bounded(value: string | Buffer | null | undefined, maxBytes: number): string {
  const text = typeof value === "string" ? value : (value?.toString("utf8") ?? "");
  return Buffer.byteLength(text, "utf8") <= maxBytes
    ? text
    : Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8");
}

function classifyCommandError(code: unknown): NonNullable<PackageCommandResult["errorCode"]> {
  if (code === "ETIMEDOUT") {
    return "timeout";
  }
  if (code === "ENOBUFS") {
    return "output_limit";
  }
  return "spawn_failed";
}

export const runPackageCommandSync: SyncPackageCommandRunner = (plan) => {
  const result = spawnSync(plan.executable, [...plan.args], {
    encoding: "utf8",
    env: plan.env,
    maxBuffer: plan.maxOutputBytes,
    shell: plan.shell,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: plan.timeoutMs,
    windowsHide: true,
  });
  return {
    status: result.status,
    stdout: bounded(result.stdout, plan.maxOutputBytes),
    stderr: bounded(result.stderr, plan.maxOutputBytes),
    ...(result.error === undefined
      ? {}
      : {
          errorCode: classifyCommandError((result.error as NodeJS.ErrnoException).code),
        }),
  };
};

export const runPackageCommand: PackageCommandRunner = async (plan) =>
  await new Promise((resolveResult) => {
    execFile(
      plan.executable,
      [...plan.args],
      {
        encoding: "utf8",
        env: plan.env,
        maxBuffer: plan.maxOutputBytes,
        shell: plan.shell,
        timeout: plan.timeoutMs,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const errorWithCode = error as (NodeJS.ErrnoException & { killed?: boolean }) | null;
        resolveResult({
          status:
            errorWithCode === null
              ? 0
              : typeof errorWithCode.code === "number"
                ? errorWithCode.code
                : null,
          stdout: bounded(stdout, plan.maxOutputBytes),
          stderr: bounded(stderr, plan.maxOutputBytes),
          ...(errorWithCode === null
            ? {}
            : {
                errorCode:
                  errorWithCode.killed === true
                    ? "timeout"
                    : classifyCommandError(errorWithCode.code),
              }),
        });
      },
    );
  });

function executableCandidate(path: string): boolean {
  if (!isAbsolute(path) || !existsSync(path)) {
    return false;
  }
  try {
    if (!statSync(path).isFile()) {
      return false;
    }
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function packagePrefixNpmCandidate(packageRoot: string, packageName: string): string | null {
  const segments = packageName.split("/").reverse();
  let globalRoot = packageRoot;
  for (const segment of segments) {
    if (globalRoot.split(/[\\/]/u).at(-1) !== segment) {
      return null;
    }
    globalRoot = dirname(globalRoot);
  }
  if (globalRoot.split(/[\\/]/u).at(-1) !== "node_modules") {
    return null;
  }
  const libDirectory = dirname(globalRoot);
  if (libDirectory.split(/[\\/]/u).at(-1) !== "lib") {
    return null;
  }
  return join(dirname(libDirectory), "bin", "npm");
}

export function collectNpmExecutableCandidates(options: {
  env: NodeJS.ProcessEnv;
  nodeExecutable: string;
  packageRoot: string;
  packageName: string;
}): string[] {
  const collected: string[] = [];
  const add = (candidate: string | null) => {
    if (
      candidate !== null &&
      collected.length < MAX_NPM_CANDIDATES &&
      !collected.includes(candidate) &&
      executableCandidate(candidate)
    ) {
      collected.push(candidate);
    }
  };

  add(join(dirname(options.nodeExecutable), "npm"));
  add(packagePrefixNpmCandidate(options.packageRoot, options.packageName));
  for (const directory of (options.env.PATH ?? "").split(delimiter)) {
    if (directory.trim() !== "" && isAbsolute(directory)) {
      add(join(directory, "npm"));
    }
  }
  return collected;
}

const SAFE_ENVIRONMENT_KEYS = [
  "HOME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LOGNAME",
  "NO_PROXY",
  "TMPDIR",
  "USER",
] as const;

export function createNpmCommandEnvironment(options: {
  env: NodeJS.ProcessEnv;
  nodeExecutable: string;
}): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const key of SAFE_ENVIRONMENT_KEYS) {
    const value = options.env[key];
    if (value !== undefined && value !== "") {
      result[key] = value;
    }
  }
  const directories = [
    dirname(options.nodeExecutable),
    ...(options.env.PATH ?? "").split(delimiter).filter((entry) => isAbsolute(entry)),
  ];
  result.PATH = [...new Set(directories)].join(delimiter);
  result.NPM_CONFIG_UPDATE_NOTIFIER = "false";
  return result;
}

export function createPackageCommandPlan(options: {
  executable: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  timeoutMs?: number;
  maxOutputBytes?: number;
}): PackageCommandPlan {
  if (!isAbsolute(options.executable)) {
    throw new Error("Package commands require an absolute executable path.");
  }
  return {
    executable: options.executable,
    args: [...options.args],
    env: { ...options.env },
    timeoutMs: options.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
    maxOutputBytes: options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
    shell: false,
  };
}
