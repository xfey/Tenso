import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import type {
  LocalConsolePackageUpdateReason,
  LocalConsolePackageUpdateStatus,
} from "@tutti/api-client";

export type LocalConsolePackageUpdateActionView = {
  label: string;
  disabled: boolean;
  description?: string;
};

export function localConsolePackageUpdateReason(
  reason: LocalConsolePackageUpdateReason | undefined,
  t: UiTranslator = englishText,
): string {
  switch (reason) {
    case "console_busy":
      return t("Wait for the current Local Console action to finish.");
    case "host_busy":
      return t("Wait for active project work or questions to finish.");
    case "host_identity_unverified":
      return t("Stop or reopen the affected project before updating.");
    case "update_in_progress":
      return t("Another Tenso update is already in progress.");
    case "update_recovery_required":
      return t("Open Tenso again after closing this page to recover the interrupted update.");
    case "global_prefix_read_only":
      return t("Use your normal terminal installation environment to update Tenso.");
    case "npm_install_failed":
      return t("The npm installation failed. Refresh to check whether it can be retried.");
    case "post_install_validation_failed":
      return t("The installed package could not be verified. Open Tenso again to recover.");
    case "completion_start_failed":
    case "completion_failed":
    case "worker_crashed":
      return t("The update was interrupted. Open Tenso again to recover.");
    case "host_restore_failed":
      return t("Tenso updated, but one or more local projects could not restart.");
    case "installation_not_global":
    case "custom_home":
    case "npm_unavailable":
    case "npm_global_root_mismatch":
    case "npm_version_unsupported":
    case "registry_unavailable":
    case undefined:
      return t("Tenso cannot update from this Local Console.");
  }
}

function updateDescription(
  status: LocalConsolePackageUpdateStatus,
  t: UiTranslator = englishText,
): string | undefined {
  if (status.status !== "updating") {
    return status.status === "blocked" || status.status === "failed"
      ? localConsolePackageUpdateReason(status.reason_code, t)
      : undefined;
  }
  switch (status.phase) {
    case "stopping_hosts":
      return t("Safely stopping online projects.");
    case "installing":
      return t("Installing the new Tenso version.");
    case "restarting":
      return t("Restarting local projects.");
    case "preparing":
    case undefined:
      return t("Preparing the update.");
  }
}

export function localConsolePackageUpdateAction(
  options: {
    update: LocalConsolePackageUpdateStatus | null;
    checking: boolean;
    starting: boolean;
  },
  t: UiTranslator = englishText,
): LocalConsolePackageUpdateActionView | undefined {
  const update = options.update;
  if (
    update === null ||
    update.status === "up_to_date" ||
    (update.latest_version === undefined &&
      update.status !== "updating" &&
      update.status !== "failed")
  ) {
    return undefined;
  }
  const description =
    options.checking && update.status === "ready"
      ? t("Checking update readiness.")
      : updateDescription(update, t);
  return {
    label: update.status === "updating" ? t("Updating…") : t("Restart and Update"),
    disabled:
      update.status !== "ready" || !update.can_update || options.checking || options.starting,
    ...(description === undefined ? {} : { description }),
  };
}
