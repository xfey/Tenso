import { artifactPresentation } from "./artifact-presentation.js";
import { useCompletedResult } from "./completed-result.js";
import { UserActionError } from "../action-errors.js";
import { useUiText } from "@tutti/ui";
import { actionFailureDetails } from "../action-errors.js";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ArtifactElementTarget,
  ArtifactInspectorBridgeEvent,
} from "@tutti/artifact-inspector";
import { createIdempotencyKey, type IdempotencyKey, type RelayProjectRef } from "@tutti/shared/ids";
import {
  ARTIFACT_FEEDBACK_MAX_AUTHORED_TEXT_LENGTH,
  ARTIFACT_FEEDBACK_MAX_SERIALIZED_BYTES,
  type ArtifactFeedbackCommand,
} from "@tutti/shared/schemas/api";
import {
  createHostProjectApiClientFromRelay,
  createRelayApiClientFromRelay,
  workspacePath,
} from "@tutti/api-client";
import {
  formatTimelineDateTime,
  mapArtifactElementSummary,
  mapArtifactPanelState,
  mapExecutionStatusShortcuts,
} from "../ui/mappers/index.js";
import { WorkspaceArtifactsPageView } from "../ui/pages/index.js";
import { useNotify } from "../notifications.js";
import {
  apiOptions,
  artifactsPath,
  useAppRoute,
  fallbackExecutionStatus,
  HOST_PROJECTION_STALE_TIME_MS,
  invalidateHostQueries,
  navigate,
  navigateToStatusShortcutTarget,
  queryKeys,
  readableError,
  referencesPath,
  settingsPath,
  skillsPath,
  timelinePath,
  unreadFromReadState,
  workspaceChatMessagePath,
  worklistPath,
} from "./shared.js";
import { ArtifactInspectorController } from "./artifact-inspector-controller.js";
import {
  artifactPreviewSessionFailureMessage,
  artifactPreviewSessionRefetchInterval,
} from "./artifact-preview-session.js";
import { useWorkspaceArtifactRuntime } from "./workspace-artifact-runtime.js";

const ARTIFACT_INSPECTOR_HANDSHAKE_TIMEOUT_MS = 15_000;

type FeedbackCommandAttempt = {
  commandId: IdempotencyKey;
  payload: ArtifactFeedbackCommand;
  serialized: string;
};

