import { artifactPresentation } from "./artifact-presentation.js";
import { useUiText, ArtifactFilesView } from "@tutti/ui";
import { useCompletedResult } from "./completed-result.js";
import { useFeishuResultLocation } from "./feishu-result-location.js";
import { FailureAccessContext } from "@tutti/ui";
import {
  Component,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  bootstrapFeishuPlatformSession,
  consumeFeishuBrowserHandoff,
  createFeishuBrowserHandoff,
  createFeishuProjectClient,
  exchangeFeishuPlatformSession,
  feishuProjectPath,
  getCurrentFeishuPlatformSession,
  isUnauthorized,
  type WorkspaceEventsConnection,
} from "@tutti/api-client";
import type {
  ApprovalRequestId,
  ClarificationRoundRef,
  RelayProjectRef,
  TaskId,
} from "@tutti/shared/ids";
import type { FeishuRequestDiagnostics } from "@tutti/shared/utils";
import type { EmbeddedProjectTab } from "@tutti/ui";

import { DocumentTitle } from "../document-title.js";
import {
  flattenWorklist,
  mapActiveApproval,
  mapActiveClarification,
  mapArtifactPanelState,
  mapMessage,
  mapFeishuProjectStatus,
  mapScratchpad,
  mapWorklistPage,
  mapWorklistTaskDetail,
} from "../ui/mappers/index.js";
import { FeishuProjectPageView } from "../ui/pages/index.js";
import { useNotify } from "../notifications.js";
import {
  createFeishuRequestDiagnostics,
  FeishuProjectOpenError,
  feishuProjectDiagnosticView,
  feishuProjectFailureDetails,
  withFeishuActionDiagnostics,
  type FeishuProjectDiagnosticStage,
  type FeishuProjectDiagnosticView,
} from "./feishu-diagnostics.js";
import { authorizeFeishuH5 } from "./feishu-h5-auth.js";
import { ensureFeishuDocumentAuthorization } from "./feishu-document-authorization.js";
import { FeishuSupportingReads } from "./feishu-supporting-reads.js";
import { useFeishuScratchpadSubmit } from "./feishu-scratchpad-submit.js";
import { useTaskRetry } from "./task-retry.js";
import { FeishuMaterialAccessEntry, readMaterialAccessRequest } from "./feishu-material-access.js";
import {
  feishuProjectReturnPath,
  materialAccessReturnTab,
  rememberFeishuProjectTab,
} from "./feishu-project-navigation.js";
import {
  artifactPreviewSessionFailureMessage,
  artifactPreviewSessionRefetchInterval,
  artifactPreviewSessionUrl,
} from "./artifact-preview-session.js";
import {
  clearFeishuBrowserHandoffFragment,
  clearFeishuArtifactBrowserIntent,
  createFeishuSystemBrowserUrl,
  openFeishuSystemBrowserWindow,
  readFeishuBrowserEntry,
  readFeishuArtifactBrowserIntent,
  type FeishuBrowserEntry,
} from "./feishu-browser-handoff.js";
import {
  feishuProjectQueryKeys,
  invalidateFeishuProjectQueries,
  invalidateFeishuProjectRoot,
  shouldRunFeishuFocusFallback,
} from "./feishu-project-events.js";
import { startWorkspaceArtifactPreviewLeaseLoop } from "./workspace-artifact-runtime.js";
import { emptyScratchpad, fallbackExecutionStatus, readableError, relayBaseUrl } from "./shared.js";
import { feishuApiOptions as apiOptions } from "./feishu-api.js";

type FeishuSessionState =
  | { kind: "loading" }
  | ({ kind: "error" } & FeishuProjectDiagnosticView)
  | { kind: "ready" };

type FeishuEventStreamSeed = {
  relayProjectRef: RelayProjectRef;
  cursor: string;
};

export function LegacyFeishuProjectRedirect({
  relayProjectRef,
}: {
  relayProjectRef: RelayProjectRef;
}) {
  useEffect(() => {
    window.location.replace(feishuProjectPath(relayProjectRef));
  }, [relayProjectRef]);

  return null;
}

async function ensureFeishuPlatformSession(
  relayProjectRef: RelayProjectRef,
  signal: AbortSignal,
  diagnostics: FeishuRequestDiagnostics,
  systemBrowser = false,
): Promise<void> {
  let currentSessionError: unknown;
  try {
    await getCurrentFeishuPlatformSession(apiOptions, relayProjectRef, { signal, diagnostics });
    return;
  } catch (error) {
    if (!isUnauthorized(error)) {
      throw new FeishuProjectOpenError("session_current", error, diagnostics);
    }
    currentSessionError = error;
  }

  if (systemBrowser) {
    throw new FeishuProjectOpenError("browser_session_restore", currentSessionError, diagnostics);
  }

  let bootstrap;
  try {
    bootstrap = await bootstrapFeishuPlatformSession(apiOptions, relayProjectRef, {
      signal,
      diagnostics,
    });
  } catch (error) {
    throw new FeishuProjectOpenError("authorization_bootstrap", error, diagnostics);
  }
  let authorizationCode: string;
  try {
    authorizationCode = await authorizeFeishuH5({
      appId: bootstrap.app_id,
      state: bootstrap.state,
    });
  } catch (error) {
    throw new FeishuProjectOpenError("h5_request_access", error, diagnostics);
  }
  try {
    await exchangeFeishuPlatformSession(
      apiOptions,
      {
        relayProjectRef,
        state: bootstrap.state,
        authorizationCode,
      },
      { signal, diagnostics },
    );
  } catch (error) {
    throw new FeishuProjectOpenError("authorization_exchange", error, diagnostics);
  }
}

async function restoreFeishuBrowserHandoff(
  relayProjectRef: RelayProjectRef,
  handoffToken: string,
  diagnostics: FeishuRequestDiagnostics,
): Promise<void> {
  try {
    await consumeFeishuBrowserHandoff(
      apiOptions,
      { relayProjectRef, handoffToken },
      { diagnostics },
    );
  } catch (error) {
    try {
      await getCurrentFeishuPlatformSession(apiOptions, relayProjectRef, { diagnostics });
      return;
    } catch {
      throw new FeishuProjectOpenError("browser_handoff_consume", error, diagnostics);
    }
  }
}

async function readFeishuHostProjection<T>(
  stage: FeishuProjectDiagnosticStage,
  diagnostics: FeishuRequestDiagnostics,
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    throw new FeishuProjectOpenError(stage, error, diagnostics);
  }
}

