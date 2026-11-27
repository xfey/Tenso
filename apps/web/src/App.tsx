import { FeishuGroupSetupPage } from "./routes/feishu-group-setup.js";
import { ProjectSettingsBoundary } from "./routes/project-settings.js";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { FailureLocaleContext } from "@tutti/ui";
import { useUserLanguage } from "./user-language.js";
import { FeishuConnectionPage } from "./routes/feishu-connection.js";
import { ManagedProjectConsentPage } from "./routes/managed-project-consent.js";
import { ManagedAccountPage } from "./routes/managed-account.js";

import {
  JoinPage,
  FeishuProjectPage,
  LegacyFeishuProjectRedirect,
  HomePage,
  LocalConsolePage,
  LocalConsoleAccountGatePage,
  ProjectCenterPage,
  ProviderSetupPage,
  WorkspaceArtifactsPage,
  WorkspacePage,
  WorkspaceOnboardingTour,
  WorkspaceProjectRuntime,
  WorkspaceReferencesPage,
  WorkspaceSettingsPage,
  WorkspaceSkillsPage,
  WorkspaceTimelinePage,
  WorkspaceWorklistPage,
} from "./routes/index.js";
import { DocumentTitle } from "./document-title.js";
import { NotificationProvider } from "./notifications.js";
import { CreditRecoveryProvider, CreditRecoveryDialog } from "./routes/credit-recovery.js";
import { useAppRoute } from "./routes/shared.js";
import { installTransientScrollbarBehavior } from "./scrollbars.js";
import { installVisualViewportSizing } from "./viewport.js";
import "@tutti/ui/styles.css";
import "./styles.css";
import { DesktopRoot } from "./routes/desktop-root.js";
import { nativeDesktop } from "./desktop.js";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
});

function AppBody() {
  const route = useAppRoute();
  if (route.kind === "managed_account")
    return (
      <>
        <DocumentTitle route={route} />
        <ManagedAccountPage />
      </>
    );
  if (route.kind === "managed_project_consent")
    return (
      <>
        <DocumentTitle route={route} />
        <ManagedProjectConsentPage />
      </>
    );

  if (route.kind === "local_console") {
    return (
      <>
        <DocumentTitle route={route} />
        <LocalConsolePage />
      </>
    );
  }

  if (route.kind === "local_console_account_gate") {
    return (
      <>
        <DocumentTitle route={route} />
        <LocalConsoleAccountGatePage />
      </>
    );
  }

  if (route.kind === "home") {
    if (nativeDesktop()) return <ProjectCenterPage />;
    return (
      <>
        <DocumentTitle route={route} />
        <HomePage />
      </>
    );
  }

  if (route.kind === "join") {
    return <JoinPage joinToken={route.joinToken} />;
  }

  if (route.kind === "feishu_project") {
    return <FeishuProjectPage relayProjectRef={route.relayProjectRef} />;
  }
  if (route.kind === "feishu_group_setup") return <FeishuGroupSetupPage />;
  if (route.kind === "feishu_connection") return <FeishuConnectionPage entryRef={route.entryRef} />;

  if (route.kind === "legacy_feishu_project") {
    return <LegacyFeishuProjectRedirect relayProjectRef={route.relayProjectRef} />;
  }

  if (route.kind === "setup") {
    return (
      <>
        <DocumentTitle route={route} />
        <ProviderSetupPage />
      </>
    );
  }

  if (route.kind === "project_open") {
    return <ProjectCenterPage requestedOpenProjectRef={route.relayProjectRef} />;
  }

  if (
    route.kind === "workspace" ||
    route.kind === "worklist" ||
    route.kind === "references" ||
    route.kind === "artifacts" ||
    route.kind === "skills" ||
    route.kind === "timeline" ||
    route.kind === "settings"
  ) {
    const page =
      route.kind === "workspace" ? (
        <WorkspacePage relayProjectRef={route.relayProjectRef} />
      ) : route.kind === "worklist" ? (
        <WorkspaceWorklistPage relayProjectRef={route.relayProjectRef} />
      ) : route.kind === "references" ? (
        <WorkspaceReferencesPage relayProjectRef={route.relayProjectRef} />
      ) : route.kind === "artifacts" ? (
        <WorkspaceArtifactsPage relayProjectRef={route.relayProjectRef} />
      ) : route.kind === "skills" ? (
        <WorkspaceSkillsPage relayProjectRef={route.relayProjectRef} />
      ) : route.kind === "timeline" ? (
        <WorkspaceTimelinePage relayProjectRef={route.relayProjectRef} />
      ) : (
        <WorkspaceSettingsPage relayProjectRef={route.relayProjectRef} />
      );

    const workspace = (
      <WorkspaceProjectRuntime
        key={route.relayProjectRef}
        relayProjectRef={route.relayProjectRef}
        accountSettings={route.kind === "settings"}
      >
        {page}
        <WorkspaceOnboardingTour relayProjectRef={route.relayProjectRef} />
      </WorkspaceProjectRuntime>
    );
    return route.kind === "settings" ? (
      <ProjectSettingsBoundary project={route.relayProjectRef}>{workspace}</ProjectSettingsBoundary>
    ) : (
      workspace
    );
  }

  return (
    <ProjectCenterPage
      {...(route.kind === "project_center" && route.panel ? { initialPanel: route.panel } : {})}
    />
  );
}

export function App() {
  const { locale } = useUserLanguage();
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  useEffect(() => {
    const removeScrollbarBehavior = installTransientScrollbarBehavior(document);
    const removeViewportSizing = installVisualViewportSizing(document);

    return () => {
      removeScrollbarBehavior();
      removeViewportSizing();
    };
  }, []);

  return (
    <FailureLocaleContext.Provider value={locale}>
      <QueryClientProvider client={queryClient}>
        <CreditRecoveryProvider>
          <NotificationProvider>
            <DesktopRoot>
              <AppBody />
            </DesktopRoot>
            <CreditRecoveryDialog />
          </NotificationProvider>
        </CreditRecoveryProvider>
      </QueryClientProvider>
    </FailureLocaleContext.Provider>
  );
}
