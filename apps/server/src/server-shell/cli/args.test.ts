import { describe, expect, it } from "vitest";

import {
  parseCliArgs,
  parseLaunchCliArgs,
  shouldEnsureDesktopIntegrationAutomatically,
} from "./args.js";

describe("CLI argument parsing", () => {
  it("parses version and help commands", () => {
    expect(parseCliArgs([])).toEqual({ kind: "console" });
    expect(parseCliArgs(["--version"])).toEqual({ kind: "version" });
    expect(parseCliArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseCliArgs(["provider", "--help"])).toEqual({ kind: "help", topic: "provider" });
    expect(parseCliArgs(["ps", "--help"])).toEqual({ kind: "help", topic: "ps" });
    expect(parseCliArgs(["logs", "--help"])).toEqual({ kind: "help", topic: "logs" });
    expect(parseCliArgs(["doctor", "--help"])).toEqual({ kind: "help", topic: "doctor" });
    expect(parseCliArgs(["forget", "--help"])).toEqual({ kind: "help", topic: "forget" });
    expect(parseCliArgs(["archive", "--help"])).toEqual({ kind: "help", topic: "archive" });
    expect(parseCliArgs(["service", "--help"])).toEqual({ kind: "help", topic: "service" });
    expect(parseCliArgs(["shutdown", "--help"])).toEqual({ kind: "help", topic: "shutdown" });
    expect(parseCliArgs(["desktop", "--help"])).toEqual({ kind: "help", topic: "desktop" });
  });

  it("keeps the detached Local Console runner internal", () => {
    expect(parseCliArgs(["internal", "console-run"])).toEqual({
      kind: "internal-console-run",
    });
    expect(() => parseCliArgs(["internal", "console-run", "--port", "4373"])).toThrowError(
      expect.objectContaining({ code: "git_bootstrap_failed" }),
    );
    expect(parseCliArgs(["internal", "desktop-open", "tenso://projects"])).toEqual({
      kind: "internal-desktop-open",
      url: "tenso://projects",
    });
    const continuationUrl = `tenso://projects?continuation=relay_desktop_entry_continuation_01K6NW6J2J9VEJ2FDE9YFSJZ9A&completion_token=${"c".repeat(43)}&payload_key=${"k".repeat(43)}`;
    expect(parseCliArgs(["internal", "desktop-open", continuationUrl])).toEqual({
      kind: "internal-desktop-open",
      url: continuationUrl,
    });
    expect(parseCliArgs(["internal", "desktop-open"])).toEqual({
      kind: "internal-desktop-open",
    });
    expect(parseCliArgs(["internal", "package-update-worker"])).toEqual({
      kind: "internal-package-update-worker",
    });
    expect(parseCliArgs(["internal", "package-update-complete"])).toEqual({
      kind: "internal-package-update-complete",
    });
    expect(() =>
      parseCliArgs(["internal", "package-update-worker", "--target", "9.9.9"]),
    ).toThrowError(expect.objectContaining({ code: "git_bootstrap_failed" }));
  });

  it("parses background and foreground launch commands", () => {
    expect(parseCliArgs(["launch"], "/tmp/project")).toEqual({
      kind: "launch",
      yes: false,
      foreground: false,
    });
    expect(parseCliArgs(["launch", "site", "--yes", "--foreground"], "/tmp")).toEqual({
      kind: "launch",
      target: "site",
      yes: true,
      foreground: true,
    });
    expect(parseLaunchCliArgs(["launch", "site", "--yes"])).toEqual({
      command: "launch",
      target: "site",
      yes: true,
    });
  });

  it("parses runtime management commands", () => {
    expect(parseCliArgs(["desktop"])).toEqual({ kind: "desktop", action: "install" });
    expect(parseCliArgs(["desktop", "status"])).toEqual({
      kind: "desktop",
      action: "status",
    });
    expect(parseCliArgs(["desktop", "remove"])).toEqual({
      kind: "desktop",
      action: "remove",
    });
    expect(parseCliArgs(["service", "status"])).toEqual({
      kind: "service",
      action: "status",
    });
    expect(parseCliArgs(["service", "stop"])).toEqual({ kind: "service", action: "stop" });
    expect(parseCliArgs(["service", "restart"])).toEqual({
      kind: "service",
      action: "restart",
    });
    expect(parseCliArgs(["shutdown", "--yes"])).toEqual({ kind: "shutdown", yes: true });
    expect(parseCliArgs(["ps"])).toEqual({ kind: "ps", manage: false, all: false });
    expect(parseCliArgs(["ps", "--manage", "--all"])).toEqual({
      kind: "ps",
      manage: true,
      all: true,
    });
    expect(parseCliArgs(["stop", "site"], "/tmp")).toEqual({
      kind: "stop",
      target: "site",
    });
    expect(parseCliArgs(["logs", "site", "--tail", "20"], "/tmp")).toEqual({
      kind: "logs",
      target: "site",
      tail: 20,
    });
    expect(parseCliArgs(["forget", "prj_example", "--yes"])).toEqual({
      kind: "forget",
      target: "prj_example",
      yes: true,
    });
    expect(parseCliArgs(["archive", "prj_example", "--yes"])).toEqual({
      kind: "archive",
      target: "prj_example",
      yes: true,
    });
    expect(() => parseCliArgs(["forget"])).toThrowError(
      expect.objectContaining({ code: "project_target_not_found" }),
    );
    expect(() => parseCliArgs(["archive"])).toThrowError(
      expect.objectContaining({ code: "project_target_not_found" }),
    );
  });

  it("limits automatic desktop installation to the bare console command", () => {
    expect(shouldEnsureDesktopIntegrationAutomatically(parseCliArgs([]))).toBe(true);
    for (const argv of [
      ["--help"],
      ["--version"],
      ["desktop", "status"],
      ["service", "status"],
      ["launch"],
      ["ps"],
      ["doctor"],
      ["internal", "console-run"],
      ["internal", "desktop-open"],
      ["internal", "package-update-worker"],
      ["internal", "package-update-complete"],
    ]) {
      expect(shouldEnsureDesktopIntegrationAutomatically(parseCliArgs(argv))).toBe(false);
    }
  });

  it("parses provider commands", () => {
    expect(parseCliArgs(["provider", "setup", "site"], "/tmp")).toEqual({
      kind: "provider-setup",
      target: "site",
    });
    expect(parseCliArgs(["provider", "status"])).toEqual({ kind: "provider-status" });
  });
});
