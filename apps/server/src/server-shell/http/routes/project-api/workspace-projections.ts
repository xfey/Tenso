import {
  createIdleExecutionStatusProjection,
  readActiveClarificationProjection,
  readMainChatMessageWindow,
  readReadStateSummary,
  readScratchpadProjection,
  readWorklistProjection,
} from "../../../../collaboration-state/index.js";
import { readFreshVisibleJoinUrl } from "../../../cli/join-url.js";

import { HOST_MAINLINE_BRANCH } from "./constants.js";
import type {
  HostProjectApiCapabilities,
  HostProjectApiRouteOptions,
  HostProviderConfigProjection,
  HostSessionProjection,
  HostWorkspaceProjection,
  HostWorkspaceRelayState,
} from "./types.js";

function defaultCapabilities(options: HostProjectApiRouteOptions): HostProjectApiCapabilities {
  const overrides = options.capabilities;
  return {
    request_status_v1: options.controlPlane !== undefined && (overrides?.request_status_v1 ?? true),
    completed_results_v1: options.store !== undefined && options.workspaceOps !== undefined,
    official_connectors_v1: options.tuttiHome !== undefined,
    skill_management_v1: options.tuttiHome !== undefined,
    sse: overrides?.sse ?? true,
    relay_join: overrides?.relay_join ?? true,
    repo_viewer: overrides?.repo_viewer ?? false,
    provider_config_query: overrides?.provider_config_query ?? true,
    provider_model_update: overrides?.provider_model_update ?? options.providerModel !== undefined,
    browser_secret_write: false,
    task_auto_scheduler: overrides?.task_auto_scheduler ?? false,
    task_run_now_scheduler: overrides?.task_run_now_scheduler ?? true,
    clarification: overrides?.clarification ?? false,
    artifact_feedback: overrides?.artifact_feedback ?? true,
  };
}

function providerSummary(
  providerConfig: HostProviderConfigProjection,
): HostWorkspaceProjection["provider"] {
  if (!("provider" in providerConfig) || providerConfig.provider === undefined) {
    return { status: providerConfig.status };
  }

  return {
    status: providerConfig.status,
    provider: providerConfig.provider,
  };
}

function workspaceRelayProjection(
  relayState: HostWorkspaceRelayState,
  now: Date,
): HostWorkspaceProjection["relay"] {
  const projection: HostWorkspaceProjection["relay"] = {
    status: relayState.status,
    relay_url: relayState.relay_url,
    join_token_reusable: relayState.join_token_reusable,
  };
  const visibleJoinUrl = readFreshVisibleJoinUrl(relayState, now);
  if (visibleJoinUrl !== undefined) {
    projection.join_url = visibleJoinUrl;
  }
  if (relayState.join_url_visibility !== undefined) {
    projection.join_url_visibility = relayState.join_url_visibility;
  }
  if (relayState.join_token_expires_at !== undefined) {
    projection.join_token_expires_at = relayState.join_token_expires_at;
  }

  return projection;
}

export function buildWorkspaceProjection(
  options: HostProjectApiRouteOptions,
  relayState = options.relay.getState(),
  now = options.now?.() ?? new Date(),
): HostWorkspaceProjection {
  const providerConfig = options.getProviderConfig?.() ?? { status: "not_configured" };

  return {
    project: options.project,
    server: options.server,
    repo: options.getRepo?.() ?? {
      mainline_branch: HOST_MAINLINE_BRANCH,
      mainline_timeline: { entries: [] },
      mainline_clean: false,
    },
    relay: workspaceRelayProjection(relayState, now),
    provider: providerSummary(providerConfig),
    capabilities: defaultCapabilities(options),
  };
}

export async function resolveWorkspaceProjection(
  options: HostProjectApiRouteOptions,
): Promise<HostWorkspaceProjection> {
  const now = options.now?.() ?? new Date();
  const relayState = options.relay.getState();
  if (relayState.status !== "connected" || readFreshVisibleJoinUrl(relayState, now) !== undefined) {
    return buildWorkspaceProjection(options, relayState, now);
  }

  try {
    const refreshedRelayState = await options.relay.refreshJoinUrl?.();
    return buildWorkspaceProjection(options, refreshedRelayState ?? relayState, now);
  } catch {
    return buildWorkspaceProjection(options, relayState, now);
  }
}

export function buildBootstrapSnapshots(
  options: HostProjectApiRouteOptions,
  eventsNow: () => Date,
  session: HostSessionProjection,
): Record<string, unknown> {
  if (options.store === undefined) {
    return {};
  }

  const sharedSnapshots = {
    scratchpad: readScratchpadProjection(options.store.db),
    worklist: readWorklistProjection(options.store.db),
    active_clarification: readActiveClarificationProjection(options.store.db),
    active_approval: options.approvalManager?.getActiveApproval() ?? { state: "none" },
    execution_status:
      options.controlPlane?.getExecutionStatus() ?? createIdleExecutionStatusProjection(eventsNow),
  };
  if ((options.surfaceProfile?.kind ?? "standalone") === "feishu") {
    return sharedSnapshots;
  }

  return {
    main_chat: readMainChatMessageWindow(options.store.db),
    ...sharedSnapshots,
    read_state: readReadStateSummary(options.store.db, {
      account_ref: session.account.account_ref,
      session_created_at: session.client_session.connected_at,
      now: eventsNow,
    }),
  };
}