function FeishuArtifactPresentationController({
  relayProjectRef,
  diagnostics,
  browserEntry,
}: {
  relayProjectRef: RelayProjectRef;
  diagnostics: FeishuRequestDiagnostics;
  browserEntry: FeishuBrowserEntry;
}) {
  const t = useUiText();
  const resultLocation = useFeishuResultLocation();
  const resultRequested = resultLocation.mode === "result" || resultLocation.resultId !== undefined;

  const client = useMemo(
    () => createFeishuProjectClient(apiOptions, relayProjectRef),
    [relayProjectRef],
  );
  const [sessionState, setSessionState] = useState<FeishuSessionState>({ kind: "loading" });
  const browserRestorePromiseRef = useRef<Promise<void> | null>(null);
  const browserHandoffRestoredRef = useRef(false);
  const artifactPresentationNavigatedRef = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    const prepareSession = () => {
      if (browserEntry.handoffToken !== undefined && !browserHandoffRestoredRef.current) {
        browserRestorePromiseRef.current ??= restoreFeishuBrowserHandoff(
          relayProjectRef,
          browserEntry.handoffToken,
          diagnostics,
        );
        return browserRestorePromiseRef.current.then(() => {
          browserHandoffRestoredRef.current = true;
        });
      }
      return ensureFeishuPlatformSession(relayProjectRef, controller.signal, diagnostics, true);
    };

    setSessionState({ kind: "loading" });
    void prepareSession()
      .then(() => {
        if (!controller.signal.aborted) {
          setSessionState({ kind: "ready" });
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setSessionState({
            kind: "error",
            ...feishuProjectDiagnosticView(error, diagnostics, t),
          });
        }
      });
    return () => controller.abort();
  }, [browserEntry.handoffToken, diagnostics, relayProjectRef]);

  const sessionReady = sessionState.kind === "ready";
  const completed = useCompletedResult(
    client,
    relayProjectRef,
    sessionReady && resultRequested,
    resultLocation.resultId,
    resultLocation.file,
    "feishu-project",
  );
  const artifactsQuery = useQuery({
    queryKey: feishuProjectQueryKeys.artifacts(relayProjectRef),
    queryFn: ({ signal }) =>
      readFeishuHostProjection("artifacts", diagnostics, () =>
        client.getArtifacts({ signal, diagnostics }),
      ),
    enabled: sessionReady,
  });
  const artifact = artifactsQuery.data?.artifact;
  const resultPresentation =
    artifactPresentation({
      artifactStatus: artifact?.status,
      resultsEnabled: resultRequested,
      result: completed.result,
      resultPending: completed.query.isPending,
      resultError: completed.query.isError,
      resultRequested,
      filesRequested: resultRequested,
      ...(resultLocation.file === undefined ? {} : { selectedFile: resultLocation.file }),
    }).kind === "files";
  const artifactDeclared = artifact?.status === "declared";
  useEffect(() => {
    if (!sessionReady || !artifactDeclared) {
      return undefined;
    }
    return startWorkspaceArtifactPreviewLeaseLoop({
      renew: () => client.renewArtifactPreviewLease({ diagnostics }),
      onInitialRenewed: () => {
        void artifactsQuery.refetch();
      },
    });
  }, [artifactDeclared, artifactsQuery.refetch, client, diagnostics, sessionReady]);

  const readyArtifactPreviewMarker =
    artifact?.status === "declared" &&
    artifact.preview.status === "ready" &&
    artifact.preview.url !== undefined
      ? `${artifact.preview_generation}:${artifact.preview.url}`
      : null;
  const previewVisit = useId();
  const artifactPreviewSessionQuery = useQuery({
    queryKey: [
      ...feishuProjectQueryKeys.artifactPreviewSession(
        relayProjectRef,
        readyArtifactPreviewMarker ?? "not-ready",
      ),
      previewVisit,
    ],
    gcTime: 0,
    queryFn: () =>
      readFeishuHostProjection("artifact_preview_session", diagnostics, () =>
        client.issueArtifactPreviewSession(undefined, undefined, { diagnostics }),
      ),
    enabled: sessionReady && !resultPresentation && readyArtifactPreviewMarker !== null,
    staleTime: Number.POSITIVE_INFINITY,
    retry: 1,
    refetchInterval: (query) => artifactPreviewSessionRefetchInterval(query.state.data),
  });
  const artifactPreviewSessionResponse = artifactPreviewSessionQuery.data;
  const artifactPreviewSessionError =
    artifactPreviewSessionQuery.error === null
      ? artifactPreviewSessionFailureMessage(artifactPreviewSessionResponse, t)
      : t("{0} Diagnostic ID: {1}", {
          "0": readableError(artifactPreviewSessionQuery.error, "preview"),
          "1": diagnostics.diagnosticId,
        });
  const artifactPreviewUrl = artifactPreviewSessionUrl(artifactPreviewSessionResponse);

  useEffect(() => {
    if (
      resultPresentation ||
      artifactPreviewUrl === undefined ||
      artifactPresentationNavigatedRef.current
    ) {
      return;
    }
    artifactPresentationNavigatedRef.current = true;
    window.location.replace(artifactPreviewUrl);
  }, [artifactPreviewUrl, resultPresentation]);

  if (resultPresentation)
    return (
      <main className="completed-result-browser">
        <ArtifactFilesView
          {...completed.view}
          loading={sessionState.kind === "loading" || completed.query.isLoading}
          {...(sessionState.kind === "error"
            ? {
                error: t("Open this result from the Feishu project again to restore access."),
                onRetry: () => window.location.reload(),
              }
            : {})}
          onSelect={(path) => resultLocation.select(true, completed.result?.id, path)}
        />
      </main>
    );

  const unavailable =
    sessionState.kind === "error" ||
    artifactsQuery.error !== null ||
    artifactPreviewSessionQuery.error !== null ||
    artifactPreviewSessionError !== undefined ||
    (artifactsQuery.isFetched && readyArtifactPreviewMarker === null);
  return unavailable ? <main role="status">{t("Artifact preview is unavailable.")}</main> : null;
}

