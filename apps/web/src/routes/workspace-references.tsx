import { actionFailureDetails } from "../action-errors.js";
import { useUiText } from "@tutti/ui";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { RelayProjectRef } from "@tutti/shared/ids";
import {
  createHostProjectApiClientFromRelay,
  workspacePath,
  type ReferenceFileProjection,
} from "@tutti/api-client";

import { mapExecutionStatusShortcuts } from "../ui/mappers/index.js";
import { WorkspaceReferencesPageView } from "../ui/pages/index.js";
import { useNotify } from "../notifications.js";
import {
  apiOptions,
  artifactsPath,
  blockedReasonLabel,
  contentUnavailableLabel,
  currentPath,
  fallbackExecutionStatus,
  formatBytes,
  HOST_PROJECTION_STALE_TIME_MS,
  invalidateHostQueries,
  navigate,
  navigateToStatusShortcutTarget,
  queryKeys,
  referencesPath,
  settingsPath,
  skillsPath,
  timelinePath,
  stageUploadFile,
  unreadFromReadState,
  useMarkReadOnView,
  worklistPath,
  type ReferenceFileSortMode,
} from "./shared.js";
import { mapReferenceFileRow, referenceSummaryDetail } from "./reference-view.js";
import { useWorkspaceArtifactRuntime } from "./workspace-artifact-runtime.js";

export {
  referenceFolderGroup,
  referenceRowName,
  referenceSummaryDetail,
} from "./reference-view.js";

