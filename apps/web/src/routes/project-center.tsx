import { DesktopStart, TextButton, useUiText } from "@tutti/ui";
import { relayProjectRouteSegment, type RelayProjectRef } from "@tutti/shared/ids";
import { projectOpenTarget } from "./project-open-context.js";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { getMe, readAccountProjects, isUnauthorized, openProject } from "@tutti/api-client";
import { DocumentTitle } from "../document-title.js";
import { AccountPanelsView, type AccountPanel } from "../ui/pages/AccountPanelsView.js";
import { useAccountManagement } from "./account-management.js";
import { useAccountSignOut } from "./account-sign-out.js";
import { useAccountPayments } from "./account-payments.js";
import { LoginPageView } from "../ui/pages/index.js";
import { useNotify } from "../notifications.js";
import { projectOpenErrorNotice } from "./project-center-open.js";
import { useDesktopEntry } from "./desktop-root.js";
import { AccountPage } from "./account-page.js";
import { AccountCreditsPage } from "./account-credits.js";
import { AccountNotificationSettings } from "./account-notifications.js";
import { DesktopSettingsPage } from "./desktop-settings.js";
import { DesktopLocalProjectPage } from "./desktop-project.js";
import {
  apiOptions,
  invalidateEntryQueries,
  navigate,
  navigateToOpenUrl,
  queryKeys,
  readableError,
  useLoginController,
  useProfileCompletionController,
  useRelayEvents,
} from "./shared.js";

