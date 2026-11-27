import { useUiText } from "@tutti/ui";
import { useState, type Ref } from "react";
import type { AccountAvatarProjection } from "@tutti/shared/domain";
import { Check, Plus } from "lucide-react";
import {
  ArtifactCommentsAction,
  ArtifactCommentsRail,
  ArtifactsPanel,
  ArtifactFilesView,
  ArtifactFilesAction,
  type ArtifactFilesViewProps,
  ArtifactViewportControl,
  useDesktopLayout,
  SidebarRailButton,
  type ArtifactCommentsRailProps,
  type ArtifactPanelState,
} from "@tutti/ui";

import {
  mapArtifactSidebarSignalFromPanelState,
  type SidebarStatusShortcutView,
} from "../mappers/workspace.js";
import { AccountAvatar } from "../avatar.js";
import { WorkspaceChrome, type WorkspaceUnreadView } from "../workspace-chrome.js";
import { WorkspaceEmptyState, WorkspaceEmptyStateWatermark } from "../workspace-empty-state.js";

export type WorkspaceArtifactsPageViewProps = {
  resultView?: ArtifactFilesViewProps;
  showResult?: boolean;
  hasWeb?: boolean;
  onShowResult?: (show: boolean) => void;
  statusShortcuts: SidebarStatusShortcutView[];
  unread?: WorkspaceUnreadView;
  state: ArtifactPanelState;
  loading?: boolean;
  unavailable?: boolean;
  feedback?: {
    supported: boolean;
    ready: boolean;
    open: boolean;
    canSubmit: boolean;
    submitPending?: boolean;
    submitDisabledReason?: string;
    unavailableReason?: string;
    author: {
      displayName: string;
      avatar: AccountAvatarProjection;
    };
    rail: Omit<ArtifactCommentsRailProps, "author" | "avatar">;
    onOpen: () => void;
    onClose?: () => void;
    onSubmit: () => void;
  };
  iframeRef?: Ref<HTMLIFrameElement>;
  onPreviewLoad?: () => void;
  onOpenProjectCenter?: () => void;
  onOpenChat: () => void;
  onOpenWorklist: () => void;
  onOpenReferences: () => void;
  onOpenSkills?: () => void;
  onOpenTimeline?: () => void;
  onOpenSettings?: () => void;
  onActivateStatusShortcut?: (shortcut: SidebarStatusShortcutView) => void;
};

export function WorkspaceArtifactsPageView({
  resultView,
  showResult = false,
  hasWeb: suppliedHasWeb,
  onShowResult,
  statusShortcuts,
  unread,
  state,
  loading = false,
  unavailable = false,
  feedback,
  iframeRef,
  onPreviewLoad,
  onOpenProjectCenter,
  onOpenChat,
  onOpenWorklist,
  onOpenReferences,
  onOpenSkills,
  onOpenTimeline,
  onOpenSettings,
  onActivateStatusShortcut,
}: WorkspaceArtifactsPageViewProps) {
  const t = useUiText();

  const desktop = useDesktopLayout();
  const [viewport, setViewport] = useState<"desktop" | "phone">("desktop");
  const panelState: ArtifactPanelState = loading
    ? { status: "loading" }
    : unavailable
      ? { status: "not_declared" }
      : state;
  const hasWeb = suppliedHasWeb ?? (state.status === "declared" || state.status === "invalid");
  const feedbackAction =
    hasWeb && !showResult && feedback?.supported === true ? (
      <ArtifactCommentsAction
        active={feedback.open}
        disabled={feedback.open ? !feedback.canSubmit : !feedback.ready}
        {...(feedback.submitPending === undefined ? {} : { pending: feedback.submitPending })}
        title={
          feedback.open
            ? (feedback.submitDisabledReason ?? t("Submit change feedback"))
            : feedback.ready
              ? t("Comments")
              : (feedback.unavailableReason ?? t("Preparing comments"))
        }
        onClick={feedback.open ? feedback.onSubmit : feedback.onOpen}
      />
    ) : undefined;
  const mobileFeedbackAction =
    hasWeb && !showResult && feedback?.supported === true ? (
      <SidebarRailButton
        type="button"
        label={feedback.open ? t("Submit change feedback") : t("Comments")}
        active={feedback.open}
        disabled={feedback.open ? !feedback.canSubmit : !feedback.ready}
        icon={feedback.open ? <Check aria-hidden="true" /> : <Plus aria-hidden="true" />}
        onClick={feedback.open ? feedback.onSubmit : feedback.onOpen}
      />
    ) : undefined;
  const feedbackRail =
    hasWeb && !showResult && feedback?.open === true ? (
      <ArtifactCommentsRail
        {...feedback.rail}
        onClose={feedback.onClose}
        author={feedback.author.displayName}
        avatar={
          <AccountAvatar avatar={feedback.author.avatar} label={feedback.author.displayName} />
        }
      />
    ) : undefined;

  const filesAction =
    hasWeb && resultView && (showResult || (resultView.result?.files.length ?? 0) > 0) ? (
      <ArtifactFilesAction showFiles={showResult} onChange={(show) => onShowResult?.(show)} />
    ) : undefined;

  return (
    <WorkspaceChrome
      activePage="artifacts"
      statusShortcuts={statusShortcuts}
      desktopContext={{
        title:
          showResult || !hasWeb ? (
            t("Artifacts")
          ) : (
            <ArtifactViewportControl value={viewport} onValueChange={setViewport} />
          ),
        actions: (
          <>
            {filesAction}
            {feedbackAction}
          </>
        ),
      }}
      mobileContext={{
        title: showResult
          ? t("Artifacts")
          : panelState.status === "declared"
            ? panelState.title
            : t("Artifacts"),
        ...(mobileFeedbackAction === undefined ? {} : { action: mobileFeedbackAction }),
      }}
      {...(unread === undefined ? {} : { unread })}
      artifactSignal={mapArtifactSidebarSignalFromPanelState(panelState)}
      {...(feedbackRail === undefined ? {} : { rail: feedbackRail })}
      onOpenProjectCenter={onOpenProjectCenter}
      onOpenChat={onOpenChat}
      onOpenWorklist={onOpenWorklist}
      onOpenReferences={onOpenReferences}
      onOpenSkills={onOpenSkills}
      onOpenTimeline={onOpenTimeline}
      onOpenSettings={onOpenSettings}
      onActivateStatusShortcut={onActivateStatusShortcut}
    >
      <section
        className="workspace-grid artifacts-workspace-grid artifact-result-layout"
        aria-label={t("Artifacts")}
      >
        {!desktop && filesAction ? (
          <div className="artifact-files-toolbar">{filesAction}</div>
        ) : null}
        {showResult && resultView ? <ArtifactFilesView {...resultView} /> : null}
        <div className="artifact-web-surface" hidden={showResult}>
          <ArtifactsPanel
            presentation={desktop ? "preview" : "panel"}
            className={desktop && viewport === "phone" ? "is-phone-preview" : undefined}
            state={panelState}
            {...(feedbackAction === undefined ? {} : { headerAction: feedbackAction })}
            {...(iframeRef === undefined ? {} : { iframeRef })}
            {...(onPreviewLoad === undefined ? {} : { onPreviewLoad })}
            {...(unavailable
              ? { empty: <WorkspaceEmptyState>{t("Workspace unavailable")}</WorkspaceEmptyState> }
              : {})}
            emptyWatermark={<WorkspaceEmptyStateWatermark />}
          />
        </div>
      </section>
    </WorkspaceChrome>
  );
}