function FeishuProjectPageController({
  relayProjectRef,
  diagnostics,
  onDiagnosticsChange,
  initialTab,
  authorizeDocument,
  openArtifactInBrowser,
}: {
  relayProjectRef: RelayProjectRef;
  diagnostics: FeishuRequestDiagnostics;
  onDiagnosticsChange: (diagnostics: FeishuRequestDiagnostics) => void;
  initialTab: EmbeddedProjectTab;
  authorizeDocument: boolean;
  openArtifactInBrowser: boolean;
}) {
  const t = useUiText();
  const resultLocation = useFeishuResultLocation();

  const client = useMemo(
    () => createFeishuProjectClient(apiOptions, relayProjectRef),
    [relayProjectRef],
  );
  const queryClient = useQueryClient();
  const notifications = useNotify();
  const [sessionState, setSessionState] = useState<FeishuSessionState>({ kind: "loading" });
  const [activeTab, setActiveTab] = useState<EmbeddedProjectTab>(initialTab);
  useEffect(() => {
    rememberFeishuProjectTab(relayProjectRef, activeTab);
  }, [relayProjectRef, activeTab]);
  const [selectedTaskId, setSelectedTaskId] = useState<TaskId | undefined>();
  const [roundDraft, setRoundDraft] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState<FeishuProjectDiagnosticView | undefined>();
  const [browserFallbackUrl, setBrowserFallbackUrl] = useState<string | undefined>();
  const [browserMenuPending, setBrowserMenuPending] = useState(openArtifactInBrowser);
  const [browserMenuTimedOut, setBrowserMenuTimedOut] = useState(false);
  const browserMenuConsumedRef = useRef(false);
  const [eventStreamSeed, setEventStreamSeed] = useState<FeishuEventStreamSeed>();
  const [eventStreamAttempt, setEventStreamAttempt] = useState(0);
  const refreshControllerRef = useRef<AbortController | null>(null);
  const eventStreamRef = useRef<WorkspaceEventsConnection | null>(null);
  const focusFallbackAtRef = useRef(0);
  const diagnosticsRef = useRef(diagnostics);
  const documentAuthorizationStartedRef = useRef(false);

  const prepareSession = (signal: AbortSignal, attemptDiagnostics: FeishuRequestDiagnostics) =>
    ensureFeishuPlatformSession(relayProjectRef, signal, attemptDiagnostics);

  useEffect(() => {
    const controller = new AbortController();
    setSessionState({ kind: "loading" });
    setRefreshMessage(undefined);
    const attemptDiagnostics = diagnosticsRef.current;
    void prepareSession(controller.signal, attemptDiagnostics)
      .then(() => {
        if (!controller.signal.aborted) {
          setSessionState({ kind: "ready" });
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setSessionState({
            kind: "error",
            ...feishuProjectDiagnosticView(error, attemptDiagnostics, t),
          });
        }
      });
    return () => controller.abort();
  }, [relayProjectRef]);

  useEffect(
    () => () => {
      refreshControllerRef.current?.abort();
    },
    [],
  );

  const sessionReady = sessionState.kind === "ready";
  useEffect(() => {
    if (!sessionReady || !authorizeDocument || documentAuthorizationStartedRef.current) {
      return;
    }
    documentAuthorizationStartedRef.current = true;
    const attemptDiagnostics = diagnosticsRef.current;
    const noticeId = notifications.notify({
      tone: "loading",
      title: t("Authorizing Feishu Docs"),
      titleCopy: { source: "Authorizing Feishu Docs" },
    });
    void ensureFeishuDocumentAuthorization(relayProjectRef, attemptDiagnostics)
      .then(() => {
        const url = new URL(window.location.href);
        url.searchParams.delete("authorize");
        window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
        notifications.update(noticeId, {
          tone: "success",
          title: t("Feishu Docs authorized"),
          titleCopy: { source: "Feishu Docs authorized" },
          message: t("Document access is ready. Retry the question or task that needed access."),
          messageCopy: {
            source: "Document access is ready. Retry the question or task that needed access.",
          },
        });
      })
      .catch((error: unknown) => {
        notifications.update(noticeId, {
          tone: "error",
          title: t("Feishu Docs authorization failed"),
          titleCopy: { source: "Feishu Docs authorization failed" },
          failure: feishuProjectFailureDetails(error, attemptDiagnostics),
        });
      });
  }, [authorizeDocument, notifications, relayProjectRef, sessionReady]);
  const bootstrapQuery = useQuery({
    queryKey: feishuProjectQueryKeys.bootstrap(relayProjectRef),
    queryFn: ({ signal }) =>
      readFeishuHostProjection("host_bootstrap", diagnosticsRef.current, () =>
        client.getBootstrap({ signal, diagnostics: diagnosticsRef.current }),
      ),
    enabled: sessionReady,
  });
  const eventStreamSupported = bootstrapQuery.data?.workspace.capabilities.sse === true;

  useEffect(() => {
    if (!sessionReady || !eventStreamSupported || bootstrapQuery.data === undefined) {
      return;
    }
    setEventStreamSeed((current) =>
      current?.relayProjectRef === relayProjectRef
        ? current
        : { relayProjectRef, cursor: bootstrapQuery.data.event_cursor },
    );
  }, [bootstrapQuery.data, eventStreamSupported, relayProjectRef, sessionReady]);

  useEffect(() => {
    if (
      !sessionReady ||
      !eventStreamSupported ||
      eventStreamSeed?.relayProjectRef !== relayProjectRef
    ) {
      return;
    }

    let connection: WorkspaceEventsConnection;
    try {
      connection = client.connectEvents({
        after: eventStreamSeed.cursor,
        onReady: (event) => {
          if (event.payload.replay.status === "missed") {
            invalidateFeishuProjectRoot(queryClient, relayProjectRef);
          }
        },
        onInvalidate: (invalidates) => {
          invalidateFeishuProjectQueries(queryClient, relayProjectRef, invalidates);
        },
      });
    } catch {
      eventStreamRef.current = null;
      return;
    }
    eventStreamRef.current = connection;

    return () => {
      if (eventStreamRef.current === connection) {
        eventStreamRef.current = null;
      }
      connection.close();
    };
  }, [
    client,
    eventStreamSeed,
    eventStreamAttempt,
    eventStreamSupported,
    queryClient,
    relayProjectRef,
    sessionReady,
  ]);

  useEffect(() => {
    const runFallback = () => {
      const nowMs = Date.now();
      const connection = eventStreamRef.current;
      if (
        !shouldRunFeishuFocusFallback({
          streamStatus: connection?.status(),
          nowMs,
          lastRefreshAtMs: focusFallbackAtRef.current,
        })
      ) {
        return;
      }
      focusFallbackAtRef.current = nowMs;
      invalidateFeishuProjectRoot(queryClient, relayProjectRef);
      if (connection === null) {
        setEventStreamAttempt((attempt) => attempt + 1);
      } else {
        connection.retryNow();
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState !== "hidden") {
        runFallback();
      }
    };
    window.addEventListener("focus", runFallback);
    window.addEventListener("online", runFallback);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("focus", runFallback);
      window.removeEventListener("online", runFallback);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [queryClient, relayProjectRef]);

  const scratchpadQuery = useQuery({
    queryKey: feishuProjectQueryKeys.scratchpad(relayProjectRef),
    queryFn: ({ signal }) =>
      readFeishuHostProjection("scratchpad", diagnosticsRef.current, () =>
        client.getScratchpad({ signal, diagnostics: diagnosticsRef.current }),
      ),
    enabled: sessionReady,
  });
  const worklistQuery = useQuery({
    queryKey: feishuProjectQueryKeys.worklist(relayProjectRef),
    queryFn: ({ signal }) =>
      readFeishuHostProjection("worklist", diagnosticsRef.current, () =>
        client.getWorklist({ signal, diagnostics: diagnosticsRef.current }),
      ),
    enabled: sessionReady,
  });
  const executionStatusQuery = useQuery({
    queryKey: feishuProjectQueryKeys.executionStatus(relayProjectRef),
    queryFn: ({ signal }) =>
      readFeishuHostProjection("execution_status", diagnosticsRef.current, () =>
        client.getExecutionStatus({ signal, diagnostics: diagnosticsRef.current }),
      ),
    enabled: sessionReady,
  });
  const artifactsQuery = useQuery({
    queryKey: feishuProjectQueryKeys.artifacts(relayProjectRef),
    queryFn: ({ signal }) =>
      readFeishuHostProjection("artifacts", diagnosticsRef.current, () =>
        client.getArtifacts({ signal, diagnostics: diagnosticsRef.current }),
      ),
    enabled: sessionReady,
    // Only an explicit menu click gets a bounded preview-start wait; ordinary tabs use SSE.
    refetchInterval: browserMenuPending && activeTab === "artifacts" ? 1500 : false,
  });
  const resultsEnabled = bootstrapQuery.data?.workspace.capabilities.completed_results_v1 === true;
  const completed = useCompletedResult(
    client,
    relayProjectRef,
    sessionReady && resultsEnabled && activeTab === "artifacts",
    resultLocation.resultId,
    resultLocation.file,
    "feishu-project",
    resultLocation.file !== undefined ||
      resultLocation.mode === "result" ||
      artifactsQuery.data?.artifact.status === "not_declared",
  );
  const presentation = artifactPresentation({
    artifactStatus: artifactsQuery.data?.artifact.status,
    resultsEnabled,
    result: completed.result,
    resultPending: completed.query.isPending,
    resultError: completed.query.isError,
    resultRequested: resultLocation.resultId !== undefined,
    filesRequested: resultLocation.mode === "result",
    ...(resultLocation.file === undefined ? {} : { selectedFile: resultLocation.file }),
  });
  const showResult = presentation.kind === "files";
  const activeClarificationQuery = useQuery({
    queryKey: feishuProjectQueryKeys.activeClarification(relayProjectRef),
    queryFn: ({ signal }) =>
      readFeishuHostProjection("clarification_active", diagnosticsRef.current, () =>
        client.getActiveClarification({ signal, diagnostics: diagnosticsRef.current }),
      ),
    enabled: sessionReady,
  });
  const activeApprovalQuery = useQuery({
    queryKey: feishuProjectQueryKeys.activeApproval(relayProjectRef),
    queryFn: ({ signal }) =>
      readFeishuHostProjection("approval_active", diagnosticsRef.current, () =>
        client.getActiveApproval({ signal, diagnostics: diagnosticsRef.current }),
      ),
    enabled: sessionReady,
  });
  const activeClarification =
    activeClarificationQuery.data ??
    bootstrapQuery.data?.snapshots.active_clarification ??
    ({ state: "none" } as const);
  const activeRoundId =
    activeClarification.state === "active" ? activeClarification.round.id : undefined;
  const clarificationMessagesQuery = useQuery({
    queryKey: feishuProjectQueryKeys.clarificationMessages(
      relayProjectRef,
      activeRoundId ?? "none",
    ),
    queryFn: ({ signal }) =>
      readFeishuHostProjection("clarification_messages", diagnosticsRef.current, () =>
        client.getClarificationRoundMessages(activeRoundId as ClarificationRoundRef, {
          signal,
          diagnostics: diagnosticsRef.current,
        }),
      ),
    enabled: sessionReady && activeRoundId !== undefined,
  });
  const activeApproval =
    activeApprovalQuery.data ??
    bootstrapQuery.data?.snapshots.active_approval ??
    ({ state: "none" } as const);

  const artifact = artifactsQuery.data?.artifact;
  const artifactDeclared = artifact?.status === "declared";
  useEffect(() => {
    if (!sessionReady || !artifactDeclared) {
      return undefined;
    }
    return startWorkspaceArtifactPreviewLeaseLoop({
      renew: () => client.renewArtifactPreviewLease({ diagnostics: diagnosticsRef.current }),
      onInitialRenewed: () => {
        void artifactsQuery.refetch();
      },
    });
  }, [artifactDeclared, artifactsQuery.refetch, client, sessionReady]);

  const readyArtifactPreviewMarker =
    artifact?.status === "declared" &&
    artifact.preview.status === "ready" &&
    artifact.preview.url !== undefined
      ? `${artifact.preview_generation}:${artifact.preview.url}`
      : null;
  const previewVisit = useId();
  const artifactPreviewSessionQuery = useQuery({
    queryKey: [
      ...feishuProjectQueryKeys.artifactPreviewSession(
        relayProjectRef,
        readyArtifactPreviewMarker ?? "not-ready",
      ),
      previewVisit,
      activeTab,
    ],
    gcTime: 0,
    queryFn: () =>
      readFeishuHostProjection("artifact_preview_session", diagnosticsRef.current, () =>
        client.issueArtifactPreviewSession(undefined, undefined, {
          diagnostics: diagnosticsRef.current,
        }),
      ),
    enabled: sessionReady && activeTab === "artifacts" && readyArtifactPreviewMarker !== null,
    staleTime: Number.POSITIVE_INFINITY,
    retry: 1,
    refetchInterval: (query) => artifactPreviewSessionRefetchInterval(query.state.data),
  });
  const artifactPreviewSessionResponse = artifactPreviewSessionQuery.data;
  const artifactPreviewSessionError =
    artifactPreviewSessionQuery.error === null
      ? artifactPreviewSessionFailureMessage(artifactPreviewSessionResponse, t)
      : t("{0} Diagnostic ID: {1}", {
          "0": readableError(artifactPreviewSessionQuery.error, "preview"),
          "1": diagnosticsRef.current.diagnosticId,
        });
  const artifactPreviewUrl = artifactPreviewSessionUrl(artifactPreviewSessionResponse);

  const browserHandoffMutation = useMutation({
    mutationFn: (context: { resultId?: string; file?: string }) =>
      withFeishuActionDiagnostics("browser_handoff_create", async (diagnostics) => {
        const handoff = await createFeishuBrowserHandoff(apiOptions, relayProjectRef, {
          diagnostics,
        });
        return createFeishuSystemBrowserUrl({
          // The sidebar keeps its Feishu origin; the one-use handoff establishes
          // a separate session on the main site for the external browser.
          origin: relayBaseUrl,
          relayProjectRef,
          handoffToken: handoff.handoff_token,
          ...context,
        });
      }),
    onSuccess: (url) => {
      if (openFeishuSystemBrowserWindow(url)) {
        setBrowserFallbackUrl(undefined);
      } else {
        setBrowserFallbackUrl(url);
        notifications.notify({
          tone: "warning",
          title: t("Browser handoff ready"),
          titleCopy: { source: "Browser handoff ready" },
          message: t("Click Open in browser again to continue in your system browser."),
          messageCopy: {
            source: "Click Open in browser again to continue in your system browser.",
          },
        });
      }
    },
    onError: (error) => {
      notifications.notify({
        tone: "error",
        title: t("Browser handoff failed"),
        titleCopy: { source: "Browser handoff failed" },
        failure: feishuProjectFailureDetails(error, diagnosticsRef.current),
      });
    },
  });

  const consumeBrowserMenuIntent = useCallback(() => {
    browserMenuConsumedRef.current = true;
    setBrowserMenuPending(false);
  }, []);
  const requestArtifactBrowserOpen = useCallback(() => {
    consumeBrowserMenuIntent();
    if (browserHandoffMutation.isPending) return;
    if (!showResult && readyArtifactPreviewMarker === null) {
      notifications.notify({
        tone: "warning",
        title: t("Artifact preview is not ready"),
        titleCopy: { source: "Artifact preview is not ready" },
        message: t("Open it after the current Artifact preview becomes available."),
        messageCopy: { source: "Open it after the current Artifact preview becomes available." },
      });
      return;
    }
    setBrowserFallbackUrl(undefined);
    browserHandoffMutation.mutate(
      showResult && completed.result
        ? {
            resultId: completed.result.id,
            ...(resultLocation.file ? { file: resultLocation.file } : {}),
          }
        : {},
    );
  }, [
    consumeBrowserMenuIntent,
    browserHandoffMutation.isPending,
    browserHandoffMutation.mutate,
    readyArtifactPreviewMarker,
    showResult,
    completed.result,
    resultLocation.file,
    notifications,
    t,
  ]);

  useEffect(() => {
    if (!browserMenuPending || !sessionReady) return;
    const timer = window.setTimeout(() => setBrowserMenuTimedOut(true), 20_000);
    return () => window.clearTimeout(timer);
  }, [browserMenuPending, sessionReady]);

  useEffect(() => {
    if (!browserMenuPending || browserMenuConsumedRef.current) return;
    // A menu click is a one-shot navigation intent, not an ongoing preference.
    if (activeTab !== "artifacts" || sessionState.kind === "error") {
      consumeBrowserMenuIntent();
      return;
    }
    if (!sessionReady) return;
    if (artifactsQuery.isError || browserMenuTimedOut) {
      consumeBrowserMenuIntent();
      notifications.notify({
        tone: "warning",
        title: t("Artifact browser entry unavailable"),
        titleCopy: { source: "Artifact browser entry unavailable" },
        ...(artifactsQuery.isError
          ? { failure: feishuProjectFailureDetails(artifactsQuery.error, diagnosticsRef.current) }
          : {
              failure: {
                facts: {
                  code: "artifact_preview_ready_timeout",
                  diagnosticId: diagnosticsRef.current.diagnosticId,
                  stage: "browser_handoff_create",
                  release: diagnosticsRef.current.webRelease,
                },
                copy: {
                  source: "Preview preparation timed out. Use Open in browser when it is ready.",
                },
              },
            }),
      });
      return;
    }
    // Never issue a handoff from a cached preview while a new read is pending.
    if (!artifactsQuery.isFetchedAfterMount || artifactsQuery.isFetching) return;
    if (
      readyArtifactPreviewMarker !== null ||
      (artifact !== undefined &&
        (artifact.status !== "declared" || artifact.preview.status === "failed"))
    ) {
      requestArtifactBrowserOpen();
    }
  }, [
    activeTab,
    artifact,
    artifactsQuery.error,
    artifactsQuery.isError,
    artifactsQuery.isFetchedAfterMount,
    artifactsQuery.isFetching,
    browserMenuPending,
    browserMenuTimedOut,
    consumeBrowserMenuIntent,
    notifications,
    readyArtifactPreviewMarker,
    requestArtifactBrowserOpen,
    sessionReady,
    sessionState.kind,
  ]);

  useEffect(() => {
    setRoundDraft("");
  }, [activeRoundId]);

  const scratchpadSubmit = useFeishuScratchpadSubmit({
    requestStatusSupported: bootstrapQuery.data?.workspace.capabilities.request_status_v1 === true,
    client,
    relayProjectRef,
    diagnostics: diagnosticsRef.current,
    scratchpad: scratchpadQuery.data ?? emptyScratchpad(),
    execution: executionStatusQuery.data ?? fallbackExecutionStatus(new Date().toISOString(), t),
    clarification: activeClarification,
    approval: activeApproval,
  });
  const sendRoundMessageMutation = useMutation({
    mutationFn: ({ roundId, body }: { roundId: ClarificationRoundRef; body: string }) =>
      withFeishuActionDiagnostics("clarification_message_send", (diagnostics) =>
        client.sendClarificationRoundMessage(roundId, { body }, undefined, {
          diagnostics,
        }),
      ),
    onSuccess: (response) => {
      invalidateFeishuProjectQueries(queryClient, relayProjectRef, response.invalidates);
      if (response.disposition.kind === "created") {
        setRoundDraft("");
        return;
      }
      notifications.notify({
        tone: "warning",
        title: t("Reply not sent"),
        titleCopy: { source: "Reply not sent" },
        message: t("The clarification changed. Review the current request and try again."),
        messageCopy: {
          source: "The clarification changed. Review the current request and try again.",
        },
      });
    },
    onError: (error) => {
      notifications.notify({
        tone: "error",
        title: t("Reply send failed"),
        titleCopy: { source: "Reply send failed" },
        failure: feishuProjectFailureDetails(error, diagnosticsRef.current),
      });
    },
  });
  const submitRoundMutation = useMutation({
    mutationFn: (roundId: ClarificationRoundRef) =>
      withFeishuActionDiagnostics("clarification_submit", (diagnostics) =>
        client.submitClarificationRound(
          roundId,
          activeClarification.state === "active" &&
            activeClarification.round.answer_revision !== undefined
            ? { expected_answer_revision: activeClarification.round.answer_revision }
            : {},
          undefined,
          {
            diagnostics,
          },
        ),
      ),
    onMutate: () =>
      notifications.notify({
        tone: "loading",
        title: t("Submitting reply"),
        titleCopy: { source: "Submitting reply" },
      }),
    onSuccess: (response, _roundId, noticeId) => {
      invalidateFeishuProjectQueries(queryClient, relayProjectRef, response.invalidates);
      const accepted = response.disposition.kind === "accepted";
      const alreadySubmitted = response.disposition.kind === "already_submitted";
      notifications.update(noticeId, {
        tone: accepted ? "success" : alreadySubmitted ? "info" : "warning",
        title: accepted
          ? t("Reply submitted")
          : alreadySubmitted
            ? t("Reply already submitted")
            : t("Reply not submitted"),
        titleCopy: accepted
          ? { source: "Reply submitted" }
          : alreadySubmitted
            ? { source: "Reply already submitted" }
            : { source: "Reply not submitted" },
        ...(accepted || alreadySubmitted
          ? {}
          : {
              message:
                response.disposition.kind === "no_answers"
                  ? t("Add an answer before submitting.")
                  : t(
                      "The clarification or its answers changed. Review the current request and submit again.",
                    ),
            }),
      });
    },
    onError: (error, _roundId, noticeId) => {
      notifications.update(noticeId, {
        tone: "error",
        title: t("Reply submit failed"),
        titleCopy: { source: "Reply submit failed" },
        failure: feishuProjectFailureDetails(error, diagnosticsRef.current),
      });
    },
  });
  const decideApprovalMutation = useMutation({
    mutationFn: ({
      approvalId,
      decisionId,
    }: {
      approvalId: ApprovalRequestId;
      decisionId: string;
    }) =>
      withFeishuActionDiagnostics("approval_decide", (diagnostics) =>
        client.decideApproval(approvalId, { decision_id: decisionId }, undefined, {
          diagnostics,
        }),
      ),
    onMutate: () =>
      notifications.notify({
        tone: "loading",
        title: t("Sending decision"),
        titleCopy: { source: "Sending decision" },
      }),
    onSuccess: (response, _input, noticeId) => {
      invalidateFeishuProjectQueries(queryClient, relayProjectRef, response.invalidates);
      const accepted = response.disposition.kind === "accepted";
      notifications.update(noticeId, {
        tone: accepted ? "success" : "warning",
        title: accepted ? t("Decision sent") : t("Decision not applied"),
        titleCopy: accepted ? { source: "Decision sent" } : { source: "Decision not applied" },
        ...(accepted ? {} : { message: t("The approval changed. Review its current state.") }),
      });
    },
    onError: (error, _input, noticeId) => {
      notifications.update(noticeId, {
        tone: "error",
        title: t("Decision failed"),
        titleCopy: { source: "Decision failed" },
        failure: feishuProjectFailureDetails(error, diagnosticsRef.current),
      });
    },
  });

  const taskRetry = useTaskRetry({
    hostClient: {
      retryTask: (taskId, payload, commandOptions) =>
        withFeishuActionDiagnostics("task_retry", (diagnostics) =>
          client.retryTask(taskId as TaskId, payload, commandOptions, { diagnostics }),
        ),
    },
    relayProjectRef,
    invalidate: (invalidates) =>
      invalidateFeishuProjectQueries(queryClient, relayProjectRef, invalidates),
  });
  const worklist = worklistQuery.data;
  useEffect(() => {
    if (worklist === undefined) {
      return;
    }
    const tasks = flattenWorklist(worklist);
    setSelectedTaskId((current) =>
      current !== undefined && tasks.some((task) => task.id === current) ? current : undefined,
    );
  }, [worklist]);

  const taskDetailQuery = useQuery({
    queryKey: feishuProjectQueryKeys.taskDetail(relayProjectRef, selectedTaskId ?? "none"),
    queryFn: ({ signal }) =>
      readFeishuHostProjection("task_detail", diagnosticsRef.current, () =>
        client.getTaskDetail(selectedTaskId as TaskId, {
          signal,
          diagnostics: diagnosticsRef.current,
        }),
      ),
    enabled: sessionReady && selectedTaskId !== undefined,
  });
  const taskRunResultsQuery = useQuery({
    queryKey: feishuProjectQueryKeys.taskRunResults(relayProjectRef, selectedTaskId ?? "none"),
    queryFn: ({ signal }) =>
      readFeishuHostProjection("task_run_results", diagnosticsRef.current, () =>
        client.getTaskRunResults(
          selectedTaskId as TaskId,
          { limit: 5 },
          { signal, diagnostics: diagnosticsRef.current },
        ),
      ),
    enabled: sessionReady && selectedTaskId !== undefined,
  });

  const hasProjectData =
    bootstrapQuery.data !== undefined &&
    scratchpadQuery.data !== undefined &&
    worklistQuery.data !== undefined &&
    executionStatusQuery.data !== undefined &&
    activeClarificationQuery.data !== undefined &&
    activeApprovalQuery.data !== undefined &&
    (activeRoundId === undefined || clarificationMessagesQuery.data !== undefined);

  const refresh = () => {
    if (refreshing) {
      return;
    }
    refreshControllerRef.current?.abort();
    const controller = new AbortController();
    refreshControllerRef.current = controller;
    const attemptDiagnostics = createFeishuRequestDiagnostics();
    diagnosticsRef.current = attemptDiagnostics;
    onDiagnosticsChange(attemptDiagnostics);
    setRefreshing(true);
    setRefreshMessage(undefined);
    void (async () => {
      try {
        await prepareSession(controller.signal, attemptDiagnostics);
        if (controller.signal.aborted) {
          return;
        }
        setSessionState({ kind: "ready" });
        const artifactRefresh = artifactsQuery.refetch({ throwOnError: true });
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: feishuProjectQueryKeys.supporting(relayProjectRef),
          }),
          bootstrapQuery.refetch({ throwOnError: true }),
          scratchpadQuery.refetch({ throwOnError: true }),
          worklistQuery.refetch({ throwOnError: true }),
          executionStatusQuery.refetch({ throwOnError: true }),
          artifactRefresh,
          activeClarificationQuery.refetch({ throwOnError: true }),
          activeApprovalQuery.refetch({ throwOnError: true }),
          ...(activeRoundId === undefined
            ? []
            : [clarificationMessagesQuery.refetch({ throwOnError: true })]),
          ...(selectedTaskId === undefined
            ? []
            : [
                taskDetailQuery.refetch({ throwOnError: true }),
                taskRunResultsQuery.refetch({ throwOnError: true }),
              ]),
        ]);
        const refreshedArtifact = (await artifactRefresh).data?.artifact;
        const refreshedPreviewMarker =
          refreshedArtifact?.status === "declared" &&
          refreshedArtifact.preview.status === "ready" &&
          refreshedArtifact.preview.url !== undefined
            ? `${refreshedArtifact.preview_generation}:${refreshedArtifact.preview.url}`
            : null;
        if (
          activeTab === "artifacts" &&
          readyArtifactPreviewMarker !== null &&
          refreshedPreviewMarker === readyArtifactPreviewMarker
        ) {
          await artifactPreviewSessionQuery.refetch({ throwOnError: true });
        }
      } catch (error) {
        if (controller.signal.aborted) {
          return;
        }
        const message = feishuProjectDiagnosticView(error, attemptDiagnostics, t);
        if (hasProjectData) {
          setRefreshMessage(message);
        } else {
          setSessionState({ kind: "error", ...message });
        }
      } finally {
        if (!controller.signal.aborted) {
          refreshControllerRef.current = null;
          setRefreshing(false);
        }
      }
    })();
  };
  const selectTask = (taskId: string) => {
    setSelectedTaskId(taskId as TaskId);
    setActiveTab("work");
  };
  const projectName = bootstrapQuery.data?.workspace.project.display_name ?? null;

  let viewState: Parameters<typeof FeishuProjectPageView>[0]["state"];
  if (
    bootstrapQuery.data === undefined ||
    scratchpadQuery.data === undefined ||
    worklistQuery.data === undefined ||
    executionStatusQuery.data === undefined ||
    activeClarificationQuery.data === undefined ||
    activeApprovalQuery.data === undefined ||
    (activeRoundId !== undefined && clarificationMessagesQuery.data === undefined)
  ) {
    const queryError =
      bootstrapQuery.error ??
      scratchpadQuery.error ??
      worklistQuery.error ??
      executionStatusQuery.error ??
      activeClarificationQuery.error ??
      activeApprovalQuery.error ??
      clarificationMessagesQuery.error;
    viewState =
      sessionState.kind === "error"
        ? sessionState
        : queryError !== null
          ? { kind: "error", ...feishuProjectDiagnosticView(queryError, diagnostics, t) }
          : { kind: "loading" };
  } else {
    const bootstrap = bootstrapQuery.data;
    const scratchpad = scratchpadQuery.data;
    const worklistData = worklistQuery.data;
    const executionStatus = executionStatusQuery.data;
    const visibleRefreshMessage =
      refreshMessage ?? (sessionState.kind === "error" ? sessionState : undefined);
    const worklistPage = mapWorklistPage(worklistData, selectedTaskId);
    const mappedDetail = mapWorklistTaskDetail(
      taskDetailQuery.data,
      taskRunResultsQuery.data,
      undefined,
      t,
    );
    const latestRunResultId = taskDetailQuery.data?.detail.result.latest_run_result_id;
    const retryAction = taskDetailQuery.data?.detail.result.retry_action;
    const detail =
      mappedDetail === undefined || latestRunResultId === undefined || retryAction === undefined
        ? mappedDetail
        : {
            ...mappedDetail,
            retryAction: {
              state:
                taskRetry.stateFor(mappedDetail.taskId, latestRunResultId, retryAction) ??
                retryAction,
              onRetry: () => taskRetry.retry(mappedDetail.taskId, latestRunResultId),
            },
          };
    const detailPlaceholder =
      selectedTaskId === undefined
        ? undefined
        : taskDetailQuery.error !== null || taskRunResultsQuery.error !== null
          ? {
              title: t("Task details unavailable"),
              description: t("Refresh this project and try again."),
            }
          : detail === undefined
            ? {
                title: t("Loading task details"),
                description: t("Reading the latest task contract and Run results."),
              }
            : undefined;
    const runActive =
      executionStatus.active_activity?.activity_kind === "run" ||
      executionStatus.active_activities?.some((activity) => activity.activity_kind === "run") ===
        true;
    const artifactPanelState = mapArtifactPanelState(
      artifact,
      {
        ...(artifactPreviewUrl === undefined ? {} : { previewUrl: artifactPreviewUrl }),
        pending:
          readyArtifactPreviewMarker !== null &&
          artifactPreviewUrl === undefined &&
          artifactPreviewSessionError === undefined,
        ...(artifactPreviewSessionError === undefined
          ? {}
          : { errorMessage: artifactPreviewSessionError }),
      },
      { runActive },
      t,
    );
    const artifactError =
      artifact === undefined && artifactsQuery.error !== null
        ? t("{0} Diagnostic ID: {1}", {
            "0": readableError(artifactsQuery.error, "preview"),
            "1": diagnosticsRef.current.diagnosticId,
          })
        : undefined;
    viewState = {
      kind: "ready",
      projectName: bootstrap.workspace.project.display_name,
      accountName: bootstrap.session.account.display_name,
      membershipLabel: bootstrap.session.membership.label,
      hostVersion: bootstrap.workspace.server.version,
      activeTab,
      refreshing,
      ...(visibleRefreshMessage === undefined ? {} : { refreshMessage: visibleRefreshMessage }),
      projectStatus: mapFeishuProjectStatus(executionStatus, t),
      scratchpad: {
        ...mapScratchpad(
          scratchpad,
          [],
          scratchpadSubmit.failure ? undefined : scratchpadSubmit.note,
          t,
        ),
        ...(scratchpadSubmit.failure
          ? {
              failure: {
                context: "submission",
                code: scratchpadSubmit.failure.code,
                diagnosticId: scratchpadSubmit.failure.diagnostic_id,
              },
            }
          : {}),
      },
      activeClarification: mapActiveClarification(activeClarification, t),
      clarificationMessages: (clarificationMessagesQuery.data?.items ?? []).map((message) =>
        mapMessage(message, undefined, t),
      ),
      roundDraft,
      activeApproval: mapActiveApproval(activeApproval, t),
      worklist: {
        modules: worklistPage.modules,
        taskCount: worklistPage.taskCount,
        detailOpen: selectedTaskId !== undefined,
        ...(detail === undefined ? {} : { detail }),
        ...(detailPlaceholder === undefined ? {} : { detailPlaceholder }),
      },
      artifacts: artifactPanelState,
      ...(artifactError === undefined ? {} : { artifactError }),
    };
  }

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
      }}
    >
      <DocumentTitle
        route={{ kind: "feishu_project", relayProjectRef }}
        projectDisplayName={projectName}
      />
      <FeishuProjectPageView
        state={viewState}
        showResult={showResult}
        hasWeb={presentation.hasWeb}
        onShowResult={(show) => {
          setBrowserFallbackUrl(undefined);
          resultLocation.select(show, completed.result?.id);
        }}
        {...(resultsEnabled
          ? {
              resultView: {
                ...completed.view,
                onSelect: (path: string) => {
                  setBrowserFallbackUrl(undefined);
                  resultLocation.select(true, completed.result?.id, path);
                },
                onDownload: (path: string) => {
                  if (completed.result && !browserHandoffMutation.isPending) {
                    setBrowserFallbackUrl(undefined);
                    resultLocation.select(true, completed.result.id, path);
                    browserHandoffMutation.mutate({ resultId: completed.result.id, file: path });
                  }
                },
              },
            }
          : {})}
        supportingContent={
          activeTab === "timeline" ? (
            <FeishuSupportingReads
              key={activeTab}
              client={client}
              relayProjectRef={relayProjectRef}
              onSelectTask={selectTask}
            />
          ) : undefined
        }
        onRetry={refresh}
        onBrandClick={() => {
          setBrowserFallbackUrl(undefined);
          setSelectedTaskId(undefined);
          setActiveTab("project");
        }}
        onSelectTab={(tab) => {
          setBrowserFallbackUrl(undefined);
          setSelectedTaskId(undefined);
          setActiveTab(tab);
        }}
        onSelectTask={selectTask}
        onCloseTask={() => setSelectedTaskId(undefined)}
        {...(showResult && (completed.result === null || completed.query.isError)
          ? {}
          : { onOpenInBrowser: requestArtifactBrowserOpen })}
        {...(browserFallbackUrl === undefined
          ? {}
          : {
              browserOpenUrl: browserFallbackUrl,
              onBrowserOpenLinkClick: () => setBrowserFallbackUrl(undefined),
            })}
        onSubmitScratchpad={scratchpadSubmit.submit}
        onRoundDraftChange={setRoundDraft}
        onSendRoundMessage={() => {
          if (activeRoundId !== undefined && roundDraft.trim() !== "") {
            sendRoundMessageMutation.mutate({
              roundId: activeRoundId as ClarificationRoundRef,
              body: roundDraft.trim(),
            });
          }
        }}
        onSubmitRound={() => {
          if (activeRoundId !== undefined) {
            submitRoundMutation.mutate(activeRoundId as ClarificationRoundRef);
          }
        }}
        onDecideApproval={(approvalId, decisionId) =>
          decideApprovalMutation.mutate({
            approvalId: approvalId as ApprovalRequestId,
            decisionId,
          })
        }
        scratchpadSubmitPending={scratchpadSubmit.submitPending}
        scratchpadSyncPending={scratchpadSubmit.syncPending}
        scratchpadActionsDisabled={scratchpadSubmit.actionsDisabled}
        roundSendPending={sendRoundMessageMutation.isPending}
        roundSubmitPending={submitRoundMutation.isPending}
        approvalDecisionPending={decideApprovalMutation.isPending}
        browserOpenPending={browserHandoffMutation.isPending}
      />
    </FailureAccessContext.Provider>
  );
}

