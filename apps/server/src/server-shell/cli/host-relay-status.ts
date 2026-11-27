import { ID_PREFIXES, isPrefixedId, type ProjectId, type RelayProjectRef } from "@tutti/shared/ids";

import type { HostLocalLaunchStatus } from "../http/routes/local-control.js";
import type { HostWorkspaceRelayState } from "../http/routes/project-api.js";
import type { HostRelayConnectionManagerState } from "./host-relay-connection-manager.js";
import type { HostLaunchRelaySummary } from "./relay-registration.js";

function relayProjection(
  relayUrl: string,
  status: HostWorkspaceRelayState["status"],
  relay: HostLocalLaunchStatus["relay"] | HostLaunchRelaySummary | undefined,
): HostWorkspaceRelayState {
  return {
    status,
    relay_url: relayUrl,
    ...(relay === undefined
      ? {}
      : {
          relay_project_ref: relay.relay_project_ref as RelayProjectRef,
          ...(relay.join_url === undefined ? {} : { join_url: relay.join_url }),
          join_url_visibility: relay.join_url_visibility,
          ...(relay.join_token_expires_at === undefined
            ? {}
            : { join_token_expires_at: relay.join_token_expires_at }),
        }),
    join_token_reusable: relay?.join_token_reusable ?? true,
  };
}

export function relayStateFromLaunchStatus(
  relayUrl: string,
  status: HostLocalLaunchStatus | undefined,
): HostWorkspaceRelayState {
  const connectionStatus = status?.relay_connection?.status;
  if (connectionStatus === "connecting" || connectionStatus === "reconnecting") {
    return relayProjection(relayUrl, "reconnecting", status?.relay);
  }
  if (connectionStatus === "unavailable" || connectionStatus === "stopped") {
    return relayProjection(relayUrl, "unavailable", status?.relay);
  }
  if (status?.relay === undefined) {
    return relayProjection(relayUrl, "unavailable", undefined);
  }

  return relayProjection(relayUrl, "connected", status.relay);
}

export function relayStateFromConnectionManagerState(
  relayUrl: string,
  state: HostRelayConnectionManagerState,
): HostWorkspaceRelayState {
  if (state.status === "connected") {
    return relayProjection(relayUrl, "connected", state.connection);
  }
  if (state.status === "connecting" || state.status === "reconnecting") {
    return relayProjection(
      relayUrl,
      "reconnecting",
      state.status === "reconnecting" ? state.last_connection : undefined,
    );
  }
  return relayProjection(
    relayUrl,
    "unavailable",
    state.status === "unavailable" ? state.last_connection : undefined,
  );
}

export function hostLocalLaunchStatusFromConnectionManagerState(
  projectId: ProjectId,
  state: HostRelayConnectionManagerState,
): HostLocalLaunchStatus {
  const relay =
    state.status === "connected"
      ? state.connection
      : state.status === "reconnecting" || state.status === "unavailable"
        ? state.last_connection
        : undefined;
  const connection =
    state.status === "connected"
      ? {
          status: "connected" as const,
          last_connected_at: state.connection.connected_at,
        }
      : state.status === "connecting"
        ? { status: "connecting" as const, attempt: state.attempt }
        : state.status === "reconnecting"
          ? {
              status: "reconnecting" as const,
              attempt: state.attempt,
              ...(state.next_retry_at === undefined ? {} : { next_retry_at: state.next_retry_at }),
              ...(state.last_connected_at === undefined
                ? {}
                : { last_connected_at: state.last_connected_at }),
            }
          : state.status === "unavailable"
            ? {
                status: "unavailable" as const,
                reason_code: state.reason_code,
                ...(state.next_retry_at === undefined
                  ? {}
                  : { next_retry_at: state.next_retry_at }),
                ...(state.last_connection === undefined
                  ? {}
                  : { last_connected_at: state.last_connection.connected_at }),
              }
            : { status: "stopped" as const };

  return {
    project_id: projectId,
    relay_connection: connection,
    ...(relay === undefined ? {} : { relay }),
  };
}

export function relayStatusFromLocalStatus(
  status: HostLocalLaunchStatus,
): HostLaunchRelaySummary | undefined {
  if (status.relay === undefined) {
    return undefined;
  }
  if (
    !isPrefixedId(status.relay.relay_project_ref, ID_PREFIXES.relayProject) ||
    !isPrefixedId(status.relay.host_connection_ref, ID_PREFIXES.hostConnection)
  ) {
    return undefined;
  }

  return {
    relay_project_ref: status.relay.relay_project_ref,
    host_connection_ref: status.relay.host_connection_ref,
    ...(status.relay.join_url === undefined ? {} : { join_url: status.relay.join_url }),
    join_url_visibility: status.relay.join_url_visibility,
    ...(status.relay.join_token_expires_at === undefined
      ? {}
      : { join_token_expires_at: status.relay.join_token_expires_at }),
    join_token_reusable: status.relay.join_token_reusable ?? true,
    tunnel_url: status.relay.tunnel_url,
    connected_at: status.relay.connected_at,
    ...(status.relay.feishu_setup === undefined ? {} : { feishu_setup: status.relay.feishu_setup }),
  };
}
