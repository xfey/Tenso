import { useUiText } from "@tutti/ui";
import type { ReactNode } from "react";
import {
  Check,
  ChartColumnBig,
  CircleX,
  FileText,
  ListChecks,
  Library,
  LoaderCircle,
  MonitorPlay,
  Settings,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import type { AccountAvatarProjection } from "@tutti/shared/domain";
import {
  AvatarStack,
  GroupChatIcon,
  SidebarRail,
  SidebarRailButton,
  SidebarStatusEntry,
  WorkspacePage,
  WorkspaceShell,
  WorkspaceStage,
  DesktopWorkspaceFrame,
  DesktopNavItem,
  DesktopProjectSettingsNavItem,
  DesktopViewSwitch,
  useDesktopLayout,
} from "@tutti/ui";

import { AccountAvatar } from "./avatar.js";
import { TuttiBrandMark } from "./brand.js";
import type {
  SidebarStatusShortcutView,
  WorkspaceArtifactSignalView,
} from "./mappers/workspace.js";
import { TuttiSupportCenterSidebarLink } from "./support-center.js";

export type WorkspaceChromePage =
  | "chat"
  | "worklist"
  | "references"
  | "artifacts"
  | "skills"
  | "connectors"
  | "timeline"
  | "settings";

export type WorkspaceMemberView = {
  key: string;
  displayName: string;
  avatar: AccountAvatarProjection;
};

export type WorkspaceUnreadView = {
  chat?: boolean;
  worklist?: boolean;
  references?: boolean;
  skills?: boolean;
};

export type WorkspaceMobileContext = {
  title: ReactNode;
  meta?: ReactNode;
  action?: ReactNode;
};

export type WorkspaceChromeProps = {
  activePage: WorkspaceChromePage;
  statusShortcuts: SidebarStatusShortcutView[];
  unread?: WorkspaceUnreadView;
  artifactSignal?: WorkspaceArtifactSignalView;
  mobileContext: WorkspaceMobileContext;
  desktopContext?: { title: ReactNode; actions?: ReactNode } | undefined;
  rail?: ReactNode;
  children: ReactNode;
  onOpenProjectCenter?: (() => void) | undefined;
  onOpenChat?: (() => void) | undefined;
  onOpenWorklist?: (() => void) | undefined;
  onOpenReferences?: (() => void) | undefined;
  onOpenArtifacts?: (() => void) | undefined;
  onOpenSkills?: (() => void) | undefined;
  onOpenConnectors?: (() => void) | undefined;
  onOpenTimeline?: (() => void) | undefined;
  onOpenSettings?: (() => void) | undefined;
  onActivateStatusShortcut?: ((shortcut: SidebarStatusShortcutView) => void) | undefined;
  getStatusShortcutAriaControls?:
    | ((shortcut: SidebarStatusShortcutView) => string | undefined)
    | undefined;
};

function StatusShortcutIcon({ tone }: { tone: SidebarStatusShortcutView["tone"] }) {
  if (tone === "pending") {
    return <TriangleAlert aria-hidden="true" />;
  }
  if (tone === "failed") {
    return <CircleX aria-hidden="true" />;
  }
  if (tone === "done") {
    return <Check aria-hidden="true" />;
  }

  return <LoaderCircle aria-hidden="true" />;
}

export function WorkspaceMembers({ members }: { members: WorkspaceMemberView[] | undefined }) {
  const t = useUiText();

  if (members === undefined || members.length === 0) {
    return null;
  }

  return (
    <AvatarStack aria-label={t("Members")}>
      {members.map((member) => (
        <AccountAvatar avatar={member.avatar} label={member.displayName} key={member.key} />
      ))}
    </AvatarStack>
  );
}

export function WorkspaceChrome({
  activePage,
  statusShortcuts,
  unread,
  artifactSignal,
  mobileContext,
  desktopContext,
  rail,
  children,
  onOpenProjectCenter,
  onOpenChat,
  onOpenWorklist,
  onOpenReferences,
  onOpenArtifacts,
  onOpenSkills,
  onOpenConnectors,
  onOpenTimeline,
  onOpenSettings,
  onActivateStatusShortcut,
  getStatusShortcutAriaControls,
}: WorkspaceChromeProps) {
  const t = useUiText();

  const desktop = useDesktopLayout();
  if (desktop) {
    const taskView = activePage === "worklist" || activePage === "timeline";
    const libraryView =
      activePage === "references" || activePage === "skills" || activePage === "connectors";
    const activeNavigationPage = libraryView
      ? "library"
      : activePage === "timeline"
        ? "worklist"
        : activePage;
    const entries = [
      {
        key: "chat",
        label: t("Chat"),
        icon: <GroupChatIcon />,
        onClick: onOpenChat,
        badge: unread?.chat ? t("Unread messages") : undefined,
      },
      {
        key: "worklist",
        label: t("Tasks"),
        icon: <ListChecks />,
        onClick: onOpenWorklist,
        badge: unread?.worklist ? t("Unread task updates") : undefined,
      },
      {
        key: "artifacts",
        label: t("Artifacts"),
        icon: <MonitorPlay />,
        onClick: onOpenArtifacts,
        badge: artifactSignal?.status === "live" ? t("Live preview available") : undefined,
      },
      {
        key: "library",
        label: t("Library"),
        icon: <Library />,
        onClick: onOpenReferences,
        badge:
          (activePage !== "references" && unread?.references) ||
          (activePage !== "skills" && unread?.skills)
            ? t("New library updates")
            : undefined,
      },
    ];
    return (
      <DesktopWorkspaceFrame
        rail={rail}
        title={
          taskView ? (
            <DesktopViewSwitch
              label={t("Task view")}
              value={activePage}
              items={[
                { value: "worklist", label: t("Tasks"), onSelect: onOpenWorklist },
                { value: "timeline", label: t("Activity"), onSelect: onOpenTimeline },
              ]}
            />
          ) : libraryView ? (
            <DesktopViewSwitch
              label={t("Library view")}
              value={activePage}
              items={[
                { value: "references", label: t("Files"), onSelect: onOpenReferences },
                { value: "skills", label: t("Skills"), onSelect: onOpenSkills },
                { value: "connectors", label: t("Connectors"), onSelect: onOpenConnectors },
              ]}
            />
          ) : (
            <>
              <span className="desktop-workspace-title">
                {desktopContext?.title ??
                  (activePage === "settings" ? t("Settings") : mobileContext.title)}
              </span>
              {mobileContext.meta ? (
                <span className="desktop-toolbar-meta">{mobileContext.meta}</span>
              ) : null}
            </>
          )
        }
        actions={<>{desktopContext?.actions ?? mobileContext.action}</>}
        navigation={
          <>
            {entries.map((entry) => (
              <DesktopNavItem
                key={entry.key}
                label={entry.label}
                icon={entry.icon}
                nested
                active={activeNavigationPage === entry.key}
                badge={
                  activePage === entry.key && entry.key !== "artifacts" ? undefined : entry.badge
                }
                onClick={() => entry.onClick?.()}
              />
            ))}
            <DesktopProjectSettingsNavItem
              active={activePage === "settings"}
              onClick={() => onOpenSettings?.()}
            />
          </>
        }
      >
        {children}
      </DesktopWorkspaceFrame>
    );
  }
  const showChatBadge = activePage !== "chat" && unread?.chat === true;
  const showWorklistBadge = activePage !== "worklist" && unread?.worklist === true;
  const showArtifactsBadge = artifactSignal?.status === "live";
  const showReferencesBadge = activePage !== "references" && unread?.references === true;
  const showSkillsBadge = activePage !== "skills" && unread?.skills === true;

  return (
    <WorkspacePage>
      <WorkspaceStage {...(rail === undefined ? {} : { rail })}>
        <WorkspaceShell
          className="is-headerless"
          sidebar={
            <SidebarRail
              brand={
                <TuttiBrandMark
                  {...(onOpenProjectCenter === undefined ? {} : { onClick: onOpenProjectCenter })}
                />
              }
              mobileTitle={mobileContext.title}
              {...(mobileContext.meta === undefined ? {} : { mobileMeta: mobileContext.meta })}
              {...(mobileContext.action === undefined
                ? {}
                : { mobileAction: mobileContext.action })}
              {...(statusShortcuts.length === 0
                ? {}
                : {
                    status: statusShortcuts.map((shortcut) => (
                      <SidebarStatusEntry
                        icon={<StatusShortcutIcon tone={shortcut.tone} />}
                        label={shortcut.label}
                        tone={shortcut.tone}
                        onClick={() => onActivateStatusShortcut?.(shortcut)}
                        {...(getStatusShortcutAriaControls?.(shortcut) === undefined
                          ? {}
                          : { "aria-controls": getStatusShortcutAriaControls(shortcut) })}
                        key={shortcut.key}
                      />
                    )),
                  })}
              footer={
                <>
                  <TuttiSupportCenterSidebarLink />
                  <SidebarRailButton
                    icon={<Settings aria-hidden="true" />}
                    label={t("Settings")}
                    active={activePage === "settings"}
                    onClick={activePage === "settings" ? undefined : onOpenSettings}
                  />
                </>
              }
            >
              <SidebarRailButton
                icon={<GroupChatIcon aria-hidden="true" />}
                label={t("Chat")}
                active={activePage === "chat"}
                badge={showChatBadge ? { label: t("Unread messages") } : false}
                onClick={activePage === "chat" ? undefined : onOpenChat}
              />
              <SidebarRailButton
                icon={<ListChecks aria-hidden="true" />}
                label={t("Worklist")}
                active={activePage === "worklist"}
                badge={showWorklistBadge ? { label: t("Unread worklist updates") } : false}
                onClick={activePage === "worklist" ? undefined : onOpenWorklist}
              />
              <SidebarRailButton
                icon={<MonitorPlay aria-hidden="true" />}
                label={t("Artifacts")}
                active={activePage === "artifacts"}
                badge={
                  showArtifactsBadge
                    ? {
                        label: t("Live preview available"),
                        text: t("Live"),
                        variant: "pill",
                      }
                    : false
                }
                onClick={activePage === "artifacts" ? undefined : onOpenArtifacts}
              />
              <SidebarRailButton
                icon={<FileText aria-hidden="true" />}
                label={t("References")}
                active={activePage === "references"}
                badge={showReferencesBadge ? { label: t("New reference files") } : false}
                onClick={activePage === "references" ? undefined : onOpenReferences}
              />
              <SidebarRailButton
                icon={<Sparkles aria-hidden="true" />}
                label={t("Skills")}
                active={activePage === "skills"}
                badge={showSkillsBadge ? { label: t("New skill updates") } : false}
                onClick={activePage === "skills" ? undefined : onOpenSkills}
              />
              <SidebarRailButton
                icon={<ChartColumnBig aria-hidden="true" />}
                label={t("Timeline")}
                active={activePage === "timeline"}
                onClick={activePage === "timeline" ? undefined : onOpenTimeline}
              />
            </SidebarRail>
          }
        >
          {children}
        </WorkspaceShell>
      </WorkspaceStage>
    </WorkspacePage>
  );
}
