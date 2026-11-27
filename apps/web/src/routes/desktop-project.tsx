import { ProjectMembersSection } from "./project-members.js";
import { FeishuConnectionSection } from "./feishu-connection-management.js";
import type { RelayProjectRef } from "@tutti/shared/ids";
import { useUiText } from "@tutti/ui";
import { apiOptions } from "./shared.js";
import { ProjectModelAccess, ProjectModelSource } from "./project-model-access.js";
import { useEffect, useState, type ReactNode } from "react";
import type {
  LocalConsoleBrowserConnection,
  LocalConsoleFeishuSetup,
  LocalConsoleProject,
} from "@tutti/api-client";
import {
  nativeDesktop,
  openDesktopBrowser,
  revealDesktopFolder,
  supportsDesktopCapability,
} from "../desktop.js";
import { useNotify } from "../notifications.js";
import {
  DesktopProjectDetailsView,
  DesktopProjectMachineSettings,
} from "../ui/pages/DesktopProjectDetailsView.js";
import type { LocalConsolePageViewProps } from "../ui/pages/LocalConsolePageView.js";

export function DesktopLocalProjectPage(props: {
  project: LocalConsoleProject;
  local: LocalConsolePageViewProps;
  connection: LocalConsoleBrowserConnection;
}) {
  const t = useUiText();

  const notify = useNotify();
  const [result, setResult] = useState<{
    connection: LocalConsoleBrowserConnection;
    id: string;
    data?: LocalConsoleFeishuSetup;
    error?: boolean;
  }>();
  const { project, connection } = props;
  useEffect(() => {
    if (
      project.surface_profile.kind !== "feishu" ||
      !["online", "reconnecting"].includes(project.status)
    )
      return;
    let cancelled = false;
    let pending = false;
    const read = async () => {
      if (pending || connection.signal.aborted || document.visibilityState === "hidden") return;
      pending = true;
      try {
        const data = await connection.client.getFeishuSetup(project.project_id);
        if (!cancelled) setResult({ connection, id: project.project_id, data });
      } catch {
        if (!cancelled && connection.state === "ready")
          setResult({ connection, id: project.project_id, error: true });
      } finally {
        pending = false;
      }
    };
    void read();
    const timer = window.setInterval(() => void read(), 10_000);
    const visible = () => void read();
    document.addEventListener("visibilitychange", visible);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [project.project_id, project.status, project.surface_profile.kind, connection]);
  const current =
    result?.connection === connection && result.id === project.project_id ? result : undefined;
  return (
    <DesktopProjectDetailsView
      {...props}
      members={
        project.surface_profile.kind === "standalone" &&
        project.relay_project_ref &&
        project.relay_origin === new URL(apiOptions.relayBaseUrl, location.origin).origin ? (
          <ProjectMembersSection relayProjectRef={project.relay_project_ref as RelayProjectRef} />
        ) : undefined
      }
      modelSource={<ProjectModelSource project={project} local={props.local} />}
      projectAccess={
        project.relay_origin === new URL(apiOptions.relayBaseUrl, location.origin).origin &&
        project.relay_project_ref ? (
          <ProjectModelAccess
            relayProjectRef={project.relay_project_ref}
            embedded
            localAccess={{ project, local: props.local }}
          />
        ) : undefined
      }
      {...(project.relay_project_ref &&
      project.surface_profile.kind === "feishu" &&
      project.relay_origin === new URL(apiOptions.relayBaseUrl, location.origin).origin
        ? {
            renderFeishuConnection: (fallback: ReactNode, navigation: ReactNode) => (
              <FeishuConnectionSection
                project={project.relay_project_ref as RelayProjectRef}
                fallback={fallback}
                navigation={navigation}
              />
            ),
          }
        : {})}
      feishu={current?.data}
      feishuError={current?.error === true}
      onOpenGroup={(url) => {
        if (!nativeDesktop()) {
          window.open(url, "_blank", "noopener,noreferrer");
          return;
        }
        void openDesktopBrowser(url).catch(() =>
          notify.notify({
            tone: "error",
            title: t("Could not open Feishu"),
            titleCopy: { source: "Could not open Feishu" },
          }),
        );
      }}
      onRevealFolder={
        supportsDesktopCapability("reveal_folder")
          ? () =>
              void revealDesktopFolder(project.project_id).catch(() =>
                notify.notify({
                  tone: "error",
                  title: t("Could not show the project folder"),
                  titleCopy: { source: "Could not show the project folder" },
                }),
              )
          : undefined
      }
    />
  );
}

/** Native folder authority remains in this route adapter. */
export function DesktopProjectMachineSection(props: {
  project: LocalConsoleProject;
  local: LocalConsolePageViewProps;
}) {
  const t = useUiText();

  const notify = useNotify();
  return (
    <DesktopProjectMachineSettings
      {...props}
      onRevealFolder={
        supportsDesktopCapability("reveal_folder")
          ? () =>
              void revealDesktopFolder(props.project.project_id).catch(() =>
                notify.notify({
                  tone: "error",
                  title: t("Could not show the project folder"),
                  titleCopy: { source: "Could not show the project folder" },
                }),
              )
          : undefined
      }
    />
  );
}
