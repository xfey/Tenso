import { existsSync, readFileSync } from "node:fs";
import { emitKeypressEvents } from "node:readline";

import type { ProjectId, RelayProjectRef } from "@tutti/shared/ids";
import { redactText } from "@tutti/shared/utils";
import {
  archiveRelayProject as archiveRelayProjectAtRelay,
  RelayHostControlClientError,
} from "@tutti/relay-client";

import {
  createRuntimeEndpointProbe,
  requestExistingHostShutdown,
  waitForHostShutdown,
  type FetchLike,
} from "./host-runtime-endpoint.js";
import {
  deleteMachineProjectLocalState,
  getHostLogFilePath,
  getMachineRuntimeEndpointPath,
  getProjectLocalStoreRoot,
  readMachineRuntimeEndpoint,
  readHostRegistrationSecret,
  type MachineRuntimeEndpointRecord,
} from "./machine-local.js";
import {
  classifyMachineProjectManagement,
  inspectMachineProject,
  inspectMachineProjectInventory,
  inspectMachineProjects,
  type MachineProjectInspection,
} from "./machine-project-inspector.js";
import {
  readHostLocalLaunchStatus,
  readHostLocalProviderConfig,
  requestHostLocalShutdown,
  rotateHostLocalInvite,
} from "./local-control-client.js";
import { formatCliErrorReason, LaunchError } from "./errors.js";
import { resolveManagedProjectContext } from "./project-resolver.js";
import { formatJoinLinkValidity, renderTerminalQr } from "./terminal-qr.js";
import {
  inspectCodexLinuxSandboxReadiness,
  resolveTuttiHome,
  type CodexLinuxSandboxReadiness,
} from "../../providers/openai/index.js";
import type { LocalControlFetch } from "./local-control-client.js";
import { readCliVersion } from "./version.js";
import { resolveRelayUrl } from "./launch.js";

export type RuntimeProjectRow = {
  project_id: ProjectId;
  status:
    | "online"
    | "reconnecting"
    | "relay-unavailable"
    | "stale"
    | "stopped"
    | "workspace-missing"
    | "workspace-replaced"
    | "invalid";
  display_name: string;
  workspace_root: string;
  endpoint?: string;
  provider_status?: string;
  relay_project_ref?: RelayProjectRef;
  join_url?: string;
  relay_connection_status?: string;
  last_connected_at?: string;
  next_retry_at?: string;
  relay_reason_code?: string;
  host_version?: string;
};

const PROJECT_ID_DISPLAY_MIN_LENGTH = 12;

function resolveProject(
  target: string | undefined,
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
) {
  return resolveManagedProjectContext({
    ...(target === undefined ? {} : { target }),
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.env === undefined ? {} : { env: options.env }),
  });
}

function readEndpointFile(
  tuttiHome: string,
  projectId: ProjectId,
): MachineRuntimeEndpointRecord | null {
  try {
    return readMachineRuntimeEndpoint(tuttiHome, projectId);
  } catch {
    return null;
  }
}

function runtimeStatus(inspection: MachineProjectInspection): RuntimeProjectRow["status"] {
  const classification = classifyMachineProjectManagement(inspection);
  if (classification.kind === "excluded_unavailable") {
    return classification.project_status;
  }
  if (inspection.host.kind === "stale") {
    return "stale";
  }
  if (inspection.host.kind === "stopped") {
    return "stopped";
  }
  if (inspection.relay === "connected") {
    return "online";
  }
  if (inspection.relay === "connecting" || inspection.relay === "reconnecting") {
    return "reconnecting";
  }
  return "relay-unavailable";
}

export function formatProjectIdForDisplay(
  projectId: ProjectId,
  projectIds: readonly ProjectId[],
): string {
  for (
    let length = Math.min(PROJECT_ID_DISPLAY_MIN_LENGTH, projectId.length);
    length <= projectId.length;
    length += 1
  ) {
    const prefix = projectId.slice(0, length);
    if (projectIds.every((candidate) => candidate === projectId || !candidate.startsWith(prefix))) {
      return prefix;
    }
  }

  return projectId;
}

