// Pure native updater callback checks; never downloads or installs an update.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const temporary = mkdtempSync(join(tmpdir(), "tenso-update-smoke-"));
const pins = JSON.parse(readFileSync("apps/desktop/dependencies.json", "utf8"));
const framework = resolve(`.cache/desktop/Sparkle-${pins.sparkle.version}`);
function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit", timeout: 120_000 });
  if (result.status !== 0) throw new Error(`${command} failed (${result.status})`);
}
try {
  const executable = join(temporary, "update-smoke");
  run("xcrun", [
    "swiftc",
    "-parse-as-library",
    "-F",
    framework,
    "-framework",
    "Sparkle",
    "-Xlinker",
    "-rpath",
    "-Xlinker",
    framework,
    "apps/desktop/Sources/UpdateDriver.swift",
    "apps/desktop/UpdateDriverSmoke.swift",
    "-o",
    executable,
  ]);
  run(executable, []);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
