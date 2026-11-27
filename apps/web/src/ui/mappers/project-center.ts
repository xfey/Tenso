import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import type { RelayProjectRef } from "@tutti/shared/ids";
import type { AccountProjects } from "@tutti/api-client";

import { formatDate } from "./format.js";

export type ProjectCenterProjectView = {
  relayProjectRef: RelayProjectRef;
  displayName: string;
  hostStatus: "online" | "offline" | "unknown";
  membershipLabel: string;
  lastOpenedLabel: string;
  canOpen: boolean;
  surface?: "standalone" | "feishu";
};

export function mapAccountProject(
  project: AccountProjects["projects"][number],
  t: UiTranslator = englishText,
): ProjectCenterProjectView {
  return {
    relayProjectRef: project.relay_project_ref as RelayProjectRef,
    displayName: project.display_name,
    hostStatus: project.host_status,
    surface: project.surface,
    membershipLabel: project.role === "owner" ? t("Owner") : t("Member"),
    lastOpenedLabel: formatDate(project.last_opened_at, t),
    canOpen: project.surface === "standalone" && project.host_status === "online",
  };
}
