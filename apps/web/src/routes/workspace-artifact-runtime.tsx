import {
  useCallback,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import type { ArtifactProjection, HostProjectApiClient } from "@tutti/api-client";
import type { RelayProjectRef } from "@tutti/shared/ids";
import {
  ARTIFACT_FEEDBACK_MAX_ANNOTATIONS,
  type ArtifactElementTarget,
  type ArtifactFeedbackAnnotation,
} from "@tutti/shared/schemas/api";

import {
  mapArtifactSidebarSignalFromProjection,
  type WorkspaceArtifactSignalView,
} from "../ui/mappers/index.js";
import { HOST_PROJECTION_STALE_TIME_MS, queryKeys } from "./shared.js";

const ARTIFACT_PREVIEW_LEASE_INTERVAL_MS = 20_000;

export type WorkspaceArtifactRuntimeValue = {
  artifact: ArtifactProjection | undefined;
  sidebarSignal: WorkspaceArtifactSignalView;
  loading: boolean;
  unavailable: boolean;
  feedbackEnabled: boolean;
  feedbackDraft: WorkspaceArtifactFeedbackDraft | null;
  feedbackDraftStale: boolean;
  beginFeedbackDraft: (previewGeneration: string) => void;
  addFeedbackAnnotation: (annotation: ArtifactFeedbackAnnotation & { createdAt: string }) => void;
  removeFeedbackAnnotation: (index: number) => void;
  clearFeedbackDraft: () => void;
  pendingActivation: WorkspaceArtifactFeedbackActivation | null;
  requestFeedbackActivation: (activation: WorkspaceArtifactFeedbackActivation) => void;
  clearFeedbackActivation: () => void;
};

export type WorkspaceArtifactFeedbackDraftAnnotation = ArtifactFeedbackAnnotation & {
  key: string;
  createdAt: string;
};

export type WorkspaceArtifactFeedbackDraft = {
  previewGeneration: string;
  annotations: WorkspaceArtifactFeedbackDraftAnnotation[];
};

export type WorkspaceArtifactFeedbackActivation = {
  messageId: string;
  annotationIndex: number;
  previewGeneration: string;
  documentUrl: string;
  target: ArtifactElementTarget;
};

export function beginWorkspaceArtifactFeedbackDraft(
  current: WorkspaceArtifactFeedbackDraft | null,
  previewGeneration: string,
): WorkspaceArtifactFeedbackDraft {
  return current?.previewGeneration === previewGeneration
    ? current
    : { previewGeneration, annotations: [] };
}

export function isWorkspaceArtifactFeedbackDraftStale(
  draft: WorkspaceArtifactFeedbackDraft | null,
  currentPreviewGeneration: string | undefined,
): boolean {
  return draft !== null && draft.previewGeneration !== currentPreviewGeneration;
}

const WorkspaceArtifactRuntimeContext = createContext<WorkspaceArtifactRuntimeValue | null>(null);

export function startWorkspaceArtifactPreviewLeaseLoop(options: {
  renew: () => Promise<void>;
  onInitialRenewed?: () => void;
  intervalMs?: number;
  setIntervalFn?: typeof window.setInterval;
  clearIntervalFn?: typeof window.clearInterval;
}): () => void {
  const intervalMs = options.intervalMs ?? ARTIFACT_PREVIEW_LEASE_INTERVAL_MS;
  const setIntervalFn = options.setIntervalFn ?? window.setInterval.bind(window);
  const clearIntervalFn = options.clearIntervalFn ?? window.clearInterval.bind(window);
  let active = true;
  let pending = false;
  let initialRenewalObserved = false;

  const renew = () => {
    if (!active || pending) {
      return;
    }
    pending = true;
    void options
      .renew()
      .then(() => {
        if (active && !initialRenewalObserved) {
          initialRenewalObserved = true;
          options.onInitialRenewed?.();
        }
      })
      .catch(() => undefined)
      .finally(() => {
        pending = false;
      });
  };

  renew();
  const interval = setIntervalFn(renew, intervalMs);
  return () => {
    active = false;
    clearIntervalFn(interval);
  };
}

export function WorkspaceArtifactRuntimeProvider({
  relayProjectRef,
  hostClient,
  enabled,
  feedbackEnabled,
  children,
}: {
  relayProjectRef: RelayProjectRef;
  hostClient: HostProjectApiClient;
  enabled: boolean;
  feedbackEnabled: boolean;
  children: ReactNode;
}) {
  const [feedbackDraft, setFeedbackDraft] = useState<WorkspaceArtifactFeedbackDraft | null>(null);
  const [pendingActivation, setPendingActivation] =
    useState<WorkspaceArtifactFeedbackActivation | null>(null);
  const annotationSequenceRef = useRef(0);
  const artifactsQuery = useQuery({
    queryKey: queryKeys.artifacts(relayProjectRef),
    queryFn: () => hostClient.getArtifacts(),
    enabled,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const artifact = artifactsQuery.data?.artifact;
  const declared = artifact?.status === "declared";

  useEffect(() => {
    if (!enabled || !declared) {
      return undefined;
    }

    return startWorkspaceArtifactPreviewLeaseLoop({
      renew: () => hostClient.renewArtifactPreviewLease(),
      onInitialRenewed: () => {
        void artifactsQuery.refetch();
      },
    });
  }, [artifactsQuery.refetch, declared, enabled, hostClient]);

  const hasArtifactData = artifact !== undefined;
  const currentPreviewGeneration =
    artifact?.status === "declared" ? artifact.preview_generation : undefined;
  const beginFeedbackDraft = useCallback((previewGeneration: string) => {
    setFeedbackDraft((current) => beginWorkspaceArtifactFeedbackDraft(current, previewGeneration));
  }, []);
  const addFeedbackAnnotation = useCallback(
    (annotation: ArtifactFeedbackAnnotation & { createdAt: string }) => {
      setFeedbackDraft((current) => {
        if (current === null || current.annotations.length >= ARTIFACT_FEEDBACK_MAX_ANNOTATIONS) {
          return current;
        }
        const { createdAt, ...feedbackAnnotation } = annotation;
        annotationSequenceRef.current += 1;
        return {
          ...current,
          annotations: [
            ...current.annotations,
            {
              ...feedbackAnnotation,
              createdAt,
              key: `artifact-feedback-note-${annotationSequenceRef.current}`,
            },
          ],
        };
      });
    },
    [],
  );
  const removeFeedbackAnnotation = useCallback((index: number) => {
    setFeedbackDraft((current) =>
      current === null
        ? null
        : {
            ...current,
            annotations: current.annotations.filter(
              (_, annotationIndex) => annotationIndex !== index,
            ),
          },
    );
  }, []);
  const clearFeedbackDraft = useCallback(() => setFeedbackDraft(null), []);
  const requestFeedbackActivation = useCallback(
    (activation: WorkspaceArtifactFeedbackActivation) => setPendingActivation(activation),
    [],
  );
  const clearFeedbackActivation = useCallback(() => setPendingActivation(null), []);
  const value = useMemo<WorkspaceArtifactRuntimeValue>(
    () => ({
      artifact,
      sidebarSignal: mapArtifactSidebarSignalFromProjection(artifact),
      loading: !hasArtifactData && enabled && artifactsQuery.isLoading,
      unavailable: !hasArtifactData && enabled && artifactsQuery.error !== null,
      feedbackEnabled,
      feedbackDraft,
      feedbackDraftStale: isWorkspaceArtifactFeedbackDraftStale(
        feedbackDraft,
        currentPreviewGeneration,
      ),
      beginFeedbackDraft,
      addFeedbackAnnotation,
      removeFeedbackAnnotation,
      clearFeedbackDraft,
      pendingActivation,
      requestFeedbackActivation,
      clearFeedbackActivation,
    }),
    [
      addFeedbackAnnotation,
      artifact,
      artifactsQuery.error,
      artifactsQuery.isLoading,
      beginFeedbackDraft,
      clearFeedbackActivation,
      clearFeedbackDraft,
      currentPreviewGeneration,
      enabled,
      feedbackDraft,
      feedbackEnabled,
      hasArtifactData,
      pendingActivation,
      removeFeedbackAnnotation,
      requestFeedbackActivation,
    ],
  );

  return (
    <WorkspaceArtifactRuntimeContext.Provider value={value}>
      {children}
    </WorkspaceArtifactRuntimeContext.Provider>
  );
}

export function useWorkspaceArtifactRuntime(): WorkspaceArtifactRuntimeValue {
  const value = useContext(WorkspaceArtifactRuntimeContext);
  if (value === null) {
    throw new Error("Workspace Artifact runtime is unavailable");
  }
  return value;
}
