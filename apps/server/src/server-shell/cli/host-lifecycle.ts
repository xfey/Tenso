import { resolve } from "node:path";

import type { ProjectId } from "@tutti/shared/ids";
import { createProjectSurfaceProfile, type ProjectSurfaceProfile } from "@tutti/shared/domain";
import {
  connectRelayHostTunnel,
  RelayHostControlClientError,
  refreshRelayJoinToken as refreshRelayJoinTokenWithRelay,
  registerRelayHostConnection as registerRelayHostConnectionWithRelay,
} from "@tutti/relay-client";

import { createHostServer } from "../http/create-server.js";
import {
  createHostProjectApiTunnelRequestHandler,
  createHostProjectApiTunnelStreamRequestHandler,
} from "../http/host-tunnel.js";
import { LaunchError } from "./errors.js";
import { TUTTI_MAINLINE_BRANCH } from "./git-bootstrap.js";
import {
  hostLocalLaunchStatusFromConnectionManagerState,
  relayStateFromConnectionManagerState,
  relayStatusFromLocalStatus,
} from "./host-relay-status.js";
import {
  createHostRelayConnectionManager,
  type HostRelayConnectionManager,
  type HostRelayConnectionManagerState,
} from "./host-relay-connection-manager.js";
import {
  createRuntimeEndpointProbe,
  readExistingHostLaunchStatus,
  requestExistingHostShutdown,
  type FetchLike,
  type HostRuntimeEndpointProbe,
} from "./host-runtime-endpoint.js";
import { reconnectHostLocalRelay } from "./local-control-client.js";
import {
  HOST_SERVER_VERSION,
  startForegroundHostServer,
  type HostServerFactory,
  type HostServerHandle,
} from "./host-server-runtime.js";
import {
  deleteMachineRuntimeEndpoint,
  readHostRegistrationSecret,
  readMachineProjectBinding,
  readMachineRuntimeEndpoint,
  type MachineRuntimeEndpointRecord,
} from "./machine-local.js";
import {
  inspectMachineProject,
  inspectMachineProjectInventories,
  normalizeMachineWorkspacePath,
} from "./machine-project-inspector.js";
import {
  prepareLaunchProject,
  resolveLaunchLocalContext,
  type LaunchPreparationOptions,
  type LaunchPreparationResult,
  type LaunchProviderStatus,
} from "./launch.js";
import {
  registerHostWithRelay,
  relayErrorToLaunchError,
  type HostLaunchRelaySummary,
  type RelayHostConnectionRegistrar,
  type RelayHostTunnelConnector,
} from "./relay-registration.js";
import { formatJoinLinkValidity, formatTerminalLink } from "./terminal-qr.js";

export type {
  HostLaunchRelaySummary,
  RelayHostConnectionRegistrar,
  RelayHostTunnelConnector,
} from "./relay-registration.js";
export { createRuntimeEndpointProbe } from "./host-runtime-endpoint.js";
export type {
  HostRuntimeEndpointProbe,
  HostRuntimeEndpointProbeResult,
} from "./host-runtime-endpoint.js";
export type { HostServerHandle } from "./host-server-runtime.js";

export type HostRuntimeStatus = "created" | "connected" | "recovered" | "taken_over";

export type HostRuntimeSummary = {
  status: HostRuntimeStatus;
  surface_profile: ProjectSurfaceProfile;
  workspace_root: string;
  project_id: ProjectId;
  branch: typeof TUTTI_MAINLINE_BRANCH;
  relay_url: string;
  local_diagnostic_endpoint: string;
  provider_status?: LaunchProviderStatus;
  setup_url?: string;
  runtime_endpoint?: Omit<MachineRuntimeEndpointRecord, "token">;
  relay?: HostLaunchRelaySummary;
};

export type StartLaunchProjectResult =
  | {
      kind: "connected";
      summary: HostRuntimeSummary;
    }
  | {
      kind: "hosting";
      preparation: LaunchPreparationResult;
      host: HostServerHandle;
      summary: HostRuntimeSummary;
    };

