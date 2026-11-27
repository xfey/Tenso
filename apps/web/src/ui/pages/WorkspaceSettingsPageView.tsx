import { useUiText } from "@tutti/ui";
import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import type { ReactNode } from "react";
import type { ProviderUsageProjection } from "@tutti/shared/schemas/api";
import { MAX_PROVIDER_MODEL_NAME_LENGTH } from "@tutti/shared/schemas/api";
import {
  useDesktopLayout,
  DesktopSettingsContent,
  DesktopSettingsSection,
  InlineEditableText,
  SettingsModelEditor,
  SettingsSheet,
  ProjectMemberIdentity,
  type SettingsModelUpdateResult,
  type SettingsSheetSection,
} from "@tutti/ui";

import { AccountAvatar } from "../avatar.js";
import type {
  SettingsView,
  SidebarStatusShortcutView,
  WorkspaceArtifactSignalView,
} from "../mappers/workspace.js";
import { WorkspaceChrome, type WorkspaceUnreadView } from "../workspace-chrome.js";
import { WorkspaceEmptyState } from "../workspace-empty-state.js";

export type WorkspaceSettingsPageViewProps = {
  settings?: SettingsView;
  machineSettings?: ReactNode;
  projectAccess?: ReactNode;
  modelSource?: ReactNode;
  members?: ReactNode;
  providerUsage?: ProviderUsageProjection | undefined;
  statusShortcuts: SidebarStatusShortcutView[];
  unread?: WorkspaceUnreadView;
  artifactSignal?: WorkspaceArtifactSignalView;
  loading?: boolean;
  unavailable?: boolean;
  projectNameSaving?: boolean;
  projectDescriptionSaving?: boolean;
  providerModelOptions?: string[];
  providerModelEditable?: boolean;
  providerModelDiscovering?: boolean;
  providerModelSaving?: boolean;
  onOpenProjectCenter?: () => void;
  onOpenChat: () => void;
  onOpenWorklist: () => void;
  onOpenReferences: () => void;
  onOpenArtifacts?: () => void;
  onOpenSkills?: () => void;
  onOpenTimeline?: () => void;
  onActivateStatusShortcut?: (shortcut: SidebarStatusShortcutView) => void;
  onUpdateProjectDisplayName?: (displayName: string) => Promise<void> | void;
  onUpdateProjectDescription?: (description: string) => Promise<void> | void;
  onDiscoverProviderModels?: () => Promise<void> | void;
  onUpdateProviderDefaultModel?: (
    defaultModel: string,
    expectedDefaultModel: string,
  ) => Promise<SettingsModelUpdateResult> | SettingsModelUpdateResult;
};

const PROJECT_NAME_MAX_LENGTH = 80;
const PROJECT_DESCRIPTION_MAX_LENGTH = 160;

function SettingsMemberList({ members }: { members: SettingsView["project"]["members"] }) {
  const t = useUiText();
  return (
    <ul className="project-members-list" aria-label={t("Members")}>
      {members.map((member) => (
        <li className="project-member" key={member.key}>
          <ProjectMemberIdentity
            displayName={member.displayName}
            isSelf={member.isSelf}
            isOwner={member.isOwner}
            avatar={<AccountAvatar avatar={member.avatar} label={member.displayName} />}
          />
        </li>
      ))}
    </ul>
  );
}