export async function listRuntimeProjects(
  options: {
    env?: NodeJS.ProcessEnv;
    cwd?: string;
    fetchImpl?: FetchLike;
    all?: boolean;
    projectId?: ProjectId;
  } = {},
): Promise<RuntimeProjectRow[]> {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const tuttiHome = resolveTuttiHome(env.TUTTI_HOME, cwd);
  const rows: RuntimeProjectRow[] = [];
  const inspectionOptions = {
    tuttiHome,
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
  };
  const inspections =
    options.projectId === undefined
      ? await inspectMachineProjects(inspectionOptions)
      : [await inspectMachineProject(options.projectId, inspectionOptions)];

  for (const inspection of inspections) {
    if (options.all !== true && inspection.endpoint.kind === "missing") {
      continue;
    }

    const endpoint = inspection.endpoint.kind === "valid" ? inspection.endpoint.record : undefined;
    const fetchOption = options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl };
    const [provider, launchStatus] =
      endpoint === undefined || inspection.host.kind !== "running"
        ? [undefined, undefined]
        : await Promise.all([
            readHostLocalProviderConfig({ endpoint, ...fetchOption }).catch(() => undefined),
            readHostLocalLaunchStatus({ endpoint, ...fetchOption }).catch(() => undefined),
          ]);
    const row: RuntimeProjectRow = {
      project_id: inspection.project_id,
      status: runtimeStatus(inspection),
      display_name: inspection.display_name,
      workspace_root: inspection.workspace_root ?? "-",
      ...(endpoint === undefined ? {} : { endpoint: endpoint.base_url }),
      ...(inspection.host.kind !== "running" || inspection.host.version === undefined
        ? {}
        : { host_version: inspection.host.version }),
    };
    if (provider !== undefined) {
      row.provider_status = provider.status;
    }
    if (launchStatus?.relay?.relay_project_ref !== undefined) {
      row.relay_project_ref = launchStatus.relay.relay_project_ref as RelayProjectRef;
    } else if (
      inspection.binding.kind === "valid" &&
      inspection.binding.record.relay_project_ref !== undefined
    ) {
      row.relay_project_ref = inspection.binding.record.relay_project_ref;
    }
    if (launchStatus?.relay?.join_url !== undefined) {
      row.join_url = launchStatus.relay.join_url;
    }
    if (launchStatus?.relay_connection !== undefined) {
      row.relay_connection_status = launchStatus.relay_connection.status;
      if (launchStatus.relay_connection.last_connected_at !== undefined) {
        row.last_connected_at = launchStatus.relay_connection.last_connected_at;
      }
      if (launchStatus.relay_connection.next_retry_at !== undefined) {
        row.next_retry_at = launchStatus.relay_connection.next_retry_at;
      }
      if (launchStatus.relay_connection.reason_code !== undefined) {
        row.relay_reason_code = launchStatus.relay_connection.reason_code;
      }
    }
    rows.push(row);
  }

  return rows;
}

function formatTable(rows: RuntimeProjectRow[]): string {
  if (rows.length === 0) {
    return "No Tenso host processes found.";
  }

  const header = ["STATUS", "ID", "PROJECT", "PROVIDER", "RELAY", "WORKSPACE"];
  const projectIds = rows.map((row) => row.project_id);
  const data = rows.map((row) => [
    row.status,
    formatProjectIdForDisplay(row.project_id, projectIds),
    row.display_name,
    row.provider_status ?? "-",
    formatRelayRuntimeDetail(row),
    redactText(row.workspace_root),
  ]);
  const widths = header.map((label, index) =>
    Math.max(label.length, ...data.map((row) => row[index]?.length ?? 0)),
  );
  const line = (columns: readonly string[]) =>
    columns.map((column, index) => column.padEnd(widths[index] ?? column.length)).join("  ");

  return [line(header), line(widths.map((width) => "-".repeat(width))), ...data.map(line)].join(
    "\n",
  );
}

