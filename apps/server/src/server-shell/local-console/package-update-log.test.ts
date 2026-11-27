import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  packageUpdateLogPath,
  PackageUpdateLogger,
  redactPackageUpdateOutput,
} from "./package-update-log.js";

const roots: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("package update log", () => {
  it("redacts npm output before writing a bounded private log", () => {
    const tuttiHome = mkdtempSync(join(tmpdir(), "tutti-package-update-log-"));
    roots.push(tuttiHome);
    const packageRoot = join(tuttiHome, "global", "node_modules", "@xfey", "tenso");
    const logger = new PackageUpdateLogger({
      tuttiHome,
      privatePaths: [packageRoot],
      now: () => new Date("2026-08-11T00:00:00.000Z"),
    });
    logger.append({
      level: "error",
      message: "npm install failed",
      phase: "installing",
      reasonCode: "npm_install_failed",
      stdout: `updated ${packageRoot} from /tmp/npm-stage-secret`,
      stderr: "sk-proj-example-secret Authorization: Bearer example-token OPENAI_API_KEY=example",
    });

    const path = packageUpdateLogPath(tuttiHome);
    const contents = readFileSync(path, "utf8");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(contents).toContain("npm_install_failed");
    expect(contents).not.toContain(packageRoot);
    expect(contents).not.toContain("/tmp/npm-stage-secret");
    expect(contents).not.toContain("sk-proj-example-secret");
    expect(contents).not.toContain("example-token");
    expect(contents).not.toContain("OPENAI_API_KEY=example");
  });

  it("redacts explicit global and temporary paths without logging their source", () => {
    expect(
      redactPackageUpdateOutput("/opt/private/npm/root /tmp/update-target", [
        "/opt/private/npm/root",
      ]),
    ).toBe("[REDACTED:local_path] [REDACTED:local_path]");
  });
});
