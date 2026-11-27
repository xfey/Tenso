#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import { findNativeManagedProject } from "../managed-access/state.js";
import { ManagedLocalStateError } from "../managed-access/private-store.js";
import { requireStoppedManagedTarget } from "../managed-access/existing-project.js";
import { switchManagedProjectToByok } from "../managed-access/provider-switch.js";

import { resolveTuttiHome } from "../../providers/openai/index.js";
import { formatCliError, formatCliErrorReason, LaunchError } from "./errors.js";
import { recordInternalHostStartupFailure } from "./managed-host.js";
import { parseCliArgs, shouldEnsureDesktopIntegrationAutomatically } from "./args.js";
import {
  confirmTextFromTty,
  runBackgroundLaunchCommand,
  runForegroundLaunchCommand,
  runInternalHostRunCommand,
} from "./launch-command.js";
import { resolveExistingProjectContext } from "./project-resolver.js";
import { runProviderSetupTui } from "./provider-tui.js";
import {
  runArchiveCommand,
  runDoctorCommand,
  runForgetCommand,
  runInviteCommand,
  runLogsCommand,
  runProviderStatusCommand,
  runPsManageCommand,
  runPsCommand,
  runStopCommand,
  listRuntimeProjects,
} from "./runtime-commands.js";
import { readCliVersion } from "./version.js";
import {
  ensureDesktopIntegrationAutomatically,
  executeDesktopOpenIntent,
  parseTuttiDesktopUrl,
  runDesktopIntegrationCommand,
  TUTTI_DESKTOP_PROJECTS_URL,
  TuttiDesktopProtocolError,
  type DesktopIntegrationResult,
} from "../desktop-integration/index.js";
import { resolveRelayUrl } from "./launch.js";
import {
  ensureLocalConsole,
  openLocalConsoleBrowser,
  readLocalConsoleServiceStatus,
  restartLocalConsoleService,
  runLocalConsoleProcess,
  stopLocalConsoleService,
} from "../local-console/index.js";
import {
  runPackageUpdateCompletionProtocol,
  runPackageUpdateWorkerProtocol,
} from "../local-console/package-update-process.js";
import { recoverPackageUpdateForConsoleStartup } from "../local-console/package-update-recovery.js";
import { runDesktopRuntimeBridge } from "../desktop-runtime/bridge.js";
import { openInstalledMacApplication } from "../desktop-runtime/installation.js";

const HELP_TEXT = `Usage:
  tenso
  tenso launch [target] [--yes] [--foreground]
  tenso desktop [status|remove]
  tenso service <status|stop|restart>
  tenso ps [--manage] [--all]
  tenso invite [target]
  tenso stop [target]
  tenso provider setup [target]
  tenso provider status [target]

Advanced and diagnostic commands:
  tenso logs [target] [--tail 120]
  tenso doctor [target]
  tenso shutdown [--yes]
  tenso archive <target> [--yes]
  tenso forget <target> [--yes]

Options:
  -h, --help      Show help.
  -v, --version   Show version.

Notes:
  tenso opens the installed Mac app, or the local browser Console on other installations.
  Use the Mac app for everyday project management; CLI commands remain available on macOS and Linux.
  service manages only the local browser service, not project hosts.
  launch starts the host in the background by default.
  provider setup stores credentials in the machine-local Tenso provider store.
`;

const LAUNCH_HELP_TEXT = `Usage:
  tenso launch [target] [--yes] [--foreground]

Starts or reconnects a Tenso project host.

Options:
  --yes          Accept non-interactive Git/bootstrap confirmations.
  --foreground   Keep the host attached to this terminal for diagnostics.
`;

const PROVIDER_HELP_TEXT = `Usage:
  tenso provider setup [target]
  tenso provider status [target]

Commands:
  setup    Configure or replace the OpenAI-compatible provider credential.
  status   Show the redacted provider status for a project.
`;