/** Account workspace. Local authority is supplied only by the native App shell. */
export function ProjectCenterPage({
  requestedOpenProjectRef,
  initialPanel,
}: {
  requestedOpenProjectRef?: RelayProjectRef;
  initialPanel?: "credits" | "account" | "settings";
}) {
  const t = useUiText();
  const queryClient = useQueryClient();
  const desktop = useDesktopEntry();
  const notifications = useNotify();
  const login = useLoginController();
  const profile = useProfileCompletionController();
  const [panel, setPanel] = useState<AccountPanel | null>(null);
  useEffect(() => setPanel(null), [initialPanel]);
  const attempted = useRef<string | null>(null);
  const prioritizedRestore = useRef<string | null>(null);
  const createConsumed = useRef(false);
  const me = useQuery({
    queryKey: queryKeys.me,
    queryFn: () => getMe(apiOptions),
    refetchOnMount: !desktop,
    retryOnMount: !desktop,
  });
  const account =
    !isUnauthorized(me.error) && me.data?.account.profile_complete ? me.data.account : null;
  const projects = useQuery({
    queryKey: [...queryKeys.accountProjects, account?.account_ref],
    queryFn: ({ signal }) =>
      readAccountProjects({ baseUrl: apiOptions.relayBaseUrl, credentials: "include" }, signal),
    enabled: account !== null,
    refetchOnWindowFocus: true,
  });
  const management = useAccountManagement(
    account?.account_ref ?? null,
    panel === "account" || initialPanel === "account",
  );
  const payments = useAccountPayments(
    account?.account_ref ?? null,
    panel === "credits" || initialPanel === "credits",
  );
  useRelayEvents(account !== null);
  const local = desktop?.native ? desktop.local : undefined;
  const relayOrigin = new URL(apiOptions.relayBaseUrl, location.origin).origin;
  const requestedLocal = local?.projects.filter(
    (project) =>
      project.relay_origin === relayOrigin && project.relay_project_ref === requestedOpenProjectRef,
  );
  const matchingLocal = requestedLocal?.length === 1 ? requestedLocal[0] : undefined;
  const waitingForRestore = !!matchingLocal?.restore_state && matchingLocal.status !== "online";
  const requestedAccountProject =
    projects.error === null
      ? projects.data?.projects.find(
          (project) => project.relay_project_ref === requestedOpenProjectRef,
        )
      : undefined;
  const next = requestedOpenProjectRef
    ? projectOpenTarget(requestedOpenProjectRef, new URLSearchParams(location.search).get("next"))
    : null;
  const requestKey =
    account && requestedOpenProjectRef
      ? `${account.account_ref}:${requestedOpenProjectRef}:${next ?? ""}`
      : null;
  const activeRequest = useRef(requestKey);
  activeRequest.current = requestKey;
  useEffect(() => {
    activeRequest.current = requestKey;
    return () => {
      activeRequest.current = null;
    };
  }, [requestKey]);
  const openMutation = useMutation({
    mutationFn: (input: { project: RelayProjectRef; key: string | null }) =>
      openProject(apiOptions, input.project),
    onSuccess: (response, input) => {
      if (input.key !== activeRequest.current || input.key === null) return;
      invalidateEntryQueries(queryClient);
      if (response.disposition.kind === "opened" && response.result?.open_url) {
        if (next) navigate(next);
        else navigateToOpenUrl(response.result.open_url);
      } else {
        notifications.notify({
          tone: "warning",
          title: t("Host is offline"),
          titleCopy: { source: "Host is offline" },
        });
      }
    },
    onError: (error, input) => {
      if (input.key === activeRequest.current && input.key !== null)
        notifications.notify(projectOpenErrorNotice(error, t));
    },
  });
  const openRequested = openMutation.mutate;
  useEffect(() => {
    if (!waitingForRestore || !matchingLocal) {
      prioritizedRestore.current = null;
      return;
    }
    if (prioritizedRestore.current === matchingLocal.project_id) return;
    prioritizedRestore.current = matchingLocal.project_id;
    local?.onPrioritizeProjectRestore?.(matchingLocal);
  }, [waitingForRestore, matchingLocal, local]);
  useEffect(() => {
    if (!requestedOpenProjectRef || !account) {
      attempted.current = null;
      return;
    }
    if (projects.isLoading) return;
    // Wait for the native projection before opening a stopped local Host. Never resume it here.
    if (
      desktop?.native &&
      desktop.studio.state !== "lost" &&
      (!local || local.sessionLoading || local.projectsLoading || waitingForRestore)
    )
      return;
    const key = `${account.account_ref}:${requestedOpenProjectRef}:${next ?? ""}`;
    if (attempted.current === key) return;
    attempted.current = key;
    if (matchingLocal && !["online", "reconnecting"].includes(matchingLocal.status)) {
      navigate(`/projects?local=${encodeURIComponent(matchingLocal.project_id)}`, {
        replace: true,
      });
    } else if (requestedAccountProject?.surface === "feishu") {
      navigate(`/projects/${relayProjectRouteSegment(requestedOpenProjectRef)}/settings`, {
        replace: true,
      });
    } else openRequested({ project: requestedOpenProjectRef, key });
  }, [
    requestedOpenProjectRef,
    account?.account_ref,
    projects.isLoading,
    desktop?.native,
    desktop?.studio.state,
    local,
    matchingLocal,
    waitingForRestore,
    requestedAccountProject?.surface,
    next,
    openRequested,
  ]);

  const createRequested = new URLSearchParams(location.search).get("create") === "1";
  useEffect(() => {
    if (!createRequested) {
      createConsumed.current = false;
      return;
    }
    if (
      !desktop?.native ||
      !account ||
      !local ||
      local.sessionLoading ||
      local.sessionError ||
      createConsumed.current
    )
      return;
    createConsumed.current = true;
    local.onCreateOpenChange(true);
    navigate("/projects", { replace: true });
  }, [createRequested, desktop?.native, account?.account_ref, local]);

  const logoutMutation = useAccountSignOut({
    disconnect: () => desktop?.studio.disconnect(),
    onSignedOut: () => {
      setPanel(null);
      management.selectRevoke(null);
    },
  });
  const activeLogin =
    me.error !== null && isUnauthorized(me.error)
      ? login
      : me.data?.account && !me.data.account.profile_complete
        ? profile
        : null;
  if (activeLogin)
    return (
      <>
        <DocumentTitle route={{ kind: "home" }} />
        <LoginPageView {...activeLogin} onBrandClick={() => navigate("/")} />
      </>
    );
  const selected = local?.projects.find(
    (project) => project.project_id === desktop?.selectedLocalId,
  );
  return (
    <>
      <DocumentTitle route={{ kind: "project_center" }} />
      {initialPanel === "account" && account ? (
        <AccountPage
          key={account.account_ref}
          account={account}
          management={management}
          pending={management.pending || logoutMutation.isPending}
          onSignOut={() => logoutMutation.mutate()}
        />
      ) : initialPanel === "credits" && account ? (
        <AccountCreditsPage
          key={account.account_ref}
          account={account.account_ref}
          management={management}
          payments={payments}
        />
      ) : initialPanel === "settings" && account ? (
        <DesktopSettingsPage
          notificationSettings={<AccountNotificationSettings account={account.account_ref} />}
          presentation={desktop?.native ? "native" : "browser"}
          removedProjects={local?.projects.filter((project) => project.hidden) ?? []}
          onRestoreProject={
            local?.onSetProjectHidden
              ? (project) => local.onSetProjectHidden!(project, false)
              : undefined
          }
          name={account.display_name}
          email={account.email}
          {...management}
          pending={management.pending || logoutMutation.isPending}
          directory={local?.defaultProjectsDirectory}
          onOpenCredits={() => setPanel("credits")}
          onOpenAccount={() => navigate("/projects?panel=account")}
          onSelectRevoke={management.selectRevoke}
          onSignOut={() => logoutMutation.mutate()}
        />
      ) : selected && local && desktop?.studio.connection ? (
        <DesktopLocalProjectPage
          project={selected}
          local={local}
          connection={desktop.studio.connection}
        />
      ) : desktop?.selectedLocalId && !local ? (
        <DesktopStart
          title={t("Reconnect this Mac")}
          action={<TextButton onClick={desktop.reconnect}>{t("Connect")}</TextButton>}
        />
      ) : !desktop?.native &&
        (createRequested || new URLSearchParams(location.search).has("local")) ? (
        <DesktopStart
          title={t("Create and manage local projects in the Tenso app.")}
          action={
            <TextButton onClick={() => desktop?.openApp(createRequested)}>
              {t("Open in App")}
            </TextButton>
          }
        />
      ) : requestedOpenProjectRef ? (
        <DesktopStart
          title={
            waitingForRestore
              ? t("Connecting…")
              : openMutation.isPending || openMutation.isIdle
                ? t("Opening project…")
                : t("Project unavailable")
          }
          action={
            openMutation.isPending || openMutation.isIdle ? undefined : (
              <TextButton
                onClick={() => openRequested({ project: requestedOpenProjectRef, key: requestKey })}
              >
                {t("Retry")}
              </TextButton>
            )
          }
        />
      ) : (
        <DesktopStart
          error={
            me.error
              ? readableError(me.error)
              : projects.error
                ? readableError(projects.error)
                : local?.sessionError || undefined
          }
        />
      )}
      {account ? (
        <AccountPanelsView
          payments={payments}
          panel={management.confirmation ? "account" : panel}
          project={undefined}
          accountName={account.display_name}
          email={account.email}
          {...management}
          logoutPending={logoutMutation.isPending}
          onSelectRevoke={management.selectRevoke}
          onConfirmRevoke={management.confirmRevoke}
          onRefresh={() => {
            payments.refresh();
            management.refresh();
            void projects.refetch();
          }}
          onSignOut={() => logoutMutation.mutate()}
          onClose={() => {
            management.selectRevoke(null);
            if (initialPanel === "account") setPanel(null);
            else {
              setPanel(null);
              if (initialPanel) navigate("/projects", { replace: true });
            }
          }}
        />
      ) : null}
    </>
  );
}
