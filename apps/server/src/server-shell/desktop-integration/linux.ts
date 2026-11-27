import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";

import {
  requireDesktopCommand,
  runDesktopCommand,
  type DesktopCommandRunner,
  type DesktopInstallationIdentity,
  type DesktopPlatformAdapter,
} from "./platform.js";

const DESKTOP_FILE_NAME = "work.tenso.Tenso.desktop";
const DESKTOP_MIME = "x-scheme-handler/tenso";

export function findDesktopExecutable(name: string, env: NodeJS.ProcessEnv): string | null {
  for (const directory of (env.PATH ?? "").split(delimiter)) {
    if (directory.trim() === "") {
      continue;
    }
    const candidate = join(directory, name);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function quoteDesktopExecArgument(value: string): string {
  if (value.includes("\n") || value.includes("\r")) {
    throw new Error("Desktop executable paths cannot contain line breaks.");
  }
  const escaped = value.replaceAll("%", "%%").replace(/([\\"`$])/gu, "\\$1");
  return `"${escaped}"`;
}

export function renderLinuxDesktopEntry(
  identity: DesktopInstallationIdentity,
  iconPath: string,
): string {
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Version=1.0",
    "Name=Tenso",
    "Comment=Open the Tenso local project manager",
    `Exec=${quoteDesktopExecArgument(identity.nodeExecutable)} ${quoteDesktopExecArgument(identity.cliEntrypoint)} internal desktop-open %u`,
    `TryExec=${identity.nodeExecutable}`,
    `Icon=${iconPath}`,
    "Terminal=false",
    "NoDisplay=false",
    "StartupNotify=false",
    "Categories=Development;",
    `MimeType=${DESKTOP_MIME};`,
    "X-Tenso-Managed=true",
    "X-Tenso-Schema-Version=1",
    "",
  ].join("\n");
}

function writeAtomic(path: string, contents: string | Buffer, mode: number): void {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true });
  const temporaryPath = join(directory, `.tutti-${process.pid}-${Date.now()}.tmp`);
  try {
    writeFileSync(temporaryPath, contents, { mode });
    chmodSync(temporaryPath, mode);
    renameSync(temporaryPath, path);
    chmodSync(path, mode);
  } finally {
    rmSync(temporaryPath, { force: true });
  }
}

function removeOwnedAssociation(path: string): void {
  if (!existsSync(path)) {
    return;
  }
  const original = readFileSync(path, "utf8");
  let section = "";
  const lines = original.split(/\r?\n/u);
  const output: string[] = [];
  for (const line of lines) {
    const sectionMatch = /^\s*\[([^\]]+)\]\s*$/u.exec(line);
    if (sectionMatch !== null) {
      section = sectionMatch[1] ?? "";
      output.push(line);
      continue;
    }
    if (
      (section === "Default Applications" || section === "Added Associations") &&
      line.startsWith(`${DESKTOP_MIME}=`)
    ) {
      const handlers = line
        .slice(DESKTOP_MIME.length + 1)
        .split(";")
        .filter((handler) => handler !== "" && handler !== DESKTOP_FILE_NAME);
      if (handlers.length > 0) {
        output.push(`${DESKTOP_MIME}=${handlers.join(";")};`);
      }
      continue;
    }
    output.push(line);
  }
  const updated = output.join("\n");
  if (updated !== original) {
    writeAtomic(path, updated, 0o600);
  }
}

export function createLinuxDesktopAdapter(options: {
  homeDir: string;
  assetRoot: string;
  env?: NodeJS.ProcessEnv;
  runner?: DesktopCommandRunner;
}): DesktopPlatformAdapter {
  const env = options.env ?? process.env;
  const runner = options.runner ?? runDesktopCommand;
  const dataHome =
    env.XDG_DATA_HOME !== undefined && isAbsolute(env.XDG_DATA_HOME)
      ? env.XDG_DATA_HOME
      : join(options.homeDir, ".local", "share");
  const configHome =
    env.XDG_CONFIG_HOME !== undefined && isAbsolute(env.XDG_CONFIG_HOME)
      ? env.XDG_CONFIG_HOME
      : join(options.homeDir, ".config");
  const applicationsDir = join(dataHome, "applications");
  const entryPath = join(applicationsDir, DESKTOP_FILE_NAME);
  const iconPath = join(dataHome, "icons", "hicolor", "512x512", "apps", "work.tenso.Tenso.png");
  const assetIconPath = join(options.assetRoot, "Tenso-app.png");
  const xdgMime = findDesktopExecutable("xdg-mime", env);
  const updateDesktopDatabase = findDesktopExecutable("update-desktop-database", env);

  const inspect = () => {
    if (!existsSync(entryPath)) {
      return "missing" as const;
    }
    const contents = readFileSync(entryPath, "utf8");
    return contents.includes("X-Tenso-Managed=true") &&
      contents.includes("X-Tenso-Schema-Version=1")
      ? ("owned" as const)
      : ("conflict" as const);
  };

  return {
    platform: "linux",
    entryPath,
    inspect,
    install(identity) {
      if (inspect() === "conflict") {
        throw new Error("A desktop entry not managed by Tenso already occupies the target path.");
      }
      if (xdgMime === null || !existsSync(assetIconPath)) {
        throw new Error("The Linux desktop registration tools or packaged icon are unavailable.");
      }
      const previousEntry = existsSync(entryPath) ? readFileSync(entryPath) : null;
      const previousIcon = existsSync(iconPath) ? readFileSync(iconPath) : null;
      try {
        writeAtomic(entryPath, renderLinuxDesktopEntry(identity, iconPath), 0o644);
        mkdirSync(dirname(iconPath), { recursive: true });
        copyFileSync(assetIconPath, iconPath);
        chmodSync(iconPath, 0o644);
        requireDesktopCommand(
          runner,
          xdgMime,
          ["default", DESKTOP_FILE_NAME, DESKTOP_MIME],
          "Linux URL scheme registration",
        );
        if (updateDesktopDatabase !== null) {
          runner(updateDesktopDatabase, [applicationsDir]);
        }
      } catch (error) {
        if (previousEntry === null) {
          rmSync(entryPath, { force: true });
        } else {
          writeAtomic(entryPath, previousEntry, 0o644);
        }
        if (previousIcon === null) {
          rmSync(iconPath, { force: true });
        } else {
          writeAtomic(iconPath, previousIcon, 0o644);
        }
        throw error;
      }
    },
    remove() {
      const inspection = inspect();
      if (inspection === "conflict") {
        throw new Error("The existing Linux desktop entry is not managed by Tenso.");
      }
      if (inspection === "owned") {
        rmSync(entryPath, { force: true });
        rmSync(iconPath, { force: true });
      } else if (
        existsSync(iconPath) &&
        existsSync(assetIconPath) &&
        readFileSync(iconPath).equals(readFileSync(assetIconPath))
      ) {
        rmSync(iconPath, { force: true });
      }
      for (const mimeappsPath of new Set([
        join(configHome, "mimeapps.list"),
        join(applicationsDir, "mimeapps.list"),
      ])) {
        removeOwnedAssociation(mimeappsPath);
      }
      if (updateDesktopDatabase !== null) {
        runner(updateDesktopDatabase, [applicationsDir]);
      }
    },
  };
}

export function linuxDesktopRequirementsAvailable(
  assetRoot: string,
  env: NodeJS.ProcessEnv,
): boolean {
  return (
    findDesktopExecutable("xdg-mime", env) !== null &&
    existsSync(join(assetRoot, "Tenso-app.png"))
  );
}
