import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  createLinuxDesktopAdapter,
  quoteDesktopExecArgument,
  renderLinuxDesktopEntry,
} from "./linux.js";
import type { DesktopCommandRunner, DesktopInstallationIdentity } from "./platform.js";

const roots: string[] = [];

function createRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "tutti-linux-desktop-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const identity: DesktopInstallationIdentity = {
  packageVersion: "1.0.0",
  nodeExecutable: "/opt/Node Runtime/bin/node",
  cliEntrypoint: "/opt/Tenso $Current/bin/tenso",
};

describe("Linux desktop integration", () => {
  it("escapes desktop Exec arguments without a shell", () => {
    expect(quoteDesktopExecArgument('/tmp/A "quoted" $path%')).toBe(
      '"/tmp/A \\"quoted\\" \\$path%%"',
    );
    expect(renderLinuxDesktopEntry(identity, "/tmp/Tenso Icon.png")).toContain(
      'Exec="/opt/Node Runtime/bin/node" "/opt/Tenso \\$Current/bin/tenso" internal desktop-open %u',
    );
  });

  it("installs, registers, and removes only the managed XDG entry", () => {
    const root = createRoot();
    const homeDir = join(root, "home");
    const assetRoot = join(root, "assets");
    const binDir = join(root, "bin");
    const dataHome = join(root, "data");
    const configHome = join(root, "config");
    const commands: Array<{ executable: string; args: readonly string[] }> = [];
    writeFileSync(join(root, "placeholder"), "", "utf8");
    mkdirSync(assetRoot, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    mkdirSync(configHome, { recursive: true });
    writeFileSync(join(assetRoot, "Tenso-app.png"), "icon", "utf8");
    writeFileSync(join(binDir, "xdg-mime"), "tool", "utf8");
    writeFileSync(join(binDir, "update-desktop-database"), "tool", "utf8");
    writeFileSync(
      join(configHome, "mimeapps.list"),
      "[Default Applications]\nx-scheme-handler/tenso=work.tenso.Tenso.desktop;other.desktop;\n",
      "utf8",
    );
    const runner: DesktopCommandRunner = (executable, args) => {
      commands.push({ executable, args });
      return { status: 0, stdout: "", stderr: "" };
    };
    const adapter = createLinuxDesktopAdapter({
      homeDir,
      assetRoot,
      env: {
        PATH: binDir,
        XDG_DATA_HOME: dataHome,
        XDG_CONFIG_HOME: configHome,
      },
      runner,
    });

    adapter.install(identity);
    expect(adapter.inspect()).toBe("owned");
    expect(readFileSync(adapter.entryPath, "utf8")).toContain("X-Tenso-Managed=true");
    expect(readFileSync(adapter.entryPath, "utf8")).toContain("Name=Tenso\n");
    expect(readFileSync(adapter.entryPath, "utf8")).toContain("MimeType=x-scheme-handler/tenso;");
    expect(
      commands.filter((command) => command.args[0] === "default").map((command) => command.args),
    ).toEqual([["default", "work.tenso.Tenso.desktop", "x-scheme-handler/tenso"]]);

    adapter.remove();
    expect(adapter.inspect()).toBe("missing");
    expect(readFileSync(join(configHome, "mimeapps.list"), "utf8")).toContain(
      "x-scheme-handler/tenso=other.desktop;",
    );
  });
});