const SERVICE_HELP_TEXT = `Usage:
  tenso service status
  tenso service stop
  tenso service restart

Commands:
  status    Show the local browser service version, process, and log path.
  stop      Stop only the local browser service; project hosts keep running.
  restart   Replace the local browser service with the current CLI version.
`;

const DESKTOP_HELP_TEXT = `Usage:
  tenso desktop
  tenso desktop status
  tenso desktop remove

Commands:
  desktop          Install or repair the user-level Tenso app and tenso:// handler.
  desktop status   Inspect the managed desktop entry without starting Tenso.
  desktop remove   Remove only the managed desktop entry and protocol handler.
`;

const SHUTDOWN_HELP_TEXT = `Usage:
  tenso shutdown [--yes]

Stops all project hosts on this machine and then stops the local browser service.
Use this before uninstalling Tenso.

Options:
  --yes   Confirm machine-wide shutdown in a non-interactive terminal.
`;

const PS_HELP_TEXT = `Usage:
  tenso ps [--manage] [--all]

Options:
  --manage   Open the keyboard project manager.
  --all      Include stopped and binding-only machine projects.
`;

const INVITE_HELP_TEXT = `Usage:
  tenso invite [target]

Rotates a fresh join link and renders it as a terminal QR code.
`;

const STOP_HELP_TEXT = `Usage:
  tenso stop [target]

Stops the background Tenso host for a project.
`;

const ARCHIVE_HELP_TEXT = `Usage:
  tenso archive <target> [--yes]

Archives the Relay project for all members after safely stopping its host.
Memberships and machine-local project state are retained.

Options:
  --yes   Confirm global Relay archive in a non-interactive terminal.
`;

const FORGET_HELP_TEXT = `Usage:
  tenso forget <target> [--yes]

Deletes this project's machine-local state after safely stopping its host.
It does not archive the Relay project or change other members.

Options:
  --yes   Confirm destructive local deletion in a non-interactive terminal.
`;

const LOGS_HELP_TEXT = `Usage:
  tenso logs [target] [--tail 120]

Shows recent host log lines from the machine-local Tenso log file.
`;

const DOCTOR_HELP_TEXT = `Usage:
  tenso doctor [target]

Prints local runtime, project, provider, and host diagnostics.
`;

function helpForTopic(topic: string | undefined): string {
  if (topic === "launch") {
    return LAUNCH_HELP_TEXT;
  }
  if (topic === "provider") {
    return PROVIDER_HELP_TEXT;
  }
  if (topic === "service") {
    return SERVICE_HELP_TEXT;
  }
  if (topic === "desktop") {
    return DESKTOP_HELP_TEXT;
  }
  if (topic === "shutdown") {
    return SHUTDOWN_HELP_TEXT;
  }
  if (topic === "ps") {
    return PS_HELP_TEXT;
  }
  if (topic === "invite") {
    return INVITE_HELP_TEXT;
  }
  if (topic === "stop") {
    return STOP_HELP_TEXT;
  }
  if (topic === "archive") {
    return ARCHIVE_HELP_TEXT;
  }
  if (topic === "forget") {
    return FORGET_HELP_TEXT;
  }
  if (topic === "logs") {
    return LOGS_HELP_TEXT;
  }
  if (topic === "doctor") {
    return DOCTOR_HELP_TEXT;
  }

  return HELP_TEXT;
}

function restoreInteractiveInput(): void {
  if (!process.stdin.isTTY) {
    return;
  }

  if (process.stdin.isRaw === true) {
    process.stdin.setRawMode(false);
  }
  process.stdin.removeAllListeners("keypress");
  process.stdin.pause();
}

function exitAfterBackgroundLaunch(): void {
  restoreInteractiveInput();
  process.stdout.write("\n", () => {
    process.exit(0);
  });
}

