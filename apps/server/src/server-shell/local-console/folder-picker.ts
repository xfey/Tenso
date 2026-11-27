import { execFile } from "node:child_process";
import { constants, accessSync, existsSync, statSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type LocalFolderPickerKind = "macos" | "zenity" | "kdialog" | "unavailable";

export type LocalFolderPickResult =
  | { kind: "selected"; path: string }
  | { kind: "cancelled" }
  | { kind: "unavailable"; message: string };

function executableInPath(command: string, env: NodeJS.ProcessEnv): string | null {
  for (const directory of (env.PATH ?? "").split(delimiter)) {
    if (directory.trim() === "") {
      continue;
    }
    const candidate = join(directory, command);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Keep searching PATH.
    }
  }
  return null;
}

export function detectLocalFolderPicker(
  platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): { kind: LocalFolderPickerKind; executable?: string } {
  if (platform === "darwin") {
    return { kind: "macos", executable: "/usr/bin/osascript" };
  }
  if (platform !== "linux" || (env.DISPLAY === undefined && env.WAYLAND_DISPLAY === undefined)) {
    return { kind: "unavailable" };
  }

  const zenity = executableInPath("zenity", env);
  if (zenity !== null) {
    return { kind: "zenity", executable: zenity };
  }
  const kdialog = executableInPath("kdialog", env);
  if (kdialog !== null) {
    return { kind: "kdialog", executable: kdialog };
  }
  return { kind: "unavailable" };
}

function normalizeSelectedPath(stdout: string): string | null {
  const value = stdout.trim();
  if (value === "") {
    return null;
  }
  const selected = resolve(value);
  if (!existsSync(selected) || !statSync(selected).isDirectory()) {
    return null;
  }
  return selected;
}

export async function pickLocalFolder(
  options: {
    prompt?: string;
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
  } = {},
): Promise<LocalFolderPickResult> {
  const prompt = options.prompt ?? "Choose a Tenso project folder";
  const picker = detectLocalFolderPicker(options.platform, options.env);
  if (picker.kind === "unavailable" || picker.executable === undefined) {
    return {
      kind: "unavailable",
      message: "No desktop folder picker is available. Enter an absolute folder path instead.",
    };
  }

  const args =
    picker.kind === "macos"
      ? ["-e", `POSIX path of (choose folder with prompt ${JSON.stringify(prompt)})`]
      : picker.kind === "zenity"
        ? ["--file-selection", "--directory", `--title=${prompt}`]
        : ["--getexistingdirectory", resolve(process.cwd()), "--title", prompt];

  try {
    const result = await execFileAsync(picker.executable, args, {
      encoding: "utf8",
      env: options.env ?? process.env,
      maxBuffer: 16 * 1024,
      timeout: 120_000,
    });
    const selected = normalizeSelectedPath(result.stdout);
    return selected === null ? { kind: "cancelled" } : { kind: "selected", path: selected };
  } catch {
    return { kind: "cancelled" };
  }
}
