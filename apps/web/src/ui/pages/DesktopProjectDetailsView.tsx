import { useUiText } from "@tutti/ui";
import { useState, type ReactNode } from "react";
import type { LocalConsoleFeishuSetup, LocalConsoleProject } from "@tutti/api-client";
import { normalizeFeishuGroupChatUrl } from "@tutti/shared/utils";
import {
  DesktopSettingsContent,
  DesktopSettingsSection,
  DesktopSettingRow,
  DesktopSettingAction,
  QuietButton,
  TextButton,
  useBrowserWorkspaceLayout,
} from "@tutti/ui";
import { ArrowUpRight, Folder } from "lucide-react";
import type { LocalConsolePageViewProps } from "./LocalConsolePageView.js";
import { LocalProjectActions } from "./LocalConsolePageView.js";

type MachineSettingsProps = {
  project: LocalConsoleProject;
  local: LocalConsolePageViewProps;
  onRevealFolder?: (() => void) | undefined;
};

/** The same local controls are used in both Standalone and Feishu project settings. */
export function DesktopProjectMachineSettings(props: MachineSettingsProps) {
  const t = useUiText();
  const browser = useBrowserWorkspaceLayout();

  const { project, local } = props;
  const [removing, setRemoving] = useState(false);
  const running = ["online", "reconnecting"].includes(project.status);
  return (
    <DesktopSettingsSection title={t("Local project management")} tone="subtle">
      <DesktopSettingRow
        label={
          <span>
            {project.status === "online"
              ? t("Running")
              : project.status === "reconnecting"
                ? t("Connecting")
                : project.status === "workspace-missing"
                  ? t("Folder missing")
                  : project.status === "workspace-replaced"
                    ? t("Folder changed")
                    : t("Stopped")}
          </span>
        }
      >
        <div className="desktop-project-actions">
          <LocalProjectActions
            project={project}
            pending={local.launchPending || !!local.projectActionPending}
            showPrimary={!running}
            showInvite={false}
            onLaunch={() => local.onLaunchExisting(project)}
            onOpen={() => local.onOpenProject(project)}
            onCopyInvite={() => local.onCopyInvite(project)}
            onConnectFeishu={() => local.onConnectFeishu(project)}
            onStop={() => local.onStopProject(project)}
          />
        </div>
      </DesktopSettingRow>
      <DesktopSettingRow label={<span>{t("Project folder")}</span>}>
        {props.onRevealFolder ? (
          <TextButton
            aria-label={t("Show project folder in Finder")}
            onClick={props.onRevealFolder}
          >
            <Folder />
            <span>{project.workspace_path}</span>
          </TextButton>
        ) : (
          <span className="desktop-setting-value">{project.workspace_path}</span>
        )}
      </DesktopSettingRow>
      {!running && local.onRelocateProject ? (
        <DesktopSettingAction
          label={t("Locate folder")}
          disabled={!!local.projectActionPending || local.launchPending}
          onClick={() => local.onRelocateProject!(project)}
        />
      ) : null}
      {project.host_version ? (
        <DesktopSettingRow label={<span>{t("Host version")}</span>}>
          <span className="desktop-setting-value">{project.host_version}</span>
        </DesktopSettingRow>
      ) : null}
      {!running && local.onSetProjectHidden ? (
        removing ? (
          <DesktopSettingRow label={t("Files and history will be kept.")}>
            <div className="desktop-setting-controls">
              <TextButton onClick={() => setRemoving(false)}>{t("Cancel")}</TextButton>
              <QuietButton
                disabled={!!local.projectActionPending || local.launchPending}
                onClick={() => local.onSetProjectHidden!(project, true)}
              >
                {t("Remove")}
              </QuietButton>
            </div>
          </DesktopSettingRow>
        ) : (
          <DesktopSettingAction
            label={browser ? t("Remove from this computer") : t("Remove from this Mac")}
            onClick={() => setRemoving(true)}
          />
        )
      ) : null}
    </DesktopSettingsSection>
  );
}