async function runProviderSetupCommand(target: string | undefined): Promise<void> {
  const project = resolveExistingProjectContext({
    ...(target === undefined ? {} : { target }),
  });
  let expectedRequestRef: string | undefined;
  if (project.provider_config.status === "managed") {
    try {
      requireStoppedManagedTarget(project.tutti_home, project.project_id);
      expectedRequestRef = findNativeManagedProject({
        tuttiHome: project.tutti_home,
        projectId: project.project_id,
        relayUrl: project.binding?.relay_url ?? "https://tenso.work",
      })?.journal.request_ref;
      if (!expectedRequestRef) throw new ManagedLocalStateError("model_access_changed");
    } catch {
      throw new LaunchError(
        "provider_configuration_required",
        "The project's model access cannot be changed now.",
        "Stop the project first, then run provider setup again. Or use Model access in the app's project settings.",
      );
    }
  }
  const result = await runProviderSetupTui({
    tuttiHome: project.tutti_home,
    projectId: project.project_id,
    ...(expectedRequestRef
      ? {
          configureProvider: async (options: Parameters<typeof switchManagedProjectToByok>[0]) => {
            try {
              return await switchManagedProjectToByok({ ...options, expectedRequestRef });
            } catch (error) {
              if (!(error instanceof ManagedLocalStateError)) throw error;
              throw new LaunchError(
                "provider_configuration_required",
                "The project's model access changed or the project is running.",
                "Stop the project and run provider setup again.",
              );
            }
          },
        }
      : {}),
  });
  process.stdout.write(
    [
      "",
      "Provider configured.",
      `Model: ${result.default_model}`,
      `Key: ${result.redacted_key}`,
      `Validated: ${result.validated_at}`,
    ].join("\n"),
  );
  process.stdout.write("\n");
}

function ensureDesktopIntegrationForConsole(): void {
  const desktop = ensureDesktopIntegrationAutomatically();
  if (
    desktop.status === "unavailable" &&
    (desktop.reason_code === "record_invalid" ||
      desktop.reason_code === "entry_conflict" ||
      desktop.reason_code === "operation_failed")
  ) {
    process.stderr.write(
      "Tenso could not update its desktop entry. Run `tenso desktop` for details.\n",
    );
  }
}

async function ensureUserLocalConsole(options: {
  cwd: string;
  source: "terminal" | "desktop";
}): Promise<string> {
  const env = process.env;
  const entrypointArgument = process.argv[1];
  if (entrypointArgument !== undefined && entrypointArgument.trim() !== "") {
    const recovery = await recoverPackageUpdateForConsoleStartup({
      tuttiHome: resolveTuttiHome(env.TUTTI_HOME, options.cwd),
      cliEntrypoint: resolve(entrypointArgument),
      cwd: options.cwd,
      env,
      source: options.source,
    });
    if (recovery.status === "completed") {
      return recovery.url;
    }
  }
  return (await ensureLocalConsole({ cwd: options.cwd, env, source: options.source })).url;
}

async function runLocalConsoleCommand(): Promise<void> {
  if (openInstalledMacApplication()) {
    process.stdout.write("Opened Tenso for Mac.\n");
    return;
  }
  const url = await ensureUserLocalConsole({ cwd: process.cwd(), source: "terminal" });
  if (openLocalConsoleBrowser(url)) {
    process.stdout.write(`Tenso is ready at ${new URL(url).origin}/console\n`);
    return;
  }

  process.stdout.write(["Open Tenso in a browser:", url, ""].join("\n"));
}

function desktopResultMessage(result: DesktopIntegrationResult): string {
  if (result.status === "installed") {
    return [
      "Tenso desktop: installed",
      `Entry: ${result.entry_path}`,
      "Protocol: tenso://projects",
    ].join("\n");
  }
  if (result.status === "removed") {
    return ["Tenso desktop: removed", `Entry: ${result.entry_path}`].join("\n");
  }
  if (result.status === "skipped") {
    return "Tenso desktop: removed\nRun `tenso desktop` to install it again.";
  }
  throw new LaunchError(
    "desktop_integration_unavailable",
    result.reason,
    result.reason_code === "package_not_global"
      ? "Install Tenso globally with `npm install -g @xfey/tenso`, then run `tenso desktop`."
      : "Resolve the reported desktop entry conflict or platform requirement, then run `tenso desktop` again.",
  );
}

