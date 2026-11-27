import { actionFailurePresentation } from "@tutti/shared/utils";
import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import type { ArtifactProjection } from "@tutti/api-client";
import type { ArtifactSemanticSnapshot } from "@tutti/shared/schemas/api";
import type { ArtifactPanelState } from "@tutti/ui";
import type { ArtifactElementSummaryView } from "@tutti/ui";

import type { WorkspaceArtifactSignalView } from "./workspace-types.js";

export type ArtifactPreviewSessionView = {
  previewUrl?: string;
  pending: boolean;
  errorMessage?: string;
};

export function mapArtifactElementSummary(
  snapshot: ArtifactSemanticSnapshot,
): ArtifactElementSummaryView {
  return {
    elementKind: snapshot.element_kind,
    tagName: snapshot.tag_name,
    ...(snapshot.role === undefined ? {} : { role: snapshot.role }),
    ...(snapshot.accessible_name === undefined ? {} : { accessibleName: snapshot.accessible_name }),
    ...(snapshot.text_excerpt === undefined ? {} : { textExcerpt: snapshot.text_excerpt }),
    ...(snapshot.context.length === 0
      ? {}
      : {
          context: snapshot.context.map(
            (item) => item.accessible_name ?? item.role ?? item.tag_name,
          ),
        }),
  };
}

export function mapArtifactPanelState(
  artifact: ArtifactProjection | undefined,
  previewSession: ArtifactPreviewSessionView,
  options: { runActive?: boolean } = {},
  t: UiTranslator = englishText,
): ArtifactPanelState {
  const runActive = options.runActive ?? false;
  if (artifact === undefined) {
    return runActive ? { status: "updating" } : { status: "loading" };
  }
  if (artifact.status === "not_declared") {
    return runActive ? { status: "updating" } : { status: "not_declared" };
  }
  if (artifact.status === "invalid") {
    if (runActive) {
      return { status: "updating" };
    }
    return {
      status: "invalid",
      message: t("The preview configuration could not be read. Check the latest task result."),
    };
  }

  const base = {
    status: "declared",
    title: artifact.artifact.title,
    previewStatus: artifact.preview.status,
    ...(artifact.preview.status !== "failed"
      ? {}
      : {
          errorMessage: actionFailurePresentation(
            artifact.preview.error_code === undefined ? {} : { code: artifact.preview.error_code },
            t.locale,
            "preview",
          ),
        }),
  } satisfies ArtifactPanelState;
  if (artifact.preview.status !== "ready") {
    return runActive ? { status: "updating" } : base;
  }
  if (previewSession.previewUrl !== undefined) {
    return { ...base, previewUrl: previewSession.previewUrl };
  }
  if (runActive) {
    return { status: "updating" };
  }
  if (previewSession.errorMessage !== undefined) {
    return {
      ...base,
      previewStatus: "failed",
      errorMessage: previewSession.errorMessage,
    };
  }
  return {
    ...base,
    previewStatus: previewSession.pending ? "starting" : "failed",
    ...(previewSession.pending ? {} : { errorMessage: t("Preview session is unavailable") }),
  };
}

export function mapArtifactSidebarSignalFromProjection(
  artifact: ArtifactProjection | undefined,
): WorkspaceArtifactSignalView {
  return artifact?.status === "declared" && artifact.preview.status === "ready"
    ? { status: "live" }
    : { status: "hidden" };
}

export function mapArtifactSidebarSignalFromPanelState(
  state: ArtifactPanelState,
): WorkspaceArtifactSignalView {
  return state.status === "declared" && state.previewStatus === "ready"
    ? { status: "live" }
    : { status: "hidden" };
}
