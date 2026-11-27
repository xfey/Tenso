import { createProjectNotificationReporter } from "./project-notifications.js";
import { reportProjectNotifications } from "@tutti/relay-client";
import type {
  CollaborationLifecycleCommand,
  CollaborationLifecycleResponse,
} from "@tutti/shared/schemas/internal";
import { basename, join } from "node:path";
import { createRuntimeDiagnosticReporter } from "./runtime-diagnostics.js";

import type { FastifyInstance } from "fastify";

import type {
  ApprovalRequestId,
  HostConnectionRef,
  IdempotencyKey,
  ProjectId,
  RelayProjectRef,
  RelayUploadRef,
} from "@tutti/shared/ids";
import {
  MAX_PROVIDER_MODEL_NAME_LENGTH,
  type ExecutionStatusProjection,
  type ProviderConfigChangedEventPayload,
  type QueryInvalidateEventPayload,
  type UpdateProviderDefaultModelDisposition,
} from "@tutti/shared/schemas/api";
import type {
  IntegrationApprovalDecisionDisposition,
  IntegrationClarificationResponse,
  TrustedClarificationCommand,
  IntegrationDeliveryDisposition,
  IntegrationManagedReferenceDisposition,
  TrustedApprovalDecisionCommand,
  TrustedConversationSourceIngestionCommand,
  TrustedManagedReferenceIngestionCommand,
  TrustedReferenceAttachmentIngestionCommand,
} from "@tutti/shared/schemas/internal";
import { serializeRuntimeLogLine, type RuntimeLogLevel } from "@tutti/shared/utils";
import {
  completeRelayUpload,
  reportRuntimeDiagnostics,
  deliverRelayPlatformOutbound,
  RelayHostControlClientError,
  resolveRelayUpload,
  resolveRelayResultDownload,
} from "@tutti/relay-client";

import { ApprovalRequestManager, executeApprovalDecisionCommand } from "../../approvals/index.js";
import { ArtifactPreviewManager } from "../../artifacts/index.js";
import { ReadOnlyChatAssistant } from "../../chat-assistant/index.js";
import { CheckProcessCoordinator } from "../../checks/index.js";
import {
  ingestTrustedConversationSource,
  executeTrustedClarification,
  ingestTrustedManagedReference,
  ingestTrustedReferenceAttachment,
} from "../../collaboration-ingestion/index.js";
import { ensureInitialProjectWelcomeMessage } from "../../collaboration-state/index.js";
import { Phase5ControlPlane, type ControlPlaneLogger } from "../../control-plane/index.js";
import { resolveProjectOpenAiProcedureWorkflowRunner } from "../../control-plane/workflows/index.js";
import type { CodexAppServerAgentContextRuntime } from "../../providers/openai/app-server/skills.js";
import type { CodexAppServerLifecycleIncident } from "../../providers/openai/app-server/invocation-lifecycle.js";
import { cleanupStaleCodexAppServerTempRoots } from "../../providers/openai/app-server/stale-temp-cleanup.js";
import { CodexAppServerInvocationCoordinator } from "../../providers/openai/app-server/invocation-coordinator.js";
import { resolveProjectOpenAiReadOnlyChatAssistantModel } from "../../providers/openai/chat-assistant.js";
import {
  HostPlatformOutboundCoordinator,
  HostPlatformOutboundWorker,
  type HostPlatformOutboundLogger,
} from "../../platform-outbound/index.js";
import {
  configureProjectOpenAiProvider,
  discoverProjectOpenAiModels,
  updateProjectOpenAiDefaultModel,
} from "../../providers/openai/index.js";
import {
  readProviderUsageProjection,
  recordProviderUsageEvent,
  type ProviderUsageRecorder,
} from "../../provider-usage/index.js";
import { resolveProjectOpenAiRunPipelineRunner } from "../../run-pipeline/openai.js";
import {
  createManagedChatModel,
  createManagedRunPipeline,
  createManagedWorkflowRunner,
} from "../managed-access/runners.js";
import {
  createNativeManagedHostRuntime,
  readProjectModelAccess,
} from "../managed-access/project-provider.js";
import { readNativeManagedProjectPointer } from "../managed-access/state.js";
import { acquireManagedWorkspaceLease } from "../managed-access/workspace.js";
import { openHostProjectStore, type HostProjectStore } from "../../store/index.js";
import type { createHostServer } from "../http/create-server.js";
import { resolvePackagedWebStaticRoot } from "../http/static-web.js";
import type {
  HostLocalLaunchStatus,
  HostLocalProjectBody,
  HostLocalProviderConfigBody,
} from "../http/routes/local-control.js";
import {
  AGENT_CONTEXT_BASE_PATH,
  AgentContextTokenRegistry,
} from "../http/routes/agent-context.js";
import { readHostRepoProjection } from "../http/routes/project-api.js";
import {
  abortDownloadedStagedUpload,
  cleanupDownloadedStagedUpload,
  downloadStagedUploadWithResolver,
} from "../http/routes/project-api/staged-uploads.js";
import type {
  HostProviderModelService,
  HostWorkspaceRelayState,
  ResolvedStagedUpload,
} from "../http/routes/project-api/types.js";
import { WorkspaceEventBus } from "../http/workspace-events.js";
import {
  createTrustedRelaySessionMetadataStore,
  type TrustedRelaySessionMetadataStore,
} from "../session/relay-session-context.js";
import { LaunchError } from "./errors.js";
import { HostProjectRuntimeLifecycle } from "./host-project-runtime-lifecycle.js";
import { readCliVersion } from "./version.js";
import { createExternalReferenceRuntime } from "./external-reference-runtime.js";
import type { HostRelayConnectionManager } from "./host-relay-connection-manager.js";
import { relayStateFromLaunchStatus } from "./host-relay-status.js";
import type { LaunchPreparationResult } from "./launch.js";
import {
  appendHostLogLine,
  readHostRegistrationSecret,
  createMachineRuntimeEndpointToken,
  deleteMachineRuntimeEndpoint,
  ensureHostLogFile,
  getHostLogFilePath,
  updateMachineProjectDisplayNameSnapshot,
  writeMachineRuntimeEndpoint,
  type MachineRuntimeEndpointRecord,
} from "./machine-local.js";
import {
  readProjectDescription,
  readProjectDisplayName,
  writeProjectDescription,
  writeProjectDisplayName,
} from "./project-identity.js";

