import { useUiText } from "@tutti/ui";
import {
  FileUploadAction,
  useDesktopLayout,
  SkillsPanel,
  type SkillDetail,
  type SkillRow,
} from "@tutti/ui";

import type {
  SidebarStatusShortcutView,
  WorkspaceArtifactSignalView,
} from "../mappers/workspace.js";
import { WorkspaceChrome, type WorkspaceUnreadView } from "../workspace-chrome.js";
import { WorkspaceEmptyState } from "../workspace-empty-state.js";

export type WorkspaceSkillsPageViewProps = {
  statusShortcuts: SidebarStatusShortcutView[];
  unread?: WorkspaceUnreadView;
  artifactSignal?: WorkspaceArtifactSignalView;
  skills: SkillRow[];
  marketplace?: SkillRow[];
  installPending?: boolean;
  actionsDisabled?: boolean;
  onSelectMarketSkill?: (name: string) => void;
  onInstallSkill?: (name: string) => void;
  onUpdateSkill?: ((name: string) => void) | undefined;
  onCheckUpdates?: (() => void) | undefined;
  detail?: SkillDetail;
  uploadPending?: boolean;
  deletePending?: boolean;
  loading?: boolean;
  unavailable?: boolean;
  onOpenProjectCenter?: () => void;
  onOpenChat: () => void;
  onOpenWorklist: () => void;
  onOpenReferences: () => void;
  onOpenConnectors?: () => void;
  onOpenArtifacts?: () => void;
  onOpenTimeline?: () => void;
  onOpenSettings?: () => void;
  onActivateStatusShortcut?: (shortcut: SidebarStatusShortcutView) => void;
  onSelectSkill: (name: string) => void;
  onUploadSkill: (file: File) => void;
  onDeleteSkill: (name: string) => void;
};

export function WorkspaceSkillsPageView({
  statusShortcuts,
  unread,
  artifactSignal,
  skills,
  marketplace = [],
  installPending = false,
  actionsDisabled = false,
  onSelectMarketSkill,
  onInstallSkill,
  onUpdateSkill,
  onCheckUpdates,
  detail,
  uploadPending = false,
  deletePending = false,
  loading = false,
  unavailable = false,
  onOpenProjectCenter,
  onOpenChat,
  onOpenWorklist,
  onOpenReferences,
  onOpenConnectors,
  onOpenArtifacts,
  onOpenTimeline,
  onOpenSettings,
  onActivateStatusShortcut,
  onSelectSkill,
  onUploadSkill,
  onDeleteSkill,
}: WorkspaceSkillsPageViewProps) {
  const t = useUiText();

  const desktop = useDesktopLayout();
  const noData = loading || unavailable;

  return (
    <WorkspaceChrome
      activePage="skills"
      statusShortcuts={statusShortcuts}
      mobileContext={{
        title: t("Skills"),
        action: (
          <FileUploadAction
            variant="bare"
            className="sidebar-button reference-upload-button"
            label={t("Import ZIP")}
            pendingLabel={t("Importing")}
            pending={uploadPending}
            disabled={actionsDisabled || noData || uploadPending || deletePending || installPending}
            accept=".zip,application/zip,application/x-zip-compressed"
            iconOnly
            onFileUpload={onUploadSkill}
          />
        ),
      }}
      {...(unread === undefined ? {} : { unread })}
      {...(artifactSignal === undefined ? {} : { artifactSignal })}
      onOpenProjectCenter={onOpenProjectCenter}
      onOpenChat={onOpenChat}
      onOpenWorklist={onOpenWorklist}
      onOpenReferences={onOpenReferences}
      onOpenConnectors={onOpenConnectors}
      onOpenArtifacts={onOpenArtifacts}
      onOpenTimeline={onOpenTimeline}
      onOpenSettings={onOpenSettings}
      onActivateStatusShortcut={onActivateStatusShortcut}
    >
      <section className="workspace-grid references-workspace-grid" aria-label={t("Skills")}>
        <SkillsPanel
          presentation={desktop ? "content" : "panel"}
          skills={noData ? [] : skills}
          marketplace={marketplace}
          onUpdateSkill={onUpdateSkill}
          onCheckUpdates={onCheckUpdates}
          installPending={installPending}
          actionsDisabled={actionsDisabled || noData}
          {...(onSelectMarketSkill ? { onSelectMarketSkill } : {})}
          {...(onInstallSkill ? { onInstallSkill } : {})}
          {...(detail === undefined ? {} : { detail })}
          uploadPending={uploadPending}
          deletePending={deletePending}
          empty={
            loading ? (
              <WorkspaceEmptyState>{t("Loading skills")}</WorkspaceEmptyState>
            ) : unavailable ? (
              <WorkspaceEmptyState>{t("Workspace unavailable")}</WorkspaceEmptyState>
            ) : (
              <WorkspaceEmptyState>{t("No skills")}</WorkspaceEmptyState>
            )
          }
          onSelectSkill={onSelectSkill}
          onUploadSkill={onUploadSkill}
          onDeleteSkill={onDeleteSkill}
        />
      </section>
    </WorkspaceChrome>
  );
}
