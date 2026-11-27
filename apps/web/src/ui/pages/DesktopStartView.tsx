import { DesktopStart } from "@tutti/ui";
import type { ProjectCenterPageViewProps } from "./ProjectCenterPageView.js";

/** Sidebar owns project navigation; this is only the initial, unselected state. */
export function DesktopStartView(props: ProjectCenterPageViewProps) {
  return <DesktopStart error={props.error || props.local?.sessionError || undefined} />;
}