function settingsSections(
  {
    settings,
    modelSource,
    projectAccess,
    members,
    hideHostVersion,
    providerUsage,
    projectNameSaving,
    projectDescriptionSaving,
    providerModelOptions,
    providerModelEditable,
    providerModelDiscovering,
    providerModelSaving,
    onUpdateProjectDisplayName,
    onUpdateProjectDescription,
    onDiscoverProviderModels,
    onUpdateProviderDefaultModel,
  }: {
    settings: SettingsView;
    modelSource: ReactNode;
    projectAccess: ReactNode;
    members: ReactNode;
    hideHostVersion: boolean;
    providerUsage: ProviderUsageProjection | undefined;
    projectNameSaving: boolean;
    projectDescriptionSaving: boolean;
    providerModelOptions: string[];
    providerModelEditable: boolean;
    providerModelDiscovering: boolean;
    providerModelSaving: boolean;
    onUpdateProjectDisplayName: ((displayName: string) => Promise<void> | void) | undefined;
    onUpdateProjectDescription: ((description: string) => Promise<void> | void) | undefined;
    onDiscoverProviderModels: (() => Promise<void> | void) | undefined;
    onUpdateProviderDefaultModel:
      | ((
          defaultModel: string,
          expectedDefaultModel: string,
        ) => Promise<SettingsModelUpdateResult> | SettingsModelUpdateResult)
      | undefined;
  },
  t: UiTranslator = englishText,
): SettingsSheetSection[] {
  return [
    {
      id: "settings-project",
      title: t("Project"),
      rows: [
        {
          label: t("Project name"),
          plain: true,
          value: (
            <InlineEditableText
              value={settings.project.displayName}
              placeholder={t("Untitled project")}
              ariaLabel={t("Project name")}
              maxLength={PROJECT_NAME_MAX_LENGTH}
              saving={projectNameSaving}
              {...(onUpdateProjectDisplayName === undefined
                ? {}
                : { onUpdate: onUpdateProjectDisplayName })}
            />
          ),
        },
        {
          label: t("Description"),
          plain: true,
          value: (
            <InlineEditableText
              value={settings.project.description}
              placeholder={t("Add a project description")}
              ariaLabel={t("Project description")}
              maxLength={PROJECT_DESCRIPTION_MAX_LENGTH}
              allowEmpty
              saving={projectDescriptionSaving}
              {...(onUpdateProjectDescription === undefined
                ? {}
                : { onUpdate: onUpdateProjectDescription })}
            />
          ),
        },
        ...(hideHostVersion ? [] : [{ label: t("Host version"), value: settings.tutti.version }]),
      ],
    },
    {
      id: "settings-provider",
      title: t("Model access"),
      beforeRows: modelSource,
      content: projectAccess,
      rows: [
        ...(modelSource ? [] : [{ label: t("Source"), value: settings.provider.access }]),
        ...(settings.provider.status === t("Configured")
          ? []
          : [{ label: t("Status"), value: settings.provider.status }]),
        {
          label: t("Tokens used"),
          value: providerUsage
            ? providerUsage.total_tokens.toLocaleString(t.locale)
            : t("Unavailable"),
        },
        ...(providerUsage
          ? [
              {
                label: t("Input / output"),
                value: `${providerUsage.totals.input_tokens.toLocaleString(t.locale)} / ${providerUsage.totals.output_tokens.toLocaleString(t.locale)}`,
              },
            ]
          : []),
        ...(settings.provider.model === undefined
          ? []
          : [
              {
                label: t("Model"),
                plain: true,
                value: (
                  <SettingsModelEditor
                    value={settings.provider.model}
                    options={providerModelOptions}
                    maxLength={MAX_PROVIDER_MODEL_NAME_LENGTH}
                    canEdit={providerModelEditable}
                    discovering={providerModelDiscovering}
                    saving={providerModelSaving}
                    {...(onDiscoverProviderModels === undefined
                      ? {}
                      : { onDiscover: onDiscoverProviderModels })}
                    {...(onUpdateProviderDefaultModel === undefined
                      ? {}
                      : { onUpdate: onUpdateProviderDefaultModel })}
                  />
                ),
              },
            ]),
        ...(settings.provider.lastValidated === undefined
          ? []
          : [{ label: t("Last validated"), value: settings.provider.lastValidated }]),
        ...(settings.provider.issue === undefined
          ? []
          : [{ label: t("Issue"), value: settings.provider.issue }]),
      ],
    },
    {
      id: "settings-access",
      title: t("Members & collaboration"),
      content: members,
      rows: members
        ? []
        : [
            {
              label: t("Members"),
              plain: true,
              value: <SettingsMemberList members={settings.project.members} />,
            },
          ],
    },
  ];
}

