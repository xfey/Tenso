import {
  ProjectSharingProvider,
  ProjectInviteEntry,
  ProjectCreatedInvite,
} from "./project-sharing.js";
import { projectBrowserHandoff } from "./project-open-context.js";
import { AccountSidebarActions, useUiText } from "@tutti/ui";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { getMe, readAccountProjects, isUnauthorized } from "@tutti/api-client";
import { relayProjectRouteSegment, isPrefixedId, ID_PREFIXES } from "@tutti/shared/ids";
import {
  DesktopNavItem,
  DesktopSidebarStatus,
  DesktopShell,
  DesktopProjectNavigation,
  DesktopProjectSettingsNavItem,
  DesktopProjectEntryActions,
  DesktopQuitNotice,
  ProductEntryDialogScope,
  LoadingLines,
} from "@tutti/ui";
import { Folder, ChevronRight, Unplug, RefreshCw, LoaderCircle } from "lucide-react";
import {
  desktopConsoleEntry,
  desktopConsoleFetch,
  nativeDesktop,
  openDesktopBrowser,
  dragDesktopWindow,
} from "../desktop.js";
import { TuttiBrandMark } from "../ui/brand.js";
import { DesktopAppHandoffView } from "../ui/pages/DesktopAppHandoffView.js";
import { desktopNavigationHref, projectOpenTarget } from "@tutti/shared/utils";
import { ProjectInvitationDialog } from "./project-invitation.js";
import { DesktopProjectSignal } from "./desktop-project-signal.js";
import { useDesktopUpdateAction, DesktopUpdates } from "./desktop-updates.js";
import { mapAccountProject } from "../ui/mappers/project-center.js";
import { mergeStudioProjects, groupStudioProjects } from "../ui/mappers/project-studio.js";
import type { LocalConsolePageViewProps } from "../ui/pages/LocalConsolePageView.js";
import { LocalConsolePage } from "./local-console.js";
import { apiOptions, navigate, queryKeys, useAppRoute, useRelayEvents } from "./shared.js";
import { useStudioConnection } from "./project-studio-connection.js";
import { AccountAvatar } from "../ui/avatar.js";
import { useAccountProfile } from "./account-profile.js";
import { useSessionRenewal } from "./session-renewal.js";
import { useAccountNotifications } from "./account-notifications.js";
import { useAccountSignOut } from "./account-sign-out.js";
import { useNotify } from "../notifications.js";

type DesktopEntry = {
  native: boolean;
  studio: ReturnType<typeof useStudioConnection>;
  local?: LocalConsolePageViewProps;
  connecting: boolean;
  reconnect: () => void;
  selectedLocalId: string | null;
  openApp: (create?: boolean) => void;
};
const DesktopEntryContext = createContext<DesktopEntry | null>(null);
export const useDesktopEntry = () => useContext(DesktopEntryContext);

export function DesktopRoot({ children }: { children: ReactNode }) {
  const route = useAppRoute();
  const native = nativeDesktop() !== null;
  const browserWorkspace = [
    "project_center",
    "project_open",
    "workspace",
    "worklist",
    "references",
    "artifacts",
    "skills",
    "timeline",
    "settings",
    "join",
  ].includes(route.kind);
  const content =
    native || browserWorkspace ? (
      <ConnectedDesktop native={native}>{children}</ConnectedDesktop>
    ) : (
      children
    );
  return native ? <DesktopUpdates>{content}</DesktopUpdates> : content;
}