export type StartLaunchProjectOptions = LaunchPreparationOptions & {
  createServer?: HostServerFactory;
  fetch?: FetchLike;
  connectRelayHostTunnel?: RelayHostTunnelConnector;
  probeRuntimeEndpoint?: HostRuntimeEndpointProbe;
  registerRelayHostConnection?: RelayHostConnectionRegistrar;
  reconnectWaitMs?: number;
  shutdownWaitMs?: number;
};

export type FormatLaunchLifecycleResultOptions = {
  hyperlinks?: boolean;
};

const DEFAULT_SHUTDOWN_WAIT_MS = 2_000;
const DEFAULT_RECONNECT_WAIT_MS = 250_000;
function urlLine(
  label: "Setup URL" | "Join URL",
  value: string,
  options: FormatLaunchLifecycleResultOptions,
): string {
  return `${label}: ${formatTerminalLink(value, options)}`;
}

function endpointWithoutToken(
  endpoint: MachineRuntimeEndpointRecord,
): Omit<MachineRuntimeEndpointRecord, "token"> {
  return {
    project_id: endpoint.project_id,
    pid: endpoint.pid,
    base_url: endpoint.base_url,
    workspace_root: endpoint.workspace_root,
    updated_at: endpoint.updated_at,
  };
}

function setupUrl(endpoint: MachineRuntimeEndpointRecord): string {
  const url = new URL("/setup", endpoint.base_url);
  url.searchParams.set("token", endpoint.token);
  return url.toString();
}

async function requireTakeoverConfirmation(options: {
  existingWorkspaceRoot: string;
  newWorkspaceRoot: string;
  launchOptions: StartLaunchProjectOptions;
}): Promise<void> {
  if (options.launchOptions.yes === true) {
    return;
  }

  const accepted =
    (await options.launchOptions.confirm?.({
      kind: "takeover_existing_server",
      message: [
        "Another Tenso host server or machine-local binding exists for this project.",
        "",
        `Current server: ${options.existingWorkspaceRoot}`,
        `New workspace: ${options.newWorkspaceRoot}`,
        "",
        "Tenso can take over this project identity from the new workspace.",
      ].join("\n"),
    })) ?? false;

  if (!accepted) {
    throw new LaunchError(
      "takeover_rejected",
      "Workspace root takeover requires confirmation",
      "Re-run with `--yes` or confirm the takeover prompt in an interactive terminal.",
    );
  }
}

function createSummary(options: {
  status: HostRuntimeStatus;
  surfaceProfile: ProjectSurfaceProfile;
  workspaceRoot: string;
  projectId: ProjectId;
  relayUrl: string;
  localDiagnosticEndpoint: string;
  providerStatus?: LaunchProviderStatus;
  runtimeEndpoint?: MachineRuntimeEndpointRecord;
  relay?: HostLaunchRelaySummary;
}): HostRuntimeSummary {
  const summary: HostRuntimeSummary = {
    status: options.status,
    surface_profile: options.surfaceProfile,
    workspace_root: options.workspaceRoot,
    project_id: options.projectId,
    branch: TUTTI_MAINLINE_BRANCH,
    relay_url: options.relayUrl,
    local_diagnostic_endpoint: options.localDiagnosticEndpoint,
  };

  if (options.providerStatus !== undefined) {
    summary.provider_status = options.providerStatus;
  }
  if (options.runtimeEndpoint !== undefined) {
    summary.setup_url = setupUrl(options.runtimeEndpoint);
  }
  if (options.runtimeEndpoint !== undefined) {
    summary.runtime_endpoint = endpointWithoutToken(options.runtimeEndpoint);
  }
  if (options.relay !== undefined) {
    summary.relay = options.relay;
  }

  return summary;
}

