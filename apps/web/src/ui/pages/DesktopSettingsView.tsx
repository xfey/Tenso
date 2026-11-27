import type { ReactNode } from "react";
import { useUiText, type ActionFailureNoticeProps } from "@tutti/ui";
import { LanguageSelect } from "@tutti/ui";
import type { UserLanguage } from "../../user-language.js";
import type {
  ManagedAccountOverview,
  ManagedAccountUsage,
  LocalConsoleProject,
} from "@tutti/api-client";
import {
  DesktopSettingsContent,
  DesktopSettingsSection,
  DesktopSettingRow,
  DesktopSettingValue,
  DesktopSettingAction,
  DesktopSettingsDisclosure,
  DesktopSettingSwitch,
  TextButton,
} from "@tutti/ui";
import { Folder } from "lucide-react";
import type { DesktopSettings } from "../../desktop.js";
import type { AccountRevocationTarget } from "../mappers/managed-account.js";

export type DesktopSettingsViewProps = {
  notificationSettings?: ReactNode;
  presentation?: "native" | "browser";
  language?: { preference: UserLanguage; onChange: (value: UserLanguage) => void };
  removedProjects?: LocalConsoleProject[];
  onRestoreProject?: ((project: LocalConsoleProject) => void) | undefined;
  name: string;
  email: string;
  usage?: ManagedAccountUsage | undefined;
  usageError: ActionFailureNoticeProps | null;
  overview?: ManagedAccountOverview | undefined;
  overviewError: ActionFailureNoticeProps | null;
  pending: boolean;
  directory?: string | undefined;
  settings?: DesktopSettings | undefined;
  settingsError?: string | undefined;
  nativePending: boolean;
  onOpenCredits: () => void;
  onOpenAccount?: () => void;
  onSelectRevoke: (target: AccountRevocationTarget) => void;
  onSignOut: () => void;
  onRevealFolder?: (() => void) | undefined;
  onOpenAtLogin: (enabled: boolean) => void;
  onCheckUpdates: () => void;
  onOpenHelp: () => void;
  onCopyDiagnostics?: (() => void) | undefined;
  onQuit?: (() => void) | undefined;
};

export function DesktopSettingsView(props: DesktopSettingsViewProps) {
  const t = useUiText();
  const native = props.presentation !== "browser";
  const version = props.settings ? (
    <DesktopSettingValue
      value={props.settings.version}
      detail={`build ${props.settings.build}${props.settings.can_check_updates ? "" : t(" · Development build")}`}
    />
  ) : null;

  return (
    <DesktopSettingsContent aria-label={t("Settings")}>
      {props.notificationSettings}
      {native ? (
        <DesktopSettingsSection title={t("This Mac")}>
          {native || props.directory ? (
            <>
              <DesktopSettingRow label={<span>{t("Projects folder")}</span>}>
                {props.onRevealFolder ? (
                  <TextButton
                    onClick={props.onRevealFolder}
                    aria-label={t("Show projects folder in Finder")}
                  >
                    <Folder />
                    <span>{props.directory}</span>
                  </TextButton>
                ) : (
                  <span className="desktop-setting-value">
                    {props.directory ?? t("Unavailable")}
                  </span>
                )}
              </DesktopSettingRow>
            </>
          ) : null}
          {props.removedProjects?.length && props.onRestoreProject ? (
            <DesktopSettingsDisclosure title={t("Removed projects")}>
              {props.removedProjects.map((project) => (
                <DesktopSettingAction
                  key={project.project_id}
                  label={project.display_name}
                  value={t("Restore")}
                  disabled={props.pending}
                  onClick={() => props.onRestoreProject!(project)}
                />
              ))}
            </DesktopSettingsDisclosure>
          ) : null}
          {native && props.settings ? (
            <>
              <DesktopSettingSwitch
                label={t("Open at Login")}
                checked={props.settings.open_at_login}
                disabled={props.nativePending}
                onCheckedChange={props.onOpenAtLogin}
              />
              {props.settings.login_approval_required ? (
                <p className="desktop-setting-note">
                  {t("Allow Tenso in System Settings → Login Items.")}
                </p>
              ) : null}
            </>
          ) : native ? (
            <p className="desktop-setting-note">
              {props.settingsError ?? t("Loading App settings…")}
            </p>
          ) : null}
        </DesktopSettingsSection>
      ) : null}
      <DesktopSettingsSection title="Tenso">
        {props.onOpenAccount ? (
          <DesktopSettingAction
            label={t("Account")}
            value={props.name}
            onClick={props.onOpenAccount}
          />
        ) : null}
        {props.language ? (
          <DesktopSettingRow label={t("Language")}>
            <LanguageSelect {...props.language} />
          </DesktopSettingRow>
        ) : null}
        {props.settings ? (
          props.settings.can_check_updates ? (
            <DesktopSettingAction
              label={t("Version")}
              value={version}
              hint={t("Check for updates")}
              disabled={props.nativePending}
              onClick={props.onCheckUpdates}
            />
          ) : (
            <DesktopSettingRow label={t("Version")}>{version}</DesktopSettingRow>
          )
        ) : null}
        <DesktopSettingAction label={t("Help")} onClick={props.onOpenHelp} />
        {props.onCopyDiagnostics ? (
          <DesktopSettingAction
            label={t("Copy diagnostics")}
            onClick={props.onCopyDiagnostics}
            disabled={props.nativePending}
          />
        ) : null}
        {props.onQuit ? (
          <DesktopSettingAction
            label={t("Quit Tenso")}
            disabled={props.nativePending}
            onClick={props.onQuit}
          />
        ) : null}
      </DesktopSettingsSection>
    </DesktopSettingsContent>
  );
}
