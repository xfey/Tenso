import type { FastifyRequest } from "fastify";

import type { Phase5ControlPlane } from "../../../../control-plane/index.js";
import type { HostProjectStore } from "../../../../store/index.js";
import {
  readFeishuPlatformSessionContext,
  readRelaySessionContext,
  requireFeishuPlatformSessionContext,
  requireRelaySessionContext,
  TRUSTED_RELAY_METADATA_REQUEST_HEADER,
  type TrustedRelaySessionMetadataStore,
} from "../../../session/relay-session-context.js";

import { HostProjectForbiddenError, HostProjectStoreUnavailableError } from "./errors.js";
import { headerToString } from "./headers.js";
import type { HostProjectApiRouteOptions, HostSessionProjection } from "./types.js";

function readTrustedMetadata(
  request: FastifyRequest,
  store: TrustedRelaySessionMetadataStore,
): unknown {
  const requestId = headerToString(request.headers[TRUSTED_RELAY_METADATA_REQUEST_HEADER]);
  if (requestId === undefined || requestId.trim() === "") {
    return undefined;
  }

  return store.consume(requestId);
}

export function requireHostProjectSession(
  request: FastifyRequest,
  options: HostProjectApiRouteOptions,
): HostSessionProjection {
  const surface = options.surfaceProfile?.kind ?? "standalone";
  const metadata = readTrustedMetadata(request, options.trustedMetadataStore);
  const relayState = options.relay.getState();
  if (surface === "feishu") {
    if (readRelaySessionContext(metadata).kind === "present") {
      throw new HostProjectForbiddenError();
    }
    const context = requireFeishuPlatformSessionContext(metadata);
    if (
      relayState.relay_project_ref !== undefined &&
      context.membership.relay_project_ref !== relayState.relay_project_ref
    ) {
      throw new HostProjectForbiddenError();
    }

    return {
      account: {
        account_ref: context.account_ref,
        display_name: context.display_name,
        avatar: context.avatar,
      },
      membership: {
        label: context.membership.label,
        relay_project_ref: context.membership.relay_project_ref,
        joined_at: context.membership.joined_at,
      },
      client_session: {
        client_session_id: context.platform_session_ref,
        transport: "feishu_platform_session",
        connected_at: context.platform_session_created_at,
      },
    };
  }

  if (readFeishuPlatformSessionContext(metadata).kind === "present") {
    throw new HostProjectForbiddenError();
  }
  const context = requireRelaySessionContext(metadata);
  if (
    relayState.relay_project_ref !== undefined &&
    context.membership.relay_project_ref !== relayState.relay_project_ref
  ) {
    throw new HostProjectForbiddenError();
  }

  return {
    account: {
      account_ref: context.account_ref,
      display_name: context.display_name,
      avatar: context.avatar,
    },
    membership: {
      label: context.membership.label,
      relay_project_ref: context.membership.relay_project_ref,
      joined_at: context.membership.joined_at,
    },
    client_session: {
      client_session_id: context.client_session_id,
      transport: "relay_tunnel",
      connected_at: context.client_session_created_at,
    },
  };
}

export function requireHostProjectOwnerSession(
  request: FastifyRequest,
  options: HostProjectApiRouteOptions,
): HostSessionProjection {
  const session = requireHostProjectSession(request, options);
  if (session.membership.label !== "owner") {
    throw new HostProjectForbiddenError();
  }

  return session;
}

export function requireProjectStore(options: HostProjectApiRouteOptions): HostProjectStore {
  if (options.store === undefined) {
    throw new HostProjectStoreUnavailableError();
  }

  return options.store;
}

export function requireControlPlane(options: HostProjectApiRouteOptions): Phase5ControlPlane {
  if (options.controlPlane === undefined) {
    throw new HostProjectStoreUnavailableError();
  }

  return options.controlPlane;
}

export function requireWorkspaceRoot(options: HostProjectApiRouteOptions): string {
  if (options.workspaceOps === undefined) {
    throw new HostProjectStoreUnavailableError();
  }

  return options.workspaceOps.workspaceRoot;
}

export function requireViewerAssetCacheRoot(options: HostProjectApiRouteOptions): string {
  if (options.workspaceOps === undefined) {
    throw new HostProjectStoreUnavailableError();
  }

  return options.workspaceOps.viewerAssetCacheRoot;
}
