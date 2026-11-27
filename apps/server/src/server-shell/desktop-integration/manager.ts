import { homedir } from "node:os";
import { installedMacApplication } from "../desktop-runtime/installation.js";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveTuttiHome } from "../../providers/openai/index.js";
import { readCliPackageIdentity } from "../cli/version.js";
import {
  resolveGlobalPackageInstallation,
  type SyncPackageCommandRunner,
} from "../package-installation/index.js";
import { createLinuxDesktopAdapter, linuxDesktopRequirementsAvailable } from "./linux.js";
import { createMacosDesktopAdapter, macosDesktopRequirementsAvailable } from "./macos.js";
import {
  runDesktopCommand,
  type DesktopCommandRunner,
  type DesktopInstallationIdentity,
  type DesktopPlatformAdapter,
} from "./platform.js";
import {
  readDesktopIntegrationRecord,
  writeDesktopIntegrationRecord,
  type DesktopIntegrationRecord,
} from "./record.js";

export type DesktopIntegrationResult =
  | { status: "installed"; entry_path: string; changed: boolean }
  | { status: "removed"; entry_path: string; changed: boolean }
  | {
      status: "unavailable";
      reason_code:
        | "unsupported_platform"
        | "package_not_global"
        | "custom_tutti_home"
        | "headless"
        | "requirements_missing"
        | "record_invalid"
        | "entry_conflict"
        | "operation_failed";
      reason: string;
      entry_path?: string;
    }
  | { status: "skipped"; reason_code: "not_eligible" | "removed" };

type ManagerContext = {
  tuttiHome: string;
  adapter: DesktopPlatformAdapter;
  identity: DesktopInstallationIdentity;
  now: () => Date;
};

function desktopAssetRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "../../../desktop-assets");
}

function readRecordSafely(
  tuttiHome: string,
): { kind: "ok"; record: DesktopIntegrationRecord | null } | { kind: "invalid" } {
  try {
    return { kind: "ok", record: readDesktopIntegrationRecord(tuttiHome) };
  } catch {
    return { kind: "invalid" };
  }
}

function recordFor(
  context: ManagerContext,
  state: "installed" | "removed",
): DesktopIntegrationRecord {
  return {
    schema_version: 1,
    state,
    platform: context.adapter.platform,
    entry_path: context.adapter.entryPath,
    protocol: "tenso",
    package_version: context.identity.packageVersion,
    node_executable: context.identity.nodeExecutable,
    cli_entrypoint: context.identity.cliEntrypoint,
    updated_at: context.now().toISOString(),
  };
}

function identityMatches(record: DesktopIntegrationRecord, context: ManagerContext): boolean {
  return (
    record.platform === context.adapter.platform &&
    record.entry_path === context.adapter.entryPath &&
    record.package_version === context.identity.packageVersion &&
    record.node_executable === context.identity.nodeExecutable &&
    record.cli_entrypoint === context.identity.cliEntrypoint
  );
}

function unavailable(
  reasonCode: Extract<DesktopIntegrationResult, { status: "unavailable" }>["reason_code"],
  reason: string,
  entryPath?: string,
): DesktopIntegrationResult {
  return {
    status: "unavailable",
    reason_code: reasonCode,
    reason,
    ...(entryPath === undefined ? {} : { entry_path: entryPath }),
  };
}

