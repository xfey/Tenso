import { createHostConnectionRef, createProjectId, createRelayProjectRef } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  hostLocalLaunchStatusFromConnectionManagerState,
  relayStateFromConnectionManagerState,
  relayStateFromLaunchStatus,
} from "./host-relay-status.js";
import type { HostLaunchRelaySummary } from "./relay-registration.js";

describe("host Relay status projection", () => {
  it("projects reconnecting state consistently to local control and workspace APIs", () => {
    const relayUrl = "http://127.0.0.1:4370";
    const projectId = createProjectId();
    const connection: HostLaunchRelaySummary = {
      relay_project_ref: createRelayProjectRef(),
      host_connection_ref: createHostConnectionRef(),
      join_url: `${relayUrl}/join/known-token`,
      join_url_visibility: "visible_once",
      join_token_expires_at: "2026-07-18T00:00:00.000Z",
      join_token_reusable: true,
      tunnel_url: `${relayUrl}/host-control/v1/tunnel`,
      connected_at: "2026-07-17T00:00:00.000Z",
    };
    const state = {
      status: "reconnecting" as const,
      attempt: 2,
      next_retry_at: "2026-07-17T00:00:01.000Z",
      last_connected_at: connection.connected_at,
      last_connection: connection,
    };

    const localStatus = hostLocalLaunchStatusFromConnectionManagerState(projectId, state);

    expect(localStatus).toMatchObject({
      project_id: projectId,
      relay_connection: {
        status: "reconnecting",
        attempt: 2,
        next_retry_at: "2026-07-17T00:00:01.000Z",
      },
      relay: connection,
    });
    expect(relayStateFromConnectionManagerState(relayUrl, state)).toMatchObject({
      status: "reconnecting",
      relay_project_ref: connection.relay_project_ref,
      join_url: connection.join_url,
    });
    expect(relayStateFromLaunchStatus(relayUrl, localStatus)).toMatchObject({
      status: "reconnecting",
      relay_project_ref: connection.relay_project_ref,
      join_url: connection.join_url,
    });

    expect(
      hostLocalLaunchStatusFromConnectionManagerState(projectId, {
        status: "unavailable",
        reason_code: "fatal_error",
        last_connection: connection,
      }),
    ).toMatchObject({
      project_id: projectId,
      relay_connection: {
        status: "unavailable",
        reason_code: "fatal_error",
        last_connected_at: connection.connected_at,
      },
    });
  });
});