async function reconcileReplacedWorkspaceHosts(options: {
  tuttiHome: string;
  workspaceRoot: string;
  projectId: ProjectId;
  fetchImpl: FetchLike;
  probeRuntimeEndpoint: HostRuntimeEndpointProbe;
  shutdownWaitMs: number;
}): Promise<void> {
  const normalizedWorkspaceRoot = normalizeMachineWorkspacePath(options.workspaceRoot);
  const replacedProjects = inspectMachineProjectInventories(options.tuttiHome).filter(
    (inspection) =>
      inspection.project_id !== options.projectId &&
      inspection.normalized_workspace_root === normalizedWorkspaceRoot &&
      inspection.workspace.kind === "replaced" &&
      inspection.workspace.actual_project_id === options.projectId &&
      inspection.endpoint.kind === "valid" &&
      normalizeMachineWorkspacePath(inspection.endpoint.record.workspace_root) ===
        normalizedWorkspaceRoot,
  );

  for (const replacedProject of replacedProjects) {
    const inspection = await inspectMachineProject(replacedProject.project_id, {
      tuttiHome: options.tuttiHome,
      fetchImpl: options.fetchImpl,
      probeRuntimeEndpoint: options.probeRuntimeEndpoint,
    });
    if (inspection.endpoint.kind !== "valid") {
      continue;
    }

    if (
      (inspection.host.kind === "running" && !inspection.host.identity_verified) ||
      (inspection.host.kind === "stale" &&
        inspection.host.reason_code === "local_control_unavailable")
    ) {
      throw new LaunchError(
        "takeover_failed",
        "The replaced project host identity could not be verified before shutdown",
        "Stop the old host manually, then run `tenso launch` again.",
      );
    }

    const shouldRequestShutdown = inspection.host.kind === "running";
    if (shouldRequestShutdown) {
      await requestExistingHostShutdown({
        endpoint: inspection.endpoint.record,
        fetchImpl: options.fetchImpl,
        probeRuntimeEndpoint: options.probeRuntimeEndpoint,
        shutdownWaitMs: options.shutdownWaitMs,
      });
    }

    if (
      shouldRequestShutdown ||
      inspection.host.kind === "stale" ||
      inspection.host.kind === "identity_mismatch"
    ) {
      deleteMachineRuntimeEndpoint({
        tuttiHome: options.tuttiHome,
        projectId: inspection.project_id,
        expectedToken: inspection.endpoint.record.token,
      });
    }
  }
}