function previewOrigin(previewUrl: string | undefined): string | undefined {
  if (previewUrl === undefined) {
    return undefined;
  }
  try {
    const parsed = new URL(previewUrl, window.location.href);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

function authoredTextLength(command: ArtifactFeedbackCommand): number {
  return (
    (command.summary?.length ?? 0) +
    command.annotations.reduce((total, annotation) => total + annotation.comment.length, 0)
  );
}

function serializedPayloadBytes(command: ArtifactFeedbackCommand): number {
  return new TextEncoder().encode(JSON.stringify(command)).byteLength;
}

export function WorkspaceArtifactsPage({ relayProjectRef }: { relayProjectRef: RelayProjectRef }) {
  const t = useUiText();

  const artifactRuntime = useWorkspaceArtifactRuntime();
  const previewVisit = useId();
  const notifications = useNotify();
  const queryClient = useQueryClient();
  const hostClient = useMemo(
    () => createHostProjectApiClientFromRelay({ ...apiOptions, relayProjectRef }),
    [relayProjectRef],
  );
  const relayClient = useMemo(() => createRelayApiClientFromRelay(apiOptions), []);
  const [previewFrame, setPreviewFrame] = useState<HTMLIFrameElement | null>(null);
  const inspectorRef = useRef<ArtifactInspectorController | null>(null);
  const feedbackCommandRef = useRef<FeedbackCommandAttempt | null>(null);
  const activationInFlightRef = useRef<string | null>(null);
  const selectionCaptureRef = useRef<string | null>(null);
  const [iframeUrl, setIframeUrl] = useState<string | undefined>(undefined);
  const [bridgeReady, setBridgeReady] = useState(false);
  const [inspectorFailure, setInspectorIssue] = useState<unknown>(undefined);
  const inspectorIssue =
    inspectorFailure === undefined ? undefined : readableError(inspectorFailure, "preview");
  const [currentDocumentUrl, setCurrentDocumentUrl] = useState<string | undefined>(undefined);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [selectedTarget, setSelectedTarget] = useState<ArtifactElementTarget | undefined>(
    undefined,
  );
  const [selectedAt, setSelectedAt] = useState<string | undefined>(undefined);
  const [comment, setComment] = useState("");

  const bootstrapQuery = useQuery({
    queryKey: queryKeys.bootstrap(relayProjectRef),
    queryFn: () => hostClient.getBootstrap(),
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
  useAppRoute(); // Re-render for result/file context changes on the same page.
  const resultParams = new URLSearchParams(window.location.search);
  const requestedResults = resultParams.getAll("result");
  const resultId =
    requestedResults.length === 0
      ? undefined
      : requestedResults.length === 1
        ? requestedResults[0] || "invalid"
        : "invalid";
  const selectedFile = resultParams.get("file") ?? undefined;
  const resultsEnabled = bootstrapQuery.data?.workspace.capabilities.completed_results_v1 === true;
  const completed = useCompletedResult(
    hostClient,
    relayProjectRef,
    resultsEnabled,
    resultId,
    selectedFile,
    "host",
    selectedFile !== undefined ||
      resultId !== undefined ||
      resultParams.get("view") === "result" ||
      artifactRuntime.artifact?.status === "not_declared",
  );
  const presentation = artifactPresentation({
    artifactStatus: artifactRuntime.artifact?.status,
    resultsEnabled,
    result: completed.result,
    resultPending: completed.query.isPending,
    resultError: completed.query.isError,
    resultRequested: resultId !== undefined,
    filesRequested:
      resultParams.get("view") !== "preview" &&
      (resultParams.get("view") === "result" || resultId !== undefined),
    ...(selectedFile === undefined ? {} : { selectedFile }),
  });
  const showResult = presentation.kind === "files";
  const setResultLocation = (show: boolean, file?: string) => {
    const query = new URLSearchParams();
    if (show) {
      query.set("view", "result");
      const id = resultId ?? completed.result?.id;
      if (id) query.set("result", id);
      if (file) query.set("file", file);
    }
    navigate(artifactsPath(relayProjectRef) + (query.size ? `?${query}` : ""));
  };
  const bootstrap = bootstrapQuery.data;
  const generatedAt = bootstrap?.generated_at ?? new Date(0).toISOString();
  const readState = readStateQuery.data ?? bootstrap?.snapshots.read_state;
  const executionStatus =
    executionStatusQuery.data ??
    bootstrap?.snapshots.execution_status ??
    fallbackExecutionStatus(generatedAt, t);
  const runActive =
    executionStatus.active_activity?.activity_kind === "run" ||
    executionStatus.active_activities?.some((activity) => activity.activity_kind === "run") ===
      true;

  const artifact = artifactRuntime.artifact;
  const readyPreviewMarker =
    artifact?.status === "declared" &&
    artifact.preview.status === "ready" &&
    artifact.preview.url !== undefined
      ? artifact.preview.url
      : null;
  const currentPreviewGeneration =
    artifact?.status === "declared" ? artifact.preview_generation : undefined;
  const previewSessionQuery = useQuery({
    // Bootstrap URLs are single-use: a new route mount must acquire a fresh session.
    queryKey: [
      ...queryKeys.artifactPreviewSession(relayProjectRef, readyPreviewMarker ?? "not-ready"),
      previewVisit,
    ],
    gcTime: 0,
    queryFn: () => relayClient.issueArtifactPreviewSession(relayProjectRef),
    enabled: readyPreviewMarker !== null,
    staleTime: Number.POSITIVE_INFINITY,
    retry: 1,
    refetchInterval: (query) => artifactPreviewSessionRefetchInterval(query.state.data),
  });
  const previewSessionResponse = previewSessionQuery.data;
  const previewSessionUrl =
    previewSessionResponse?.disposition.kind === "issued"
      ? previewSessionResponse.result?.bootstrap_url
      : undefined;
  const previewSessionError =
    previewSessionQuery.error === null
      ? artifactPreviewSessionFailureMessage(previewSessionResponse, t)
      : readableError(previewSessionQuery.error, "preview");
  const isolatedPreviewOrigin = previewOrigin(previewSessionUrl);

  useEffect(() => {
    setIframeUrl(previewSessionUrl);
  }, [previewSessionUrl]);

  const handleInspectorEvent = useCallback((event: ArtifactInspectorBridgeEvent) => {
    if (event.type === "ready") {
      setBridgeReady(true);
      setInspectorIssue(undefined);
      setCurrentDocumentUrl(event.payload.document_url);
      return;
    }
    if (event.type === "candidates") {
      setInspectorIssue(undefined);
      const controller = inspectorRef.current;
      if (controller === null) {
        setInspectorIssue(new UserActionError("artifact_inspector_unavailable"));
        return;
      }
      const captureId = event.payload.capture_id;
      selectionCaptureRef.current = captureId;
      void controller
        .confirmCandidate(captureId, event.payload.recommended_index)
        .then((target) => {
          if (selectionCaptureRef.current !== captureId) {
            return;
          }
          controller.deactivate();
          setSelectedTarget(target);
          setSelectedAt(new Date().toISOString());
          setInspectorIssue(undefined);
        })
        .catch((error) => {
          if (selectionCaptureRef.current === captureId) {
            setInspectorIssue(error);
          }
        })
        .finally(() => {
          if (selectionCaptureRef.current === captureId) {
            selectionCaptureRef.current = null;
          }
        });
      return;
    }
    if (event.type === "document_changed") {
      setCurrentDocumentUrl(event.payload.document_url);
      return;
    }
    if (event.type === "unavailable") {
      setInspectorIssue(new UserActionError("artifact_inspector_unavailable"));
    }
  }, []);

  useEffect(() => {
    setBridgeReady(false);
    setInspectorIssue(undefined);
    setCurrentDocumentUrl(undefined);
    selectionCaptureRef.current = null;
    setSelectedTarget(undefined);
    setSelectedAt(undefined);
    if (previewFrame === null || isolatedPreviewOrigin === undefined) return;
    const controller = new ArtifactInspectorController({
      iframe: previewFrame,
      targetOrigin: isolatedPreviewOrigin,
      onEvent: handleInspectorEvent,
    });
    inspectorRef.current = controller;
    try {
      controller.connect();
    } catch (error) {
      setInspectorIssue(error);
    }
    return () => {
      controller.dispose();
      if (inspectorRef.current === controller) {
        inspectorRef.current = null;
      }
    };
  }, [handleInspectorEvent, isolatedPreviewOrigin, previewFrame, currentPreviewGeneration]);

  useEffect(() => {
    if (
      previewFrame === null ||
      !artifactRuntime.feedbackEnabled ||
      isolatedPreviewOrigin === undefined ||
      bridgeReady ||
      readyPreviewMarker === null
    ) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      setInspectorIssue(
        (current: unknown) => current ?? new UserActionError("artifact_inspector_unavailable"),
      );
    }, ARTIFACT_INSPECTOR_HANDSHAKE_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [
    artifactRuntime.feedbackEnabled,
    bridgeReady,
    isolatedPreviewOrigin,
    readyPreviewMarker,
    previewFrame,
  ]);

  useEffect(() => {
    if (!artifactRuntime.feedbackDraftStale) {
      return;
    }
    try {
      inspectorRef.current?.deactivate();
      inspectorRef.current?.clearHighlight();
    } catch {
      // A generation transition can invalidate the channel before React observes the projection.
    }
    selectionCaptureRef.current = null;
    setSelectedTarget(undefined);
    setSelectedAt(undefined);
  }, [artifactRuntime.feedbackDraftStale]);

  const connectInspector = useCallback(() => {
    selectionCaptureRef.current = null;
    setSelectedTarget(undefined);
    setSelectedAt(undefined);
    setFeedbackOpen(false);
    setComment("");
    setBridgeReady(false);
    setCurrentDocumentUrl(undefined);
    try {
      inspectorRef.current?.connect();
    } catch (error) {
      setInspectorIssue(error);
    }
  }, []);

  const startSelecting = useCallback(() => {
    setInspectorIssue(undefined);
    selectionCaptureRef.current = null;
    setSelectedTarget(undefined);
    setSelectedAt(undefined);
    try {
      inspectorRef.current?.clearHighlight();
      inspectorRef.current?.activate();
    } catch (error) {
      setInspectorIssue(error);
    }
  }, []);

  const closeFeedback = useCallback(() => {
    try {
      inspectorRef.current?.deactivate();
      inspectorRef.current?.clearHighlight();
    } catch {
      // The draft is parent-owned; losing a document channel must not discard confirmed notes.
    }
    setFeedbackOpen(false);
    selectionCaptureRef.current = null;
    setSelectedTarget(undefined);
    setSelectedAt(undefined);
    setComment("");
  }, []);

  useEffect(() => {
    if (showResult || previewFrame === null) closeFeedback();
  }, [showResult, previewFrame, closeFeedback]);

  const cancelSelection = useCallback(() => {
    selectionCaptureRef.current = null;
    setSelectedTarget(undefined);
    setSelectedAt(undefined);
    setComment("");
    setInspectorIssue(undefined);
    try {
      inspectorRef.current?.clearHighlight();
      inspectorRef.current?.activate();
    } catch (error) {
      setInspectorIssue(error);
    }
  }, []);

  const openFeedback = useCallback(() => {
    if (currentPreviewGeneration === undefined || !bridgeReady) {
      return;
    }
    const draft = artifactRuntime.feedbackDraft;
    setFeedbackOpen(true);
    if (draft !== null && draft.previewGeneration !== currentPreviewGeneration) {
      return;
    }
    artifactRuntime.beginFeedbackDraft(currentPreviewGeneration);
    startSelecting();
  }, [artifactRuntime, bridgeReady, currentPreviewGeneration, startSelecting]);

  const draft = artifactRuntime.feedbackDraft;
  const feedbackCommand =
    draft === null
      ? null
      : ({
          expected_preview_generation: draft.previewGeneration,
          annotations: draft.annotations.map((annotation) => ({
            document_url: annotation.document_url,
            comment: annotation.comment.trim(),
            target: annotation.target,
          })),
        } satisfies ArtifactFeedbackCommand);
  const feedbackTextTooLong =
    feedbackCommand !== null &&
    authoredTextLength(feedbackCommand) > ARTIFACT_FEEDBACK_MAX_AUTHORED_TEXT_LENGTH;
  const feedbackPayloadTooLarge =
    feedbackCommand !== null &&
    serializedPayloadBytes(feedbackCommand) > ARTIFACT_FEEDBACK_MAX_SERIALIZED_BYTES;

  const sendFeedbackMutation = useMutation({
    mutationFn: (attempt: FeedbackCommandAttempt) =>
      hostClient.sendMainChatMessage(
        { artifact_feedback: attempt.payload },
        { commandId: attempt.commandId },
      ),
    onSuccess: (response) => {
      if (response.disposition.kind === "created") {
        feedbackCommandRef.current = null;
        artifactRuntime.clearFeedbackDraft();
        closeFeedback();
        invalidateHostQueries(queryClient, relayProjectRef, response.invalidates);
        notifications.notify({
          tone: "success",
          title: t("Artifact feedback sent"),
          titleCopy: { source: "Artifact feedback sent" },
        });
        const messageId = response.result?.message.id;
        navigate(
          messageId === undefined
            ? workspacePath(relayProjectRef)
            : workspaceChatMessagePath(relayProjectRef, messageId),
        );
        return;
      }
      if (response.disposition.kind === "artifact_changed") {
        notifications.notify({
          tone: "warning",
          title: t("Artifact changed"),
          titleCopy: { source: "Artifact changed" },
          message: t("Start a new feedback batch from the current preview."),
          messageCopy: { source: "Start a new feedback batch from the current preview." },
        });
      } else if (response.disposition.kind === "artifact_unavailable") {
        notifications.notify({
          tone: "warning",
          title: t("Artifact unavailable"),
          titleCopy: { source: "Artifact unavailable" },
          message: t("The feedback draft was kept in this tab."),
          messageCopy: { source: "The feedback draft was kept in this tab." },
        });
      } else {
        notifications.notify({
          tone: "error",
          title: t("Feedback send could not be confirmed"),
          titleCopy: { source: "Feedback send could not be confirmed" },
        });
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.artifacts(relayProjectRef) });
    },
    onError: (error) => {
      notifications.notify({
        tone: "error",
        title: t("Artifact feedback send failed"),
        titleCopy: { source: "Artifact feedback send failed" },
        failure: actionFailureDetails(error, "preview"),
      });
    },
  });

  const sendFeedback = useCallback(() => {
    if (
      feedbackCommand === null ||
      feedbackCommand.annotations.length === 0 ||
      artifactRuntime.feedbackDraftStale ||
      feedbackTextTooLong ||
      feedbackPayloadTooLarge ||
      sendFeedbackMutation.isPending
    ) {
      return;
    }
    const serialized = JSON.stringify(feedbackCommand);
    const attempt =
      feedbackCommandRef.current?.serialized === serialized
        ? feedbackCommandRef.current
        : { commandId: createIdempotencyKey(), payload: feedbackCommand, serialized };
    feedbackCommandRef.current = attempt;
    sendFeedbackMutation.mutate(attempt);
  }, [
    artifactRuntime.feedbackDraftStale,
    feedbackCommand,
    feedbackPayloadTooLarge,
    feedbackTextTooLong,
    sendFeedbackMutation,
  ]);

  useEffect(() => {
    const activation = artifactRuntime.pendingActivation;
    if (activation === null) {
      activationInFlightRef.current = null;
      return;
    }
    const activationKey = `${activation.messageId}:${activation.annotationIndex}`;
    if (
      currentPreviewGeneration === undefined ||
      artifact?.status !== "declared" ||
      artifact.preview.status !== "ready" ||
      activation.previewGeneration !== currentPreviewGeneration
    ) {
      notifications.notify({
        tone: "warning",
        title: t("Artifact feedback is from an earlier preview"),
        titleCopy: { source: "Artifact feedback is from an earlier preview" },
      });
      artifactRuntime.clearFeedbackActivation();
      return;
    }
    if (!bridgeReady || isolatedPreviewOrigin === undefined || currentDocumentUrl === undefined) {
      if (inspectorIssue !== undefined) {
        notifications.notify({
          tone: "warning",
          title: t("Artifact element could not be located"),
          titleCopy: { source: "Artifact element could not be located" },
          message: inspectorIssue,
        });
        artifactRuntime.clearFeedbackActivation();
      }
      return;
    }
    if (currentDocumentUrl !== activation.documentUrl) {
      const destination = new URL(activation.documentUrl, isolatedPreviewOrigin).toString();
      if (iframeUrl !== destination) {
        setBridgeReady(false);
        setIframeUrl(destination);
      }
      return;
    }
    const controller = inspectorRef.current;
    if (controller === null || activationInFlightRef.current === activationKey) {
      return;
    }
    activationInFlightRef.current = activationKey;
    void controller
      .resolve(activation.target)
      .then((status) => {
        if (status === "exact") {
          notifications.notify({
            tone: "success",
            title: t("Artifact element highlighted"),
            titleCopy: { source: "Artifact element highlighted" },
          });
        } else if (status === "context_only") {
          notifications.notify({
            tone: "warning",
            title: t("Only the surrounding context is still visible"),
            titleCopy: { source: "Only the surrounding context is still visible" },
          });
        } else if (status === "ambiguous") {
          notifications.notify({
            tone: "warning",
            title: t("The element is no longer unique in this preview"),
            titleCopy: { source: "The element is no longer unique in this preview" },
          });
        } else {
          notifications.notify({
            tone: "warning",
            title: t("The element is not currently visible"),
            titleCopy: { source: "The element is not currently visible" },
          });
        }
      })
      .catch((error) => {
        notifications.notify({
          tone: "warning",
          title: t("Artifact element could not be located"),
          titleCopy: { source: "Artifact element could not be located" },
          failure: actionFailureDetails(error, "preview"),
        });
      })
      .finally(() => {
        activationInFlightRef.current = null;
        artifactRuntime.clearFeedbackActivation();
      });
  }, [
    artifact,
    artifactRuntime,
    bridgeReady,
    currentDocumentUrl,
    currentPreviewGeneration,
    iframeUrl,
    inspectorIssue,
    isolatedPreviewOrigin,
    notifications,
  ]);

  const effectivePreviewUrl = iframeUrl ?? previewSessionUrl;
  const panelState = mapArtifactPanelState(
    artifact,
    {
      ...(effectivePreviewUrl === undefined ? {} : { previewUrl: effectivePreviewUrl }),
      pending:
        readyPreviewMarker !== null &&
        effectivePreviewUrl === undefined &&
        previewSessionError === undefined,
      ...(previewSessionError === undefined ? {} : { errorMessage: previewSessionError }),
    },
    { runActive },
    t,
  );
  const hasArtifactData = artifact !== undefined;
  const unavailable =
    !hasArtifactData && (bootstrapQuery.error !== null || artifactRuntime.unavailable);
  const feedbackSupported = artifactRuntime.feedbackEnabled;
  const feedbackReady =
    feedbackSupported &&
    bridgeReady &&
    panelState.status === "declared" &&
    panelState.previewStatus === "ready";
  const draftAnnotations =
    draft?.annotations.map((annotation) => ({
      key: annotation.key,
      documentUrl: annotation.document_url,
      comment: annotation.comment,
      time: formatTimelineDateTime(annotation.createdAt, t),
      target: mapArtifactElementSummary(annotation.target.snapshot),
    })) ?? [];
  const submitDisabledReason = artifactRuntime.feedbackDraftStale
    ? t("Start over from the current Artifact before submitting.")
    : draftAnnotations.length === 0
      ? t("Add at least one comment before submitting.")
      : feedbackTextTooLong
        ? t("Shorten these comments before submitting.")
        : feedbackPayloadTooLarge
          ? t("Remove some comments before submitting this batch.")
          : undefined;
  const canSubmit = submitDisabledReason === undefined && !sendFeedbackMutation.isPending;

  return (
    <WorkspaceArtifactsPageView
      showResult={showResult}
      hasWeb={presentation.hasWeb}
      onShowResult={(show) => {
        if (feedbackOpen) closeFeedback();
        setResultLocation(show);
      }}
      {...(resultsEnabled
        ? {
            resultView: {
              ...completed.view,
              onSelect: (path: string) => setResultLocation(true, path),
            },
          }
        : {})}
      statusShortcuts={mapExecutionStatusShortcuts(executionStatus, t)}
      unread={unreadFromReadState(readState)}
      state={panelState}
      loading={!hasArtifactData && (bootstrapQuery.isLoading || artifactRuntime.loading)}
      unavailable={unavailable}
      iframeRef={setPreviewFrame}
      onPreviewLoad={connectInspector}
      {...(bootstrap?.session.account === undefined
        ? {}
        : {
            feedback: {
              supported: feedbackSupported,
              ready: feedbackReady,
              open: feedbackOpen,
              canSubmit,
              submitPending: sendFeedbackMutation.isPending,
              ...(submitDisabledReason === undefined ? {} : { submitDisabledReason }),
              ...(inspectorIssue === undefined ? {} : { unavailableReason: inspectorIssue }),
              author: {
                displayName: bootstrap.session.account.display_name,
                avatar: bootstrap.session.account.avatar,
              },
              onOpen: openFeedback,
              onClose: closeFeedback,
              onSubmit: sendFeedback,
              rail: {
                comment,
                annotations: draftAnnotations,
                ...(selectedTarget === undefined
                  ? {}
                  : { selectedTarget: mapArtifactElementSummary(selectedTarget.snapshot) }),
                ...(selectedAt === undefined
                  ? {}
                  : { selectedTime: formatTimelineDateTime(selectedAt, t) }),
                stale: artifactRuntime.feedbackDraftStale,
                ...(inspectorIssue === undefined
                  ? {}
                  : { bridgeUnavailableReason: inspectorIssue }),
                ...(feedbackTextTooLong || feedbackPayloadTooLarge
                  ? {
                      sendDisabledReason: feedbackTextTooLong
                        ? t("Shorten these comments before submitting.")
                        : t("Remove some comments before submitting this batch."),
                    }
                  : {}),
                onCommentChange: (value) => {
                  feedbackCommandRef.current = null;
                  setComment(value);
                },
                onCancelSelection: cancelSelection,
                onAddAnnotation: () => {
                  if (
                    selectedTarget === undefined ||
                    currentDocumentUrl === undefined ||
                    comment.trim().length === 0
                  ) {
                    return;
                  }
                  feedbackCommandRef.current = null;
                  artifactRuntime.addFeedbackAnnotation({
                    document_url: currentDocumentUrl,
                    comment: comment.trim(),
                    target: selectedTarget,
                    createdAt: selectedAt ?? new Date().toISOString(),
                  });
                  try {
                    inspectorRef.current?.activate();
                  } catch (error) {
                    setInspectorIssue(error);
                  }
                  setSelectedTarget(undefined);
                  setSelectedAt(undefined);
                  setComment("");
                },
                onRemoveAnnotation: (index) => {
                  feedbackCommandRef.current = null;
                  artifactRuntime.removeFeedbackAnnotation(index);
                },
                onReset: () => {
                  feedbackCommandRef.current = null;
                  artifactRuntime.clearFeedbackDraft();
                  if (currentPreviewGeneration !== undefined) {
                    artifactRuntime.beginFeedbackDraft(currentPreviewGeneration);
                    startSelecting();
                  }
                },
              },
            },
          })}
      onOpenProjectCenter={() => navigate("/projects")}
      onOpenChat={() => navigate(workspacePath(relayProjectRef))}
      onOpenWorklist={() => navigate(worklistPath(relayProjectRef))}
      onOpenReferences={() => navigate(referencesPath(relayProjectRef))}
      onOpenSkills={() => navigate(skillsPath(relayProjectRef))}
      onOpenTimeline={() => navigate(timelinePath(relayProjectRef))}
      onOpenSettings={() => navigate(settingsPath(relayProjectRef))}
      onActivateStatusShortcut={(shortcut) =>
        navigateToStatusShortcutTarget(relayProjectRef, shortcut)
      }
    />
  );
}
