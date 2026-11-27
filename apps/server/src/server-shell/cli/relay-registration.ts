import { setTimeout as delay } from "node:timers/promises";
import { basename } from "node:path";

import {
  RelayHostControlClientError,
  NativeAuthorityTransportError,
  type ConnectRelayHostTunnelOptions,
  type RelayHostTunnelHandle,
  type RegisterRelayHostConnectionOptions,
  type RegisterRelayHostConnectionResponse,
} from "@tutti/relay-client";
import {
  createIdempotencyKey,
  type HostConnectionRef,
  type RelayProjectRef,
} from "@tutti/shared/ids";
import type { FeishuSetupProjection } from "@tutti/shared/schemas/internal";

import {
  deleteFeishuOwnerAccountHandoff,
  readFeishuOwnerAccountHandoff,
  readHostRegistrationSecret,
  updateMachineProjectRelayBinding,
} from "./machine-local.js";
import { LaunchError } from "./errors.js";
import type { LaunchPreparationResult } from "./launch.js";
import { readProjectDisplayName } from "./project-identity.js";
import { findNativeManagedProject } from "../managed-access/state.js";
import { realpathSync } from "node:fs";
import { ManagedLocalStateError } from "../managed-access/private-store.js";
import { reconcileNativePreparation } from "../managed-access/transport.js";

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export type HostLaunchRelaySummary = {
  relay_project_ref: RelayProjectRef;
  host_connection_ref: HostConnectionRef;
  join_url?: string;
  join_url_visibility: "visible_once" | "not_recoverable";
  join_token_expires_at?: string;
  join_token_reusable: boolean;
  tunnel_url: string;
  connected_at: string;
  surface_profile?: LaunchPreparationResult["machine_local"]["binding"]["surface_profile"];
  feishu_setup?: FeishuSetupProjection;
};

export type RelayHostConnectionRegistrar = (
  options: RegisterRelayHostConnectionOptions,
) => Promise<RegisterRelayHostConnectionResponse>;

export type RelayHostTunnelConnector = (
  options: ConnectRelayHostTunnelOptions,
) => RelayHostTunnelHandle;

export type RegisteredRelayHostConnection = {
  summary: HostLaunchRelaySummary;
  hostConnectionToken: string;
  heartbeatIntervalMs: number;
};

export type HostRelayRegistrationPreparation = Pick<
  LaunchPreparationResult,
  "tutti_home" | "project_id" | "workspace_root" | "relay_url"
> &
  Partial<Pick<LaunchPreparationResult, "machine_local">>;

export function relayErrorToLaunchError(error: unknown, relayUrl: string): LaunchError {
  if (error instanceof LaunchError) {
    return error;
  }

  if (
    error instanceof NativeAuthorityTransportError &&
    error.code === "managed_authority_unavailable"
  ) {
    return new LaunchError(
      "relay_unavailable",
      "Project connection could not reach Relay",
      "Check your connection and reopen this project.",
    );
  }

  if (error instanceof RelayHostControlClientError) {
    if (error.code === "relay_unavailable") {
      return new LaunchError(
        "relay_unavailable",
        `Cannot register host connection because Relay is unavailable at ${relayUrl}`,
        "Keep the project host stopped, start or fix Relay, then run `tenso launch` again.",
      );
    }

    if (error.relayErrorCode === "project_surface_conflict") {
      return new LaunchError(
        "project_surface_conflict",
        "Relay rejected a different collaboration surface for this project",
        "Keep the Host stopped and inspect the machine project binding and Relay project metadata.",
      );
    }

    return new LaunchError(
      "relay_registration_failed",
      `Relay rejected host registration${error.relayErrorCode === undefined ? "" : ` (${error.relayErrorCode})`}`,
      error.retryable
        ? "Retry after Relay recovers, or run `tenso launch` again with a new registration command."
        : "Check Relay host-control registration state and this machine's host registration credential.",
    );
  }

  return new LaunchError(
    "relay_registration_failed",
    "Relay host registration failed before a join URL could be created",
    "Retry `tenso launch`; if it keeps failing, inspect Relay host-control logs.",
  );
}

