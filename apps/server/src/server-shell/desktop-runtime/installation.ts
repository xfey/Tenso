import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { readCliPackageIdentity } from "../cli/version.js";
import { createMacosDesktopAdapter } from "../desktop-integration/macos.js";
import {
  readDesktopIntegrationRecord,
  writeDesktopIntegrationRecord,
} from "../desktop-integration/record.js";

export function installedMacApplication(env: NodeJS.ProcessEnv = process.env): string | null {
  if (
    process.platform !== "darwin" ||
    (env.TUTTI_HOME !== undefined && resolve(env.TUTTI_HOME) !== join(homedir(), ".tutti"))
  )
    return null;
  for (const app of ["/Applications/Tenso.app", join(homedir(), "Applications/Tenso.app")]) {
    try {
      const distribution = JSON.parse(
        readFileSync(join(app, "Contents/Resources/desktop-distribution.json"), "utf8"),
      ) as Record<string, unknown>;
      if (
        distribution.schema_version === 1 &&
        typeof distribution.version === "string" &&
        existsSync(join(app, "Contents/MacOS/Tenso"))
      )
        return app;
    } catch {
      /* An npm-generated launcher or an unrelated app is not a distribution. */
    }
  }
  return null;
}

export function openInstalledMacApplication(): boolean {
  const app = installedMacApplication();
  if (app === null) return false;
  return spawnSync("/usr/bin/open", ["-a", app], { stdio: "ignore", shell: false }).status === 0;
}

export function retireOwnedNpmLauncher(tuttiHome: string): void {
  const app = installedMacApplication();
  if (app === null || resolve(tuttiHome) !== join(homedir(), ".tutti")) return;
  const current = readCliPackageIdentity();
  if (current.root !== join(app, "Contents/Resources/host")) return;
  try {
    const adapter = createMacosDesktopAdapter({
      homeDir: homedir(),
      assetRoot: join(current.root, "desktop-assets"),
    });
    const record = readDesktopIntegrationRecord(tuttiHome);
    if (
      record?.state !== "installed" ||
      record.entry_path !== adapter.entryPath ||
      adapter.entryPath === app ||
      adapter.inspect() !== "owned"
    )
      return;
    adapter.remove();
    writeDesktopIntegrationRecord(tuttiHome, {
      ...record,
      state: "removed",
      updated_at: new Date().toISOString(),
    });
  } catch {
    /* Unknown or damaged ownership records are never removed. */
  }
}
