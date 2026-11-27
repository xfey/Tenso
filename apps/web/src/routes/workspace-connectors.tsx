import { createObservationSchedule, useVisiblePage } from "./background-observation.js";
import { actionFailureDetails } from "../action-errors.js";
import { useUiText } from "@tutti/ui";
import { useMemo, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createHostProjectApiClientFromRelay, workspacePath } from "@tutti/api-client";
import type { RelayProjectRef } from "@tutti/shared/ids";
import type { OfficialConnectorId } from "@tutti/shared/schemas/api";
import { ConnectorsPanel } from "@tutti/ui";
import { WorkspaceChrome } from "../ui/workspace-chrome.js";
import { WorkspaceEmptyState } from "../ui/workspace-empty-state.js";
import { useNotify } from "../notifications.js";
import { mapExecutionStatusShortcuts } from "../ui/mappers/index.js";
import { useWorkspaceArtifactRuntime } from "./workspace-artifact-runtime.js";
import {
  apiOptions,
  queryKeys,
  navigate,
  referencesPath,
  skillsPath,
  worklistPath,
  artifactsPath,
  timelinePath,
  settingsPath,
  fallbackExecutionStatus,
  unreadFromReadState,
} from "./shared.js";

export function WorkspaceConnectorsPage({ relayProjectRef }: { relayProjectRef: RelayProjectRef }) {
  const t = useUiText();
  const visible = useVisiblePage();
  const schedule = useMemo(() => createObservationSchedule(), [relayProjectRef]);

  const client = useMemo(
    () => createHostProjectApiClientFromRelay({ ...apiOptions, relayProjectRef }),
    [relayProjectRef],
  );
  const cache = useQueryClient(),
    notify = useNotify(),
    busy = useRef(false);
  const runtime = useWorkspaceArtifactRuntime();
  const bootstrap = useQuery({
    queryKey: queryKeys.bootstrap(relayProjectRef),
    queryFn: () => client.getBootstrap(),
  });
  const supported = bootstrap.data?.workspace.capabilities.official_connectors_v1 === true;
  const key = [...queryKeys.hostRoot(relayProjectRef), "connectors"];
  const connectors = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => client.getConnectors(signal),
    enabled: supported && visible,
    refetchInterval: (query) => schedule(query.state, { visible, idleMs: 120_000 }),
    staleTime: 60_000,
    refetchIntervalInBackground: false,
    retry: false,
  });
  const mutation = useMutation({
    mutationFn: async (input: { id: OfficialConnectorId; enabled: boolean }) => {
      if (!connectors.data) throw new Error("unavailable");
      return client.setConnector({ ...input, expected_revision: connectors.data.revision });
    },
    onSuccess: async (result) => {
      if (result.disposition.kind === "state_changed")
        notify.notify({
          tone: "warning",
          title: t("Connector settings changed"),
          titleCopy: { source: "Connector settings changed" },
          message: t("Review the latest settings and try again."),
          messageCopy: { source: "Review the latest settings and try again." },
        });
      else if (result.disposition.kind === "interrupted")
        notify.notify({
          tone: "warning",
          title: t("Change not confirmed"),
          titleCopy: { source: "Change not confirmed" },
        });
      else
        notify.notify({
          tone: "success",
          title: t("Connector updated"),
          titleCopy: { source: "Connector updated" },
          message: t("Applies to the next model request."),
          messageCopy: { source: "Applies to the next model request." },
        });
      await cache.invalidateQueries({ queryKey: key });
    },
    onError: (error) => {
      void cache.invalidateQueries({ queryKey: key });
      notify.notify({
        failure: actionFailureDetails(error, "settings"),
        tone: "error",
        title: t("Could not update connector"),
        titleCopy: { source: "Could not update connector" },
      });
    },
    onSettled: () => {
      busy.current = false;
    },
  });
  const snapshot = bootstrap.data?.snapshots;
  return (
    <WorkspaceChrome
      activePage="connectors"
      statusShortcuts={mapExecutionStatusShortcuts(
        snapshot?.execution_status ?? fallbackExecutionStatus(new Date().toISOString(), t),
        t,
      )}
      {...(snapshot?.read_state ? { unread: unreadFromReadState(snapshot.read_state) } : {})}
      artifactSignal={runtime.sidebarSignal}
      mobileContext={{ title: t("Connectors") }}
      onOpenChat={() => navigate(workspacePath(relayProjectRef))}
      onOpenWorklist={() => navigate(worklistPath(relayProjectRef))}
      onOpenArtifacts={() => navigate(artifactsPath(relayProjectRef))}
      onOpenReferences={() => navigate(referencesPath(relayProjectRef))}
      onOpenSkills={() => navigate(skillsPath(relayProjectRef))}
      onOpenTimeline={() => navigate(timelinePath(relayProjectRef))}
      onOpenSettings={() => navigate(settingsPath(relayProjectRef))}
    >
      {connectors.data && !connectors.error ? (
        <ConnectorsPanel
          items={connectors.data.items.map((item) => ({
            ...item,
            description:
              item.id === "openai_docs" &&
              item.description === "Search official API and Codex documentation."
                ? t("Search official API and Codex documentation.")
                : item.id === "cloudflare_docs" &&
                    item.description ===
                      "Search official Workers, Pages and platform documentation."
                  ? t("Search official Workers, Pages and platform documentation.")
                  : item.description,
          }))}
          canManage={connectors.data.can_manage}
          pending={mutation.isPending}
          onChange={(id, enabled) => {
            if (busy.current) return;
            busy.current = true;
            mutation.mutate({ id: id as OfficialConnectorId, enabled });
          }}
        />
      ) : (
        <WorkspaceEmptyState>
          {bootstrap.isLoading
            ? t("Loading connectors")
            : !supported
              ? t("Update this project’s Host to use connectors.")
              : connectors.error
                ? t("Connectors unavailable")
                : t("Loading connectors")}
        </WorkspaceEmptyState>
      )}
    </WorkspaceChrome>
  );
}