function formatRelayRuntimeDetail(row: RuntimeProjectRow): string {
  const details = [
    row.relay_connection_status,
    ...(row.last_connected_at === undefined ? [] : [`last=${row.last_connected_at}`]),
    ...(row.next_retry_at === undefined ? [] : [`retry=${row.next_retry_at}`]),
    ...(row.relay_reason_code === undefined ? [] : [`reason=${row.relay_reason_code}`]),
  ].filter((value): value is string => value !== undefined && value !== "");
  return details.length === 0 ? "-" : redactText(details.join(" "));
}

type ManagerKey = {
  character?: string;
  key: {
    name?: string;
    ctrl?: boolean;
  };
};

const CLEAR = "\u001B[2J\u001B[H";
const HIDE_CURSOR = "\u001B[?25l";
const SHOW_CURSOR = "\u001B[?25h";

function keypress(stdin: NodeJS.ReadStream): Promise<ManagerKey> {
  return new Promise((resolveKeypress) => {
    stdin.once("keypress", (character: string | undefined, key: ManagerKey["key"]) => {
      resolveKeypress({
        ...(character === undefined ? {} : { character }),
        key,
      });
    });
  });
}

function selectedProject(
  rows: readonly RuntimeProjectRow[],
  selectedIndex: number,
): RuntimeProjectRow | undefined {
  return rows[selectedIndex];
}

function renderManager(options: {
  rows: RuntimeProjectRow[];
  selectedIndex: number;
  message?: string;
  detail?: string;
}): string {
  const lines = [
    CLEAR,
    HIDE_CURSOR,
    "Tenso Projects",
    "",
    options.rows.length === 0
      ? "No Tenso host processes found."
      : "Up/Down select, Enter/i invite, l logs, s stop, r refresh, q quit.",
    "",
  ];

  if (options.rows.length > 0) {
    const header = ["", "STATUS", "ID", "PROJECT", "PROVIDER", "RELAY", "WORKSPACE"];
    const projectIds = options.rows.map((row) => row.project_id);
    const data = options.rows.map((row, index) => [
      index === options.selectedIndex ? ">" : " ",
      row.status,
      formatProjectIdForDisplay(row.project_id, projectIds),
      row.display_name,
      row.provider_status ?? "-",
      formatRelayRuntimeDetail(row),
      redactText(row.workspace_root),
    ]);
    const widths = header.map((label, index) =>
      Math.max(label.length, ...data.map((row) => row[index]?.length ?? 0)),
    );
    const line = (columns: readonly string[]) =>
      columns.map((column, index) => column.padEnd(widths[index] ?? column.length)).join("  ");
    lines.push(line(header), line(widths.map((width) => "-".repeat(width))), ...data.map(line), "");
  }

  if (options.message !== undefined) {
    lines.push(options.message, "");
  }
  if (options.detail !== undefined) {
    lines.push(options.detail, "");
  }

  return lines.join("\n");
}

export async function runPsCommand(
  options: Parameters<typeof listRuntimeProjects>[0] = {},
): Promise<string> {
  return formatTable(await listRuntimeProjects(options));
}