type FeishuProjectErrorBoundaryProps = {
  project: RelayProjectRef;
  children: ReactNode;
  diagnostics: FeishuRequestDiagnostics;
  artifactPresentation?: boolean;
};

type FeishuProjectErrorBoundaryState = { error?: unknown };

class FeishuProjectErrorBoundary extends Component<
  FeishuProjectErrorBoundaryProps,
  FeishuProjectErrorBoundaryState
> {
  state: FeishuProjectErrorBoundaryState = {};

  static getDerivedStateFromError(error: unknown): FeishuProjectErrorBoundaryState {
    return { error };
  }

  componentDidCatch(): void {
    // The bounded diagnostic is rendered below. Relay correlation remains request-based.
  }

  render(): ReactNode {
    if (this.state.error === undefined) {
      return this.props.children;
    }
    if (this.props.artifactPresentation === true) {
      return <ArtifactBoundaryFailure />;
    }
    const diagnostic = feishuProjectDiagnosticView(
      new FeishuProjectOpenError("browser_runtime", this.state.error, this.props.diagnostics),
      this.props.diagnostics,
    );
    return (
      <FeishuProjectPageView
        state={{ kind: "error", ...diagnostic }}
        onRetry={() => window.location.reload()}
        onBrandClick={() => window.location.replace(feishuProjectReturnPath(this.props.project))}
        onSelectTab={() => undefined}
        onSelectTask={() => undefined}
      />
    );
  }
}