export async function registerHostWithRelay(options: {
  preparation: HostRelayRegistrationPreparation;
  fetchImpl: FetchLike;
  registerRelayHostConnection: RelayHostConnectionRegistrar;
  serverVersion: string;
  joinTokenMode?: "reuse_active" | "rotate";
  signal?: AbortSignal;
  now?: () => Date;
}): Promise<RegisteredRelayHostConnection> {
  // Bound the entire registration/reconciliation sequence, including backoff.
  const deadline = AbortSignal.timeout(210_000);
  options = {
    ...options,
    signal: options.signal ? AbortSignal.any([options.signal, deadline]) : deadline,
  };
  const hostSecret = readHostRegistrationSecret(
    options.preparation.tutti_home,
    options.preparation.project_id,
  );
  const surfaceProfile =
    options.preparation.machine_local?.binding.surface_profile ??
    ({ kind: "standalone", version: 1 } as const);
  const managed = findNativeManagedProject({
    tuttiHome: options.preparation.tutti_home,
    relayUrl: options.preparation.relay_url,
    projectId: options.preparation.project_id,
  });
  if (
    managed !== null &&
    (managed.journal.workspace_root !== realpathSync(options.preparation.workspace_root) ||
      managed.journal.surface !== surfaceProfile.kind ||
      managed.journal.host_registration_secret !== hostSecret.secret)
  )
    throw new ManagedLocalStateError("managed_registration_mismatch");
  // A lost registration response is reconciled independently before retry. Once
  // activated, ordinary collaboration reconnect does not require browser consent.
  if (managed !== null && managed.journal.state !== "registered") {
    await reconcileNativePreparation({
      state: managed.state,
      requestRef: managed.journal.request_ref,
      fetchImpl: (input, init) =>
        options.fetchImpl(input instanceof Request ? input.url : input, init),
      now: options.now?.() ?? new Date(),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  }
  let pendingManaged =
    managed !== null && managed.state.read(managed.journal.request_ref).state !== "registered";
  const registrationOptions: RegisterRelayHostConnectionOptions = {
    relayUrl: options.preparation.relay_url,
    projectId: options.preparation.project_id,
    hostRegistrationSecret: hostSecret.secret,
    displayName:
      readProjectDisplayName(options.preparation.workspace_root) ??
      (basename(options.preparation.workspace_root) || options.preparation.project_id),
    serverVersion: options.serverVersion,
    surfaceProfile,
    commandId: createIdempotencyKey(),
    joinToken: { mode: options.joinTokenMode ?? "rotate" },
    capabilities: {
      integration_source_ingestion_v1: true,
      integration_development_bot_v1: true,
      integration_clarification_v1: true,
      collaboration_lifecycle_v1: true,
      feishu_supporting_reads_v1: true,
      request_status_v1: true,
      integration_external_references_v1: true,
      integration_attachment_ingestion_v1: true,
      integration_managed_reference_ingestion_v1: true,
      integration_outbound_v1: true,
      integration_approval_decision_v1: true,
    },
    fetch: options.fetchImpl,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    issuedAt: options.now?.() ?? new Date(),
  };
  const accountHandoff =
    surfaceProfile.kind === "feishu" && managed === null
      ? readFeishuOwnerAccountHandoff(
          options.preparation.tutti_home,
          options.preparation.project_id,
          options.now?.() ?? new Date(),
        )
      : null;
  if (accountHandoff !== null) {
    registrationOptions.accountHandoffToken = accountHandoff.token;
  }
  if (pendingManaged && managed !== null) {
    registrationOptions.managedBootstrap = managed.state.bootstrap(
      managed.journal.request_ref,
      options.now?.() ?? new Date(),
    );
  }
  let response: RegisterRelayHostConnectionResponse | undefined;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    options.signal?.throwIfAborted();
    try {
      response = await options.registerRelayHostConnection(registrationOptions);
      if (response.result !== undefined) break;
      // Replay deliberately omits one-time credentials. Only after the server
      // confirms the old command may we request a replacement connection.
      if (response.disposition.kind === "registered") {
        if (pendingManaged && managed !== null) {
          await reconcileNativePreparation({
            state: managed.state,
            requestRef: managed.journal.request_ref,
            fetchImpl: (input, init) =>
              options.fetchImpl(input instanceof Request ? input.url : input, init),
            ...(options.signal === undefined ? {} : { signal: options.signal }),
          });
          pendingManaged = managed.state.read(managed.journal.request_ref).state !== "registered";
          if (pendingManaged) throw new ManagedLocalStateError("managed_registration_mismatch");
          delete registrationOptions.managedBootstrap;
        }
        // A committed Feishu registration already consumed this one-time handoff.
        delete registrationOptions.accountHandoffToken;
      }
      registrationOptions.commandId = createIdempotencyKey();
      registrationOptions.issuedAt = options.now?.() ?? new Date();
    } catch (error) {
      if (
        options.signal?.aborted ||
        !(error instanceof RelayHostControlClientError) ||
        !error.retryable ||
        attempt === 4
      )
        throw error;
      // An ambiguous transport failure keeps exactly the same command and body.
    }
    if (attempt < 4) await delay(1_000 * 2 ** attempt, undefined, { signal: options.signal });
  }
  if (response === undefined)
    throw new LaunchError(
      "relay_unavailable",
      "Relay connection could not be confirmed",
      "Check your connection and retry opening the existing project.",
    );
  if (response.disposition.kind !== "registered" || response.result === undefined) {
    throw new LaunchError(
      "relay_registration_failed",
      "Relay host registration did not complete",
      "Retry `tenso launch` with a new registration command.",
    );
  }

  const result = response.result;
  if (pendingManaged && managed !== null) {
    if (
      result.managed_authority === undefined ||
      result.managed_authority.relay_project_ref !== result.relay_project.relay_project_ref
    )
      throw new ManagedLocalStateError("managed_registration_mismatch");
  }
  if ((result.relay_project.surface_profile?.kind ?? "standalone") !== surfaceProfile.kind) {
    throw new LaunchError(
      "project_surface_conflict",
      "Relay returned a different project collaboration surface",
      "Keep the Host stopped and inspect the machine project binding and Relay project metadata.",
    );
  }
  if (
    surfaceProfile.kind === "standalone" &&
    (options.joinTokenMode ?? "rotate") === "rotate" &&
    (result.join_token?.visibility !== "visible_once" || result.join_token.join_url === undefined)
  ) {
    throw new LaunchError(
      "relay_registration_failed",
      "Relay did not return a visible join URL for this launch",
      "Retry `tenso launch` so the host can rotate a fresh visible-once join URL.",
    );
  }

  if (pendingManaged && managed !== null && result.managed_authority !== undefined) {
    managed.state.registered(managed.journal.request_ref, result.managed_authority);
  }
  updateMachineProjectRelayBinding({
    tuttiHome: options.preparation.tutti_home,
    projectId: options.preparation.project_id,
    relayProjectRef: result.relay_project.relay_project_ref,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  if (accountHandoff !== null && result.feishu_setup?.state !== "account_handoff_required") {
    deleteFeishuOwnerAccountHandoff(options.preparation.tutti_home, options.preparation.project_id);
  }

  return {
    summary: {
      relay_project_ref: result.relay_project.relay_project_ref,
      host_connection_ref: result.host_connection.host_connection_ref,
      ...(result.join_token?.join_url === undefined
        ? {}
        : { join_url: result.join_token.join_url }),
      join_url_visibility: result.join_token?.visibility ?? "not_recoverable",
      ...(result.join_token === undefined
        ? {}
        : { join_token_expires_at: result.join_token.expires_at }),
      join_token_reusable: result.join_token?.reusable ?? false,
      tunnel_url: result.host_connection.tunnel_url,
      connected_at: result.host_connection.connected_at,
      surface_profile: surfaceProfile,
      ...(result.feishu_setup === undefined ? {} : { feishu_setup: result.feishu_setup }),
    },
    hostConnectionToken: result.host_connection_token,
    heartbeatIntervalMs: result.host_connection.heartbeat_interval_ms,
  };
}