export function ensureDesktopIntegration(context: ManagerContext): DesktopIntegrationResult {
  const read = readRecordSafely(context.tuttiHome);
  if (read.kind === "invalid") {
    return unavailable(
      "record_invalid",
      "The desktop integration record is invalid and was not overwritten.",
      context.adapter.entryPath,
    );
  }
  const record = read.record;
  if (record?.state === "removed") {
    return { status: "skipped", reason_code: "removed" };
  }

  let inspection;
  try {
    inspection = context.adapter.inspect();
  } catch {
    return unavailable(
      "operation_failed",
      "The desktop entry could not be inspected.",
      context.adapter.entryPath,
    );
  }
  if (inspection === "conflict") {
    return unavailable(
      "entry_conflict",
      "The desktop entry path is occupied by an application not managed by Tenso.",
      context.adapter.entryPath,
    );
  }
  if (record?.state === "installed" && inspection === "missing") {
    writeDesktopIntegrationRecord(context.tuttiHome, recordFor(context, "removed"));
    return { status: "removed", entry_path: context.adapter.entryPath, changed: true };
  }
  if (record?.state === "installed" && inspection === "owned" && identityMatches(record, context)) {
    return { status: "installed", entry_path: context.adapter.entryPath, changed: false };
  }

  try {
    context.adapter.install(context.identity);
    writeDesktopIntegrationRecord(context.tuttiHome, recordFor(context, "installed"));
    return { status: "installed", entry_path: context.adapter.entryPath, changed: true };
  } catch {
    return unavailable(
      "operation_failed",
      "Tenso could not install the user-level desktop entry.",
      context.adapter.entryPath,
    );
  }
}

export function installDesktopIntegration(context: ManagerContext): DesktopIntegrationResult {
  const read = readRecordSafely(context.tuttiHome);
  if (read.kind === "invalid") {
    return unavailable(
      "record_invalid",
      "The desktop integration record is invalid and was not overwritten.",
      context.adapter.entryPath,
    );
  }
  try {
    if (context.adapter.inspect() === "conflict") {
      return unavailable(
        "entry_conflict",
        "The desktop entry path is occupied by an application not managed by Tenso.",
        context.adapter.entryPath,
      );
    }
    context.adapter.install(context.identity);
    writeDesktopIntegrationRecord(context.tuttiHome, recordFor(context, "installed"));
    return { status: "installed", entry_path: context.adapter.entryPath, changed: true };
  } catch {
    return unavailable(
      "operation_failed",
      "Tenso could not install or repair the user-level desktop entry.",
      context.adapter.entryPath,
    );
  }
}

export function inspectDesktopIntegration(context: ManagerContext): DesktopIntegrationResult {
  const read = readRecordSafely(context.tuttiHome);
  if (read.kind === "invalid") {
    return unavailable(
      "record_invalid",
      "The desktop integration record is invalid.",
      context.adapter.entryPath,
    );
  }
  try {
    const inspection = context.adapter.inspect();
    if (inspection === "conflict") {
      return unavailable(
        "entry_conflict",
        "The desktop entry path is occupied by an application not managed by Tenso.",
        context.adapter.entryPath,
      );
    }
    if (inspection === "owned" && read.record?.state !== "removed") {
      return { status: "installed", entry_path: context.adapter.entryPath, changed: false };
    }
    return { status: "removed", entry_path: context.adapter.entryPath, changed: false };
  } catch {
    return unavailable(
      "operation_failed",
      "The desktop entry could not be inspected.",
      context.adapter.entryPath,
    );
  }
}

export function removeDesktopIntegration(context: ManagerContext): DesktopIntegrationResult {
  const read = readRecordSafely(context.tuttiHome);
  if (read.kind === "invalid") {
    return unavailable(
      "record_invalid",
      "The desktop integration record is invalid and the entry was not removed.",
      context.adapter.entryPath,
    );
  }
  try {
    if (context.adapter.inspect() === "conflict") {
      return unavailable(
        "entry_conflict",
        "The desktop entry is not managed by Tenso and was not removed.",
        context.adapter.entryPath,
      );
    }
    context.adapter.remove();
    writeDesktopIntegrationRecord(context.tuttiHome, recordFor(context, "removed"));
    return { status: "removed", entry_path: context.adapter.entryPath, changed: true };
  } catch {
    return unavailable(
      "operation_failed",
      "Tenso could not remove the user-level desktop entry.",
      context.adapter.entryPath,
    );
  }
}

