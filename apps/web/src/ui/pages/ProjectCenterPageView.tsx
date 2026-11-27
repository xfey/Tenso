import { ProjectLocalHandoffView } from "./ProjectLocalHandoffView.js";
import { useUiText } from "@tutti/ui";
import { Plus, RefreshCw } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  ActionButton,
  QuietButton,
  IconButton,
  EmptyState,
  LoadingLines,
  ProjectJoinDialog,
  ProjectStudio,
  StudioProjectRow,
  StudioProjectDetails,
  StudioComputerRail,
  StudioComputerActions,
  StudioUnavailableProjects,
} from "@tutti/ui";
import type { ProjectCenterProjectView } from "../mappers/project-center.js";
import {
  groupStudioProjects,
  mergeStudioProjects,
  type StudioProject,
} from "../mappers/project-studio.js";
import { TuttiProductBrand } from "../brand.js";
import { TensoMacDownload } from "../mac-download.js";
import { LocalProjectActions, type LocalConsolePageViewProps } from "./LocalConsolePageView.js";
import { ProjectAccountSignOutButton } from "./ProjectAccountSignOutButton.js";

export type ProjectCenterPageViewProps = {
  onRequestNewProject?: () => void;
  connectionDiagnostic?: string | null;
  local?: LocalConsolePageViewProps;
  localDialogs?: ReactNode;
  connectionState?: "connected" | "disconnected" | "lost";
  onDisconnect?: () => void;
  relayOrigin?: string;
  account: {
    displayName: string;
  } | null;
  projects: ProjectCenterProjectView[];
  loading: boolean;
  error: string | null;
  openPending: boolean;
  logoutPending: boolean;
  accountActions?: ReactNode;
  truncated?: boolean;
  onProjectDetails?: (project: ProjectCenterProjectView) => void;
  joinLinkForm: {
    value: string;
    error: string | null;
    onChange: (value: string) => void;
    onSubmit: () => void;
  };
  joinOpen: boolean;
  localScopeHref: string;
  localHandoffOpen: boolean;
  localHandoffStatus: "opening" | "failed";
  localHandoffRetryHref: string;
  onJoinOpenChange: (open: boolean) => void;
  onLocalHandoffOpenChange: (open: boolean) => void;
  onLocalScopeSelect: () => void;
  onCopyLaunchCommand: (command: string) => void;
  onBrandClick: () => void;
  onLogout: () => void;
  onOpenProject: (relayProjectRef: ProjectCenterProjectView["relayProjectRef"]) => void;
};

