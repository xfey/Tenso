import { resolve } from "node:path";

import { LaunchError } from "./errors.js";

export type CliCommand =
  | { kind: "console" }
  | { kind: "help"; topic?: string }
  | { kind: "version" }
  | { kind: "desktop"; action: "install" | "status" | "remove" }
  | { kind: "service"; action: "status" | "stop" | "restart" }
  | { kind: "shutdown"; yes: boolean }
  | { kind: "launch"; target?: string; yes: boolean; foreground: boolean }
  | { kind: "internal-host-run"; workspacePath: string; yes: boolean }
  | { kind: "internal-console-run" }
  | { kind: "internal-desktop-runtime" }
  | { kind: "internal-desktop-open"; url?: string }
  | { kind: "internal-package-update-worker" }
  | { kind: "internal-package-update-complete" }
  | { kind: "ps"; manage: boolean; all: boolean }
  | { kind: "stop"; target?: string }
  | { kind: "invite"; target?: string }
  | { kind: "archive"; target: string; yes: boolean }
  | { kind: "forget"; target: string; yes: boolean }
  | { kind: "logs"; target?: string; tail: number }
  | { kind: "provider-setup"; target?: string }
  | { kind: "provider-status"; target?: string }
  | { kind: "doctor"; target?: string };

export type LaunchCliArgs = {
  command: "launch";
  target?: string;
  yes: boolean;
};

export function shouldEnsureDesktopIntegrationAutomatically(command: CliCommand): boolean {
  return command.kind === "console";
}

function isHelpArg(arg: string | undefined): boolean {
  return arg === "--help" || arg === "-h";
}

function hasHelpArg(args: readonly string[]): boolean {
  return args.some((arg) => isHelpArg(arg));
}

export function parseLaunchCliArgs(argv: readonly string[]): LaunchCliArgs {
  const args = [...argv];
  const command = args.shift();
  if (command !== "launch") {
    throw new LaunchError(
      "git_bootstrap_failed",
      "Expected command: launch",
      "Run `tenso launch [target] [--yes]`.",
    );
  }

  let target: string | undefined;
  let yes = false;

  for (const arg of args) {
    if (arg === "--yes") {
      yes = true;
      continue;
    }

    if (arg.startsWith("--")) {
      throw new LaunchError(
        "git_bootstrap_failed",
        `Unsupported option: ${arg}`,
        "Use only `--yes` with `tenso launch` in the MVP command surface.",
      );
    }

    if (target !== undefined) {
      throw new LaunchError(
        "git_bootstrap_failed",
        "Only one target argument is supported",
        "Run `tenso launch [target] [--yes]`.",
      );
    }

    target = arg;
  }

  return {
    command: "launch",
    ...(target === undefined ? {} : { target }),
    yes,
  };
}

function readOptionalTarget(args: string[]): string | undefined {
  let target: string | undefined;
  for (const arg of args) {
    if (arg.startsWith("--")) {
      throw new LaunchError(
        "git_bootstrap_failed",
        `Unsupported option: ${arg}`,
        "Run `tenso --help` to see supported commands.",
      );
    }
    if (target !== undefined) {
      throw new LaunchError(
        "git_bootstrap_failed",
        "Only one target argument is supported",
        "Run `tenso --help` to see supported commands.",
      );
    }
    target = arg;
  }

  return target;
}