export async function runPsManageCommand(
  options: {
    stdin?: NodeJS.ReadStream;
    stdout?: NodeJS.WriteStream;
    all?: boolean;
  } = {},
): Promise<void> {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const listOptions = options.all === undefined ? {} : { all: options.all };
  if (!stdin.isTTY || !stdout.isTTY) {
    stdout.write(`${await runPsCommand(listOptions)}\n`);
    return;
  }

  emitKeypressEvents(stdin);
  stdin.setRawMode(true);
  let rows = await listRuntimeProjects(listOptions);
  let selectedIndex = 0;
  let message: string | undefined;
  let detail: string | undefined;

  const render = () => {
    stdout.write(
      renderManager({
        rows,
        selectedIndex,
        ...(message === undefined ? {} : { message }),
        ...(detail === undefined ? {} : { detail }),
      }),
    );
  };

  try {
    render();
    while (true) {
      const input = await keypress(stdin);
      if (input.key.ctrl === true && input.key.name === "c") {
        return;
      }
      if (input.key.name === "escape" || input.character === "q") {
        return;
      }
      if (input.key.name === "up" && rows.length > 0) {
        selectedIndex = selectedIndex === 0 ? rows.length - 1 : selectedIndex - 1;
        message = undefined;
        detail = undefined;
        render();
        continue;
      }
      if (input.key.name === "down" && rows.length > 0) {
        selectedIndex = selectedIndex === rows.length - 1 ? 0 : selectedIndex + 1;
        message = undefined;
        detail = undefined;
        render();
        continue;
      }
      if (input.character === "r") {
        rows = await listRuntimeProjects(listOptions);
        selectedIndex = Math.min(selectedIndex, Math.max(rows.length - 1, 0));
        message = "Refreshed.";
        detail = undefined;
        render();
        continue;
      }

      const project = selectedProject(rows, selectedIndex);
      if (project === undefined) {
        message = "No project selected.";
        detail = undefined;
        render();
        continue;
      }

      if (input.key.name === "return" || input.character === "i") {
        try {
          detail = await runInviteCommand(project.project_id);
          message = `Invite refreshed for ${project.display_name}.`;
        } catch (error) {
          message = formatCliErrorReason(error);
          detail = undefined;
        }
        render();
        continue;
      }
      if (input.character === "l") {
        detail = runLogsCommand(project.project_id, 40);
        message = `Showing last 40 host log lines for ${project.display_name}.`;
        render();
        continue;
      }
      if (input.character === "s") {
        try {
          message = await runStopCommand(project.project_id);
          rows = await listRuntimeProjects(listOptions);
          selectedIndex = Math.min(selectedIndex, Math.max(rows.length - 1, 0));
          detail = undefined;
        } catch (error) {
          message = formatCliErrorReason(error);
          detail = undefined;
        }
        render();
        continue;
      }

      message = "Unsupported key.";
      detail = undefined;
      render();
    }
  } finally {
    stdin.setRawMode(false);
    stdout.write(SHOW_CURSOR);
  }
}

export async function runStopCommand(
  target?: string,
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: LocalControlFetch;
    shutdownWaitMs?: number;
  } = {},
): Promise<string> {
  const project = resolveProject(target, options);
  const endpoint = project.runtime_endpoint;
  if (endpoint === null) {
    return project.workspace_exists
      ? "Tenso host is not running for this project."
      : `Tenso host is not running for ${project.display_name}; machine-local state was retained. Use \`tenso forget ${project.project_id}\` to delete it.`;
  }

  try {
    await requestHostLocalShutdown({
      endpoint,
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    });
    if (options.shutdownWaitMs !== undefined) {
      const fetchImpl = options.fetchImpl ?? fetch;
      await waitForHostShutdown({
        endpoint,
        probeRuntimeEndpoint: createRuntimeEndpointProbe(fetchImpl),
        shutdownWaitMs: options.shutdownWaitMs,
      });
    }
  } catch (error) {
    throw new LaunchError(
      "existing_server_unhealthy",
      `Could not stop the host: ${formatCliErrorReason(error)}`,
      "Run `tenso ps` to inspect the runtime state, or stop the host process manually.",
    );
  }
  if (!project.workspace_exists) {
    return `Stopped ${project.display_name}; machine-local state was retained. Use \`tenso forget ${project.project_id}\` to delete it.`;
  }

  return `Stopped ${project.display_name}.`;
}

async function stopVerifiedHostBeforeDestructiveLifecycle(options: {
  projectId: ProjectId;
  tuttiHome: string;
  action: "archive" | "forget";
  fetchImpl?: LocalControlFetch;
  shutdownWaitMs?: number;
}): Promise<void> {
  const inspection = await inspectMachineProject(options.projectId, {
    tuttiHome: options.tuttiHome,
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
  });
  if (
    inspection.host.kind === "stale" &&
    inspection.host.reason_code === "local_control_unavailable"
  ) {
    throw new LaunchError(
      "existing_server_unhealthy",
      "The host is reachable but its identity and shutdown control could not be verified",
      `Stop the host manually, then retry ${options.action} with the full project ID.`,
    );
  }
  if (inspection.host.kind === "identity_mismatch") {
    throw new LaunchError(
      "existing_server_unhealthy",
      "The runtime endpoint belongs to a different Tenso project host",
      `Stop the host manually or remove the stale endpoint through launch recovery, then retry ${options.action} with the full project ID.`,
    );
  }
  if (inspection.endpoint.kind !== "valid" || inspection.host.kind !== "running") {
    return;
  }
  if (!inspection.host.identity_verified) {
    throw new LaunchError(
      "existing_server_unhealthy",
      `The running host identity could not be verified before ${options.action}`,
      `Stop the host manually, then retry ${options.action} with the full project ID.`,
    );
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    await requestExistingHostShutdown({
      endpoint: inspection.endpoint.record,
      fetchImpl,
      probeRuntimeEndpoint: createRuntimeEndpointProbe(fetchImpl),
      shutdownWaitMs: options.shutdownWaitMs ?? 2_000,
    });
  } catch (error) {
    throw new LaunchError(
      "existing_server_unhealthy",
      `Could not safely stop the host before ${options.action}: ${formatCliErrorReason(error)}`,
      `The project state was retained. Stop the host manually, then retry ${options.action} with the full project ID.`,
    );
  }
}