function runDesktopCommand(action: "install" | "status" | "remove"): string {
  return desktopResultMessage(runDesktopIntegrationCommand(action));
}

async function runDesktopOpenCommand(value: string | undefined): Promise<void> {
  const desktopUrl = value ?? TUTTI_DESKTOP_PROJECTS_URL;
  let intent: ReturnType<typeof parseTuttiDesktopUrl>;
  try {
    intent = parseTuttiDesktopUrl(desktopUrl);
  } catch (error) {
    if (error instanceof TuttiDesktopProtocolError) {
      throw new LaunchError(
        "desktop_protocol_invalid",
        error.message,
        "Open Tenso from its desktop icon or use the fixed tenso://projects URL.",
      );
    }
    throw error;
  }
  const cliEntrypoint = process.argv[1];
  const cwd = cliEntrypoint === undefined ? process.cwd() : dirname(resolve(cliEntrypoint));
  const url = await ensureUserLocalConsole({ source: "desktop", cwd });
  const result = await executeDesktopOpenIntent({
    intent,
    accessUrl: url,
    relayUrl: resolveRelayUrl(process.env),
    openBrowser: openLocalConsoleBrowser,
  });
  if (result.kind === "browser_unavailable") {
    throw new LaunchError(
      "desktop_open_failed",
      "The Local Console started, but no desktop browser opener is available.",
      "Run `tenso` from a terminal to print a one-time browser URL.",
    );
  }
}

async function runServiceCommand(action: "status" | "stop" | "restart"): Promise<string> {
  if (action === "status") {
    const status = await readLocalConsoleServiceStatus();
    if (status.status === "stopped") {
      return [`Tenso service: stopped`, `Log: ${status.log_path}`].join("\n");
    }
    if (status.status === "stale") {
      return [
        "Tenso service: stale",
        `PID: ${status.pid}`,
        `Endpoint: ${status.base_url}`,
        `Started: ${status.started_at}`,
        `Log: ${status.log_path}`,
        "Run `tenso service restart` to recover it.",
      ].join("\n");
    }
    return [
      "Tenso service: running",
      `Version: ${status.version}${status.update_required ? ` (current CLI: ${status.current_version})` : ""}`,
      `PID: ${status.pid}`,
      `Endpoint: ${status.base_url}`,
      `Started: ${status.started_at}`,
      `Log: ${status.log_path}`,
    ].join("\n");
  }
  if (action === "stop") {
    const result = await stopLocalConsoleService();
    return [
      result === "already_stopped" ? "Tenso service is already stopped." : "Tenso service stopped.",
      "Project hosts were not affected. Run `tenso ps` to inspect them.",
    ].join("\n");
  }
  const endpoint = await restartLocalConsoleService();
  return [
    "Tenso service restarted.",
    `Version: ${endpoint.version}`,
    `Endpoint: ${endpoint.base_url}`,
  ].join("\n");
}

async function runShutdownCommand(yes: boolean): Promise<string> {
  if (!yes) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      throw new LaunchError(
        "shutdown_confirmation_required",
        "Machine-wide shutdown requires explicit confirmation",
        "Run `tenso shutdown --yes` after confirming that active project hosts may stop.",
      );
    }
    const accepted = await confirmTextFromTty(
      [
        "Stop every Tenso project host on this machine and the local browser service?",
        "Active collaborators and in-progress work may be interrupted.",
      ].join("\n"),
    );
    if (!accepted) {
      throw new LaunchError(
        "shutdown_rejected",
        "Machine-wide shutdown was not confirmed",
        "No Tenso process was intentionally stopped.",
      );
    }
  }

  const projects = await listRuntimeProjects({ all: true });
  const failures: string[] = [];
  let stoppedHosts = 0;
  for (const project of projects) {
    try {
      const message = await runStopCommand(project.project_id);
      if (!message.includes("not running")) {
        stoppedHosts += 1;
      }
    } catch (error) {
      failures.push(`${project.project_id}: ${formatCliErrorReason(error)}`);
    }
  }
  const service = await stopLocalConsoleService();
  if (failures.length > 0) {
    throw new LaunchError(
      "existing_server_unhealthy",
      `Tenso stopped ${stoppedHosts} project host(s), but ${failures.length} host(s) could not be stopped safely`,
      "Run `tenso ps --all` and inspect the remaining host processes before uninstalling.",
      { failures },
    );
  }
  return [
    `Stopped ${stoppedHosts} project host(s).`,
    service === "already_stopped"
      ? "The Tenso browser service was already stopped."
      : "Stopped the Tenso browser service.",
    "Tenso is ready to uninstall.",
  ].join("\n");
}

