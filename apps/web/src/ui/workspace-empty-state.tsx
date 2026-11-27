import { BrandLogo, EmptyState, type EmptyStateProps } from "@tutti/ui";

import { tuttiLogoUrl } from "./brand-assets.js";

export type WorkspaceEmptyStateProps = Omit<EmptyStateProps, "tone" | "watermark">;

export function WorkspaceEmptyStateWatermark() {
  return <BrandLogo src={tuttiLogoUrl} className="empty-state-brand-logo" />;
}

export function WorkspaceEmptyState(props: WorkspaceEmptyStateProps) {
  return <EmptyState watermark={<WorkspaceEmptyStateWatermark />} {...props} />;
}