export function parseCliArgs(argv: readonly string[], cwd = process.cwd()): CliCommand {
  const args = [...argv];
  const command = args.shift();
  if (command === undefined) {
    return { kind: "console" };
  }
  if (command === "--help" || command === "-h" || command === "help") {
    return { kind: "help", ...(args[0] === undefined ? {} : { topic: args[0] }) };
  }
  if (command === "--version" || command === "-v" || command === "version") {
    return { kind: "version" };
  }

  if (command === "desktop") {
    const action = args.shift();
    if (action === undefined) {
      return { kind: "desktop", action: "install" };
    }
    if (isHelpArg(action)) {
      return { kind: "help", topic: "desktop" };
    }
    if (args.length > 0) {
      if (hasHelpArg(args)) {
        return { kind: "help", topic: "desktop" };
      }
      throw new LaunchError(
        "desktop_integration_unavailable",
        `Unsupported desktop option: ${args[0] ?? ""}`,
        "Run `tenso desktop --help` to see supported desktop commands.",
      );
    }
    if (action !== "status" && action !== "remove") {
      throw new LaunchError(
        "desktop_integration_unavailable",
        `Unsupported desktop command: ${action}`,
        "Run `tenso desktop --help` to see supported desktop commands.",
      );
    }
    return { kind: "desktop", action };
  }

  if (command === "service") {
    const action = args.shift();
    if (action === undefined || isHelpArg(action)) {
      return { kind: "help", topic: "service" };
    }
    if (args.length > 0) {
      if (hasHelpArg(args)) {
        return { kind: "help", topic: "service" };
      }
      throw new LaunchError(
        "git_bootstrap_failed",
        `Unsupported service option: ${args[0] ?? ""}`,
        "Run `tenso service --help` to see supported service commands.",
      );
    }
    if (action !== "status" && action !== "stop" && action !== "restart") {
      throw new LaunchError(
        "git_bootstrap_failed",
        `Unsupported service command: ${action}`,
        "Run `tenso service --help` to see supported service commands.",
      );
    }
    return { kind: "service", action };
  }

  if (command === "shutdown") {
    let yes = false;
    for (const arg of args) {
      if (arg === "--yes") {
        yes = true;
        continue;
      }
      if (isHelpArg(arg)) {
        return { kind: "help", topic: "shutdown" };
      }
      throw new LaunchError(
        "git_bootstrap_failed",
        `Unsupported shutdown option: ${arg}`,
        "Run `tenso shutdown [--yes]`.",
      );
    }
    return { kind: "shutdown", yes };
  }

  if (command === "launch") {
    let target: string | undefined;
    let yes = false;
    let foreground = false;
    for (const arg of args) {
      if (arg === "--yes") {
        yes = true;
        continue;
      }
      if (arg === "--foreground") {
        foreground = true;
        continue;
      }
      if (isHelpArg(arg)) {
        return { kind: "help", topic: "launch" };
      }
      if (arg.startsWith("--")) {
        throw new LaunchError(
          "git_bootstrap_failed",
          `Unsupported option: ${arg}`,
          "Use `tenso launch --help` to see supported launch options.",
        );
      }
      if (target !== undefined) {
        throw new LaunchError(
          "git_bootstrap_failed",
          "Only one target argument is supported",
          "Run `tenso launch [target] [--yes] [--foreground]`.",
        );
      }
      target = arg;
    }
    return { kind: "launch", ...(target === undefined ? {} : { target }), yes, foreground };
  }

  if (command === "internal") {
    const internalCommand = args.shift();
    if (
      internalCommand === "package-update-worker" ||
      internalCommand === "package-update-complete"
    ) {
      if (args.length > 0) {
        throw new LaunchError(
          "git_bootstrap_failed",
          `Internal ${internalCommand} does not accept options`,
          "Internal commands are managed by Tenso.",
        );
      }
      return {
        kind:
          internalCommand === "package-update-worker"
            ? "internal-package-update-worker"
            : "internal-package-update-complete",
      };
    }
    if (internalCommand === "console-run" || internalCommand === "desktop-runtime") {
      if (args.length > 0) {
        throw new LaunchError(
          "git_bootstrap_failed",
          "Internal console-run does not accept options",
          "Internal commands are managed by Tenso.",
        );
      }
      return {
        kind:
          internalCommand === "console-run" ? "internal-console-run" : "internal-desktop-runtime",
      };
    }
    if (internalCommand === "desktop-open") {
      if (args.length > 1) {
        throw new LaunchError(
          "desktop_protocol_invalid",
          "Internal desktop-open accepts only one URL",
          "Desktop protocol requests are managed by Tenso.",
        );
      }
      const url = args[0];
      return {
        kind: "internal-desktop-open",
        ...(url === undefined ? {} : { url }),
      };
    }
    if (internalCommand !== "host-run") {
      throw new LaunchError(
        "git_bootstrap_failed",
        "Unsupported internal command",
        "Internal commands are managed by Tenso.",
      );
    }
    let workspacePath: string | undefined;
    let yes = false;
    for (let index = 0; index < args.length; index += 1) {
      const arg = args[index];
      if (arg === "--yes") {
        yes = true;
        continue;
      }
      if (arg === "--workspace") {
        const value = args[index + 1];
        if (value === undefined) {
          throw new LaunchError(
            "git_bootstrap_failed",
            "--workspace requires a path",
            "Internal host-run commands are managed by Tenso.",
          );
        }
        workspacePath = resolve(cwd, value);
        index += 1;
        continue;
      }
      throw new LaunchError(
        "git_bootstrap_failed",
        `Unsupported internal option: ${arg ?? ""}`,
        "Internal commands are managed by Tenso.",
      );
    }
    if (workspacePath === undefined) {
      throw new LaunchError(
        "git_bootstrap_failed",
        "Internal host-run requires --workspace",
        "Internal commands are managed by Tenso.",
      );
    }
    return { kind: "internal-host-run", workspacePath, yes };
  }

  if (command === "ps") {
    let manage = false;
    let all = false;
    for (const arg of args) {
      if (arg === "--manage") {
        manage = true;
        continue;
      }
      if (arg === "--all") {
        all = true;
        continue;
      }
      if (isHelpArg(arg)) {
        return { kind: "help", topic: "ps" };
      }
      throw new LaunchError(
        "git_bootstrap_failed",
        `Unsupported option: ${arg}`,
        "Use `tenso ps --help` to see supported ps options.",
      );
    }
    return { kind: "ps", manage, all };
  }

  if (command === "stop") {
    if (hasHelpArg(args)) {
      return { kind: "help", topic: "stop" };
    }
    const target = readOptionalTarget(args);
    return { kind: "stop", ...(target === undefined ? {} : { target }) };
  }
  if (command === "invite") {
    if (hasHelpArg(args)) {
      return { kind: "help", topic: "invite" };
    }
    const target = readOptionalTarget(args);
    return { kind: "invite", ...(target === undefined ? {} : { target }) };
  }
  if (command === "archive") {
    if (hasHelpArg(args)) {
      return { kind: "help", topic: "archive" };
    }
    let target: string | undefined;
    let yes = false;
    for (const arg of args) {
      if (arg === "--yes") {
        yes = true;
        continue;
      }
      if (arg.startsWith("--")) {
        throw new LaunchError(
          "git_bootstrap_failed",
          `Unsupported option: ${arg}`,
          "Run `tenso archive --help` to see supported archive options.",
        );
      }
      if (target !== undefined) {
        throw new LaunchError(
          "git_bootstrap_failed",
          "Only one archive target is supported",
          "Run `tenso archive <target> [--yes]`.",
        );
      }
      target = arg;
    }
    if (target === undefined) {
      throw new LaunchError(
        "project_target_not_found",
        "Archive requires a project target",
        "Run `tenso archive <project-id> [--yes]`.",
      );
    }
    return { kind: "archive", target, yes };
  }
  if (command === "forget") {
    if (hasHelpArg(args)) {
      return { kind: "help", topic: "forget" };
    }
    let target: string | undefined;
    let yes = false;
    for (const arg of args) {
      if (arg === "--yes") {
        yes = true;
        continue;
      }
      if (arg.startsWith("--")) {
        throw new LaunchError(
          "git_bootstrap_failed",
          `Unsupported option: ${arg}`,
          "Run `tenso forget --help` to see supported forget options.",
        );
      }
      if (target !== undefined) {
        throw new LaunchError(
          "git_bootstrap_failed",
          "Only one forget target is supported",
          "Run `tenso forget <target> [--yes]`.",
        );
      }
      target = arg;
    }
    if (target === undefined) {
      throw new LaunchError(
        "project_target_not_found",
        "Forget requires a project target",
        "Run `tenso forget <project-id> [--yes]`.",
      );
    }
    return { kind: "forget", target, yes };
  }
  if (command === "logs") {
    if (hasHelpArg(args)) {
      return { kind: "help", topic: "logs" };
    }
    let tail = 120;
    const positional: string[] = [];
    for (let index = 0; index < args.length; index += 1) {
      const arg = args[index];
      if (arg === "--tail") {
        const value = args[index + 1];
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          throw new LaunchError(
            "git_bootstrap_failed",
            "--tail requires a positive integer",
            "Run `tenso logs [target] --tail 120`.",
          );
        }
        tail = parsed;
        index += 1;
      } else {
        positional.push(arg ?? "");
      }
    }
    const target = readOptionalTarget(positional);
    return { kind: "logs", tail, ...(target === undefined ? {} : { target }) };
  }
  if (command === "provider") {
    const providerCommand = args.shift();
    if (providerCommand === undefined || isHelpArg(providerCommand)) {
      return { kind: "help", topic: "provider" };
    }
    if (providerCommand === "setup") {
      if (hasHelpArg(args)) {
        return { kind: "help", topic: "provider" };
      }
      const target = readOptionalTarget(args);
      return { kind: "provider-setup", ...(target === undefined ? {} : { target }) };
    }
    if (providerCommand === "status") {
      if (hasHelpArg(args)) {
        return { kind: "help", topic: "provider" };
      }
      const target = readOptionalTarget(args);
      return { kind: "provider-status", ...(target === undefined ? {} : { target }) };
    }
    return { kind: "help", topic: "provider" };
  }
  if (command === "doctor") {
    if (hasHelpArg(args)) {
      return { kind: "help", topic: "doctor" };
    }
    const target = readOptionalTarget(args);
    return { kind: "doctor", ...(target === undefined ? {} : { target }) };
  }

  throw new LaunchError(
    "git_bootstrap_failed",
    `Unsupported command: ${command}`,
    "Run `tenso --help` to see supported commands.",
  );
}