export const HOST_SERVER_VERSION = readCliVersion();

export function packageUpdateReadinessFromExecutionStatus(
  execution: Pick<
    ExecutionStatusProjection,
    "status" | "active_activity" | "active_activities" | "blocked_by"
  >,
): "ready" | "busy" {
  const active =
    execution.active_activity !== undefined || (execution.active_activities?.length ?? 0) > 0;
  return active ||
    execution.blocked_by !== undefined ||
    execution.status === "running" ||
    execution.status === "pending"
    ? "busy"
    : "ready";
}

export type HostServerFactory = typeof createHostServer;

export type HostServerHandle = {
  app: FastifyInstance;
  store: HostProjectStore;
  log_file_path: string;
  runtime_endpoint: MachineRuntimeEndpointRecord;
  trusted_relay_metadata_store: TrustedRelaySessionMetadataStore;
  integration_delivery: (
    command: TrustedConversationSourceIngestionCommand,
  ) => IntegrationDeliveryDisposition;
  integration_clarification: (
    command: TrustedClarificationCommand,
  ) => IntegrationClarificationResponse;
  integration_approval_decision: (
    command: TrustedApprovalDecisionCommand,
  ) => IntegrationApprovalDecisionDisposition;
  integration_reference_attachment: (
    command: TrustedReferenceAttachmentIngestionCommand,
  ) => Promise<IntegrationDeliveryDisposition>;
  integration_managed_reference: (
    command: TrustedManagedReferenceIngestionCommand,
  ) => Promise<IntegrationManagedReferenceDisposition>;
  attachRelayConnectionManager: (manager: HostRelayConnectionManager) => void;
  startRecovery: () => void;
  collaboration_lifecycle?: (
    command: CollaborationLifecycleCommand,
  ) => CollaborationLifecycleResponse;
  begin_integration_mutation?: (binding: string, version: number) => () => void;
  closed: Promise<void>;
  close: () => Promise<void>;
};

function createHostProviderModelService(options: {
  tuttiHome: string;
  projectId: ProjectId;
  now: () => Date;
}): HostProviderModelService {
  return {
    discover: async () => {
      const result = await discoverProjectOpenAiModels(options);
      if (result.kind !== "ok") {
        return { status: "unavailable", reason: result.reason };
      }

      const models = result.models.filter(
        (model) => model.length <= MAX_PROVIDER_MODEL_NAME_LENGTH && /^\S(?:.*\S)?$/.test(model),
      );
      return models.length > 0
        ? { status: "available", models }
        : { status: "unavailable", reason: "model_list_empty" };
    },
    update: async (payload) => {
      const result = await updateProjectOpenAiDefaultModel({
        ...options,
        defaultModel: payload.default_model,
        expectedDefaultModel: payload.expected_default_model,
      });
      if (result.kind === "updated") {
        return {
          disposition: { kind: "updated" } satisfies UpdateProviderDefaultModelDisposition,
          provider_config: result.projection,
        };
      }
      if (result.kind === "unchanged") {
        return {
          disposition: { kind: "unchanged" } satisfies UpdateProviderDefaultModelDisposition,
          provider_config: result.projection,
        };
      }
      if (result.kind === "stale_default_model") {
        return {
          disposition: {
            kind: result.kind,
            current_default_model: result.current_default_model,
          },
        };
      }
      if (result.kind === "validation_failed") {
        return {
          disposition: {
            kind: result.kind,
            reason: result.reason,
            retryable: result.retryable,
          },
        };
      }

      return {
        disposition: {
          kind: result.kind,
          reason: result.reason,
        },
      };
    },
  };
}

function createHostRuntimeLogger(options: {
  component: string;
  logFilePath: string;
  now: () => Date;
  diagnostics?: ReturnType<typeof createRuntimeDiagnosticReporter>;
}): ControlPlaneLogger & HostPlatformOutboundLogger {
  const write = (
    level: RuntimeLogLevel,
    fields: Record<string, unknown>,
    message: string,
  ): void => {
    const line = serializeRuntimeLogLine({
      level,
      service: "tutti-host",
      component: options.component,
      message,
      fields,
      now: options.now,
    });
    appendHostLogLine(options.logFilePath, line);
    options.diagnostics?.capture(options.component, fields);
  };
  return {
    info: (fields, message) => write("info", fields, message),
    warn: (fields, message) => write("warn", fields, message),
    error: (fields, message) => write("error", fields, message),
  };
}

