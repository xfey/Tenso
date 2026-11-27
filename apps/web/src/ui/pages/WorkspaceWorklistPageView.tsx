import { useEffect, useState } from "react";
import { useUiText } from "@tutti/ui";
import {
  useDesktopLayout,
  useNarrowBrowserWorkspace,
  WorklistPagePanel,
  type WorklistPageModule,
  type WorklistTaskDetail,
} from "@tutti/ui";

import type {
  SidebarStatusShortcutView,
  WorkspaceArtifactSignalView,
} from "../mappers/workspace.js";
import { WorkspaceChrome, type WorkspaceUnreadView } from "../workspace-chrome.js";
import { WorkspaceEmptyState } from "../workspace-empty-state.js";

export type WorkspaceWorklistPageViewProps = {
  statusShortcuts: SidebarStatusShortcutView[];
  unread?: WorkspaceUnreadView;
  artifactSignal?: WorkspaceArtifactSignalView;
  modules: WorklistPageModule[];
  taskCount: number;
  detail?: WorklistTaskDetail;
  missingTaskId?: string;
  runNote?: string | null;
  loading?: boolean;
  unavailable?: boolean;
  onOpenProjectCenter?: () => void;
  onOpenChat: () => void;
  onOpenReferences: () => void;
  onOpenArtifacts?: () => void;
  onOpenSkills?: () => void;
  onOpenTimeline?: () => void;
  onOpenSettings: () => void;
  onActivateStatusShortcut?: (shortcut: SidebarStatusShortcutView) => void;
  onSelectTask: (taskId: string) => void;
};

export function WorkspaceWorklistPageView({
  statusShortcuts,
  unread,
  artifactSignal,
  modules,
  taskCount,
  detail,
  missingTaskId,
  runNote,
  loading = false,
  unavailable = false,
  onOpenProjectCenter,
  onOpenChat,
  onOpenReferences,
  onOpenArtifacts,
  onOpenSkills,
  onOpenTimeline,
  onOpenSettings,
  onActivateStatusShortcut,
  onSelectTask,
}: WorkspaceWorklistPageViewProps) {
  const t = useUiText();

  const desktop = useDesktopLayout();
  const narrow = useNarrowBrowserWorkspace();
  const [detailOpen, setDetailOpen] = useState(false);
  useEffect(() => {
    setDetailOpen(narrow && !!(detail?.taskId || missingTaskId));
  }, [narrow, detail?.taskId, missingTaskId]);
  return (
    <WorkspaceChrome
      activePage="worklist"
      statusShortcuts={statusShortcuts}
      mobileContext={{
        title: t("Worklist"),
        meta: taskCount === 1 ? t("1 task") : t("{0} tasks", { "0": taskCount }),
      }}
      {...(unread === undefined ? {} : { unread })}
      {...(artifactSignal === undefined ? {} : { artifactSignal })}
      onOpenProjectCenter={onOpenProjectCenter}
      onOpenChat={onOpenChat}
      onOpenReferences={onOpenReferences}
      onOpenArtifacts={onOpenArtifacts}
      onOpenSkills={onOpenSkills}
      onOpenTimeline={onOpenTimeline}
      onOpenSettings={onOpenSettings}
      onActivateStatusShortcut={onActivateStatusShortcut}
    >
      <section
        className="workspace-grid worklist-workspace-grid"
        aria-label={t("Worklist workspace")}
      >
        {loading ? (
          <section className="panel tasks worklist-page-panel" aria-label={t("Loading Worklist")}>
            <WorkspaceEmptyState>{t("Loading Worklist")}</WorkspaceEmptyState>
          </section>
        ) : unavailable ? (
          <section
            className="panel tasks worklist-page-panel"
            aria-label={t("Worklist unavailable")}
          >
            <WorkspaceEmptyState>{t("Workspace unavailable")}</WorkspaceEmptyState>
          </section>
        ) : desktop && taskCount === 0 && !missingTaskId ? (
          <section className="panel desktop-centered-empty">
            <WorkspaceEmptyState>{t("No Tasks")}</WorkspaceEmptyState>
          </section>
        ) : (
          <WorklistPagePanel
            layout={narrow ? "sheet" : "split"}
            detailOpen={detailOpen}
            onCloseDetail={() => setDetailOpen(false)}
            presentation={desktop ? "content" : "panel"}
            {...(desktop && !missingTaskId
              ? { detailPlaceholder: { title: t("Select a task"), description: "" } }
              : {})}
            modules={modules}
            taskCount={taskCount}
            {...(detail === undefined ? {} : { detail })}
            {...(missingTaskId === undefined ? {} : { missingTaskId })}
            {...(runNote === null || runNote === undefined ? {} : { runNote })}
            onSelectTask={(id) => {
              onSelectTask(id);
              setDetailOpen(true);
            }}
            empty={<WorkspaceEmptyState>{t("No compiled tasks")}</WorkspaceEmptyState>}
          />
        )}
      </section>
    </WorkspaceChrome>
  );
}