export function WorkspaceReferencesPage({ relayProjectRef }: { relayProjectRef: RelayProjectRef }) {
  const t = useUiText();

  const queryClientRef = useQueryClient();
  const notifications = useNotify();
  const artifactRuntime = useWorkspaceArtifactRuntime();
  const hostClient = useMemo(
    () => createHostProjectApiClientFromRelay({ ...apiOptions, relayProjectRef }),
    [relayProjectRef],
  );
  const requestedPath =
    new URL(currentPath(), window.location.origin).searchParams.get("path") ?? undefined;
  const [selectedPath, setSelectedPath] = useState<string | undefined>(requestedPath);
  const [fileSortMode, setFileSortMode] = useState<ReferenceFileSortMode>("time");
  const bootstrapQuery = useQuery({
    queryKey: queryKeys.bootstrap(relayProjectRef),
    queryFn: () => hostClient.getBootstrap(),
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const referenceFilesQuery = useQuery({
    queryKey: queryKeys.referenceFiles(relayProjectRef),
    queryFn: () => hostClient.getReferenceFiles({ limit: 200 }),
    enabled: bootstrapQuery.isSuccess,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const messagesQuery = useQuery({
    queryKey: queryKeys.messagesWindow(relayProjectRef, 200),
    queryFn: () => hostClient.getMessages({ limit: 200 }),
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
  const files = referenceFilesQuery.data?.items ?? [];
  const referenceMessageTimeByPath = useMemo(() => {
    const times = new Map<string, string>();
    for (const message of messagesQuery.data?.items ?? []) {
      const referenceFile = message.refs?.reference_file;
      if (referenceFile === undefined) {
        continue;
      }
      const existing = times.get(referenceFile.path);
      if (existing === undefined || message.created_at > existing) {
        times.set(referenceFile.path, message.created_at);
      }
    }

    return times;
  }, [messagesQuery.data?.items]);
  const orderedFiles = useMemo(() => {
    const compareByName = (left: ReferenceFileProjection, right: ReferenceFileProjection) =>
      left.name.localeCompare(right.name);
    const compareByUploadTime = (left: ReferenceFileProjection, right: ReferenceFileProjection) => {
      const leftTime = referenceMessageTimeByPath.get(left.path) ?? "";
      const rightTime = referenceMessageTimeByPath.get(right.path) ?? "";
      if (leftTime !== rightTime) {
        return rightTime.localeCompare(leftTime);
      }

      return compareByName(left, right);
    };
    const compareByFileType = (left: ReferenceFileProjection, right: ReferenceFileProjection) => {
      const leftType = left.extension ?? left.media_type ?? "file";
      const rightType = right.extension ?? right.media_type ?? "file";
      if (leftType !== rightType) {
        return leftType.localeCompare(rightType);
      }

      return compareByUploadTime(left, right);
    };
    const imageFiles = [...files.filter((file) => file.category === "image")].sort(
      compareByUploadTime,
    );
    const regularFiles = [...files.filter((file) => file.category !== "image")].sort(
      fileSortMode === "time" ? compareByUploadTime : compareByFileType,
    );

    return [...imageFiles, ...regularFiles];
  }, [fileSortMode, files, referenceMessageTimeByPath]);

  useEffect(() => {
    if (orderedFiles.length === 0) {
      if (selectedPath !== undefined) {
        setSelectedPath(undefined);
      }
      return;
    }
    if (requestedPath !== undefined && orderedFiles.some((file) => file.path === requestedPath)) {
      if (selectedPath !== requestedPath) {
        setSelectedPath(requestedPath);
      }
      return;
    }
    if (selectedPath === undefined || !orderedFiles.some((file) => file.path === selectedPath)) {
      setSelectedPath(orderedFiles[0]?.path);
    }
  }, [orderedFiles, requestedPath, selectedPath]);

  const selectedFile = files.find((file) => file.path === selectedPath);
  const selectedIsImage = selectedFile?.category === "image";
  const selectedCanRead = selectedFile?.text_read.can_read === true;
  const fileContentQuery = useQuery({
    queryKey:
      selectedPath === undefined
        ? queryKeys.viewerFile(relayProjectRef, "none")
        : queryKeys.viewerFile(relayProjectRef, selectedPath),
    queryFn: () => hostClient.getViewerFile({ path: selectedPath as string, max_bytes: 204_800 }),
    enabled:
      bootstrapQuery.isSuccess && selectedPath !== undefined && selectedCanRead && !selectedIsImage,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const uploadMutation = useMutation({
    mutationFn: async (file: File) => {
      const upload = await stageUploadFile({
        relayProjectRef,
        purpose: "reference_file",
        file,
      });
      return hostClient.uploadReferenceFile(upload);
    },
    onMutate: (file) =>
      notifications.notify({
        tone: "loading",
        title: t("Uploading reference"),
        titleCopy: { source: "Uploading reference" },
        message: file.name,
      }),
    onSuccess: (response, file, noticeId) => {
      invalidateHostQueries(queryClientRef, relayProjectRef, response.invalidates);
      if (response.result?.file.path !== undefined) {
        setSelectedPath(response.result.file.path);
        navigate(referencesPath(relayProjectRef, response.result.file.path));
      }
      notifications.update(noticeId, {
        tone: "success",
        title: t("Reference uploaded"),
        titleCopy: { source: "Reference uploaded" },
        message: response.result?.file.name ?? file.name,
      });
    },
    onError: (error, file, noticeId) => {
      notifications.update(noticeId, {
        tone: "error",
        title: t("Reference upload failed"),
        titleCopy: { source: "Reference upload failed" },
        message: file.name,
        failure: actionFailureDetails(error, "upload"),
      });
    },
  });
  const bootstrap = bootstrapQuery.data;
  const generatedAt = bootstrap?.generated_at ?? new Date(0).toISOString();
  const readState = readStateQuery.data ?? bootstrap?.snapshots.read_state;
  useMarkReadOnView({
    enabled: bootstrapQuery.isSuccess,
    hostClient,
    relayProjectRef,
    readState,
    scope: "references",
  });
  const executionStatus =
    executionStatusQuery.data ??
    bootstrap?.snapshots.execution_status ??
    fallbackExecutionStatus(generatedAt, t);

  const referenceRows = orderedFiles.map((file: ReferenceFileProjection) =>
    mapReferenceFileRow(
      file,
      {
        selected: file.path === selectedPath,
        ...(file.category !== "image" || file.blob_oid === undefined
          ? {}
          : {
              thumbnailUrl: hostClient.viewerAssetUrl({
                path: file.path,
                variant: "thumbnail",
                v: file.blob_oid,
              }),
            }),
      },
      t,
    ),
  );
  const selectedContent = fileContentQuery.data?.content;
  const detail = (() => {
    if (selectedFile === undefined) {
      return {
        title: files.length === 0 ? t("No reference files") : t("No file selected"),
        unavailableReason:
          files.length === 0 ? t("No reference files") : t("Select a reference file"),
      };
    }

    if (selectedContent?.kind === "text") {
      return {
        title: selectedFile.name,
        meta: formatBytes(selectedFile.size_bytes),
        ...referenceSummaryDetail(selectedFile, t),
        content: selectedContent.text,
        markdown: /\.(md|markdown)$/i.test(selectedFile.name),
      };
    }
    if (selectedIsImage && selectedPath !== undefined) {
      if (selectedFile.blob_oid === undefined) {
        return {
          title: selectedFile.name,
          meta: formatBytes(selectedFile.size_bytes),
          ...referenceSummaryDetail(selectedFile, t),
          unavailableReason: t("Image version unavailable"),
        };
      }
      return {
        title: selectedFile.name,
        meta: formatBytes(selectedFile.size_bytes),
        ...referenceSummaryDetail(selectedFile, t),
        imageUrl: hostClient.viewerAssetUrl({
          path: selectedPath,
          variant: "preview",
          v: selectedFile.blob_oid,
        }),
      };
    }

    const unavailableReason =
      selectedCanRead && fileContentQuery.isLoading
        ? t("Loading")
        : (contentUnavailableLabel(selectedContent, t) ??
          (selectedCanRead
            ? undefined
            : blockedReasonLabel(selectedFile.text_read.blocked_reason, t)));
    return unavailableReason === undefined
      ? {
          title: selectedFile.name,
          meta: formatBytes(selectedFile.size_bytes),
          ...referenceSummaryDetail(selectedFile, t),
        }
      : {
          title: selectedFile.name,
          meta: formatBytes(selectedFile.size_bytes),
          ...referenceSummaryDetail(selectedFile, t),
          unavailableReason,
        };
  })();
  const hasReferenceData = referenceFilesQuery.data !== undefined;
  const unavailable =
    !hasReferenceData && (bootstrapQuery.error !== null || referenceFilesQuery.error !== null);

  return (
    <WorkspaceReferencesPageView
      statusShortcuts={mapExecutionStatusShortcuts(executionStatus, t)}
      unread={unreadFromReadState(readState)}
      artifactSignal={artifactRuntime.sidebarSignal}
      files={referenceRows}
      detail={detail}
      uploadPending={uploadMutation.isPending}
      fileSortMode={fileSortMode}
      loading={!hasReferenceData && (bootstrapQuery.isLoading || referenceFilesQuery.isLoading)}
      unavailable={unavailable}
      onOpenProjectCenter={() => navigate("/projects")}
      onOpenConnectors={() => navigate(`${skillsPath(relayProjectRef)}?view=connectors`)}
      onOpenChat={() => navigate(workspacePath(relayProjectRef))}
      onOpenWorklist={() => navigate(worklistPath(relayProjectRef))}
      onOpenArtifacts={() => navigate(artifactsPath(relayProjectRef))}
      onOpenSkills={() => navigate(skillsPath(relayProjectRef))}
      onOpenTimeline={() => navigate(timelinePath(relayProjectRef))}
      onOpenSettings={() => navigate(settingsPath(relayProjectRef))}
      onActivateStatusShortcut={(shortcut) =>
        navigateToStatusShortcutTarget(relayProjectRef, shortcut)
      }
      onSelectFile={(path) => {
        setSelectedPath(path);
        navigate(referencesPath(relayProjectRef, path));
      }}
      onUploadFile={(file) => uploadMutation.mutate(file)}
      onFileSortModeChange={setFileSortMode}
    />
  );
}
