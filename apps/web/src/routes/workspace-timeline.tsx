import { useUiText } from "@tutti/ui";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { RelayProjectRef } from "@tutti/shared/ids";
import { createHostProjectApiClientFromRelay, workspacePath } from "@tutti/api-client";

import { mapExecutionStatusShortcuts, mapTimelineView } from "../ui/mappers/index.js";
import { WorkspaceTimelinePageView } from "../ui/pages/index.js";
import {
  apiOptions,
  artifactsPath,
  fallbackExecutionStatus,
  HOST_PROJECTION_STALE_TIME_MS,
  navigate,
  navigateToStatusShortcutTarget,
  queryKeys,
  referencesPath,
  settingsPath,
  skillsPath,
  unreadFromReadState,
  worklistPath,
  workspaceChatMessagePath,
} from "./shared.js";
import { useWorkspaceArtifactRuntime } from "./workspace-artifact-runtime.js";

export function WorkspaceTimelinePage({ relayProjectRef }: { relayProjectRef: RelayProjectRef }) {
  const t = useUiText();

  const artifactRuntime = useWorkspaceArtifactRuntime();
  const hostClient = useMemo(
    () => createHostProjectApiClientFromRelay({ ...apiOptions, relayProjectRef }),
    [relayProjectRef],
  );
  const bootstrapQuery = useQuery({
    queryKey: queryKeys.bootstrap(relayProjectRef),
    queryFn: () => hostClient.getBootstrap(),
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const timelineQuery = useQuery({
    queryKey: queryKeys.projectTimeline(relayProjectRef),
    queryFn: () => hostClient.getProjectTimeline(),
    enabled: bootstrapQuery.isSuccess,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const executionStatusQuery = useQuery({
    queryKey: queryKeys.executionStatus(relayProjectRef),
    queryFn: () => hostClient.getExecutionStatus(),
    enabled: bootstrapQuery.isSuccess,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const readStateQuery = useQuery({
    queryKey: queryKeys.readState(relayProjectRef),
    queryFn: () => hostClient.getReadState(),
    enabled: bootstrapQuery.isSuccess,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const bootstrap = bootstrapQuery.data;
  const generatedAt = bootstrap?.generated_at ?? new Date(0).toISOString();
  const readState = readStateQuery.data ?? bootstrap?.snapshots.read_state;
  const executionStatus =
    executionStatusQuery.data ??
    bootstrap?.snapshots.execution_status ??
    fallbackExecutionStatus(generatedAt, t);

  const unavailable =
    timelineQuery.data === undefined &&
    (bootstrapQuery.error !== null || timelineQuery.error !== null);

  return (
    <WorkspaceTimelinePageView
      {...(timelineQuery.data === undefined
        ? {}
        : {
            timeline: mapTimelineView(
              timelineQuery.data,
              {
                onOpenWorklistTask: (taskId) => navigate(worklistPath(relayProjectRef, taskId)),
                onOpenChatMessage: (messageId) =>
                  navigate(workspaceChatMessagePath(relayProjectRef, messageId)),
                onOpenReferenceFile: (path) => navigate(referencesPath(relayProjectRef, path)),
              },
              t,
            ),
          })}
      statusShortcuts={mapExecutionStatusShortcuts(executionStatus, t)}
      unread={unreadFromReadState(readState)}
      artifactSignal={artifactRuntime.sidebarSignal}
      loading={
        timelineQuery.data === undefined && (bootstrapQuery.isLoading || timelineQuery.isLoading)
      }
      unavailable={unavailable}
      onOpenProjectCenter={() => navigate("/projects")}
      onOpenChat={() => navigate(workspacePath(relayProjectRef))}
      onOpenWorklist={() => navigate(worklistPath(relayProjectRef))}
      onOpenReferences={() => navigate(referencesPath(relayProjectRef))}
      onOpenArtifacts={() => navigate(artifactsPath(relayProjectRef))}
      onOpenSkills={() => navigate(skillsPath(relayProjectRef))}
      onOpenSettings={() => navigate(settingsPath(relayProjectRef))}
      onActivateStatusShortcut={(shortcut) =>
        navigateToStatusShortcutTarget(relayProjectRef, shortcut)
      }
    />
  );
}