/** Model source and explicit grant operations stay outside machine lifecycle controls. */
export function DesktopProjectModelSource({
  project,
  local,
  authorizationDisabled = false,
}: MachineSettingsProps & { authorizationDisabled?: boolean }) {
  const t = useUiText();
  const managed = project.provider_status === "managed";
  const running = ["online", "reconnecting"].includes(project.status);
  const value = managed ? (
    <>
      {t("Tenso credit")}
      {authorizationDisabled ? <small> ({t("Disabled")})</small> : null}
    </>
  ) : (
    t("Custom endpoint")
  );
  const change = managed
    ? local.onSwitchModelAccess
    : !running && project.relay_project_ref
      ? local.onAuthorizeExisting
      : undefined;
  return (
    <>
      {change ? (
        <DesktopSettingAction
          label={t("Source")}
          value={value}
          hint={managed ? t("Change") : t("Use Tenso credit")}
          disabled={!!local.projectActionPending || local.launchPending}
          onClick={() => change(project)}
        />
      ) : (
        <DesktopSettingRow label={t("Source")}>
          <span className="desktop-setting-value">{value}</span>
        </DesktopSettingRow>
      )}
    </>
  );
}

export function DesktopProjectDetailsView(
  props: MachineSettingsProps & {
    members?: ReactNode;
    projectAccess?: ReactNode;
    modelSource?: ReactNode;
    renderFeishuConnection?: (fallback: ReactNode, navigation: ReactNode) => ReactNode;
    feishu?: LocalConsoleFeishuSetup | undefined;
    feishuError?: boolean;
    onOpenGroup: (url: string) => void;
  },
) {
  const t = useUiText();

  const { project, local } = props;
  const running = ["online", "reconnecting"].includes(project.status);
  const connected = running && props.feishu?.state === "connected";
  const groupUrl =
    connected && props.feishu?.state === "connected"
      ? normalizeFeishuGroupChatUrl(props.feishu.group_url)
      : undefined;
  return (
    <DesktopSettingsContent aria-label={t("Project settings")}>
      <DesktopSettingsSection title={t("Project")}>
        <DesktopSettingRow label={<span>{t("Project name")}</span>}>
          <span className="desktop-setting-value">{project.display_name}</span>
        </DesktopSettingRow>
        <DesktopSettingRow label={<span>{t("Where you work")}</span>}>
          <span className="desktop-setting-value">
            {project.surface_profile.kind === "feishu" ? t("Feishu") : t("Tenso Workspace")}
          </span>
        </DesktopSettingRow>
      </DesktopSettingsSection>
      <DesktopSettingsSection title={t("Model access")}>
        {props.modelSource ?? <DesktopProjectModelSource {...props} />}
        {project.provider_model && project.provider_status !== "managed" ? (
          <DesktopSettingRow label={t("Model")}>
            <span className="desktop-setting-value">{project.provider_model}</span>
          </DesktopSettingRow>
        ) : null}
        {props.projectAccess}
      </DesktopSettingsSection>
      {project.surface_profile.kind === "feishu"
        ? (props.renderFeishuConnection ?? ((fallback: ReactNode) => fallback))(
            <DesktopSettingsSection title={t("Feishu connection")}>
              <DesktopSettingRow
                label={
                  <span>
                    {!running
                      ? t("Project stopped")
                      : connected
                        ? t("Connected")
                        : props.feishuError
                          ? t("Unavailable")
                          : props.feishu
                            ? t("Not connected")
                            : t("Checking connection…")}
                  </span>
                }
              >
                {groupUrl ? (
                  <QuietButton onClick={() => props.onOpenGroup(groupUrl)}>
                    {t("Open in Feishu")} <ArrowUpRight />
                  </QuietButton>
                ) : running ? (
                  <QuietButton
                    disabled={local.launchPending || !!local.projectActionPending}
                    onClick={() => local.onConnectFeishu(project)}
                  >
                    {connected ? t("Connection details") : t("Connect")}
                  </QuietButton>
                ) : null}
              </DesktopSettingRow>
            </DesktopSettingsSection>,
            groupUrl ? (
              <QuietButton onClick={() => props.onOpenGroup(groupUrl)}>
                {t("Open in Feishu")} <ArrowUpRight />
              </QuietButton>
            ) : null,
          )
        : null}
      {props.members}
      <DesktopProjectMachineSettings {...props} />
    </DesktopSettingsContent>
  );
}
