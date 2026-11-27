import { useUiText } from "@tutti/ui";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { RelayProjectRef } from "@tutti/shared/ids";
import { createHostProjectApiClientFromRelay, workspacePath } from "@tutti/api-client";

import {
  flattenWorklist,
  mapExecutionStatusShortcuts,
  mapWorklistPage,
  mapWorklistTaskDetail,
} from "../ui/mappers/index.js";
import { WorkspaceWorklistPageView } from "../ui/pages/index.js";
import {
  apiOptions,
  artifactsPath,
  currentPath,
  emptyWorklist,
  fallbackExecutionStatus,
  navigate,
  navigateToStatusShortcutTarget,
  preferredWorklistTaskId,
  queryKeys,
  referencesPath,
  settingsPath,
  skillsPath,
  timelinePath,
  unreadFromReadState,
  useMarkReadOnView,
  worklistPath,
} from "./shared.js";
import { useWorkspaceArtifactRuntime } from "./workspace-artifact-runtime.js";
import { useTaskRetry } from "./task-retry.js";

export function WorkspaceWorklistPage({ relayProjectRef }: { relayProjectRef: RelayProjectRef }) {
  const t = useUiText();

  const artifactRuntime = useWorkspaceArtifactRuntime();
  const hostClient = useMemo(
    () => createHostProjectApiClientFromRelay({ ...apiOptions, relayProjectRef }),
    [relayProjectRef],
  );
  const taskRetry = useTaskRetry({ hostClient, relayProjectRef });
  const requestedTaskId =
    new URL(currentPath(), window.location.origin).searchParams.get("task") ?? undefined;
  const [selectedTaskId, setSelectedTaskId] = useState<string | undefined>(undefined);
  const bootstrapQuery = useQuery({
    queryKey: queryKeys.bootstrap(relayProjectRef),
    queryFn: () => hostClient.getBootstrap(),
  });
  const worklistQuery = useQuery({
    queryKey: queryKeys.worklist(relayProjectRef),
    queryFn: () => hostClient.getWorklist(),
    enabled: bootstrapQuery.isSuccess,
  });
  const executionStatusQuery = useQuery({
    queryKey: queryKeys.executionStatus(relayProjectRef),
    queryFn: () => hostClient.getExecutionStatus(),
    enabled: bootstrapQuery.isSuccess,
  });
  const readStateQuery = useQuery({
    queryKey: queryKeys.readState(relayProjectRef),
    queryFn: () => hostClient.getReadState(),
    enabled: bootstrapQuery.isSuccess,
  });
  const bootstrap = bootstrapQuery.data;
  const generatedAt = bootstrap?.generated_at ?? new Date(0).toISOString();
  const worklist = worklistQuery.data ?? bootstrap?.snapshots.worklist ?? emptyWorklist();
  const readState = readStateQuery.data ?? bootstrap?.snapshots.read_state;
  useMarkReadOnView({
    enabled: bootstrapQuery.isSuccess,
    hostClient,
    relayProjectRef,
    readState,
    scope: "worklist",
  });
  const tasks = useMemo(() => flattenWorklist(worklist), [worklist]);
  const requestedTaskExists =
    requestedTaskId !== undefined && tasks.some((task) => task.id === requestedTaskId);
  const missingTaskId =
    requestedTaskId !== undefined && !requestedTaskExists ? requestedTaskId : undefined;

  useEffect(() => {
    if (requestedTaskId !== undefined) {
      if (requestedTaskExists) {
        setSelectedTaskId((current) => (current === requestedTaskId ? current : requestedTaskId));
      } else {
        setSelectedTaskId(undefined);
      }
      return;
    }

    if (tasks.length === 0) {
      setSelectedTaskId(undefined);
      return;
    }

    if (selectedTaskId === undefined || !tasks.some((task) => task.id === selectedTaskId)) {
      setSelectedTaskId(preferredWorklistTaskId(worklist, undefined));
    }
  }, [requestedTaskExists, requestedTaskId, selectedTaskId, tasks, worklist]);

  const taskDetailQuery = useQuery({
    queryKey:
      selectedTaskId === undefined
        ? queryKeys.taskDetail(relayProjectRef, "none")
        : queryKeys.taskDetail(relayProjectRef, selectedTaskId),
    queryFn: () => hostClient.getTaskDetail(selectedTaskId as string),
    enabled: bootstrapQuery.isSuccess && selectedTaskId !== undefined,
  });
  const taskRunResultsQuery = useQuery({
    queryKey:
      selectedTaskId === undefined
        ? queryKeys.taskRunResults(relayProjectRef, "none")
        : queryKeys.taskRunResults(relayProjectRef, selectedTaskId),
    queryFn: () => hostClient.getTaskRunResults(selectedTaskId as string, { limit: 100 }),
    enabled: bootstrapQuery.isSuccess && selectedTaskId !== undefined,
  });

  const executionStatus =
    executionStatusQuery.data ??
    bootstrap?.snapshots.execution_status ??
    fallbackExecutionStatus(generatedAt, t);
  const worklistPage = mapWorklistPage(worklist, selectedTaskId);
  const mappedTaskDetail = mapWorklistTaskDetail(
    taskDetailQuery.data,
    taskRunResultsQuery.data,
    undefined,
    t,
  );
  const latestRunResultId = taskDetailQuery.data?.detail.result.latest_run_result_id;
  const canonicalRetryAction = taskDetailQuery.data?.detail.result.retry_action;
  const taskDetail =
    mappedTaskDetail === undefined ||
    latestRunResultId === undefined ||
    canonicalRetryAction === undefined
      ? mappedTaskDetail
      : {
          ...mappedTaskDetail,
          retryAction: {
            state:
              taskRetry.stateFor(
                mappedTaskDetail.taskId,
                latestRunResultId,
                canonicalRetryAction,
              ) ?? canonicalRetryAction,
            onRetry: () => taskRetry.retry(mappedTaskDetail.taskId, latestRunResultId),
          },
        };
  const hasWorklistData =
    worklistQuery.data !== undefined || bootstrap?.snapshots.worklist !== undefined;
  const unavailable =
    !hasWorklistData && (bootstrapQuery.error !== null || worklistQuery.error !== null);

  return (
    <WorkspaceWorklistPageView
      statusShortcuts={mapExecutionStatusShortcuts(executionStatus, t)}
      unread={unreadFromReadState(readState)}
      artifactSignal={artifactRuntime.sidebarSignal}
      modules={worklistPage.modules}
      taskCount={worklistPage.taskCount}
      {...(taskDetail === undefined ? {} : { detail: taskDetail })}
      {...(missingTaskId === undefined ? {} : { missingTaskId })}
      loading={!hasWorklistData && (bootstrapQuery.isLoading || worklistQuery.isLoading)}
      unavailable={unavailable}
      onOpenProjectCenter={() => navigate("/projects")}
      onOpenChat={() => navigate(workspacePath(relayProjectRef))}
      onOpenReferences={() => navigate(referencesPath(relayProjectRef))}
      onOpenArtifacts={() => navigate(artifactsPath(relayProjectRef))}
      onOpenSkills={() => navigate(skillsPath(relayProjectRef))}
      onOpenTimeline={() => navigate(timelinePath(relayProjectRef))}
      onOpenSettings={() => navigate(settingsPath(relayProjectRef))}
      onActivateStatusShortcut={(shortcut) =>
        navigateToStatusShortcutTarget(relayProjectRef, shortcut)
      }
      onSelectTask={(taskId) => {
        setSelectedTaskId(taskId);
        navigate(worklistPath(relayProjectRef, taskId));
      }}
    />
  );
}