export function ProjectCenterPageView(props: ProjectCenterPageViewProps) {
  const t = useUiText();

  const [computerSelected, setComputerSelected] = useState(false);
  const [search, setSearch] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [unavailableOpen, setUnavailableOpen] = useState(false);
  const local = props.local;
  const connected = local !== undefined && local.sessionError === null;
  const computerScope = computerSelected && connected;
  useEffect(() => {
    if (!connected) {
      setComputerSelected(false);
      setSearch("");
      setSelectedKey(null);
      setUnavailableOpen(false);
    }
  }, [connected]);
  const changeScope = (computer: boolean) => {
    if (computer === computerScope) return;
    setComputerSelected(computer);
    setSearch("");
    setUnavailableOpen(false);
    setSelectedKey(null);
  };
  const rows = mergeStudioProjects(
    props.projects,
    connected ? local.projects : [],
    props.relayOrigin ?? "",
  );
  const { available, unavailable } = groupStudioProjects(
    rows,
    computerScope ? "computer" : "account",
    search,
  );
  const visible = [...available, ...(unavailableOpen ? unavailable : [])];
  const selectionVisible = visible.some((row) => row.key === selectedKey);
  useEffect(() => {
    if (!selectionVisible) setSelectedKey(null);
  }, [selectionVisible]);
  const selectOnComputer = (row: StudioProject) => {
    changeScope(true);
    setUnavailableOpen(row.local?.status !== "online" && row.local?.status !== "reconnecting");
    setSelectedKey(row.key);
  };
  const primary = (row: StudioProject) => {
    if (computerScope && row.local && local) {
      const project = row.local;
      const pending = local.projectActionPending !== null || local.launchPending;
      if (project.status === "online" || project.status === "reconnecting") {
        if (row.surface === "feishu")
          return (
            <QuietButton
              type="button"
              disabled={pending}
              onClick={() => local.onConnectFeishu(project)}
            >
              {t("Connect")}
            </QuietButton>
          );
        return (
          <QuietButton
            type="button"
            disabled={pending || !project.open_url}
            onClick={() => local.onOpenProject(project)}
          >
            {t("Open")}
          </QuietButton>
        );
      }
      return (
        <QuietButton
          type="button"
          disabled={pending}
          onClick={() => local.onLaunchExisting(project)}
        >
          {t("Resume")}
        </QuietButton>
      );
    }
    return row.account?.canOpen ? (
      <QuietButton
        type="button"
        disabled={props.openPending}
        onClick={() => props.onOpenProject(row.account!.relayProjectRef)}
      >
        {t("Open")}
      </QuietButton>
    ) : row.surface === "feishu" ? (
      <span>{t("In Feishu")}</span>
    ) : null;
  };
  const renderRow = (row: StudioProject) => (
    <StudioProjectRow
      key={`${computerScope ? "computer" : "account"}:${row.key}`}
      title={row.title}
      status={
        computerScope
          ? row.local?.status === "online"
            ? "online"
            : row.local?.status === "reconnecting"
              ? "connecting"
              : "stopped"
          : row.account!.hostStatus
      }
      meta={`${row.surface === "feishu" ? "Feishu" : "Tenso Workspace"} · ${row.account?.membershipLabel ?? "Local only"}`}
      local={!computerScope && Boolean(row.local)}
      selected={row.key === selectedKey}
      onSelect={() => setSelectedKey((current) => (current === row.key ? null : row.key))}
      action={primary(row)}
    >
      <StudioProjectDetails
        title={row.title}
        actions={
          <>
            {computerScope && row.local && local ? (
              <LocalProjectActions
                project={row.local}
                showPrimary={false}
                pending={local.projectActionPending !== null || local.launchPending}
                onLaunch={() => local.onLaunchExisting(row.local!)}
                onOpen={() => local.onOpenProject(row.local!)}
                onCopyInvite={() => local.onCopyInvite(row.local!)}
                onConnectFeishu={() => local.onConnectFeishu(row.local!)}
                onStop={() => local.onStopProject(row.local!)}
                {...(local.onAuthorizeExisting
                  ? { onAuthorize: () => local.onAuthorizeExisting!(row.local!) }
                  : {})}
              />
            ) : null}
            {!computerScope && row.local ? (
              <QuietButton type="button" onClick={() => selectOnComputer(row)}>
                {t("Manage on this computer")}
              </QuietButton>
            ) : null}
            {row.account ? (
              <QuietButton type="button" onClick={() => props.onProjectDetails?.(row.account!)}>
                {t("Project settings")}
              </QuietButton>
            ) : null}
          </>
        }
      >
        <p>
          {row.surface === "feishu"
            ? t("Collaboration happens in your Feishu group.")
            : t("Your shared Tenso workspace.")}
        </p>
        {computerScope && row.local ? (
          <>
            <p>{row.local.workspace_path}</p>
            <p>
              {row.local.status === "online" || row.local.status === "reconnecting"
                ? t("Running on this computer")
                : t("Stopped on this computer")}
            </p>
          </>
        ) : null}
      </StudioProjectDetails>
    </StudioProjectRow>
  );
  return (
    <>
      <ProjectStudio
        brand={<TuttiProductBrand onClick={props.onBrandClick} />}
        account={
          props.accountActions ??
          (props.account ? (
            <ProjectAccountSignOutButton pending={props.logoutPending} onSignOut={props.onLogout} />
          ) : null)
        }
        actions={
          <>
            <TensoMacDownload />
            <QuietButton type="button" onClick={() => props.onJoinOpenChange(true)}>
              {t("Join project")}
            </QuietButton>
            {connected ? (
              <ActionButton
                type="button"
                disabled={local.sessionLoading}
                onClick={() => local.onCreateOpenChange(true)}
              >
                <Plus aria-hidden="true" />
                {t("New project")}
              </ActionButton>
            ) : (
              <ActionButton asChild>
                <a
                  href={props.localScopeHref}
                  onClick={props.onRequestNewProject ?? props.onLocalScopeSelect}
                >
                  <Plus aria-hidden="true" />
                  {t("New project")}
                </a>
              </ActionButton>
            )}
          </>
        }
        toolbar={{
          local: computerScope,
          connected,
          onLocalChange: changeScope,
          search,
          onSearchChange: (value) => {
            setSearch(value);
            setUnavailableOpen(Boolean(value.trim()));
          },
        }}
        rail={
          <StudioComputerRail
            state={
              connected ? "connected" : props.connectionState === "lost" ? "lost" : "disconnected"
            }
            {...(local?.version ? { version: local.version } : {})}
          >
            {connected ? (
              <>
                <StudioComputerActions>
                  <IconButton
                    type="button"
                    label={t("Refresh projects")}
                    icon={<RefreshCw aria-hidden="true" />}
                    disabled={local.projectsLoading}
                    onClick={local.onRefresh}
                  />
                  <QuietButton type="button" onClick={props.onDisconnect}>
                    {t("Disconnect")}
                  </QuietButton>
                </StudioComputerActions>
                {local.packageUpdateAction ? (
                  <QuietButton
                    type="button"
                    disabled={local.packageUpdateAction.disabled}
                    onClick={local.onPackageUpdate}
                    title={local.packageUpdateAction.description}
                  >
                    {local.packageUpdateAction.label}
                  </QuietButton>
                ) : null}
              </>
            ) : (
              <>
                <ActionButton asChild>
                  <a href={props.localScopeHref} onClick={props.onLocalScopeSelect}>
                    {t("Connect this computer")}
                  </a>
                </ActionButton>
                <QuietButton asChild>
                  <a href="tenso://projects">{t("Open Local Console")}</a>
                </QuietButton>
              </>
            )}
          </StudioComputerRail>
        }
      >
        {(computerScope ? local.projectsLoading : props.loading) ? <LoadingLines /> : null}
        {!computerScope && props.error ? <EmptyState tone="error">{props.error}</EmptyState> : null}
        {!(computerScope ? local.projectsLoading : props.loading) &&
        available.length + unavailable.length === 0 ? (
          <EmptyState>{search ? t("No matching projects.") : t("No projects yet.")}</EmptyState>
        ) : null}
        {available.map(renderRow)}
        {unavailable.length > 0 ? (
          <StudioUnavailableProjects
            label={computerScope ? t("Not running") : t("Currently unavailable")}
            count={unavailable.length}
            open={unavailableOpen}
            onOpenChange={setUnavailableOpen}
          >
            {unavailable.map(renderRow)}
          </StudioUnavailableProjects>
        ) : null}
        {!computerScope && props.truncated ? (
          <EmptyState>{t("Only your 100 most recent account projects are shown.")}</EmptyState>
        ) : null}
      </ProjectStudio>
      {props.localDialogs}
      <ProjectJoinDialog
        open={props.joinOpen}
        onOpenChange={props.onJoinOpenChange}
        inputLabel={t("Invitation link or message")}
        placeholder={t("Paste an invitation link or message")}
        value={props.joinLinkForm.value}
        error={props.joinLinkForm.error}
        onValueChange={props.joinLinkForm.onChange}
        aria-label={t("Join a project")}
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          props.joinLinkForm.onSubmit();
        }}
      />
      <ProjectLocalHandoffView {...props} />
    </>
  );
}