function ConnectedDesktop({ children, native }: { children: ReactNode; native: boolean }) {
  const t = useUiText();
  const updateAction = useDesktopUpdateAction();

  const route = useAppRoute();
  const notify = useNotify();
  const me = useQuery({ queryKey: queryKeys.me, queryFn: () => getMe(apiOptions) });
  const account =
    !isUnauthorized(me.error) && me.data?.account.profile_complete ? me.data.account : null;
  const projects = useQuery({
    queryKey: [...queryKeys.accountProjects, account?.account_ref],
    queryFn: ({ signal }) =>
      readAccountProjects({ baseUrl: apiOptions.relayBaseUrl, credentials: "include" }, signal),
    enabled: account !== null,
    refetchOnWindowFocus: true,
  });
  const profile = useAccountProfile(account?.account_ref ?? null);
  useSessionRenewal(account?.account_ref ?? null);
  useRelayEvents(!!account);
  useAccountNotifications(account?.account_ref ?? null);
  const studio = useStudioConnection(
    native ? account : null,
    native ? desktopConsoleFetch : undefined,
    native ? desktopConsoleEntry : undefined,
  );
  const signOut = useAccountSignOut({ disconnect: () => studio.disconnect() });
  const [appHandoff, setAppHandoff] = useState<"create" | "project" | null>(null);
  const openApp = (create = false) => setAppHandoff(create ? "create" : "project");
  const [collapsedProject, setCollapsedProject] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [initialConnecting, setConnecting] = useState(false);
  const connecting = initialConnecting || studio.recovering;
  const [joinOpen, setJoinOpen] = useState(false);
  const [exitNotice, setExitNotice] = useState<{ projects: string[]; busy: boolean } | null>(null);
  useEffect(() => {
    if (!native) return;
    const listener = (event: Event) => {
      const detail: unknown = (event as CustomEvent<unknown>).detail;
      if (
        detail &&
        typeof detail === "object" &&
        "projects" in detail &&
        Array.isArray(detail.projects)
      )
        setExitNotice({
          projects: detail.projects.filter(
            (id: unknown): id is string =>
              typeof id === "string" && /^prj_[0-9A-HJKMNP-TV-Z]{26}$/.test(id),
          ),
          busy: "busy" in detail && detail.busy === true,
        });
    };
    window.addEventListener("tenso-exit-blocked", listener);
    return () => window.removeEventListener("tenso-exit-blocked", listener);
  }, [native]);
  useEffect(() => {
    setExitNotice(null);
  }, [route]);
  const { connect } = studio;
  useEffect(() => {
    if (!native && !account) return;
    document.body.classList.add("tenso-desktop-active");
    return () => document.body.classList.remove("tenso-desktop-active");
  }, [native, !!account]);
  useEffect(() => {
    if (!account || !native) {
      setConnecting(false);
      return;
    }
    const controller = new AbortController();
    setConnecting(true);
    void desktopConsoleEntry()
      .then((url) => {
        if (!controller.signal.aborted) return connect(url, controller.signal);
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setConnecting(false);
      });
    return () => controller.abort();
  }, [account?.account_ref, connect, attempt, native]);
  const reconnect = () => {
    if (studio.connection) void studio.connection.reconnect().catch(() => {});
    else if (native) setAttempt((value) => value + 1);
    else openApp();
  };
  const selectedLocalId =
    native && route.kind === "project_center"
      ? new URLSearchParams(window.location.search).get("local")
      : null;
  const workspaceRef =
    "relayProjectRef" in route &&
    !["feishu_project", "legacy_feishu_project", "project_open"].includes(route.kind)
      ? route.relayProjectRef
      : null;
  const appProjectRef =
    workspaceRef ?? (route.kind === "project_open" ? route.relayProjectRef : null);
  const appCurrentPath =
    route.kind === "project_open"
      ? new URLSearchParams(location.search).get("next")
      : location.pathname + location.search;
  const appHref =
    appHandoff === "create"
      ? desktopNavigationHref({
          kind: "create",
          relayOrigin: new URL(apiOptions.relayBaseUrl, location.origin).origin,
        })
      : appProjectRef
        ? desktopNavigationHref({
            kind: "project",
            relayOrigin: new URL(apiOptions.relayBaseUrl, location.origin).origin,
            project: appProjectRef,
            next: projectOpenTarget(appProjectRef, appCurrentPath) ?? undefined,
          })
        : "tenso://projects";
  const external = (url: string) => {
    void openDesktopBrowser(url).catch(() =>
      notify.notify({
        tone: "error",
        title: t("Could not open the browser"),
        titleCopy: { source: "Could not open the browser" },
      }),
    );
  };
  const render = (local?: LocalConsolePageViewProps, dialogs?: ReactNode) => {
    const rows = mergeStudioProjects(
      account && projects.error === null
        ? (projects.data?.projects ?? [])
            .filter(
              (project) =>
                !local?.projects.some(
                  (item) =>
                    item.hidden &&
                    item.relay_project_ref === project.relay_project_ref &&
                    item.relay_origin === new URL(apiOptions.relayBaseUrl, location.origin).origin,
                ),
            )
            .map((project) => mapAccountProject(project, t))
        : [],
      local?.projects ?? [],
      new URL(apiOptions.relayBaseUrl, location.origin).origin,
    );
    const running = groupStudioProjects(rows, "computer", "").available;
    const remote = rows.filter(
      (row) => row.account && !row.local && row.account.hostStatus === "online",
    );
    const currentName = rows.find(
      (row) =>
        row.account?.relayProjectRef === workspaceRef ||
        row.local?.relay_project_ref === workspaceRef,
    )?.title;
    const primaryKeys = new Set([...running, ...remote].map((row) => row.key));
    const visibleRows = [
      ...running,
      ...remote,
      ...rows.filter(
        (row) =>
          !primaryKeys.has(row.key) &&
          ((workspaceRef &&
            (row.account?.relayProjectRef === workspaceRef ||
              row.local?.relay_project_ref === workspaceRef)) ||
            (selectedLocalId && row.local?.project_id === selectedLocalId)),
      ),
    ];
    const visibleKeys = new Set(visibleRows.map((row) => row.key));
    const stopped = rows.filter((row) => !visibleKeys.has(row.key));
    const renderProject = (row: (typeof rows)[number]) => {
      const localRef = row.local?.relay_project_ref;
      const ref =
        row.account?.relayProjectRef ??
        (localRef !== undefined && isPrefixedId(localRef, ID_PREFIXES.relayProject)
          ? localRef
          : undefined);
      const workspaceActive = !!ref && workspaceRef === ref;
      const localActive = !!row.local && selectedLocalId === row.local.project_id;
      const active = workspaceActive || localActive;
      const expanded = active && collapsedProject !== row.key;
      const restoring = !!row.local?.restore_state && row.local.status !== "online";
      const open = () => {
        if (restoring && row.local) {
          if (
            ref &&
            row.surface === "standalone" &&
            row.local.relay_origin === new URL(apiOptions.relayBaseUrl, location.origin).origin
          ) {
            navigate(`/projects?open=${relayProjectRouteSegment(ref)}`);
            return;
          }
          local?.onPrioritizeProjectRestore?.(row.local);
        }
        return row.local
          ? row.surface === "feishu" || !["online", "reconnecting"].includes(row.local.status)
            ? navigate(`/projects?local=${encodeURIComponent(row.local.project_id)}`)
            : local?.onOpenProject(row.local)
          : ref
            ? navigate(
                row.surface !== "feishu" && row.account?.hostStatus === "online"
                  ? `/projects?open=${relayProjectRouteSegment(ref)}`
                  : `/projects/${relayProjectRouteSegment(ref)}/settings`,
              )
            : undefined;
      };
      return (
        <div key={row.key}>
          <DesktopNavItem
            label={row.title}
            icon={<Folder />}
            indicator={
              restoring ? (
                <LoaderCircle
                  className="desktop-project-signal is-running"
                  role="img"
                  aria-label={t("Connecting…")}
                />
              ) : ref && row.surface === "standalone" && row.account?.canOpen ? (
                <DesktopProjectSignal
                  key={`${account?.account_ref}:${ref}`}
                  relayProjectRef={ref}
                  online={row.account.hostStatus === "online"}
                  active={workspaceActive}
                />
              ) : undefined
            }
            expanded={expanded}
            onClick={() => {
              if (active) setCollapsedProject(expanded ? row.key : null);
              else {
                setCollapsedProject(null);
                open();
              }
            }}
          />
          {active ? (
            <div hidden={!expanded}>
              {workspaceActive && row.surface !== "feishu" ? (
                <DesktopProjectNavigation />
              ) : (
                <div className="desktop-project-children">
                  <DesktopProjectSettingsNavItem
                    active
                    onClick={() =>
                      row.local
                        ? navigate(`/projects?local=${encodeURIComponent(row.local.project_id)}`)
                        : ref
                          ? navigate(`/projects/${relayProjectRouteSegment(ref)}/settings`)
                          : undefined
                    }
                  />
                </div>
              )}
            </div>
          ) : null}
        </div>
      );
    };
    const hasAccount = account !== null;
    const activePanel = route.kind === "project_center" ? route.panel : null;
    if (!hasAccount)
      return (
        <DesktopEntryContext.Provider
          value={{ native, studio, connecting, reconnect, selectedLocalId, openApp }}
        >
          <div className={native ? "desktop-auth" : undefined}>
            {native ? (
              <div
                className="desktop-auth-drag"
                onMouseDown={(event) => {
                  if (event.button === 0 && event.isTrusted) dragDesktopWindow();
                }}
              />
            ) : null}
            {children}
          </div>
        </DesktopEntryContext.Provider>
      );
    return (
      <DesktopEntryContext.Provider
        value={{
          native,
          studio,
          ...(local ? { local } : {}),
          connecting,
          reconnect,
          selectedLocalId,
          openApp,
        }}
      >
        {exitNotice ? (
          <DesktopQuitNotice
            onWindowDrag={dragDesktopWindow}
            message={
              exitNotice.busy
                ? exitNotice.projects.length
                  ? t("{0} {1} still working. Wait for the work to finish before quitting Tenso.", {
                      "0": exitNotice.projects.length,
                      "1": exitNotice.projects.length === 1 ? t("project is") : t("projects are"),
                    })
                  : t(
                      "Tenso is still working. Wait for the current work to finish before quitting.",
                    )
                : t(
                    "Tenso couldn’t confirm that your projects are ready to close. Keep the app open and check their status.",
                  )
            }
            projects={exitNotice.projects.flatMap((id) => {
              const project = local?.projects.find((item) => item.project_id === id);
              return project
                ? [
                    {
                      id,
                      name: project.display_name,
                      onOpen: () => {
                        setExitNotice(null);
                        if (
                          project.surface_profile.kind === "standalone" &&
                          ["online", "reconnecting"].includes(project.status)
                        ) {
                          local?.onOpenProject(project);
                        } else {
                          navigate(`/projects?local=${encodeURIComponent(id)}`);
                        }
                      },
                    },
                  ]
                : [];
            })}
            onBack={() => setExitNotice(null)}
          />
        ) : null}
        <ProductEntryDialogScope suspended={exitNotice !== null}>
          <ProjectSharingProvider key={account.account_ref} account={account.account_ref}>
            <div hidden={exitNotice !== null}>
              <DesktopShell
                onWindowDrag={native ? dragDesktopWindow : undefined}
                presentation={native ? "native" : "browser"}
                brand={!native ? <TuttiBrandMark /> : undefined}
                navigationKey={window.location.pathname + window.location.search}
                title={
                  workspaceRef
                    ? (currentName ?? t("Workspace"))
                    : activePanel
                      ? t(
                          activePanel === "account"
                            ? "Account"
                            : activePanel === "credits"
                              ? "Credits"
                              : "Settings",
                        )
                      : selectedLocalId
                        ? t("Settings")
                        : ""
                }
                navigation={
                  <DesktopProjectEntryActions
                    createDisabled={native && (!local || local.sessionLoading)}
                    createLabel={!native ? t("Create in App") : undefined}
                    onCreate={() => {
                      if (native && local) local.onCreateOpenChange(true);
                      else openApp(true);
                    }}
                    onJoin={() => setJoinOpen(true)}
                  />
                }
                projects={
                  <>
                    {studio.state !== "lost" &&
                    !local?.sessionError &&
                    (connecting ||
                      projects.isLoading ||
                      local?.sessionLoading ||
                      local?.projectsLoading ||
                      local?.projectsRestoring) ? (
                      <DesktopSidebarStatus
                        label={
                          local?.projectsRestoring
                            ? t("Resuming projects…")
                            : t("Loading projects…")
                        }
                      />
                    ) : null}
                    {projects.error ? (
                      <DesktopNavItem
                        label={t("Retry loading projects")}
                        icon={<RefreshCw />}
                        onClick={() => void projects.refetch()}
                      />
                    ) : null}
                    {visibleRows.map(renderProject)}
                    {workspaceRef &&
                    !rows.some(
                      (row) =>
                        row.account?.relayProjectRef === workspaceRef ||
                        row.local?.relay_project_ref === workspaceRef,
                    ) ? (
                      <div>
                        <div className="desktop-nav-item">
                          <Folder aria-hidden="true" />
                          <span>{t("Workspace")}</span>
                        </div>
                        <DesktopProjectNavigation />
                      </div>
                    ) : null}
                    {stopped.length ? (
                      <details className="desktop-sidebar-stopped">
                        <summary>
                          <ChevronRight aria-hidden="true" />
                          {t("More projects")}
                        </summary>
                        {stopped.map(renderProject)}
                      </details>
                    ) : null}
                  </>
                }
                footer={
                  <>
                    {native &&
                    (!local || local.sessionError || studio.state === "lost") &&
                    !connecting ? (
                      <DesktopNavItem
                        label={t("Reconnect this Mac")}
                        icon={<Unplug />}
                        tone="danger"
                        onClick={reconnect}
                      />
                    ) : null}
                    {account ? (
                      <AccountSidebarActions
                        update={updateAction}
                        name={profile.profile.data?.display_name ?? account.display_name}
                        avatar={
                          <AccountAvatar
                            avatar={profile.profile.data?.avatar ?? account.avatar}
                            label={profile.profile.data?.display_name ?? account.display_name}
                          />
                        }
                        pending={signOut.isPending}
                        onBalance={() => navigate("/projects?panel=credits")}
                        onSettings={() => navigate("/projects?panel=settings")}
                        onSignOut={() => signOut.mutate()}
                      />
                    ) : null}
                  </>
                }
                inviteAction={
                  route.kind === "workspace" &&
                  workspaceRef &&
                  rows.some(
                    (row) =>
                      row.account?.relayProjectRef === workspaceRef && row.surface === "standalone",
                  ) ? (
                    <ProjectInviteEntry
                      project={workspaceRef}
                      name={currentName}
                      presentation="icon"
                    />
                  ) : undefined
                }
                onOpenApp={!native && hasAccount ? () => openApp() : undefined}
                onOpenBrowser={
                  hasAccount && native
                    ? () =>
                        external(
                          new URL(
                            workspaceRef
                              ? projectBrowserHandoff(
                                  workspaceRef,
                                  window.location.pathname + window.location.search,
                                )
                              : "/projects",
                            apiOptions.relayBaseUrl,
                          ).toString(),
                        )
                    : undefined
                }
              >
                {workspaceRef ? (
                  <ProjectCreatedInvite
                    key={`${account.account_ref}:${workspaceRef}`}
                    account={account.account_ref}
                    project={workspaceRef}
                  />
                ) : null}
                {children}
              </DesktopShell>
            </div>
            <ProjectInvitationDialog open={joinOpen} onOpenChange={setJoinOpen} />
            {dialogs}
            {!native ? (
              <DesktopAppHandoffView
                open={appHandoff !== null}
                onOpenChange={(open) => {
                  if (!open) setAppHandoff(null);
                }}
                href={appHref}
                create={appHandoff === "create"}
              />
            ) : null}
          </ProjectSharingProvider>
        </ProductEntryDialogScope>
      </DesktopEntryContext.Provider>
    );
  };
  // Do not mount a workspace before the account shell is known: remounting after
  // authentication would consume one-shot join/history intents and drop drafts.
  if (me.isLoading)
    return (
      <div className="desktop-start">
        <LoadingLines />
      </div>
    );
  return native && studio.connection ? (
    <LocalConsolePage
      key={account!.account_ref}
      desktop
      connection={studio.connection}
      renderSurface={render}
    />
  ) : (
    render()
  );
}
