import { spawn } from "node:child_process";
import { constants, accessSync } from "node:fs";
import { delimiter, join } from "node:path";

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

export function openLocalConsoleBrowser(
  url: string,
  options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {},
): boolean {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const command =
    platform === "darwin"
      ? "/usr/bin/open"
      : platform === "linux" && (env.DISPLAY !== undefined || env.WAYLAND_DISPLAY !== undefined)
        ? executableInPath("xdg-open", env)
        : null;
  if (command === null) {
    return false;
  }

  const child = spawn(command, [url], {
    detached: true,
    env,
    stdio: "ignore",
  });
  child.on("error", () => undefined);
  child.unref();
  return true;
}
