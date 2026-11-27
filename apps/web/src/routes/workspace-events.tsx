import { useUiText } from "@tutti/ui";
import { CreditRecoveryContext, FailureAccessContext } from "@tutti/ui";
import { useDesktopEntry } from "./desktop-root.js";
import { useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createHostProjectApiClientFromRelay } from "@tutti/api-client";
import type { RelayProjectRef } from "@tutti/shared/ids";

import { DocumentTitle } from "../document-title.js";
import { useNotify } from "../notifications.js";
import {
  apiOptions,
  HOST_PROJECTION_STALE_TIME_MS,
  invalidateHostQueries,
  navigate,
  queryKeys,
  useRelayEvents,
} from "./shared.js";
import {
  classifyWorkspaceEntryAuthFailure,
  workspaceEntryAuthNotice,
  workspaceEntryAuthPath,
} from "./workspace-entry.js";
import { WorkspaceArtifactRuntimeProvider } from "./workspace-artifact-runtime.js";

export function WorkspaceProjectRuntime({
  relayProjectRef,
  children,
  accountSettings = false,
}: {
  relayProjectRef: RelayProjectRef;
  children: ReactNode;
  accountSettings?: boolean;
}) {
  const t = useUiText();
  const openCredits = useContext(CreditRecoveryContext);

  const desktop = useDesktopEntry();
  const localProject = desktop?.local?.projects.find(
    (project) =>
      project.relay_project_ref === relayProjectRef &&
      project.relay_origin === new URL(apiOptions.relayBaseUrl, window.location.origin).origin,
  );
  const localProjectId = localProject?.project_id;
  const queryClient = useQueryClient();
  useRelayEvents(true);
  const notifications = useNotify();
  const hostClient = useMemo(
    () => createHostProjectApiClientFromRelay({ ...apiOptions, relayProjectRef }),
    [relayProjectRef],
  );
  const initialCursorRef = useRef<string | undefined>(undefined);
  const redirectedAuthFailureRef = useRef<string | null>(null);
  const bootstrapQuery = useQuery({
    queryKey: queryKeys.bootstrap(relayProjectRef),
    queryFn: () => hostClient.getBootstrap(),
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const detectedAuthFailure = classifyWorkspaceEntryAuthFailure(bootstrapQuery.error);
  const authFailure =
    accountSettings && detectedAuthFailure === "client_session" ? null : detectedAuthFailure;
  const sseEnabled =
    authFailure === null && bootstrapQuery.data?.workspace.capabilities.sse === true;
  if (initialCursorRef.current === undefined && bootstrapQuery.data !== undefined) {
    initialCursorRef.current = bootstrapQuery.data.event_cursor;
  }

  useEffect(() => {
    if (authFailure === null) {
      return;
    }

    const redirectKey = `${relayProjectRef}:${authFailure}`;
    if (redirectedAuthFailureRef.current === redirectKey) {
      return;
    }
    redirectedAuthFailureRef.current = redirectKey;

    if (authFailure === "project_member_left" || authFailure === "project_member_removed") {
      queryClient.removeQueries({ queryKey: queryKeys.hostRoot(relayProjectRef) });
    }
    notifications.notify({
      tone: "warning",
      ...workspaceEntryAuthNotice(authFailure, t),
    });
    navigate(
      authFailure === "client_session" && localProjectId
        ? `/projects?local=${encodeURIComponent(localProjectId)}`
        : workspaceEntryAuthPath(authFailure),
      { replace: true },
    );
  }, [authFailure, notifications, relayProjectRef, localProjectId]);

  useEffect(() => {
    if (!sseEnabled) {
      return;
    }

    const connection = hostClient.connectEvents({
      ...(initialCursorRef.current === undefined ? {} : { after: initialCursorRef.current }),
      onReady: (event) => {
        if (event.payload.replay.status === "missed") {
          void queryClient.invalidateQueries({ queryKey: queryKeys.hostRoot(relayProjectRef) });
        }
      },
      onInvalidate: (invalidates) => {
        invalidateHostQueries(queryClient, relayProjectRef, invalidates);
      },
      // Automatic transport failures stay silent. The EventSource supervisor reconnects with
      // bounded backoff; user-triggered commands surface their own failures through notices.
      onError: () => undefined,
    });

    return () => connection.close();
  }, [hostClient, queryClient, relayProjectRef, sseEnabled]);

  return (
    <FailureAccessContext.Provider
      value={{
        access:
          bootstrapQuery.data?.provider_config.status === "managed"
            ? "managed"
            : bootstrapQuery.data?.provider_config.status === "configured"
              ? "byok"
              : "unknown",
        canManage: bootstrapQuery.data?.session.membership.label === "owner",
        onOpenCredits: openCredits,
      }}
    >
      <WorkspaceArtifactRuntimeProvider
        relayProjectRef={relayProjectRef}
        hostClient={hostClient}
        enabled={authFailure === null && bootstrapQuery.isSuccess}
        feedbackEnabled={bootstrapQuery.data?.workspace.capabilities.artifact_feedback === true}
      >
        <DocumentTitle
          route={{ kind: "workspace", relayProjectRef }}
          projectDisplayName={bootstrapQuery.data?.workspace.project.display_name ?? null}
        />
        {authFailure === null ? children : null}
      </WorkspaceArtifactRuntimeProvider>
    </FailureAccessContext.Provider>
  );
}