export function readFeishuProjectInitialTab(search: string): EmbeddedProjectTab {
  const values = new URLSearchParams(search).getAll("view");
  return values.length === 1 &&
    (values[0] === "work" || values[0] === "artifacts" || values[0] === "timeline")
    ? values[0]
    : "project";
}

export function readFeishuDocumentAuthorizationIntent(search: string): boolean {
  const values = new URLSearchParams(search).getAll("authorize");
  return values.length === 1 && values[0] === "docx";
}

export function FeishuProjectPage({ relayProjectRef }: { relayProjectRef: RelayProjectRef }) {
  const [diagnostics, setDiagnostics] = useState(createFeishuRequestDiagnostics);
  const browserEntry = useMemo(() => readFeishuBrowserEntry(window.location), []);
  const [initialTab, setInitialTab] = useState(() =>
    readFeishuProjectInitialTab(window.location.search),
  );
  const [accessRequest, setAccessRequest] = useState(() =>
    readMaterialAccessRequest(window.location.search),
  );
  const returnToProject = (tab: EmbeddedProjectTab) => {
    window.history.replaceState(
      window.history.state,
      "",
      feishuProjectReturnPath(relayProjectRef, tab),
    );
    setInitialTab(tab);
    setAccessRequest(undefined);
    setAuthorizeDocument(false);
    setOpenArtifactInBrowser(false);
  };
  const [authorizeDocument, setAuthorizeDocument] = useState(() =>
    readFeishuDocumentAuthorizationIntent(window.location.search),
  );
  const [openArtifactInBrowser, setOpenArtifactInBrowser] = useState(() =>
    readFeishuArtifactBrowserIntent(window.location.search),
  );
  useEffect(() => {
    if (browserEntry.shouldClearFragment) {
      clearFeishuBrowserHandoffFragment(window.location, window.history);
    }
    if (openArtifactInBrowser) {
      clearFeishuArtifactBrowserIntent(window.location, window.history);
    }
  }, [browserEntry.shouldClearFragment, openArtifactInBrowser]);
  return (
    <FeishuProjectErrorBoundary
      project={relayProjectRef}
      diagnostics={diagnostics}
      artifactPresentation={browserEntry.systemBrowser}
    >
      {browserEntry.systemBrowser ? (
        <FeishuArtifactPresentationController
          browserEntry={browserEntry}
          diagnostics={diagnostics}
          relayProjectRef={relayProjectRef}
        />
      ) : accessRequest !== undefined ? (
        <FeishuMaterialAccessEntry
          project={relayProjectRef}
          authorizationRef={accessRequest}
          prepareSession={ensureFeishuPlatformSession}
          onAuthorized={() =>
            returnToProject(materialAccessReturnTab(relayProjectRef, window.location.search))
          }
          onProject={() => returnToProject("project")}
        />
      ) : (
        <FeishuProjectPageController
          key={relayProjectRef}
          diagnostics={diagnostics}
          initialTab={initialTab}
          authorizeDocument={authorizeDocument}
          openArtifactInBrowser={openArtifactInBrowser}
          relayProjectRef={relayProjectRef}
          onDiagnosticsChange={setDiagnostics}
        />
      )}
    </FeishuProjectErrorBoundary>
  );
}

function ArtifactBoundaryFailure() {
  const t = useUiText();
  return <main role="status">{t("Artifact preview is unavailable.")}</main>;
}