export async function startLaunchProject(
  options: StartLaunchProjectOptions,
): Promise<StartLaunchProjectResult> {
  const context = resolveLaunchLocalContext(options);
  const fetchImpl = options.fetch ?? fetch;
  const probeRuntimeEndpoint =
    options.probeRuntimeEndpoint ?? createRuntimeEndpointProbe(fetchImpl);
  const shutdownWaitMs = options.shutdownWaitMs ?? DEFAULT_SHUTDOWN_WAIT_MS;
  const reconnectWaitMs = options.reconnectWaitMs ?? DEFAULT_RECONNECT_WAIT_MS;
  let startupStatus: Exclude<HostRuntimeStatus, "connected"> =
    context.existing_identity.kind === "missing" ? "created" : "recovered";
  let allowWorkspaceRootTakeover = false;

  if (context.existing_identity.kind === "present") {
    const projectId = context.existing_identity.project_id;
    const existingBinding = readMachineProjectBinding(context.tutti_home, projectId);
    const existingSurfaceProfile =
      existingBinding?.surface_profile ?? createProjectSurfaceProfile();
    if (
      options.projectSurface !== undefined &&
      existingSurfaceProfile.kind !== options.projectSurface
    ) {
      throw new LaunchError(
        "project_surface_conflict",
        `This project is already configured for the ${existingSurfaceProfile.kind} collaboration surface`,
        "Use the existing project surface. Surface migration requires a separate explicit migration flow.",
      );
    }
    await reconcileReplacedWorkspaceHosts({
      tuttiHome: context.tutti_home,
      workspaceRoot: context.workspace_root,
      projectId,
      fetchImpl,
      probeRuntimeEndpoint,
      shutdownWaitMs,
    });
    const endpoint = readMachineRuntimeEndpoint(context.tutti_home, projectId);
    if (endpoint !== null) {
      const sameWorkspace = resolve(endpoint.workspace_root) === context.workspace_root;
      const probe = await probeRuntimeEndpoint(endpoint);

      if (probe.kind === "alive" && sameWorkspace) {
        let launchStatus = await readExistingHostLaunchStatus({ endpoint, fetchImpl });
        if (launchStatus.project_id !== projectId) {
          throw new LaunchError(
            "existing_server_unhealthy",
            "The existing Tenso host identity could not be verified for this project",
            "Stop the existing host manually, then run `tenso launch` again.",
          );
        }
        const relayConnected =
          launchStatus.relay_connection?.status === "connected" ||
          (launchStatus.relay_connection === undefined && probe.readiness?.relay === "connected");
        if (!relayConnected) {
          try {
            launchStatus = await reconnectHostLocalRelay({
              endpoint,
              fetchImpl,
              timeoutMs: reconnectWaitMs,
            });
          } catch {
            throw new LaunchError(
              "relay_unavailable",
              "The existing Tenso host could not complete a bounded Relay reconnect",
              "The host is still running. Check Relay connectivity, then run `tenso launch` again.",
            );
          }

          if (launchStatus.project_id !== projectId) {
            throw new LaunchError(
              "existing_server_unhealthy",
              "The reconnected Tenso host identity does not match this project",
              "The existing host was preserved. Stop it manually, then run `tenso launch` again.",
            );
          }

          const reconnectedProbe = await probeRuntimeEndpoint(endpoint);
          const reconnected =
            launchStatus.relay_connection?.status === "connected" ||
            (launchStatus.relay_connection === undefined &&
              reconnectedProbe.kind === "alive" &&
              reconnectedProbe.readiness?.relay === "connected");
          if (!reconnected) {
            throw new LaunchError(
              "relay_unavailable",
              "The existing Tenso host is running but Relay reconnection is not complete",
              "The host was preserved. Check `tenso ps` or `tenso doctor`, then retry launch.",
              {
                relay_status: launchStatus.relay_connection?.status ?? "not_connected",
                ...(launchStatus.relay_connection?.reason_code === undefined
                  ? {}
                  : { reason_code: launchStatus.relay_connection.reason_code }),
              },
            );
          }
        }
        const relay = relayStatusFromLocalStatus(launchStatus);
        return {
          kind: "connected",
          summary: createSummary({
            status: "connected",
            surfaceProfile: existingSurfaceProfile,
            workspaceRoot: context.workspace_root,
            projectId,
            relayUrl: context.relay_url,
            localDiagnosticEndpoint: endpoint.base_url,
            runtimeEndpoint: endpoint,
            ...(relay === undefined ? {} : { relay }),
          }),
        };
      }

      if (probe.kind === "alive" && !sameWorkspace) {
        await requireTakeoverConfirmation({
          existingWorkspaceRoot: endpoint.workspace_root,
          newWorkspaceRoot: context.workspace_root,
          launchOptions: options,
        });
        await requestExistingHostShutdown({
          endpoint,
          fetchImpl,
          probeRuntimeEndpoint,
          shutdownWaitMs,
        });
        deleteMachineRuntimeEndpoint({
          tuttiHome: context.tutti_home,
          projectId,
          expectedToken: endpoint.token,
        });
        startupStatus = "taken_over";
        allowWorkspaceRootTakeover = true;
      }

      if (probe.kind === "stale") {
        if (!sameWorkspace) {
          await requireTakeoverConfirmation({
            existingWorkspaceRoot: endpoint.workspace_root,
            newWorkspaceRoot: context.workspace_root,
            launchOptions: options,
          });
          startupStatus = "taken_over";
          allowWorkspaceRootTakeover = true;
        }

        deleteMachineRuntimeEndpoint({
          tuttiHome: context.tutti_home,
          projectId,
        });
      }
    } else {
      const binding = readMachineProjectBinding(context.tutti_home, projectId);
      if (binding !== null && resolve(binding.workspace_root) !== context.workspace_root) {
        await requireTakeoverConfirmation({
          existingWorkspaceRoot: binding.workspace_root,
          newWorkspaceRoot: context.workspace_root,
          launchOptions: options,
        });
        startupStatus = "taken_over";
        allowWorkspaceRootTakeover = true;
      }
    }
  }

  const preparation = await prepareLaunchProject({
    ...options,
    allowWorkspaceRootTakeover,
  });
  if (context.existing_identity.kind === "missing") {
    await reconcileReplacedWorkspaceHosts({
      tuttiHome: preparation.tutti_home,
      workspaceRoot: preparation.workspace_root,
      projectId: preparation.project_id,
      fetchImpl,
      probeRuntimeEndpoint,
      shutdownWaitMs,
    });
  }
  const relayRuntime: { connectionManager?: HostRelayConnectionManager } = {};
  const readConnectionState = (): HostRelayConnectionManagerState =>
    relayRuntime.connectionManager?.getState() ?? {
      status: "unavailable",
      reason_code: "not_started",
    };
  const getLaunchStatus = () =>
    hostLocalLaunchStatusFromConnectionManagerState(preparation.project_id, readConnectionState());
  const refreshRelayJoinUrl = async () => {
    if (preparation.machine_local.binding.surface_profile.kind !== "standalone") {
      return relayStateFromConnectionManagerState(preparation.relay_url, readConnectionState());
    }
    if (relayRuntime.connectionManager === undefined) {
      return relayStateFromConnectionManagerState(preparation.relay_url, readConnectionState());
    }
    await relayRuntime.connectionManager.refreshJoinUrl();
    return relayStateFromConnectionManagerState(
      preparation.relay_url,
      relayRuntime.connectionManager.getState(),
    );
  };
  const host = await startForegroundHostServer({
    preparation,
    endpointHost: context.local_diagnostic_endpoint.host,
    endpointPort: context.local_diagnostic_endpoint.port,
    createServer: options.createServer ?? createHostServer,
    getLaunchStatus,
    refreshRelayJoinUrl,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const connectionManager = createHostRelayConnectionManager({
    tuttiHome: preparation.tutti_home,
    projectId: preparation.project_id,
    workspaceRoot: preparation.workspace_root,
    registerConnection: async ({ joinTokenMode, signal }) =>
      await registerHostWithRelay({
        preparation,
        fetchImpl,
        registerRelayHostConnection:
          options.registerRelayHostConnection ?? registerRelayHostConnectionWithRelay,
        serverVersion: HOST_SERVER_VERSION,
        joinTokenMode,
        signal,
        ...(options.now === undefined ? {} : { now: options.now }),
      }),
    connectTunnel: (registered) =>
      (options.connectRelayHostTunnel ?? connectRelayHostTunnel)({
        tunnelUrl: registered.summary.tunnel_url,
        relayProjectRef: registered.summary.relay_project_ref,
        hostConnectionRef: registered.summary.host_connection_ref,
        hostConnectionToken: registered.hostConnectionToken,
        heartbeatIntervalMs: registered.heartbeatIntervalMs,
        handleRequest: createHostProjectApiTunnelRequestHandler({
          app: host.app,
          projectSurface: preparation.machine_local.binding.surface_profile.kind,
          trustedMetadataStore: host.trusted_relay_metadata_store,
          ...(host.collaboration_lifecycle === undefined
            ? {}
            : { collaborationLifecycle: host.collaboration_lifecycle }),
          ...(host.begin_integration_mutation === undefined
            ? {}
            : { beginIntegrationMutation: host.begin_integration_mutation }),
          integrationDelivery: host.integration_delivery,
          integrationClarification: host.integration_clarification,
          integrationReferenceAttachment: host.integration_reference_attachment,
          integrationManagedReference: host.integration_managed_reference,
          integrationApprovalDecision: host.integration_approval_decision,
        }),
        handleStreamRequest: createHostProjectApiTunnelStreamRequestHandler({
          baseUrl: host.runtime_endpoint.base_url,
          projectSurface: preparation.machine_local.binding.surface_profile.kind,
          trustedMetadataStore: host.trusted_relay_metadata_store,
        }),
      }),
    refreshJoinUrl: async (current) => {
      const hostSecret = readHostRegistrationSecret(preparation.tutti_home, preparation.project_id);
      const response = await refreshRelayJoinTokenWithRelay({
        relayUrl: preparation.relay_url,
        projectId: preparation.project_id,
        relayProjectRef: current.relay_project_ref,
        hostConnectionRef: current.host_connection_ref,
        hostRegistrationSecret: hostSecret.secret,
        joinToken: { mode: "rotate" },
        fetch: fetchImpl,
      });
      const withoutJoinUrl = { ...current };
      delete withoutJoinUrl.join_url;
      return {
        ...withoutJoinUrl,
        ...(response.join_token.join_url === undefined
          ? {}
          : { join_url: response.join_token.join_url }),
        join_url_visibility: response.join_token.visibility,
        join_token_expires_at: response.join_token.expires_at,
        join_token_reusable: response.join_token.reusable,
      };
    },
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  relayRuntime.connectionManager = connectionManager;
  host.attachRelayConnectionManager(connectionManager);
  let relay: HostLaunchRelaySummary;
  try {
    relay = await connectionManager.start();
    host.startRecovery();
  } catch (error) {
    const launchError =
      error instanceof LaunchError || error instanceof RelayHostControlClientError
        ? relayErrorToLaunchError(error, preparation.relay_url)
        : new LaunchError(
            "relay_registration_failed",
            error instanceof Error
              ? `Relay host tunnel failed: ${error.message}`
              : "Relay host tunnel failed",
            "Retry `tenso launch`; if it keeps failing, inspect Relay tunnel logs.",
          );
    try {
      await host.close();
    } catch {
      // Preserve the Relay failure as the actionable launch error.
    }
    throw launchError;
  }

  return {
    kind: "hosting",
    preparation,
    host,
    summary: createSummary({
      status: startupStatus,
      surfaceProfile: preparation.machine_local.binding.surface_profile,
      workspaceRoot: preparation.workspace_root,
      projectId: preparation.project_id,
      relayUrl: preparation.relay_url,
      localDiagnosticEndpoint: host.runtime_endpoint.base_url,
      providerStatus: preparation.provider_status,
      runtimeEndpoint: host.runtime_endpoint,
      relay,
    }),
  };
}

export function formatLaunchLifecycleResult(
  result: StartLaunchProjectResult,
  options: FormatLaunchLifecycleResultOptions = {},
): string {
  const summary = result.summary;
  const fields = [
    result.kind === "connected"
      ? "Tenso is already running. Stop it from the original host terminal."
      : "Tenso is running. Press Ctrl-C to stop.",
  ];

  if (summary.setup_url !== undefined) {
    fields.push(urlLine("Setup URL", summary.setup_url, options));
  }
  if (summary.surface_profile.kind === "feishu") {
    fields.push("Collaboration surface: Feishu");
    if (
      summary.relay?.feishu_setup?.state === "pairing_required" &&
      summary.relay.feishu_setup.visibility === "visible_once"
    ) {
      fields.push(`Connect command: ${summary.relay.feishu_setup.command}`);
      fields.push(`Connect code expires at: ${summary.relay.feishu_setup.expires_at}`);
    } else if (summary.relay?.feishu_setup?.state === "pairing_required") {
      fields.push(
        "Feishu conversation: pairing code is not recoverable; restart from Local Console to rotate it",
      );
    } else if (summary.relay?.feishu_setup?.state === "connected") {
      fields.push("Feishu conversation: connected");
    } else {
      fields.push("Feishu Owner: open this project through Local Console to connect an account");
    }
  } else if (summary.relay?.join_url !== undefined) {
    fields.push(urlLine("Join URL", summary.relay.join_url, options));
    fields.push(
      formatJoinLinkValidity({
        ...(summary.relay.join_token_expires_at === undefined
          ? {}
          : { expiresAt: summary.relay.join_token_expires_at }),
        reusable: summary.relay.join_token_reusable,
      }),
    );
  } else if (summary.relay?.join_url_visibility === "not_recoverable") {
    fields.push("Join URL: not recoverable; rotate a fresh invite from the host.");
  } else {
    fields.push("Join URL: unavailable from this local host process");
  }

  return fields.join("\n");
}

export async function waitForForegroundHostShutdown(
  handle: HostServerHandle,
  processLike: NodeJS.Process = process,
): Promise<void> {
  const stop = (): void => {
    void handle.close().catch(() => undefined);
  };

  processLike.once("SIGINT", stop);
  processLike.once("SIGTERM", stop);
  try {
    await handle.closed;
  } finally {
    processLike.off("SIGINT", stop);
    processLike.off("SIGTERM", stop);
  }
}
