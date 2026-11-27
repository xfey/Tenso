import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import type { IssueArtifactPreviewSessionResponse } from "@tutti/api-client";

export const ARTIFACT_PREVIEW_SESSION_REFRESH_MARGIN_MS = 30_000;

export function artifactPreviewSessionFailureMessage(
  response: IssueArtifactPreviewSessionResponse | undefined,
  t: UiTranslator = englishText,
): string | undefined {
  if (response === undefined || response.disposition.kind === "issued") {
    return undefined;
  }
  if (response.disposition.kind === "invalid_manifest") {
    return t("The preview configuration could not be read. Check the latest task result.");
  }
  if (response.disposition.kind === "preview_not_ready") {
    return t("The preview is not ready yet. Check task progress and refresh the preview.");
  }
  if (response.disposition.kind === "not_declared") {
    return t("Artifact is no longer declared");
  }
  return t("Preview session expired before it could be opened");
}

export function artifactPreviewSessionRefetchInterval(
  response: IssueArtifactPreviewSessionResponse | undefined,
): number | false {
  if (response === undefined) {
    return false;
  }
  if (response.disposition.kind !== "issued" || response.result === undefined) {
    return response.disposition.kind === "preview_not_ready" ||
      response.disposition.kind === "interrupted"
      ? 1_000
      : false;
  }

  return Math.max(
    1_000,
    Date.parse(response.result.expires_at) -
      Date.now() -
      ARTIFACT_PREVIEW_SESSION_REFRESH_MARGIN_MS,
  );
}

export function artifactPreviewSessionUrl(
  response: IssueArtifactPreviewSessionResponse | undefined,
): string | undefined {
  return response?.disposition.kind === "issued" ? response.result?.bootstrap_url : undefined;
}