export async function runArchiveCommand(
  target: string,
  options: {
    yes?: boolean;
    interactive?: boolean;
    confirm?: (message: string) => Promise<boolean>;
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: LocalControlFetch;
    shutdownWaitMs?: number;
    now?: () => Date;
  } = {},
): Promise<string> {
  const project = resolveProject(target, options);
  const relayProjectRef = project.binding?.relay_project_ref;
  if (relayProjectRef === undefined) {
    throw new LaunchError(
      "relay_registration_failed",
      "This machine-local project has no Relay project binding to archive",
      "Run `tenso launch` to establish a Relay binding, or use `tenso forget` for local-only cleanup.",
    );
  }
  const interactive =
    options.interactive ?? (process.stdin.isTTY === true && process.stdout.isTTY === true);
  if (options.yes !== true) {
    if (!interactive) {
      throw new LaunchError(
        "archive_confirmation_required",
        "Archive requires explicit confirmation in a non-interactive terminal",
        `Re-run \`tenso archive ${project.project_id} --yes\` after verifying the project ID and global impact.`,
      );
    }
    const accepted =
      (await options.confirm?.(
        [
          `Archive ${project.display_name} (${project.project_id}) on Relay?`,
          "",
          "This hides the project for all members and revokes its join link and client sessions.",
          "Memberships and machine-local project state are retained.",
        ].join("\n"),
      )) ?? false;
    if (!accepted) {
      throw new LaunchError(
        "archive_rejected",
        "Relay project archive was not confirmed",
        "No Relay or machine-local project state was changed.",
      );
    }
  }
  const hostSecret = readHostRegistrationSecret(project.tutti_home, project.project_id);

  await stopVerifiedHostBeforeDestructiveLifecycle({
    projectId: project.project_id,
    tuttiHome: project.tutti_home,
    action: "archive",
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    ...(options.shutdownWaitMs === undefined ? {} : { shutdownWaitMs: options.shutdownWaitMs }),
  });

  let response: Awaited<ReturnType<typeof archiveRelayProjectAtRelay>>;
  try {
    response = await archiveRelayProjectAtRelay({
      relayUrl: resolveRelayUrl(options.env),
      projectId: project.project_id,
      relayProjectRef,
      hostRegistrationSecret: hostSecret.secret,
      ...(options.fetchImpl === undefined ? {} : { fetch: options.fetchImpl }),
      ...(options.now === undefined ? {} : { issuedAt: options.now() }),
    });
  } catch (error) {
    if (error instanceof RelayHostControlClientError && error.code === "relay_unavailable") {
      throw new LaunchError(
        "relay_unavailable",
        "Relay is unavailable, so the project was not archived",
        `Machine-local state was retained. Retry \`tenso archive ${project.project_id} --yes\` after Relay recovers.`,
      );
    }
    throw new LaunchError(
      "relay_registration_failed",
      `Relay rejected project archive${error instanceof RelayHostControlClientError && error.relayErrorCode !== undefined ? ` (${error.relayErrorCode})` : ""}`,
      "Machine-local state was retained. Verify the Relay binding and host credential, then retry archive.",
    );
  }
  if (response.disposition.kind === "interrupted") {
    throw new LaunchError(
      "relay_registration_failed",
      "Relay project archive was interrupted before completion",
      `Machine-local state was retained. Retry \`tenso archive ${project.project_id} --yes\` with a new command.`,
    );
  }

  return `${response.disposition.kind === "already_archived" ? "Already archived" : "Archived"} ${project.display_name} (${project.project_id}) on Relay. Memberships and machine-local state were retained. Use \`tenso forget ${project.project_id} --yes\` only if local cleanup is also intended.`;
}