function createLifecycleIncidentReporter(
  logger: ControlPlaneLogger,
  consumer: "procedure" | "run" | "chat_assistant",
): (incident: CodexAppServerLifecycleIncident) => void {
  return (incident) => {
    logger.info(
      {
        consumer,
        incident_code: incident.code,
        error_code: incident.error_code,
      },
      "Codex app-server lifecycle incident",
    );
  };
}

export function createAgentContextRuntime(options: {
  baseUrl: string;
  projectId: ProjectId;
  registry: AgentContextTokenRegistry;
}): CodexAppServerAgentContextRuntime {
  return {
    baseUrl: new URL(AGENT_CONTEXT_BASE_PATH, options.baseUrl).toString(),
    issueToken: (input) => {
      const token = options.registry.issueToken({
        ...(input.activityRef === undefined ? {} : { activityRef: input.activityRef }),
        projectId: options.projectId,
        selection: input.selectionName,
        scopes: input.scopes,
        ...(input.ttlMs === undefined ? {} : { ttlMs: input.ttlMs }),
      });
      return {
        token: token.token,
        expires_at: token.expires_at,
        invocation_ref: token.reference_invocation_ref,
      };
    },
  };
}

function formatHostForUrl(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

function formatLocalEndpointBaseUrl(host: string, port: number): string {
  return `http://${formatHostForUrl(host)}:${port}`;
}

function resolveListeningPort(app: FastifyInstance, requestedPort: number): number {
  const address = app.server.address();
  if (typeof address === "object" && address !== null) {
    return address.port;
  }

  if (requestedPort > 0) {
    return requestedPort;
  }

  throw new LaunchError(
    "port_unavailable",
    "Host server did not expose its dynamically assigned local diagnostic port",
    "Retry `tenso launch`; if it keeps failing, set TUTTI_HOST_ENDPOINT_PORT explicitly.",
  );
}

function createStagedUploadResolver(options: {
  preparation: LaunchPreparationResult;
  getLaunchStatus?: () => HostLocalLaunchStatus;
}):
  | ((uploadId: ResolvedStagedUpload["upload"]["upload_id"]) => Promise<ResolvedStagedUpload>)
  | undefined {
  if (options.getLaunchStatus === undefined) {
    return undefined;
  }

  return async (uploadId) => {
    const relay = options.getLaunchStatus?.().relay;
    if (relay === undefined) {
      throw new Error("Relay is not connected");
    }

    const hostSecret = readHostRegistrationSecret(
      options.preparation.tutti_home,
      options.preparation.project_id,
    );
    const resolved = await resolveRelayUpload({
      relayUrl: options.preparation.relay_url,
      projectId: options.preparation.project_id,
      relayProjectRef: relay.relay_project_ref as RelayProjectRef,
      hostConnectionRef: relay.host_connection_ref as HostConnectionRef,
      hostRegistrationSecret: hostSecret.secret,
      uploadId: uploadId as RelayUploadRef,
    });

    return {
      upload: resolved.upload,
      get: resolved.get,
      delete: resolved.delete,
      complete: async (status) => {
        await completeRelayUpload({
          relayUrl: options.preparation.relay_url,
          projectId: options.preparation.project_id,
          relayProjectRef: relay.relay_project_ref as RelayProjectRef,
          hostConnectionRef: relay.host_connection_ref as HostConnectionRef,
          hostRegistrationSecret: hostSecret.secret,
          uploadId: uploadId as RelayUploadRef,
          status,
        });
      },
    };
  };
}

class HostLocalProviderConfigureError extends Error {
  readonly statusCode = 422;

  constructor(
    public readonly code:
      | "provider_auth_invalid"
      | "provider_quota_or_billing_required"
      | "provider_rate_limited"
      | "provider_model_unavailable"
      | "provider_network_error"
      | "provider_request_rejected"
      | "managed_model_fixed",
    message: string,
  ) {
    super(message);
    this.name = "HostLocalProviderConfigureError";
  }
}

export async function startForegroundHostServer(
  options: Parameters<typeof startForegroundHostServerUnlocked>[0],
): Promise<HostServerHandle> {
  const p = options.preparation;
  const release = readNativeManagedProjectPointer({
    tuttiHome: p.tutti_home,
    relayUrl: p.relay_url,
    projectId: p.project_id,
  })
    ? acquireManagedWorkspaceLease(p.tutti_home, p.workspace_root)
    : undefined;
  try {
    return await startForegroundHostServerUnlocked(options);
  } finally {
    release?.();
  }
}

async function startForegroundHostServerUnlocked(options: {
  preparation: LaunchPreparationResult;
  endpointHost: string;
  endpointPort: number;
  createServer: HostServerFactory;
  getLaunchStatus?: () => HostLocalLaunchStatus;
  refreshRelayJoinUrl?: () => Promise<HostWorkspaceRelayState>;
  now?: () => Date;
}): Promise<HostServerHandle> {
  const token = createMachineRuntimeEndpointToken();
  const now = options.now ?? (() => new Date());
  const logFilePath = getHostLogFilePath(options.preparation.tutti_home);
  ensureHostLogFile(logFilePath);
  const startedAt = now().toISOString();
  const trustedMetadataStore = createTrustedRelaySessionMetadataStore();
  const agentContextTokenRegistry = new AgentContextTokenRegistry({ now });
  const agentContextRuntime = createAgentContextRuntime({
    baseUrl: options.preparation.local_diagnostic_endpoint,
    projectId: options.preparation.project_id,
    registry: agentContextTokenRegistry,
  });
  const localStoreRoot = options.preparation.machine_local.binding.local_store_root;
  const store = openHostProjectStore({
    localStoreRoot,
    projectId: options.preparation.project_id,
    deferCommandRecovery: true,
    now,
  });
  const workspaceEvents = new WorkspaceEventBus({ now });
  const getProviderConfig = () =>
    readProjectModelAccess({
      tuttiHome: options.preparation.tutti_home,
      projectId: options.preparation.project_id,
      relayUrl: options.preparation.relay_url,
    });
  const recordUsage: ProviderUsageRecorder = (usage) => {
    recordProviderUsageEvent(store.db, {
      ...usage,
      now,
    });
    workspaceEvents.publish<QueryInvalidateEventPayload>({
      event_type: "query.invalidate",
      payload: {
        reason: "bulk_state_change",
        message: "Provider usage updated.",
      },
      invalidates: [{ kind: "provider_usage" }, { kind: "bootstrap" }],
    });
  };
  let projectDisplayName =
    readProjectDisplayName(options.preparation.workspace_root) ??
    (basename(options.preparation.workspace_root) || options.preparation.project_id);
  ensureInitialProjectWelcomeMessage(store.db, { projectName: projectDisplayName, now });
  let projectDescription = readProjectDescription(options.preparation.workspace_root) ?? "";
  const projectContext = {
    workspaceRoot: options.preparation.workspace_root,
    projectName: projectDisplayName,
  };
  const chatAssistantProject = {
    project_id: options.preparation.project_id,
    display_name: projectDisplayName,
  };
  const projectApiProject = {
    project_id: options.preparation.project_id,
    display_name: projectDisplayName,
    ...(projectDescription.length === 0 ? {} : { description: projectDescription }),
    identity_source: "git_config" as const,
  };
  const updateRuntimeProjectDisplayName = (displayName: string) => {
    writeProjectDisplayName(options.preparation.workspace_root, displayName);
    updateMachineProjectDisplayNameSnapshot({
      tuttiHome: options.preparation.tutti_home,
      projectId: options.preparation.project_id,
      displayName,
      now,
    });
    projectDisplayName = displayName;
    projectContext.projectName = displayName;
    chatAssistantProject.display_name = displayName;
    projectApiProject.display_name = displayName;
  };
  const updateRuntimeProjectDescription = (description: string) => {
    writeProjectDescription(options.preparation.workspace_root, description);
    projectDescription = description;
    if (description.length === 0) {
      delete projectApiProject.description;
    } else {
      projectApiProject.description = description;
    }
  };
  const runtimeDiagnostics = createRuntimeDiagnosticReporter({
    db: store.db,
    now,
    send: async (reports) => {
      const relay = options.getLaunchStatus?.().relay;
      if (!relay) throw new Error("relay_unavailable");
      return reportRuntimeDiagnostics({
        relayUrl: options.preparation.relay_url,
        body: {
          project_identity: { source: "git_config", project_id: options.preparation.project_id },
          relay_project_ref: relay.relay_project_ref,
          host_connection_ref: relay.host_connection_ref,
          host_auth: {
            kind: "host_registration_secret_v1",
            secret: readHostRegistrationSecret(
              options.preparation.tutti_home,
              options.preparation.project_id,
            ).secret,
          },
          reports,
        },
      });
    },
  });
  const controlPlaneLogger = createHostRuntimeLogger({
    diagnostics: runtimeDiagnostics,
    component: "control-plane",
    logFilePath,
    now,
  });
  const runPipelineLogger = createHostRuntimeLogger({
    diagnostics: runtimeDiagnostics,
    component: "run-pipeline",
    logFilePath,
    now,
  });
  const managedRuntime = createNativeManagedHostRuntime({
    tuttiHome: options.preparation.tutti_home,
    projectId: options.preparation.project_id,
    relayUrl: options.preparation.relay_url,
    workspaceRoot: options.preparation.workspace_root,
    surface: options.preparation.machine_local.binding.surface_profile.kind,
    observe: (event) =>
      controlPlaneLogger.info(
        { ...event, component: "managed-model-access" },
        "Managed model access",
      ),
  });
  const platformOutboundLogger = createHostRuntimeLogger({
    diagnostics: runtimeDiagnostics,
    component: "platform-outbound",
    logFilePath,
    now,
  });
  let relayConnectionManager: HostRelayConnectionManager | undefined;
  const procedureLifecycleIncident = createLifecycleIncidentReporter(
    controlPlaneLogger,
    "procedure",
  );
  const runLifecycleIncident = createLifecycleIncidentReporter(runPipelineLogger, "run");
  const chatLifecycleIncident = createLifecycleIncidentReporter(
    controlPlaneLogger,
    "chat_assistant",
  );
  const staleTempCleanup = await cleanupStaleCodexAppServerTempRoots({
    onIncident: (incident) => {
      controlPlaneLogger.info(
        {
          consumer: "maintenance",
          incident_code: incident.code,
          error_code: incident.error_code,
        },
        "Codex app-server lifecycle incident",
      );
    },
  });
  controlPlaneLogger.info(staleTempCleanup, "Codex app-server stale temp cleanup completed");
  const platformOutboundWorker =
    options.preparation.machine_local.binding.surface_profile.kind === "feishu"
      ? new HostPlatformOutboundWorker(
          store,
          {
            deliver: async (item) => {
              const connectionState = relayConnectionManager?.getState();
              if (connectionState?.status !== "connected") {
                throw new RelayHostControlClientError(
                  "relay_unavailable",
                  "Relay is not connected for platform outbound handoff",
                  true,
                );
              }
              const hostSecret = readHostRegistrationSecret(
                options.preparation.tutti_home,
                options.preparation.project_id,
              );
              const relayProjectRef = connectionState.connection.relay_project_ref;
              return await deliverRelayPlatformOutbound({
                relayUrl: options.preparation.relay_url,
                projectId: options.preparation.project_id,
                relayProjectRef,
                hostConnectionRef: connectionState.connection.host_connection_ref,
                hostRegistrationSecret: hostSecret.secret,
                intent: {
                  protocol_version: 1,
                  intent_ref: item.intent.intent_ref,
                  relay_project_ref: relayProjectRef,
                  installation: {
                    platform: item.intent.platform,
                    installation_ref: item.intent.installation_ref,
                  },
                  binding_ref: item.intent.binding_ref,
                  ...(item.intent.canonical_message_id === null
                    ? {}
                    : { canonical_message_ref: item.intent.canonical_message_id }),
                  ...(item.intent.trigger_message_id === null
                    ? {}
                    : { trigger_message_ref: item.intent.trigger_message_id }),
                  content: item.content,
                  event: {
                    kind: item.intent.event_kind,
                    event_key: item.intent.event_key,
                    subject: {
                      kind: item.intent.subject_kind,
                      ref: item.intent.subject_ref,
                    },
                    target: { kind: item.intent.target_kind },
                  },
                  created_at: item.intent.created_at,
                  attempt: item.intent.attempt_count,
                },
              });
            },
          },
          platformOutboundLogger,
          { now },
        )
      : undefined;
  const platformOutboundCoordinator =
    platformOutboundWorker === undefined
      ? undefined
      : new HostPlatformOutboundCoordinator(
          store,
          platformOutboundWorker,
          platformOutboundLogger,
          now,
        );
  const approvalManager = new ApprovalRequestManager({
    events: workspaceEvents,
    now,
    onPending: (request) => platformOutboundCoordinator?.captureApprovalRequest(request),
  });
  const codexInvocationCoordinator = new CodexAppServerInvocationCoordinator();
  const checkProcessCoordinator = new CheckProcessCoordinator();
  const artifactPreviewManager = new ArtifactPreviewManager({
    onStatusChange: () => {
      workspaceEvents.publish<QueryInvalidateEventPayload>({
        event_type: "query.invalidate",
        payload: {
          reason: "bulk_state_change",
          message: "Artifacts changed.",
        },
        invalidates: [{ kind: "artifacts" }],
      });
    },
  });
  const controlPlane = new Phase5ControlPlane({
    projectSurface: options.preparation.machine_local.binding.surface_profile.kind,
    store,
    events: workspaceEvents,
    now,
    logger: controlPlaneLogger,
    projectContext,
    runLifecycle: {
      started: () => artifactPreviewManager.beginWorkspaceUpdate(),
      settled: () =>
        artifactPreviewManager.settleWorkspaceUpdate({
          workspaceRoot: options.preparation.workspace_root,
        }),
    },
    readActiveApproval: () => approvalManager.getActiveApproval(),
    readMainlineStatus: () => ({
      mainline_clean: readHostRepoProjection(options.preparation.workspace_root).mainline_clean,
    }),
    resolveRunPipeline: () => {
      const runtimeOptions = {
        tuttiHome: options.preparation.tutti_home,
        projectId: options.preparation.project_id,
        workspaceRoot: options.preparation.workspace_root,
        agentContext: agentContextRuntime,
        approvalManager,
        logger: runPipelineLogger,
        recordUsage,
        invocationCoordinator: codexInvocationCoordinator,
        checkProcessCoordinator,
        onLifecycleIncident: runLifecycleIncident,
      };
      return managedRuntime === null
        ? resolveProjectOpenAiRunPipelineRunner(runtimeOptions)
        : { kind: "ready", runner: createManagedRunPipeline(managedRuntime, runtimeOptions) };
    },
    resolveWorkflowRunner: () => {
      const runtimeOptions = {
        tuttiHome: options.preparation.tutti_home,
        projectId: options.preparation.project_id,
        workspaceRoot: options.preparation.workspace_root,
        agentContext: agentContextRuntime,
        recordUsage,
        invocationCoordinator: codexInvocationCoordinator,
        onLifecycleIncident: procedureLifecycleIncident,
      };
      return managedRuntime === null
        ? resolveProjectOpenAiProcedureWorkflowRunner(runtimeOptions)
        : { kind: "ready", runner: createManagedWorkflowRunner(managedRuntime, runtimeOptions) };
    },
  });
  const chatAssistant = new ReadOnlyChatAssistant({
    canStartWork: () => controlPlane.collaboration.canStartWork(),
    logger: createHostRuntimeLogger({
      component: "chat-assistant",
      logFilePath,
      now,
      diagnostics: runtimeDiagnostics,
    }),
    project: chatAssistantProject,
    store,
    events: workspaceEvents,
    workspaceRoot: options.preparation.workspace_root,
    model: {
      answer: async (input) => {
        const runtimeOptions = {
          tuttiHome: options.preparation.tutti_home,
          projectId: options.preparation.project_id,
          workspaceRoot: options.preparation.workspace_root,
          agentContext: agentContextRuntime,
          recordUsage,
          invocationCoordinator: codexInvocationCoordinator,
          onLifecycleIncident: chatLifecycleIncident,
        };
        const resolution =
          managedRuntime === null
            ? resolveProjectOpenAiReadOnlyChatAssistantModel(runtimeOptions)
            : {
                kind: "ready" as const,
                model: createManagedChatModel(managedRuntime, runtimeOptions),
              };
        if (resolution.kind !== "ready") {
          throw Object.assign(new Error("Provider is not configured."), {
            code: "provider_not_configured",
          });
        }

        return await resolution.model.answer(input);
      },
    },
    waitForInspectionAvailability: (onBlocked) => controlPlane.waitForRepoInspectionIdle(onBlocked),
    onScratchpadSourceChanged: (message) => controlPlane.notifyScratchpadSourceChanged(message),
    ...(platformOutboundCoordinator === undefined
      ? {}
      : {
          onAgentMessageCreated: ({ tx, triggerMessage, responseMessage }) =>
            platformOutboundCoordinator.captureAgentResponse(tx, {
              triggerMessage,
              responseMessage,
            }),
        }),
    now,
  });
  const projectRuntimeLifecycle = new HostProjectRuntimeLifecycle({
    controlPlane,
    chatAssistant,
    invocationCoordinator: codexInvocationCoordinator,
    checkProcessCoordinator,
    approvalManager,
  });
  let close: () => Promise<void> = async () => {};
  const packageUpdateReadiness = () =>
    packageUpdateReadinessFromExecutionStatus(controlPlane.getExecutionStatus());
  const localControl = {
    token,
    getPackageUpdateReadiness: packageUpdateReadiness,
    requestIdleShutdown: () =>
      packageUpdateReadiness() === "ready" ? ("accepted" as const) : ("busy" as const),
    requestShutdown: () => {
      void close();
    },
    project: {
      get: () => ({ display_name: projectDisplayName }),
      update: (input: HostLocalProjectBody) => {
        updateRuntimeProjectDisplayName(input.display_name);
        workspaceEvents.publish<QueryInvalidateEventPayload>({
          event_type: "query.invalidate",
          payload: {
            reason: "bulk_state_change",
            message: "Project display name changed.",
          },
          invalidates: [{ kind: "workspace" }, { kind: "bootstrap" }],
        });

        return { display_name: projectDisplayName };
      },
    },
    providerConfig: {
      get: getProviderConfig,
      configure: async (input: HostLocalProviderConfigBody) => {
        if (managedRuntime !== null) {
          throw new HostLocalProviderConfigureError(
            "managed_model_fixed",
            "Managed project access cannot be replaced through BYOK setup.",
          );
        }
        const result = await configureProjectOpenAiProvider({
          tuttiHome: options.preparation.tutti_home,
          projectId: options.preparation.project_id,
          apiKey: input.api_key,
          ...(input.base_url === undefined ? {} : { apiBaseUrl: input.base_url }),
          ...(input.default_model === undefined ? {} : { defaultModel: input.default_model }),
          now,
        });
        if (result.kind === "validation_failed") {
          throw new HostLocalProviderConfigureError(
            result.reason,
            `OpenAI provider validation failed: ${result.reason}`,
          );
        }

        workspaceEvents.publish<ProviderConfigChangedEventPayload>({
          event_type: "provider_config.changed",
          payload: {
            provider_config: result.projection,
          },
          invalidates: [{ kind: "provider_config" }, { kind: "workspace" }, { kind: "bootstrap" }],
        });
        return result.projection;
      },
    },
    ...(options.refreshRelayJoinUrl === undefined
      ? {}
      : {
          refreshInvite: async () => {
            await options.refreshRelayJoinUrl?.();
            return options.getLaunchStatus?.() ?? {};
          },
        }),
    reconnectRelay: async () => {
      await relayConnectionManager?.reconnectNow();
      return options.getLaunchStatus?.() ?? {};
    },
    ...(options.getLaunchStatus === undefined ? {} : { getLaunchStatus: options.getLaunchStatus }),
  };
  let app: FastifyInstance;
  let resolveStagedUpload: ReturnType<typeof createStagedUploadResolver>;
  try {
    const webStaticRoot = resolvePackagedWebStaticRoot();
    resolveStagedUpload = createStagedUploadResolver({
      preparation: options.preparation,
      ...(options.getLaunchStatus === undefined
        ? {}
        : { getLaunchStatus: options.getLaunchStatus }),
    });
    app = options.createServer({
      agentContext: {
        tokenRegistry: agentContextTokenRegistry,
        ...(options.preparation.machine_local.binding.surface_profile.kind === "feishu" &&
        options.getLaunchStatus !== undefined &&
        resolveStagedUpload !== undefined
          ? {
              externalReferences: createExternalReferenceRuntime({
                preparation: options.preparation,
                store,
                getLaunchStatus: options.getLaunchStatus,
                resolveStagedUpload,
              }),
            }
          : {}),
      },
      serviceVersion: HOST_SERVER_VERSION,
      health: {
        readiness: {
          relay: () =>
            relayConnectionManager?.getState().status === "connected"
              ? "connected"
              : "not_connected",
          store: () => "ready",
        },
      },
      logger: { file: logFilePath },
      lifecycle: {
        close: async () => {
          try {
            await projectRuntimeLifecycle.close();
          } finally {
            await platformOutboundCoordinator?.stop();
          }
        },
      },
      localControl,
      now,
      projectApi: {
        surfaceProfile: options.preparation.machine_local.binding.surface_profile,
        project: projectApiProject,
        server: {
          version: HOST_SERVER_VERSION,
          started_at: startedAt,
          mode: process.env.NODE_ENV === "production" ? "production" : "development",
        },
        relay: {
          getState: () =>
            relayStateFromLaunchStatus(options.preparation.relay_url, options.getLaunchStatus?.()),
          ...(options.refreshRelayJoinUrl === undefined
            ? {}
            : { refreshJoinUrl: options.refreshRelayJoinUrl }),
        },
        trustedMetadataStore,
        artifactPreviewManager,
        store,
        events: workspaceEvents,
        controlPlane,
        approvalManager,
        chatAssistant,
        tuttiHome: options.preparation.tutti_home,
        getProviderConfig,
        providerModel:
          managedRuntime === null
            ? createHostProviderModelService({
                tuttiHome: options.preparation.tutti_home,
                projectId: options.preparation.project_id,
                now,
              })
            : {
                discover: () =>
                  Promise.resolve({ status: "unavailable", reason: "managed_model_fixed" }),
                update: () =>
                  Promise.resolve({
                    disposition: { kind: "provider_unavailable", reason: "managed_model_fixed" },
                  }),
              },
        getProviderUsage: () => readProviderUsageProjection(store.db),
        updateProjectDisplayName: (displayName) => {
          updateRuntimeProjectDisplayName(displayName);
        },
        updateProjectDescription: (description) => {
          updateRuntimeProjectDescription(description);
        },
        ...(resolveStagedUpload === undefined ? {} : { resolveStagedUpload }),
        ...(options.getLaunchStatus === undefined
          ? {}
          : {
              resolveResultDownload: (file) => {
                const relay = options.getLaunchStatus?.().relay;
                if (!relay) throw new Error("result_download_unavailable");
                return resolveRelayResultDownload({
                  relayUrl: options.preparation.relay_url,
                  body: {
                    project_identity: {
                      source: "git_config",
                      project_id: options.preparation.project_id,
                    },
                    relay_project_ref: relay.relay_project_ref as RelayProjectRef,
                    host_connection_ref: relay.host_connection_ref as HostConnectionRef,
                    host_auth: {
                      kind: "host_registration_secret_v1",
                      secret: readHostRegistrationSecret(
                        options.preparation.tutti_home,
                        options.preparation.project_id,
                      ).secret,
                    },
                    file,
                  },
                });
              },
            }),
        capabilities: {
          clarification: true,
          repo_viewer: true,
          provider_model_update: managedRuntime === null,
        },
        getRepo: () => readHostRepoProjection(options.preparation.workspace_root),
        workspaceOps: {
          workspaceRoot: options.preparation.workspace_root,
          viewerAssetCacheRoot: join(localStoreRoot, "cache", "viewer-assets"),
        },
        now,
      },
      ...(webStaticRoot === undefined ? {} : { webStatic: { root: webStaticRoot } }),
    });
  } catch (error) {
    store.close();
    throw error;
  }

  app.addHook("preHandler", (request, _reply, done) => {
    if (
      !["GET", "HEAD", "OPTIONS"].includes(request.method) &&
      request.url.startsWith("/api/v1/")
    ) {
      controlPlane.collaboration.assertCanStartWork();
    }
    done();
  });

  try {
    await app.listen({ host: options.endpointHost, port: options.endpointPort });
  } catch (error) {
    store.close();
    throw new LaunchError(
      "port_unavailable",
      error instanceof Error ? error.message : "Host server port is unavailable",
      options.endpointPort === 0
        ? "Retry `tenso launch`; if it keeps failing, set TUTTI_HOST_ENDPOINT_PORT explicitly."
        : "Stop the process using the local diagnostic port or set TUTTI_HOST_ENDPOINT_PORT.",
    );
  }

  const actualEndpointPort = resolveListeningPort(app, options.endpointPort);
  const actualEndpointBaseUrl = formatLocalEndpointBaseUrl(
    options.endpointHost,
    actualEndpointPort,
  );
  agentContextRuntime.baseUrl = new URL(AGENT_CONTEXT_BASE_PATH, actualEndpointBaseUrl).toString();

  let runtimeEndpoint: MachineRuntimeEndpointRecord;
  try {
    runtimeEndpoint = writeMachineRuntimeEndpoint({
      tuttiHome: options.preparation.tutti_home,
      projectId: options.preparation.project_id,
      pid: process.pid,
      baseUrl: actualEndpointBaseUrl,
      token,
      workspaceRoot: options.preparation.workspace_root,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
  } catch (error) {
    await app.close();
    store.close();
    throw error;
  }

  const projectNotifications = createProjectNotificationReporter({
    db: store.db, events: workspaceEvents, now, status: () => controlPlane.getExecutionStatus(),
    send: async (notifications) => {
      const relay = options.getLaunchStatus?.().relay;
      if (!relay) throw new Error("relay_unavailable");
      await reportProjectNotifications({ relayUrl: options.preparation.relay_url, body: {
        project_identity: { source: "git_config", project_id: options.preparation.project_id },
        relay_project_ref: relay.relay_project_ref, host_connection_ref: relay.host_connection_ref,
        host_auth: { kind: "host_registration_secret_v1", secret: readHostRegistrationSecret(options.preparation.tutti_home, options.preparation.project_id).secret }, notifications,
      } });
    },
  });
  projectNotifications.start();
  let recoveryStarted = false;
  const startRecovery = () => {
    if (recoveryStarted) return;
    recoveryStarted = true;
    controlPlane.runStartupRecovery({
      workspaceRoot: options.preparation.workspace_root,
      recoverInProgressCommands: true,
    });
    chatAssistant.start();
  };
  // Managed creation / reauthorization activates during Relay registration. Do
  // not recover a stored task against a not-yet-activated native delegation.
  if (managedRuntime === null) startRecovery();
  runtimeDiagnostics.start();

  let resolveClosed: () => void;
  let rejectClosed: (error: unknown) => void;
  const closed = new Promise<void>((resolve, reject) => {
    resolveClosed = resolve;
    rejectClosed = reject;
  });
  let closePromise: Promise<void> | undefined;
  close = () => {
    closePromise ??= (async () => {
      let closeError: unknown;
      let appClosed = false;
      try {
        await projectNotifications.close();
        await runtimeDiagnostics.close();
        try {
          await relayConnectionManager?.stop();
        } catch (error) {
          closeError = error;
        }
        try {
          await app.close();
          appClosed = true;
        } catch (error) {
          closeError ??= error;
        }
        if (appClosed) {
          store.close();
        }
      } finally {
        deleteMachineRuntimeEndpoint({
          tuttiHome: options.preparation.tutti_home,
          projectId: options.preparation.project_id,
          expectedToken: token,
        });
      }
      if (closeError !== undefined) {
        const normalizedCloseError =
          closeError instanceof Error ? closeError : new Error("Host server close failed.");
        rejectClosed(normalizedCloseError);
        throw normalizedCloseError;
      }
      resolveClosed();
    })();

    return closePromise;
  };

  return {
    app,
    startRecovery,
    collaboration_lifecycle: (command) => controlPlane.handleCollaborationLifecycle(command),
    begin_integration_mutation: (binding, version) => {
      controlPlane.collaboration.assertGeneration(binding, version);
      controlPlane.collaboration.assertCanStartWork();
      return () => {};
    },
    store,
    log_file_path: logFilePath,
    runtime_endpoint: runtimeEndpoint,
    trusted_relay_metadata_store: trustedMetadataStore,
    integration_delivery: (command) =>
      ingestTrustedConversationSource({
        store,
        logger: app.log,
        controlPlane,
        events: workspaceEvents,
        command,
        scratchpadSource: {
          notify: (message) => controlPlane.notifyScratchpadSourceChanged(message),
        },
        chatAssistant,
        now,
      }),
    integration_clarification: (command) =>
      executeTrustedClarification({ store, controlPlane, command, now }),
    integration_reference_attachment: async (command) =>
      await ingestTrustedReferenceAttachment({
        store,
        workspaceRoot: options.preparation.workspace_root,
        events: workspaceEvents,
        command,
        resolveContent: async () => {
          if (resolveStagedUpload === undefined) {
            throw new Error("Staged upload resolver is unavailable");
          }
          const downloaded = await downloadStagedUploadWithResolver({
            resolveStagedUpload,
            expected: command.staged_upload,
            purpose: "reference_file",
          });
          return {
            content: downloaded.content,
            complete: async () => await cleanupDownloadedStagedUpload(downloaded),
            abort: async () => await abortDownloadedStagedUpload(downloaded),
          };
        },
        scratchpadSource: {
          notify: (message) => controlPlane.notifyScratchpadSourceChanged(message),
        },
        referenceSummaries: {
          start: (paths) => controlPlane.startReferenceSummaryRefresh({ paths }),
        },
        now,
      }),
    integration_managed_reference: async (command) =>
      await ingestTrustedManagedReference({
        store,
        workspaceRoot: options.preparation.workspace_root,
        events: workspaceEvents,
        command,
        resolveContent: async () => {
          if (resolveStagedUpload === undefined) {
            throw new Error("Staged upload resolver is unavailable");
          }
          const downloaded = await downloadStagedUploadWithResolver({
            resolveStagedUpload,
            expected: command.staged_upload,
            purpose: "reference_file",
          });
          return {
            content: downloaded.content,
            complete: async () => await cleanupDownloadedStagedUpload(downloaded),
            abort: async () => await abortDownloadedStagedUpload(downloaded),
          };
        },
        referenceSummaries: {
          start: (paths) => controlPlane.startReferenceSummaryRefresh({ paths }),
        },
        now,
      }),
    integration_approval_decision: (command) => {
      try {
        return executeApprovalDecisionCommand({
          db: store.db,
          approvalManager,
          commandId: command.command_id as IdempotencyKey,
          approvalId: command.approval_id as ApprovalRequestId,
          decisionId: command.decision_id,
          actor: {
            account_ref: command.actor.account_ref,
            display_name: command.actor.display_name,
          },
          now,
        }).disposition;
      } catch {
        return { kind: "invalid", reason_code: "approval_command_rejected" };
      }
    },
    attachRelayConnectionManager: (manager) => {
      relayConnectionManager = manager;
      platformOutboundCoordinator?.start();
    },
    closed,
    close,
  };
}
