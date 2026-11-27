import { classifyViewerPath, type ViewerPathRejectReason } from "@tutti/shared/utils";

import { WorkspaceOpsError } from "./errors.js";

export function requireNormalizedViewerPath(path: string | undefined): string {
  const classification = classifyViewerPath(path ?? "");
  if (classification.kind === "rejected") {
    throw new WorkspaceOpsError(
      "forbidden",
      `Viewer path is rejected: ${classification.reason_code}`,
      { reason_code: classification.reason_code satisfies ViewerPathRejectReason },
    );
  }

  return classification.normalized_path;
}

export function isPathAllowedForProjection(path: string): boolean {
  return classifyViewerPath(path).kind === "allowed";
}