export async function runForgetCommand(
  target: string,
  options: {
    yes?: boolean;
    interactive?: boolean;
    confirm?: (message: string) => Promise<boolean>;
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: LocalControlFetch;
    shutdownWaitMs?: number;
  } = {},
): Promise<string> {
  const project = resolveProject(target, options);
  const interactive =
    options.interactive ?? (process.stdin.isTTY === true && process.stdout.isTTY === true);
  if (options.yes !== true) {
    if (!interactive) {
      throw new LaunchError(
        "forget_confirmation_required",
        "Forget requires explicit confirmation in a non-interactive terminal",
        `Re-run \`tenso forget ${project.project_id} --yes\` after verifying the project ID.`,
      );
    }
    const accepted =
      (await options.confirm?.(
        [
          `Forget ${project.display_name} (${project.project_id}) on this machine?`,
          "",
          "This deletes its local SQLite store, provider config/auth, skills, cache, binding, endpoint, and host credential.",
          "The Relay project and other members are not archived or removed.",
        ].join("\n"),
      )) ?? false;
    if (!accepted) {
      throw new LaunchError(
        "forget_rejected",
        "Machine-local project deletion was not confirmed",
        "No project state was deleted.",
      );
    }
  }

  await stopVerifiedHostBeforeDestructiveLifecycle({
    projectId: project.project_id,
    tuttiHome: project.tutti_home,
    action: "forget",
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    ...(options.shutdownWaitMs === undefined ? {} : { shutdownWaitMs: options.shutdownWaitMs }),
  });

  deleteMachineProjectLocalState({
    tuttiHome: project.tutti_home,
    projectId: project.project_id,
  });
  return `Forgot ${project.display_name} (${project.project_id}) on this machine. The Relay project and memberships were not archived.`;
}

export async function runInviteCommand(
  target?: string,
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: LocalControlFetch;
  } = {},
): Promise<string> {
  const project = resolveProject(target, options);
  if (project.binding?.surface_profile.kind !== "standalone") {
    throw new LaunchError(
      "project_surface_mismatch",
      "Feishu collaboration projects do not use Standalone invite links.",
      "Manage the Feishu project binding from the Tenso Local Console.",
    );
  }
  const endpoint = project.runtime_endpoint;
  if (endpoint === null) {
    throw new LaunchError(
      "host_not_running",
      "Tenso host is not running for this project.",
      "Run `tenso launch` first, then retry `tenso invite`.",
    );
  }

  let status: Awaited<ReturnType<typeof rotateHostLocalInvite>>;
  try {
    status = await rotateHostLocalInvite({
      endpoint,
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    });
  } catch (error) {
    throw new LaunchError(
      "existing_server_unhealthy",
      `Could not refresh the invite: ${formatCliErrorReason(error)}`,
      "Run `tenso launch` to restart or reconnect the host, then retry `tenso invite`.",
    );
  }
  const joinUrl = status.relay?.join_url;
  if (joinUrl === undefined) {
    throw new LaunchError(
      "relay_registration_failed",
      "Relay did not return a visible join URL.",
      "Retry `tenso invite`; if it keeps failing, run `tenso launch` to reconnect the host.",
    );
  }

  return [
    `Join URL: ${joinUrl}`,
    formatJoinLinkValidity({
      ...(status.relay?.join_token_expires_at === undefined
        ? {}
        : { expiresAt: status.relay.join_token_expires_at }),
      ...(status.relay?.join_token_reusable === undefined
        ? {}
        : { reusable: status.relay.join_token_reusable }),
    }),
    "",
    renderTerminalQr(joinUrl),
  ].join("\n");
}