function createRealContext(options: {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  now?: () => Date;
  runner?: DesktopCommandRunner;
  packageRunner?: SyncPackageCommandRunner;
  requireStableGlobal?: boolean;
}): ManagerContext | DesktopIntegrationResult {
  const cwd = resolve(options.cwd ?? process.cwd());
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const nativeApplication = platform === "darwin" ? installedMacApplication(env) : null;
  if (nativeApplication !== null)
    return { status: "installed", entry_path: nativeApplication, changed: false };
  const runner = options.runner ?? runDesktopCommand;
  const packageIdentity = readCliPackageIdentity();
  const tuttiHome = resolveTuttiHome(env.TUTTI_HOME, cwd);
  if (options.requireStableGlobal !== false) {
    const packageInstallation = resolveGlobalPackageInstallation({
      packageIdentity,
      tuttiHome,
      defaultTuttiHome: resolveTuttiHome(undefined, cwd),
      env,
      ...(options.packageRunner === undefined ? {} : { runner: options.packageRunner }),
    });
    if (packageInstallation.status === "unavailable") {
      return packageInstallation.reasonCode === "custom_home"
        ? unavailable(
            "custom_tutti_home",
            "Desktop integration is available only for the default Tenso home.",
          )
        : unavailable(
            "package_not_global",
            "Desktop integration requires a stable global @xfey/tenso installation.",
          );
    }
  } else if (tuttiHome !== resolveTuttiHome(undefined, cwd)) {
    return unavailable(
      "custom_tutti_home",
      "Desktop integration is available only for the default Tenso home.",
    );
  }
  if (platform !== "darwin" && platform !== "linux") {
    return unavailable("unsupported_platform", "Desktop integration supports macOS and Linux.");
  }
  const homeDir = env.HOME !== undefined && isAbsolute(env.HOME) ? env.HOME : homedir();
  const assetRoot = desktopAssetRoot();
  if (
    (platform === "darwin" && !macosDesktopRequirementsAvailable(assetRoot)) ||
    (platform === "linux" && !linuxDesktopRequirementsAvailable(assetRoot, env))
  ) {
    return unavailable(
      "requirements_missing",
      "The required user-level desktop registration tools are unavailable.",
    );
  }
  const cliEntrypoint = process.argv[1];
  if (cliEntrypoint === undefined || cliEntrypoint.trim() === "") {
    return unavailable("requirements_missing", "The Tenso CLI entrypoint is unavailable.");
  }
  const adapter =
    platform === "darwin"
      ? createMacosDesktopAdapter({ homeDir, assetRoot, runner })
      : createLinuxDesktopAdapter({ homeDir, assetRoot, env, runner });
  return {
    tuttiHome,
    adapter,
    identity: {
      packageVersion: packageIdentity.version,
      nodeExecutable: resolve(process.execPath),
      cliEntrypoint: resolve(cliEntrypoint),
    },
    now: options.now ?? (() => new Date()),
  };
}

export function ensureDesktopIntegrationAutomatically(
  options: Parameters<typeof createRealContext>[0] = {},
): DesktopIntegrationResult {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  if (platform === "linux" && env.DISPLAY === undefined && env.WAYLAND_DISPLAY === undefined) {
    return unavailable("headless", "No graphical Linux desktop session is available.");
  }
  const context = createRealContext(options);
  return "adapter" in context ? ensureDesktopIntegration(context) : context;
}

export function runDesktopIntegrationCommand(
  action: "install" | "status" | "remove",
  options: Parameters<typeof createRealContext>[0] = {},
): DesktopIntegrationResult {
  const context = createRealContext(options);
  if (!("adapter" in context)) {
    return context;
  }
  if (action === "status") {
    return inspectDesktopIntegration(context);
  }
  if (action === "remove") {
    return removeDesktopIntegration(context);
  }
  return installDesktopIntegration(context);
}
