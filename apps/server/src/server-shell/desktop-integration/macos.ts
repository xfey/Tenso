import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import {
  requireDesktopCommand,
  runDesktopCommand,
  type DesktopCommandRunner,
  type DesktopInstallationIdentity,
  type DesktopPlatformAdapter,
} from "./platform.js";

const BUNDLE_IDENTIFIER = "work.tenso.desktop";
const LAUNCH_SERVICES_REGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

function plistValue(runner: DesktopCommandRunner, plistPath: string, key: string): string | null {
  const result = runner("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", plistPath]);
  return result.status === 0 ? result.stdout.trim() : null;
}

export function renderMacosHandlerTemplate(
  template: string,
  identity: DesktopInstallationIdentity,
): string {
  const nodeToken = "__TUTTI_NODE_EXECUTABLE_STRING__";
  const cliToken = "__TUTTI_CLI_ENTRYPOINT_STRING__";
  if (!template.includes(nodeToken) || !template.includes(cliToken)) {
    throw new Error("The packaged macOS desktop handler template is invalid.");
  }
  return template
    .replace(nodeToken, JSON.stringify(identity.nodeExecutable))
    .replace(cliToken, JSON.stringify(identity.cliEntrypoint));
}

export function createMacosDesktopAdapter(options: {
  homeDir: string;
  assetRoot: string;
  runner?: DesktopCommandRunner;
}): DesktopPlatformAdapter {
  const runner = options.runner ?? runDesktopCommand;
  const applicationsDir = join(options.homeDir, "Applications");
  const entryPath = join(applicationsDir, "Tenso.app");
  const templatePath = join(options.assetRoot, "macos-handler.applescript");
  const iconPath = join(options.assetRoot, "Tenso.icns");

  const inspect = () => {
    if (!existsSync(entryPath)) {
      return "missing" as const;
    }
    const plistPath = join(entryPath, "Contents", "Info.plist");
    if (!existsSync(plistPath)) {
      return "conflict" as const;
    }
    const identifier = plistValue(runner, plistPath, "CFBundleIdentifier");
    const managed = plistValue(runner, plistPath, "TensoManaged");
    const schemaVersion = plistValue(runner, plistPath, "TensoSchemaVersion");
    return identifier === BUNDLE_IDENTIFIER && managed === "true" && schemaVersion === "1"
      ? ("owned" as const)
      : ("conflict" as const);
  };

  return {
    platform: "darwin",
    entryPath,
    inspect,
    install(identity) {
      if (inspect() === "conflict") {
        throw new Error("An application not managed by Tenso already occupies the desktop entry.");
      }
      if (!existsSync(templatePath) || !existsSync(iconPath)) {
        throw new Error("The packaged macOS desktop assets are unavailable.");
      }

      mkdirSync(applicationsDir, { recursive: true });
      const temporaryRoot = mkdtempSync(join(applicationsDir, ".tutti-desktop-"));
      const sourcePath = join(temporaryRoot, "handler.applescript");
      const compiledPath = join(temporaryRoot, "Tenso.app");
      const previousPath = join(temporaryRoot, "Tenso.previous.app");
      let previousMoved = false;
      let installedMoved = false;
      try {
        const template = readFileSync(templatePath, "utf8");
        writeFileSync(sourcePath, renderMacosHandlerTemplate(template, identity), {
          encoding: "utf8",
          mode: 0o600,
        });
        requireDesktopCommand(
          runner,
          "/usr/bin/osacompile",
          ["-l", "AppleScript", "-o", compiledPath, sourcePath],
          "macOS desktop handler compilation",
        );

        const plistPath = join(compiledPath, "Contents", "Info.plist");
        const resourcesPath = join(compiledPath, "Contents", "Resources");
        mkdirSync(resourcesPath, { recursive: true });
        copyFileSync(iconPath, join(resourcesPath, "Tenso.icns"));
        const replaceString = (key: string, value: string) =>
          requireDesktopCommand(
            runner,
            "/usr/bin/plutil",
            ["-replace", key, "-string", value, plistPath],
            `macOS ${key} metadata update`,
          );
        replaceString("CFBundleIdentifier", BUNDLE_IDENTIFIER);
        replaceString("CFBundleName", "Tenso");
        replaceString("CFBundleDisplayName", "Tenso");
        replaceString("CFBundleIconFile", "Tenso.icns");
        requireDesktopCommand(
          runner,
          "/usr/bin/plutil",
          ["-insert", "LSUIElement", "-bool", "YES", plistPath],
          "macOS background app metadata update",
        );
        requireDesktopCommand(
          runner,
          "/usr/bin/plutil",
          ["-insert", "TensoManaged", "-bool", "YES", plistPath],
          "macOS ownership metadata update",
        );
        requireDesktopCommand(
          runner,
          "/usr/bin/plutil",
          ["-insert", "TensoSchemaVersion", "-integer", "1", plistPath],
          "macOS schema metadata update",
        );
        requireDesktopCommand(
          runner,
          "/usr/bin/plutil",
          [
            "-insert",
            "CFBundleURLTypes",
            "-json",
            JSON.stringify([
              {
                CFBundleTypeRole: "Viewer",
                CFBundleURLName: BUNDLE_IDENTIFIER,
                CFBundleURLSchemes: ["tenso"],
              },
            ]),
            plistPath,
          ],
          "macOS URL scheme metadata update",
        );
        requireDesktopCommand(
          runner,
          "/usr/bin/codesign",
          ["--force", "--sign", "-", compiledPath],
          "macOS desktop handler signing",
        );

        if (existsSync(entryPath)) {
          renameSync(entryPath, previousPath);
          previousMoved = true;
        }
        renameSync(compiledPath, entryPath);
        installedMoved = true;
        requireDesktopCommand(
          runner,
          LAUNCH_SERVICES_REGISTER,
          ["-f", entryPath],
          "macOS URL scheme registration",
        );
        if (previousMoved) {
          rmSync(previousPath, { recursive: true, force: true });
          previousMoved = false;
        }
      } catch (error) {
        if (installedMoved && existsSync(entryPath)) {
          rmSync(entryPath, { recursive: true, force: true });
        }
        if (previousMoved && existsSync(previousPath)) {
          renameSync(previousPath, entryPath);
        }
        throw error;
      } finally {
        rmSync(temporaryRoot, { recursive: true, force: true });
      }
    },
    remove() {
      const inspection = inspect();
      if (inspection === "conflict") {
        throw new Error("The existing macOS desktop entry is not managed by Tenso.");
      }
      if (inspection === "missing") {
        return;
      }
      runner(LAUNCH_SERVICES_REGISTER, ["-u", entryPath]);
      rmSync(entryPath, { recursive: true, force: true });
    },
  };
}

export function macosDesktopRequirementsAvailable(assetRoot: string): boolean {
  return (
    existsSync("/usr/bin/osacompile") &&
    existsSync("/usr/bin/plutil") &&
    existsSync("/usr/bin/codesign") &&
    existsSync(LAUNCH_SERVICES_REGISTER) &&
    existsSync(join(assetRoot, "macos-handler.applescript")) &&
    existsSync(join(assetRoot, "Tenso.icns"))
  );
}