export function runProviderStatusCommand(target?: string): string {
  const project = resolveProject(target);
  return [
    `Project: ${project.display_name}`,
    `Provider: ${project.provider_config.status}`,
    ...(project.provider_config.status === "configured"
      ? [
          `Model: ${project.provider_config.default_model}`,
          `Key: ${project.provider_config.redacted_key}`,
          `Validated: ${project.provider_config.validated_at}`,
        ]
      : []),
  ].join("\n");
}

export function runLogsCommand(target?: string, tailLines = 120): string {
  const project = resolveProject(target);
  const logPath = getHostLogFilePath(project.tutti_home);
  if (!existsSync(logPath)) {
    return `No host log exists yet at ${redactText(logPath)}.`;
  }

  const lines = readFileSync(logPath, "utf8").split(/\r?\n/u).filter(Boolean).slice(-tailLines);
  return lines.length === 0 ? "Host log is empty." : lines.join("\n");
}

export async function runDoctorCommand(
  target?: string,
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: LocalControlFetch;
    inspectCodexSandbox?: () => CodexLinuxSandboxReadiness;
  } = {},
): Promise<string> {
  const checks: string[] = [];
  checks.push(`Node: ${process.version}`);
  checks.push(`Tenso: ${readCliVersion()}`);
  try {
    const project = resolveProject(target, options);
    const sandboxReadiness =
      options.inspectCodexSandbox?.() ??
      inspectCodexLinuxSandboxReadiness({ baseEnv: options.env ?? process.env });
    if (sandboxReadiness.kind === "not_applicable") {
      checks.push(`Codex sandbox: platform-managed (${sandboxReadiness.platform})`);
    } else if (sandboxReadiness.kind === "ready") {
      checks.push("Codex Linux sandbox: ready");
    } else {
      checks.push(`Codex Linux sandbox: unavailable (${sandboxReadiness.reason})`);
      checks.push(`Codex Linux sandbox help: ${sandboxReadiness.guidance}`);
    }
    const inventory = inspectMachineProjectInventory(project.project_id, project.tutti_home);
    checks.push(`Project: ${project.display_name}`);
    checks.push(`Project ID: ${project.project_id}`);
    checks.push(
      `Workspace: ${inventory.workspace.kind}${project.workspace_exists ? ` (${redactText(project.workspace_root)})` : ""}`,
    );
    checks.push(`Provider: ${project.provider_config.status}`);
    checks.push(
      `Host: ${project.runtime_endpoint === null ? "not running" : project.runtime_endpoint.base_url}`,
    );
    if (project.runtime_endpoint !== null) {
      try {
        const launchStatus = await readHostLocalLaunchStatus({
          endpoint: project.runtime_endpoint,
          ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
        });
        if (launchStatus.project_id !== project.project_id) {
          checks.push("Relay: unknown (host identity unverified)");
        } else {
          checks.push(`Relay: ${launchStatus.relay_connection?.status ?? "unknown"}`);
          if (launchStatus.relay_connection?.last_connected_at !== undefined) {
            checks.push(`Relay last connected: ${launchStatus.relay_connection.last_connected_at}`);
          }
          if (launchStatus.relay_connection?.next_retry_at !== undefined) {
            checks.push(`Relay next retry: ${launchStatus.relay_connection.next_retry_at}`);
          }
          if (launchStatus.relay_connection?.reason_code !== undefined) {
            checks.push(`Relay reason: ${redactText(launchStatus.relay_connection.reason_code)}`);
          }
        }
      } catch {
        checks.push("Relay: unknown (host-local status unavailable)");
      }
    }
  } catch (error) {
    checks.push("Project: unavailable");
    checks.push(`Project detail: ${formatCliErrorReason(error)}`);
  }

  return checks.join("\n");
}

export function readRuntimeEndpointForProject(tuttiHome: string, projectId: ProjectId) {
  return readEndpointFile(tuttiHome, projectId);
}

export function runtimeEndpointPathForProject(tuttiHome: string, projectId: ProjectId): string {
  return getMachineRuntimeEndpointPath(tuttiHome, projectId);
}

export function projectLocalStoreRoot(tuttiHome: string, projectId: ProjectId): string {
  return getProjectLocalStoreRoot(tuttiHome, projectId);
}
