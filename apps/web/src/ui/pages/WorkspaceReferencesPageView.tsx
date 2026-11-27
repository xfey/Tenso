import { useUiText } from "@tutti/ui";
import {
  FileUploadAction,
  useDesktopLayout,
  ReferencesPanel,
  type ReferenceDetail,
  type ReferenceFileRow,
  type ReferenceFileSortMode,
} from "@tutti/ui";

import type {
  SidebarStatusShortcutView,
  WorkspaceArtifactSignalView,
} from "../mappers/workspace.js";
import { WorkspaceChrome, type WorkspaceUnreadView } from "../workspace-chrome.js";
import { WorkspaceEmptyState } from "../workspace-empty-state.js";

export type WorkspaceReferencesPageViewProps = {
  statusShortcuts: SidebarStatusShortcutView[];
  unread?: WorkspaceUnreadView;
  artifactSignal?: WorkspaceArtifactSignalView;
  files: ReferenceFileRow[];
  detail?: ReferenceDetail;
  uploadPending?: boolean;
  fileSortMode?: ReferenceFileSortMode;
  loading?: boolean;
  unavailable?: boolean;
  onOpenProjectCenter?: () => void;
  onOpenChat: () => void;
  onOpenWorklist?: () => void;
  onOpenArtifacts?: () => void;
  onOpenSkills?: () => void;
  onOpenConnectors?: () => void;
  onOpenTimeline?: () => void;
  onOpenSettings?: () => void;
  onActivateStatusShortcut?: (shortcut: SidebarStatusShortcutView) => void;
  onSelectFile: (path: string) => void;
  onUploadFile: (file: File) => void;
  onFileSortModeChange?: (mode: ReferenceFileSortMode) => void;
};

export function WorkspaceReferencesPageView({
  statusShortcuts,
  unread,
  artifactSignal,
  files,
  detail,
  uploadPending = false,
  fileSortMode = "time",
  loading = false,
  unavailable = false,
  onOpenProjectCenter,
  onOpenChat,
  onOpenWorklist,
  onOpenArtifacts,
  onOpenSkills,
  onOpenConnectors,
  onOpenTimeline,
  onOpenSettings,
  onActivateStatusShortcut,
  onSelectFile,
  onUploadFile,
  onFileSortModeChange,
}: WorkspaceReferencesPageViewProps) {
  const t = useUiText();

  const desktop = useDesktopLayout();
  const noData = loading || unavailable;

  return (
    <WorkspaceChrome
      activePage="references"
      statusShortcuts={statusShortcuts}
      mobileContext={{
        title: t("References"),
        action: (
          <FileUploadAction
            variant="bare"
            className="sidebar-button reference-upload-button"
            label={t("Upload reference")}
            pendingLabel={t("Uploading reference")}
            pending={uploadPending}
            iconOnly
            onFileUpload={onUploadFile}
          />
        ),
      }}
      {...(unread === undefined ? {} : { unread })}
      {...(artifactSignal === undefined ? {} : { artifactSignal })}
      onOpenProjectCenter={onOpenProjectCenter}
      onOpenChat={onOpenChat}
      onOpenWorklist={onOpenWorklist}
      onOpenArtifacts={onOpenArtifacts}
      onOpenSkills={onOpenSkills}
      onOpenConnectors={onOpenConnectors}
      onOpenTimeline={onOpenTimeline}
      onOpenSettings={onOpenSettings}
      onActivateStatusShortcut={onActivateStatusShortcut}
    >
      <section
        className="workspace-grid references-workspace-grid"
        aria-label={t("Reference files")}
      >
        <ReferencesPanel
          presentation={desktop ? "content" : "panel"}
          files={noData ? [] : files}
          {...(loading
            ? { detail: { title: t("Loading"), unavailableReason: "Loading" } }
            : unavailable
              ? {
                  detail: {
                    title: t("References unavailable"),
                    unavailableReason: t("Workspace unavailable"),
                  },
                }
              : detail === undefined
                ? {}
                : { detail })}
          uploadPending={uploadPending}
          fileSortMode={fileSortMode}
          empty={
            loading ? (
              <WorkspaceEmptyState>{t("Loading reference files")}</WorkspaceEmptyState>
            ) : unavailable ? (
              <WorkspaceEmptyState>{t("Workspace unavailable")}</WorkspaceEmptyState>
            ) : (
              <WorkspaceEmptyState>{t("No reference files")}</WorkspaceEmptyState>
            )
          }
          onSelectFile={onSelectFile}
          onUploadFile={onUploadFile}
          {...(onFileSortModeChange === undefined ? {} : { onFileSortModeChange })}
        />
      </section>
    </WorkspaceChrome>
  );
}