let activeCommand: ReturnType<typeof parseCliArgs> | undefined;
try {
  const command = parseCliArgs(process.argv.slice(2));
  activeCommand = command;
  if (shouldEnsureDesktopIntegrationAutomatically(command)) {
    ensureDesktopIntegrationForConsole();
  }
  switch (command.kind) {
    case "console":
      await runLocalConsoleCommand();
      break;
    case "help":
      process.stdout.write(helpForTopic(command.topic));
      break;
    case "version":
      process.stdout.write(`${readCliVersion()}\n`);
      break;
    case "desktop":
      process.stdout.write(`${runDesktopCommand(command.action)}\n`);
      break;
    case "service":
      process.stdout.write(`${await runServiceCommand(command.action)}\n`);
      break;
    case "shutdown":
      process.stdout.write(`${await runShutdownCommand(command.yes)}\n`);
      break;
    case "launch":
      if (command.foreground) {
        await runForegroundLaunchCommand(command);
      } else {
        await runBackgroundLaunchCommand(command);
        exitAfterBackgroundLaunch();
      }
      break;
    case "internal-host-run":
      await runInternalHostRunCommand(command);
      break;
    case "internal-console-run":
      await runLocalConsoleProcess();
      break;
    case "internal-desktop-runtime":
      await runDesktopRuntimeBridge();
      break;
    case "internal-desktop-open":
      await runDesktopOpenCommand(command.url);
      break;
    case "internal-package-update-worker":
      await runPackageUpdateWorkerProtocol();
      break;
    case "internal-package-update-complete":
      await runPackageUpdateCompletionProtocol();
      break;
    case "ps":
      if (command.manage) {
        await runPsManageCommand({ all: command.all });
      } else {
        process.stdout.write(`${await runPsCommand({ all: command.all })}\n`);
      }
      break;
    case "stop":
      process.stdout.write(`${await runStopCommand(command.target)}\n`);
      break;
    case "archive":
      process.stdout.write(
        `${await runArchiveCommand(command.target, {
          yes: command.yes,
          confirm: confirmTextFromTty,
        })}\n`,
      );
      break;
    case "forget":
      process.stdout.write(
        `${await runForgetCommand(command.target, {
          yes: command.yes,
          confirm: confirmTextFromTty,
        })}\n`,
      );
      break;
    case "invite":
      process.stdout.write(`${await runInviteCommand(command.target)}\n`);
      break;
    case "logs":
      process.stdout.write(`${runLogsCommand(command.target, command.tail)}\n`);
      break;
    case "provider-setup":
      await runProviderSetupCommand(command.target);
      break;
    case "provider-status":
      process.stdout.write(`${runProviderStatusCommand(command.target)}\n`);
      break;
    case "doctor":
      process.stdout.write(`${await runDoctorCommand(command.target)}\n`);
      break;
  }
} catch (error) {
  if (activeCommand?.kind === "internal-host-run") {
    recordInternalHostStartupFailure({
      tuttiHome: resolveTuttiHome(process.env.TUTTI_HOME, process.cwd()),
      error,
    });
  }
  console.error(formatCliError(error));
  process.exitCode = 1;
}
