import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { getMe, readAccountProjects } from "@tutti/api-client";
import type { RelayProjectRef } from "@tutti/shared/ids";
import {
  DesktopSettingsContent,
  DesktopWorkspaceFrame,
  DesktopSettingsSection,
  DesktopSettingRow,
  LoadingLines,
  QuietButton,
  useUiText,
  useDesktopLayout,
} from "@tutti/ui";
import { DocumentTitle } from "../document-title.js";
import { FeishuConnectionSection } from "./feishu-connection-management.js";
import { ProjectModelAccess } from "./project-model-access.js";
import { apiOptions, navigate, queryKeys, useRelayEvents } from "./shared.js";

/** Feishu account management never needs a platform session or a running project Host. */
export function ProjectSettingsBoundary({
  project,
  children,
}: {
  project: RelayProjectRef;
  children: ReactNode;
}) {
  const t = useUiText();
  const sharedLayout = useDesktopLayout();
  const me = useQuery({ queryKey: queryKeys.me, queryFn: () => getMe(apiOptions) });
  const account = me.error === null ? me.data?.account : undefined;
  const projects = useQuery({
    queryKey: [...queryKeys.accountProjects, account?.account_ref],
    queryFn: ({ signal }) =>
      readAccountProjects({ baseUrl: apiOptions.relayBaseUrl, credentials: "include" }, signal),
    enabled: !!account?.profile_complete,
  });
  useRelayEvents(!!account?.profile_complete);
  if (me.isLoading || (!!account?.profile_complete && projects.isLoading)) return <LoadingLines />;
  const row =
    projects.error === null
      ? projects.data?.projects.find((p) => p.relay_project_ref === project)
      : undefined;
  if (row?.surface !== "feishu") return children;
  const content = (
    <>
      <DocumentTitle
        route={{ kind: "settings", relayProjectRef: project }}
        projectDisplayName={row.display_name}
      />
      <DesktopSettingsContent aria-label={t("Project settings")}>
        {!sharedLayout ? (
          <QuietButton onClick={() => navigate("/projects")}>{t("Projects")}</QuietButton>
        ) : null}
        <DesktopSettingsSection title={t("Project")}>
          <DesktopSettingRow label={t("Project name")}>
            <span className="desktop-setting-value">{row.display_name}</span>
          </DesktopSettingRow>
          <DesktopSettingRow label={t("Where you work")}>
            <span className="desktop-setting-value">{t("Feishu")}</span>
          </DesktopSettingRow>
        </DesktopSettingsSection>
        <ProjectModelAccess relayProjectRef={project} />
        <FeishuConnectionSection project={project} />
      </DesktopSettingsContent>
    </>
  );
  return sharedLayout ? (
    <DesktopWorkspaceFrame title={t("Settings")} navigation={null}>
      {content}
    </DesktopWorkspaceFrame>
  ) : (
    content
  );
}
