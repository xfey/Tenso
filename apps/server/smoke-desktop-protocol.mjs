#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { createMacosDesktopAdapter } from "./dist/server-shell/desktop-integration/macos.js";
import { runDesktopCommand } from "./dist/server-shell/desktop-integration/platform.js";

function requireCommand(executable, args) {
  const result = spawnSync(executable, args, {
    encoding: "utf8",
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    throw new Error(
      `Desktop protocol smoke command failed: ${executable} (${result.stderr.trim() || "no diagnostic"})`,
    );
  }
}

async function waitForArguments(path) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      return JSON.parse(readFileSync(path, "utf8"));
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  throw new Error("The macOS desktop handler did not receive its activation before timeout.");
}

async function runMacosSmoke() {
  const root = mkdtempSync(join(tmpdir(), "tutti-desktop-protocol-smoke-"));
  const markerPath = join(root, "activation.json");
  const fixturePath = join(root, "fixture.mjs");
  const uniqueSuffix = `${process.pid}${Date.now()}`;
  // Keep the smoke scheme short and identifier-like. LaunchServices accepts a
  // wider RFC 3986 scheme alphabet, but its URL-handler database has behaved
  // inconsistently with long, generated hyphenated schemes on macOS.
  const scheme = `tuttismoke${process.pid}`;
  const packagedAssetRoot = new URL("./desktop-assets/", import.meta.url).pathname;
  const assetRoot = join(root, "desktop-assets");
  const launchServices =
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
  let entryPath;
  try {
    mkdirSync(assetRoot, { recursive: true });
    copyFileSync(join(packagedAssetRoot, "Tenso.icns"), join(assetRoot, "Tenso.icns"));
    copyFileSync(
      join(packagedAssetRoot, "macos-handler.applescript"),
      join(assetRoot, "macos-handler.applescript"),
    );
    writeFileSync(
      fixturePath,
      [
        'import { writeFileSync } from "node:fs";',
        `writeFileSync(${JSON.stringify(markerPath)}, JSON.stringify(process.argv.slice(2)), "utf8");`,
        "",
      ].join("\n"),
      "utf8",
    );
    const adapter = createMacosDesktopAdapter({
      homeDir: root,
      assetRoot,
      runner: (executable, args) =>
        executable === launchServices
          ? { status: 0, stdout: "", stderr: "" }
          : runDesktopCommand(executable, args),
    });
    adapter.install({
      packageVersion: "smoke",
      nodeExecutable: process.execPath,
      cliEntrypoint: fixturePath,
    });
    const userApplicationsDir = join(homedir(), "Applications");
    mkdirSync(userApplicationsDir, { recursive: true });
    entryPath = join(userApplicationsDir, `Tenso Protocol Smoke ${uniqueSuffix}.app`);
    if (existsSync(entryPath)) {
      throw new Error("The generated desktop protocol smoke application already exists.");
    }
    renameSync(adapter.entryPath, entryPath);
    const plistPath = join(entryPath, "Contents", "Info.plist");
    const bundleIdentifier = `work.tenso.desktop.smoke${uniqueSuffix}`;
    requireCommand("/usr/bin/plutil", [
      "-replace",
      "CFBundleIdentifier",
      "-string",
      bundleIdentifier,
      plistPath,
    ]);
    requireCommand("/usr/bin/plutil", [
      "-replace",
      "CFBundleURLTypes",
      "-json",
      JSON.stringify([
        {
          CFBundleTypeRole: "Viewer",
          CFBundleURLName: bundleIdentifier,
          CFBundleURLSchemes: [scheme],
        },
      ]),
      plistPath,
    ]);
    requireCommand("/usr/bin/codesign", ["--force", "--sign", "-", entryPath]);
    requireCommand(launchServices, ["-f", entryPath]);

    requireCommand("/usr/bin/open", ["-n", entryPath]);
    const directArguments = await waitForArguments(markerPath);
    if (
      JSON.stringify(directArguments) !==
      JSON.stringify(["internal", "desktop-open", "tenso://projects"])
    ) {
      throw new Error("The macOS desktop icon did not emit the fixed projects intent.");
    }
    unlinkSync(markerPath);

    const continuationUrl = `${scheme}://projects?continuation=relay_desktop_entry_continuation_01K6NW6J2J9VEJ2FDE9YFSJZ9A&completion_token=${"c".repeat(43)}&payload_key=${"k".repeat(43)}`;
    requireCommand("/usr/bin/open", [continuationUrl]);
    const protocolArguments = await waitForArguments(markerPath);
    if (
      JSON.stringify(protocolArguments) !==
      JSON.stringify(["internal", "desktop-open", continuationUrl])
    ) {
      throw new Error("LaunchServices did not deliver the URL event to the package handler.");
    }

    process.stdout.write(
      `${JSON.stringify({ platform: "darwin", desktop_icon: "ok", url_event: "ok" }, null, 2)}\n`,
    );
  } finally {
    if (entryPath !== undefined) {
      spawnSync("/usr/bin/pkill", ["-f", join(entryPath, "Contents", "MacOS", "applet")], {
        stdio: "ignore",
        shell: false,
      });
      spawnSync(launchServices, ["-u", entryPath], { stdio: "ignore", shell: false });
      rmSync(entryPath, { recursive: true, force: true });
    }
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.platform !== "darwin") {
  throw new Error("The current desktop protocol live smoke is available on macOS.");
}

await runMacosSmoke();
