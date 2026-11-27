import { diagnosticSummary } from "../diagnostics.js";
import { actionFailureDetails } from "../action-errors.js";
import { useUiText } from "@tutti/ui";
import { useUserLanguage } from "../user-language.js";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  checkDesktopUpdates,
  quitDesktopApp,
  readDesktopSettings,
  revealDesktopFolder,
  supportsDesktopCapability,
  openDesktopBrowser,
  nativeDesktop,
} from "../desktop.js";
import { useNotify } from "../notifications.js";
import {
  DesktopSettingsView,
  type DesktopSettingsViewProps,
} from "../ui/pages/DesktopSettingsView.js";

export function DesktopSettingsPage(
  props: Omit<
    DesktopSettingsViewProps,
    | "settings"
    | "settingsError"
    | "nativePending"
    | "onRevealFolder"
    | "onOpenAtLogin"
    | "onCheckUpdates"
    | "onOpenHelp"
    | "onQuit"
  >,
) {
  const t = useUiText();

  const notify = useNotify();
  const language = useUserLanguage();
  const [pending, setPending] = useState(false);
  const supported = supportsDesktopCapability("app_settings");
  const settings = useQuery({
    queryKey: ["desktop-app-settings"],
    queryFn: () => readDesktopSettings(),
    enabled: supported,
    refetchOnWindowFocus: true,
  });
  const perform = async (operation: () => Promise<void>, title: string) => {
    if (pending) return;
    setPending(true);
    try {
      await operation();
    } catch (error) {
      notify.notify({ tone: "error", title, failure: actionFailureDetails(error, "settings") });
    } finally {
      setPending(false);
    }
  };
  return (
    <DesktopSettingsView
      {...props}
      language={{ preference: language.preference, onChange: language.setLanguage }}
      settings={settings.error ? undefined : settings.data}
      settingsError={
        props.presentation === "browser"
          ? undefined
          : !supported
            ? t("Open login and update settings from the Tenso menu.")
            : settings.error
              ? t("App settings are unavailable. Reopen Settings to try again.")
              : undefined
      }
      nativePending={pending}
      onCopyDiagnostics={() =>
        void perform(async () => {
          await navigator.clipboard.writeText(
            diagnosticSummary({
              version: settings.data?.version,
              build: settings.data?.build,
              language: language.preference,
            }),
          );
          notify.notify({
            tone: "success",
            title: t("Diagnostics copied"),
            titleCopy: { source: "Diagnostics copied" },
          });
        }, t("Could not copy diagnostics"))
      }
      onOpenHelp={() => {
        if (nativeDesktop())
          void perform(
            () => openDesktopBrowser("https://how.tenso.work"),
            t("Could not open Help"),
          );
        else window.open("https://how.tenso.work", "_blank", "noopener,noreferrer");
      }}
      onRevealFolder={
        props.directory && supportsDesktopCapability("reveal_folder")
          ? () =>
              void perform(
                () => revealDesktopFolder("projects"),
                t("Could not show the projects folder"),
              )
          : undefined
      }
      onOpenAtLogin={(enabled) =>
        void perform(async () => {
          await readDesktopSettings(enabled);
          await settings.refetch();
        }, t("Could not change Open at Login"))
      }
      onCheckUpdates={() => void perform(checkDesktopUpdates, t("Could not check for updates"))}
      onQuit={
        supportsDesktopCapability("quit_app")
          ? () => void perform(quitDesktopApp, t("Could not quit Tenso"))
          : undefined
      }
    />
  );
}
