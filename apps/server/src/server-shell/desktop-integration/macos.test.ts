import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { createMacosDesktopAdapter, renderMacosHandlerTemplate } from "./macos.js";
import { runDesktopCommand, type DesktopInstallationIdentity } from "./platform.js";

const roots: string[] = [];
const currentDir = dirname(fileURLToPath(import.meta.url));
const assetRoot = resolve(currentDir, "../../../desktop-assets");
const identity: DesktopInstallationIdentity = {
  packageVersion: "1.0.0",
  nodeExecutable: "/opt/Node Runtime/bin/node",
  cliEntrypoint: "/opt/Tenso Current/bin/tenso.js",
};

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("macOS desktop integration", () => {
  it("renders stable no-shell handler arguments", () => {
    const rendered = renderMacosHandlerTemplate(
      "property node : __TUTTI_NODE_EXECUTABLE_STRING__\nproperty cli : __TUTTI_CLI_ENTRYPOINT_STRING__",
      identity,
    );
    expect(rendered).toContain(JSON.stringify(identity.nodeExecutable));
    expect(rendered).toContain(JSON.stringify(identity.cliEntrypoint));
  });

  it.runIf(process.platform === "darwin")(
    "compiles an owned App Bundle with the tenso scheme",
    () => {
      const root = mkdtempSync(join(tmpdir(), "tutti-macos-desktop-"));
      roots.push(root);
      const adapter = createMacosDesktopAdapter({
        homeDir: root,
        assetRoot,
        runner: (executable, args) =>
          executable.endsWith("/lsregister")
            ? { status: 0, stdout: "", stderr: "" }
            : runDesktopCommand(executable, args),
      });

      adapter.install(identity);
      expect(adapter.inspect()).toBe("owned");
      expect(adapter.entryPath).toBe(join(root, "Applications", "Tenso.app"));
      for (const [key, value] of Object.entries({
        CFBundleIdentifier: "work.tenso.desktop",
        CFBundleName: "Tenso",
        CFBundleDisplayName: "Tenso",
      })) {
        expect(
          runDesktopCommand("/usr/bin/plutil", [
            "-extract",
            key,
            "raw",
            "-o",
            "-",
            join(adapter.entryPath, "Contents", "Info.plist"),
          ]).stdout.trim(),
        ).toBe(value);
      }
      expect(
        runDesktopCommand("/usr/bin/plutil", [
          "-extract",
          "CFBundleURLTypes.0.CFBundleURLSchemes.0",
          "raw",
          "-o",
          "-",
          join(adapter.entryPath, "Contents", "Info.plist"),
        ]).stdout.trim(),
      ).toBe("tenso");
      adapter.remove();
      expect(adapter.inspect()).toBe("missing");
    },
  );
});