export function WorkspaceSettingsPageView({
  machineSettings,
  projectAccess,
  modelSource,
  members,
  providerUsage,
  settings,
  statusShortcuts,
  unread,
  artifactSignal,
  loading = false,
  unavailable = false,
  projectNameSaving = false,
  projectDescriptionSaving = false,
  providerModelOptions = [],
  providerModelEditable = false,
  providerModelDiscovering = false,
  providerModelSaving = false,
  onOpenProjectCenter,
  onOpenChat,
  onOpenWorklist,
  onOpenReferences,
  onOpenArtifacts,
  onOpenSkills,
  onOpenTimeline,
  onActivateStatusShortcut,
  onUpdateProjectDisplayName,
  onUpdateProjectDescription,
  onDiscoverProviderModels,
  onUpdateProviderDefaultModel,
}: WorkspaceSettingsPageViewProps) {
  const t = useUiText();

  const desktop = useDesktopLayout();
  return (
    <WorkspaceChrome
      activePage="settings"
      statusShortcuts={statusShortcuts}
      mobileContext={{ title: t("Settings") }}
      {...(unread === undefined ? {} : { unread })}
      {...(artifactSignal === undefined ? {} : { artifactSignal })}
      onOpenProjectCenter={onOpenProjectCenter}
      onOpenChat={onOpenChat}
      onOpenWorklist={onOpenWorklist}
      onOpenReferences={onOpenReferences}
      onOpenArtifacts={onOpenArtifacts}
      onOpenSkills={onOpenSkills}
      onOpenTimeline={onOpenTimeline}
      onActivateStatusShortcut={onActivateStatusShortcut}
    >
      <section className="workspace-grid settings-workspace-grid" aria-label={t("Settings")}>
        <div className="settings-page-grid">
          {(loading || unavailable || !settings) &&
          (machineSettings || members || projectAccess) ? (
            <DesktopSettingsContent>
              {modelSource || projectAccess ? (
                <DesktopSettingsSection title={t("Model access")}>
                  {modelSource}
                  {projectAccess}
                </DesktopSettingsSection>
              ) : null}
              {members ? (
                <DesktopSettingsSection title={t("Members & collaboration")}>
                  {members}
                </DesktopSettingsSection>
              ) : null}
              {machineSettings}
            </DesktopSettingsContent>
          ) : null}
          {(loading || unavailable || !settings) &&
          (machineSettings || members || projectAccess) ? null : loading ? (
            <section className="settings-sheet" aria-label={t("Loading settings")}>
              <WorkspaceEmptyState>{t("Loading settings")}</WorkspaceEmptyState>
            </section>
          ) : unavailable ? (
            <section className="settings-sheet" aria-label={t("Settings unavailable")}>
              <WorkspaceEmptyState>{t("Workspace unavailable")}</WorkspaceEmptyState>
            </section>
          ) : settings === undefined ? (
            <section className="settings-sheet" aria-label={t("Settings unavailable")}>
              <WorkspaceEmptyState>{t("Settings unavailable")}</WorkspaceEmptyState>
            </section>
          ) : (
            <SettingsSheet
              children={machineSettings}
              frameless={desktop}
              presentation={desktop ? "plain" : "sheet"}
              statuses={[settings.connectionStatus]}
              sections={settingsSections(
                {
                  settings,
                  modelSource,
                  projectAccess,
                  members,
                  hideHostVersion: !!machineSettings,
                  providerUsage,
                  projectNameSaving,
                  projectDescriptionSaving,
                  providerModelOptions,
                  providerModelEditable,
                  providerModelDiscovering,
                  providerModelSaving,
                  onUpdateProjectDisplayName,
                  onUpdateProjectDescription,
                  onDiscoverProviderModels,
                  onUpdateProviderDefaultModel,
                },
                t,
              )}
            />
          )}
        </div>
      </section>
    </WorkspaceChrome>
  );
}
