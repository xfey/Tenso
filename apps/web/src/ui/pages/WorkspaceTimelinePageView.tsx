import { useUiText } from "@tutti/ui";
import { TimelinePagePanel, useDesktopLayout } from "@tutti/ui";

import type {
  SidebarStatusShortcutView,
  TimelineView,
  WorkspaceArtifactSignalView,
} from "../mappers/workspace.js";
import { WorkspaceChrome, type WorkspaceUnreadView } from "../workspace-chrome.js";
import { WorkspaceEmptyState } from "../workspace-empty-state.js";

export type WorkspaceTimelinePageViewProps = {
  timeline?: TimelineView;
  statusShortcuts: SidebarStatusShortcutView[];
  unread?: WorkspaceUnreadView;
  artifactSignal?: WorkspaceArtifactSignalView;
  loading?: boolean;
  unavailable?: boolean;
  onOpenProjectCenter?: () => void;
  onOpenChat: () => void;
  onOpenWorklist: () => void;
  onOpenReferences: () => void;
  onOpenArtifacts?: () => void;
  onOpenSkills?: () => void;
  onOpenSettings?: () => void;
  onActivateStatusShortcut?: (shortcut: SidebarStatusShortcutView) => void;
};

export function WorkspaceTimelinePageView({
  timeline,
  statusShortcuts,
  unread,
  artifactSignal,
  loading = false,
  unavailable = false,
  onOpenProjectCenter,
  onOpenChat,
  onOpenWorklist,
  onOpenReferences,
  onOpenArtifacts,
  onOpenSkills,
  onOpenSettings,
  onActivateStatusShortcut,
}: WorkspaceTimelinePageViewProps) {
  const t = useUiText();

  const desktop = useDesktopLayout();
  return (
    <WorkspaceChrome
      activePage="timeline"
      statusShortcuts={statusShortcuts}
      mobileContext={{ title: t("Timeline") }}
      {...(unread === undefined ? {} : { unread })}
      {...(artifactSignal === undefined ? {} : { artifactSignal })}
      onOpenProjectCenter={onOpenProjectCenter}
      onOpenChat={onOpenChat}
      onOpenWorklist={onOpenWorklist}
      onOpenReferences={onOpenReferences}
      onOpenArtifacts={onOpenArtifacts}
      onOpenSkills={onOpenSkills}
      onOpenSettings={onOpenSettings}
      onActivateStatusShortcut={onActivateStatusShortcut}
    >
      <section
        className="workspace-grid timeline-workspace-grid"
        aria-label={t("Timeline workspace")}
      >
        {loading ? (
          <section className="panel timeline-panel" aria-label={t("Loading timeline")}>
            <WorkspaceEmptyState>
              {desktop ? t("Loading activity") : t("Loading timeline")}
            </WorkspaceEmptyState>
          </section>
        ) : unavailable ? (
          <section className="panel timeline-panel" aria-label={t("Timeline unavailable")}>
            <WorkspaceEmptyState>{t("Workspace unavailable")}</WorkspaceEmptyState>
          </section>
        ) : timeline === undefined ? (
          <section className="panel timeline-panel" aria-label={t("Timeline unavailable")}>
            <WorkspaceEmptyState>
              {desktop ? t("Activity unavailable") : t("Timeline unavailable")}
            </WorkspaceEmptyState>
          </section>
        ) : (
          <TimelinePagePanel
            presentation={desktop ? "feed" : "panel"}
            frameless={desktop}
            showOverview={!desktop}
            tokenOverview={timeline.tokenOverview}
            items={timeline.items}
            scoreUnits={timeline.scoreUnits}
            empty={
              <WorkspaceEmptyState>
                {desktop ? t("No activity yet") : t("No timeline events yet")}
              </WorkspaceEmptyState>
            }
          />
        )}
      </section>
    </WorkspaceChrome>
  );
}
