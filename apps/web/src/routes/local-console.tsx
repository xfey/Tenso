import { markCreatedProjectInvite } from "./project-sharing.js";
import { useQueryClient } from "@tanstack/react-query";
import { accountManagementKeys } from "./account-management.js";
import {
  creditRestoreRequestEnded,
  restoreProjectCredit,
  type CreditRestoreRequest,
} from "./restore-project-credit.js";
import { formatCredits } from "@tutti/shared/utils";
import { ProjectProviderSwitch } from "./project-provider-switch.js";
import { navigate, queryKeys } from "./shared.js";
import { UserActionError } from "../action-errors.js";
import { useUiText } from "@tutti/ui";
import { useCreditRecoveryRefresh } from "./credit-recovery.js";
import { actionFailureDetails } from "../action-errors.js";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  createLocalConsoleApiClient,
  TuttiApiError,
  type LocalConsoleBootstrap,
  type LocalConsoleFeishuSetup,
  type LocalConsolePackageUpdateStatus,
  type LocalConsoleProject,
  type ManagedProjectPreparation,
  type LocalConsoleBrowserConnection,
} from "@tutti/api-client";
import { createIdempotencyKey, type RelayProjectRef } from "@tutti/shared/ids";
import { validateManagedPreparation, managedRecoveryRequest } from "./managed-project-entry.js";

import { useNotify } from "../notifications.js";
import type { LocalConsolePageViewProps } from "../ui/pages/LocalConsolePageView.js";
import {
  LocalConsolePageView,
  type LocalConsoleCreateStep,
  type LocalConsoleCreateDraft,
  type LocalConsoleFeishuConnectionView,
} from "../ui/pages/index.js";
import {
  createLocalConsoleAccountGateUrl,
  parseLocalConsoleAccountReturn,
} from "./local-console-account-continuation.js";
import {
  createLocalConsoleDraft,
  updateLocalConsoleDraftWorkspace,
  localConsoleProjectMetadata,
} from "./local-console-draft.js";
import {
  localConsoleCreateSteps,
  canContinueLocalConsoleStep,
} from "../ui/mappers/local-console-setup.js";
import { readableError, relayBaseUrl } from "./shared.js";
import {
  localConsolePackageUpdateAction,
  localConsolePackageUpdateReason,
} from "./local-console-package-update.js";
import { buildWorkspaceInviteText } from "./workspace-invite.js";
import { startManagedProject, type ManagedStartStage } from "./managed-project-start.js";
import { navigateToOpenUrl } from "./shared.js";
import { nativeDesktop, openDesktopBrowser } from "../desktop.js";

const EMPTY_FORM = createLocalConsoleDraft();

type LocalConsoleFeishuConnection = LocalConsoleFeishuConnectionView & {
  projectId: string;
};

function feishuConnectionFromSetup(
  project: LocalConsoleProject,
  setup: LocalConsoleFeishuSetup,
): LocalConsoleFeishuConnection {
  const identity = {
    projectId: project.project_id,
    projectName: project.display_name,
    ...(project.relay_project_ref ? { relayProjectRef: project.relay_project_ref } : {}),
  };
  if (setup.state === "connected") {
    return {
      ...identity,
      state: "connected",
      ...(setup.group_url === undefined ? {} : { groupUrl: setup.group_url }),
    };
  }
  if (setup.state === "account_handoff_required") {
    return { ...identity, state: "account_handoff_required" };
  }
  if (setup.visibility === "visible_once") {
    return { ...identity, state: "pairing_required", command: setup.command };
  }
  return { ...identity, state: "not_recoverable" };
}

function accountGateWebBaseUrl(): string {
  return import.meta.env.DEV ? window.location.origin : relayBaseUrl;
}

function clearAccessTokenFragment(): void {
  window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
}

function reserveExternalWindow(): Window | null {
  const popup = window.open("about:blank", "_blank");
  if (popup !== null) {
    popup.opener = null;
  }
  return popup;
}

async function navigateDesktopHandoff(value: string): Promise<void> {
  const url = new URL(value, window.location.origin);
  if (url.origin === window.location.origin) navigateToOpenUrl(url.toString());
  else if (nativeDesktop()) await openDesktopBrowser(url.toString());
  else window.location.assign(url.toString());
}

export function LocalConsolePage({
  connection,
  renderSurface,
  initialCreateOpen = false,
  desktop = false,
}: {
  connection?: LocalConsoleBrowserConnection;
  initialCreateOpen?: boolean;
  desktop?: boolean;
  renderSurface?: (props: LocalConsolePageViewProps, dialogs: ReactNode) => ReactNode;
} = {}) {
  const props = useLocalConsole(connection, initialCreateOpen, desktop);
  return (
    <LocalConsolePageView
      {...props}
      {...(renderSurface
        ? { renderSurface: (dialogs: ReactNode) => renderSurface(props, dialogs) }
        : {})}
    />
  );
}

function useLocalConsole(
  connection?: LocalConsoleBrowserConnection,
  initialCreateOpen = false,
  desktop = false,
): LocalConsolePageViewProps {
  const t = useUiText();
  const creditRevision = useCreditRecoveryRefresh();

  const notifications = useNotify();
  const queries = useQueryClient();
  const restoreRequests = useRef(new Map<string, CreditRestoreRequest>());
  const [restoringProjectId, setRestoringProjectId] = useState<string | null>(null);
  const csrfTokenRef = useRef<string | undefined>(undefined);
  const contextTokenRef = useRef<string | undefined>(undefined);
  const initializedRef = useRef(false);
  const launchRequestRef = useRef(false);
  const managedFlowRef = useRef<AbortController | null>(null);
  const managedFailureNotice = useRef<string | null>(null);
  const [managedStage, setManagedStage] = useState<ManagedStartStage | null>(null);
  const [creditState, setCreditState] = useState<
    | { kind: "loading" }
    | { kind: "error" }
    | { kind: "disabled" }
    | { kind: "ready"; remaining: number; microcredits: boolean }
  >({ kind: "loading" });
  const creditNote =
    creditState.kind === "loading"
      ? t("Checking credit…")
      : creditState.kind === "error"
        ? t("Credit unavailable · Check Account")
        : creditState.kind === "disabled"
          ? t("No Tenso credit yet")
          : creditState.remaining > 0
            ? t("{0} credit remaining", {
                "0": creditState.microcredits
                  ? formatCredits(creditState.remaining, t.locale)
                  : creditState.remaining.toLocaleString(t.locale),
              })
            : t("No credit remaining");
  const recoveryRequestRef = useRef(managedRecoveryRequest(window.location.hash));
  const [managedPreparation, setManagedPreparation] = useState<ManagedProjectPreparation | null>(
    null,
  );
  const packageUpdateRequestRef = useRef<AbortController | null>(null);
  const packageUpdateStartRef = useRef(false);
  const feishuConnectionRequestRef = useRef(0);
  const reportedUpdateFailureRef = useRef<string | null>(null);
  const reportedUpdateCompletionRef = useRef(false);
  const client = useMemo(
    () =>
      connection?.client ??
      createLocalConsoleApiClient({
        baseUrl: window.location.origin,
        csrfToken: () => csrfTokenRef.current,
        contextToken: () => contextTokenRef.current,
      }),
    [connection?.client],
  );
  const [bootstrap, setBootstrap] = useState<LocalConsoleBootstrap | null>(null);
  const [sessionFailure, setSessionError] = useState<unknown>(null);
  const sessionError = sessionFailure === null ? null : readableError(sessionFailure, "connect");
  const [form, setForm] = useState(EMPTY_FORM);
  const [switchProject, setSwitchProject] = useState<LocalConsoleProject | null>(null);
  useEffect(() => {
    setSwitchProject(null);
    const clearDraft = () => setSwitchProject(null);
    connection?.signal.addEventListener("abort", clearDraft, { once: true });
    return () => connection?.signal.removeEventListener("abort", clearDraft);
  }, [client, connection?.signal]);
  const projectNameEditedRef = useRef(false);
  const folderRequestRef = useRef<{ key: string; requestRef: string } | null>(null);
  const providerInputRef = useRef({ baseUrl: "", apiKey: "" });
  const [models, setModels] = useState<string[]>([]);
  const [createOpen, setCreateOpen] = useState(initialCreateOpen);
  const [createStep, setCreateStep] = useState<LocalConsoleCreateStep>("project");
  const [projects, setProjects] = useState<LocalConsoleProject[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [projectsRestoring, setProjectsRestoring] = useState(false);
  const projectsRequestRef = useRef<AbortController | null>(null);
  const projectPollFailures = useRef(0);
  const runningProjectsRef = useRef(false);
  runningProjectsRef.current = projects.some((project) =>
    ["online", "reconnecting"].includes(project.status),
  );
  const [modelDiscoveryPending, setModelDiscoveryPending] = useState(false);
  const [launchPending, setLaunchPending] = useState(false);
  const [projectActionPending, setProjectActionPending] = useState<string | null>(null);
  const [packageUpdate, setPackageUpdate] = useState<LocalConsolePackageUpdateStatus | null>(null);
  const [packageUpdateChecking, setPackageUpdateChecking] = useState(false);
  const [packageUpdateStarting, setPackageUpdateStarting] = useState(false);
  const [signOutPending, setSignOutPending] = useState(false);
  const [feishuConnection, setFeishuConnection] = useState<LocalConsoleFeishuConnection | null>(
    null,
  );

  async function refreshProjects(quiet = false): Promise<void> {
    if (csrfTokenRef.current === undefined) return;
    if (projectsRequestRef.current) {
      if (quiet) return;
      // An explicit post-command read must replace any earlier background snapshot.
      projectsRequestRef.current.abort();
    }
    const controller = new AbortController();
    projectsRequestRef.current = controller;
    if (!quiet) setProjectsLoading(true);
    try {
      const response = await client.getProjects(controller.signal);
      if (controller.signal.aborted) return;
      projectPollFailures.current = 0;
      setProjects(response.projects);
      setProjectsRestoring(response.restoring === true);
    } catch (error) {
      if (controller.signal.aborted) return;
      projectPollFailures.current += 1;
      if (quiet) return;
      // Background connection failures use the one reconnect entry, not repeated poll toasts.
      if (connection && (connection.signal.aborted || connection.state !== "ready")) return;
      notifications.notify({
        tone: "error",
        title: t("Projects unavailable"),
        titleCopy: { source: "Projects unavailable" },
        failure: actionFailureDetails(error),
      });
    } finally {
      if (projectsRequestRef.current === controller) {
        projectsRequestRef.current = null;
        setProjectsLoading(false);
      }
    }
  }

  async function refreshPackageUpdate(options: { refresh?: boolean } = {}): Promise<void> {
    packageUpdateRequestRef.current?.abort();
    const controller = new AbortController();
    packageUpdateRequestRef.current = controller;
    setPackageUpdateChecking(true);
    try {
      const update = await client.getPackageUpdate({
        refresh: options.refresh === true,
        signal: controller.signal,
      });
      setPackageUpdate(update);
    } catch {
      // Registry and eligibility failures are represented by the status projection. A transport
      // disconnect during restart must not turn an accepted update into a misleading failure.
    } finally {
      if (packageUpdateRequestRef.current === controller) {
        packageUpdateRequestRef.current = null;
        setPackageUpdateChecking(false);
      }
    }
  }

  useEffect(() => {
    if (initializedRef.current) {
      return;
    }
    initializedRef.current = true;

    void (async () => {
      try {
        const accountReturn = connection
          ? null
          : parseLocalConsoleAccountReturn(window.location.hash);
        if (accountReturn !== null) {
          clearAccessTokenFragment();
          const session = await client.exchangeSession(
            accountReturn.accessToken,
            accountReturn.accountDisplayName,
          );
          csrfTokenRef.current = session.csrf_token;
          contextTokenRef.current = session.context_token;
        }

        const loadedBootstrap = connection?.bootstrap ?? (await client.getBootstrap());
        csrfTokenRef.current = loadedBootstrap.csrf_token;
        if (loadedBootstrap.account_gate?.status === "required") {
          const continuation = await client.createAccountContinuation();
          window.location.replace(
            createLocalConsoleAccountGateUrl({
              accessToken: continuation.access_token,
              localOrigin: window.location.origin,
              webBaseUrl: accountGateWebBaseUrl(),
            }),
          );
          return;
        }
        setBootstrap(loadedBootstrap);
        setSessionError(null);
        await Promise.all([refreshProjects(), refreshPackageUpdate()]);
        if (recoveryRequestRef.current !== null) {
          try {
            const recovered = await client.readManagedProject(recoveryRequestRef.current);
            validateManagedPreparation(recovered);
            setManagedPreparation(recovered);
            setForm({
              ...createLocalConsoleDraft(recovered.draft.workspace_path),
              displayName: recovered.draft.display_name,
              description: recovered.draft.description ?? "",
              surface: recovered.draft.surface,
              ...(recovered.draft.existing_project_id === undefined
                ? {}
                : { existingProjectId: recovered.draft.existing_project_id }),
            });
            setCreateOpen(true);
            setCreateStep("provider");
          } catch (error) {
            notifications.notify({
              tone: "warning",
              title: t("Trial request could not be restored"),
              titleCopy: { source: "Trial request could not be restored" },
              failure: actionFailureDetails(error, "create"),
            });
          }
        }
      } catch (error) {
        setProjectsLoading(false);
        setSessionError(error);
      }
    })();
  }, [client]);

  useEffect(
    () => () => {
      packageUpdateRequestRef.current?.abort();
      projectsRequestRef.current?.abort();
      managedFlowRef.current?.abort();
    },
    [],
  );

  useEffect(() => {
    setCreditState({ kind: "loading" });
    if (bootstrap?.account_gate?.status !== "ready") return;
    const controller = new AbortController();
    void client
      .readAccountUsage(controller.signal)
      .then((usage) => {
        if (controller.signal.aborted) return;
        setCreditState(
          usage.state === "ready"
            ? {
                kind: "ready",
                remaining: usage.credits?.remaining_microcredits ?? usage.remaining,
                microcredits: !!usage.credits,
              }
            : { kind: "disabled" },
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) setCreditState({ kind: "error" });
      });
    return () => controller.abort();
  }, [client, createOpen, managedPreparation, bootstrap, creditRevision]);

  useEffect(() => {
    if (bootstrap === null || connection) {
      return;
    }
    const heartbeat = window.setInterval(() => {
      void client.heartbeat().catch(() => undefined);
    }, 60_000);
    return () => window.clearInterval(heartbeat);
  }, [bootstrap, client, connection]);

  useEffect(() => {
    if (!connection || !bootstrap) return;
    let cancelled = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pollDelay = () =>
      projectPollFailures.current
        ? Math.min(300_000, 30_000 * 2 ** Math.min(projectPollFailures.current, 4))
        : projectsRestoring
          ? 2_000
          : runningProjectsRef.current
            ? 30_000
            : 120_000;
    const refresh = async () => {
      clearTimeout(timer);
      if (cancelled || inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      await refreshProjects(true);
      inFlight = false;
      if (cancelled || document.hidden) return;
      timer = setTimeout(() => void refresh(), pollDelay());
    };
    const visible = () => {
      if (document.visibilityState === "hidden") {
        clearTimeout(timer);
        return;
      }
      void refresh();
    };
    timer = setTimeout(() => void refresh(), projectsRestoring ? pollDelay() : 30_000);
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener("focus", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [connection, bootstrap, client, projectsRestoring]);

  useEffect(() => {
    if (
      bootstrap === null ||
      packageUpdate?.latest_version === undefined ||
      packageUpdate.status === "up_to_date" ||
      packageUpdate.status === "failed"
    ) {
      return;
    }
    const interval = window.setInterval(
      () => void refreshPackageUpdate(),
      packageUpdate.status === "updating" ? 2_000 : 15_000,
    );
    return () => window.clearInterval(interval);
  }, [bootstrap, packageUpdate?.latest_version, packageUpdate?.status]);

  useEffect(() => {
    const completion = bootstrap?.package_update_completion;
    if (completion === undefined || reportedUpdateCompletionRef.current) {
      return;
    }
    reportedUpdateCompletionRef.current = true;
    notifications.notify(
      completion.restart_failure_count === 0
        ? {
            tone: "success",
            title: t("Tenso updated to {0}", { "0": completion.target_version }),
            titleCopy: {
              source: "Tenso updated to {0}",
              values: { "0": completion.target_version },
            },
          }
        : {
            tone: "warning",
            title: t("Tenso updated to {0}", { "0": completion.target_version }),
            titleCopy: {
              source: "Tenso updated to {0}",
              values: { "0": completion.target_version },
            },
            message: t("{0} local project{1} could not restart.", {
              "0": completion.restart_failure_count,
              "1": completion.restart_failure_count === 1 ? "" : "s",
            }),
            messageCopy: {
              source: "{0} local project{1} could not restart.",
              values: {
                "0": completion.restart_failure_count,
                "1": completion.restart_failure_count === 1 ? "" : "s",
              },
            },
          },
    );
  }, [bootstrap, notifications]);

  useEffect(() => {
    if (packageUpdate?.status !== "failed") {
      return;
    }
    const reason = packageUpdate.reason_code ?? "update_failed";
    if (reportedUpdateFailureRef.current === reason) {
      return;
    }
    reportedUpdateFailureRef.current = reason;
    notifications.notify({
      tone: "error",
      title: t("Tenso update did not complete"),
      titleCopy: { source: "Tenso update did not complete" },
      message: localConsolePackageUpdateReason(packageUpdate.reason_code, t),
    });
  }, [notifications, packageUpdate]);

  async function chooseFolder(): Promise<void> {
    try {
      const result = await client.pickFolder();
      if (result.kind === "selected") {
        changeForm(
          form.folderMode === "existing"
            ? { workspacePath: result.path }
            : { parentDirectory: result.path },
        );
      } else if (result.kind === "unavailable") {
        notifications.notify({
          tone: "info",
          title: t("Use a folder path"),
          titleCopy: { source: "Use a folder path" },
          message: result.message,
        });
      }
    } catch (error) {
      notifications.notify({
        tone: "error",
        title: t("Folder picker unavailable"),
        titleCopy: { source: "Folder picker unavailable" },
        failure: actionFailureDetails(error),
      });
    }
  }

  async function discoverModels(): Promise<void> {
    const discoveryInput = {
      baseUrl: form.baseUrl.trim(),
      apiKey: form.apiKey.trim(),
    };
    const isCurrentInput = () =>
      providerInputRef.current.baseUrl.trim() === discoveryInput.baseUrl &&
      providerInputRef.current.apiKey.trim() === discoveryInput.apiKey;
    setModelDiscoveryPending(true);
    try {
      const result = await client.discoverModels({
        base_url: discoveryInput.baseUrl,
        api_key: discoveryInput.apiKey,
      });
      if (!isCurrentInput()) {
        return;
      }
      if (result.kind === "ok") {
        setModels(result.models);
        setForm((current) => ({ ...current, model: "" }));
      } else {
        setModels([]);
        notifications.notify({
          tone: "error",
          title: t("Provider check failed"),
          titleCopy: { source: "Provider check failed" },
          message:
            result.reason === "model_list_empty"
              ? t("The endpoint did not return any available models.")
              : t("Check the Base URL and API key, then try again."),
          messageCopy:
            result.reason === "model_list_empty"
              ? { source: "The endpoint did not return any available models." }
              : { source: "Check the Base URL and API key, then try again." },
        });
      }
    } catch (error) {
      if (!isCurrentInput()) {
        return;
      }
      setModels([]);
      notifications.notify({
        tone: "error",
        title: t("Provider check failed"),
        titleCopy: { source: "Provider check failed" },
        failure: actionFailureDetails(error),
      });
    } finally {
      setModelDiscoveryPending(false);
    }
  }

  async function prepareWorkspaceFolder(signal?: AbortSignal): Promise<string> {
    if (form.folderMode === "existing" || form.existingProjectId !== undefined)
      return form.workspacePath.trim();
    if (!bootstrap?.default_projects_directory)
      throw new UserActionError("desktop_update_required");
    const key = JSON.stringify([form.displayName.trim(), form.parentDirectory.trim()]);
    if (folderRequestRef.current?.key !== key)
      folderRequestRef.current = { key, requestRef: createIdempotencyKey() };
    const result = await client.createProjectFolder(
      {
        request_ref: folderRequestRef.current.requestRef,
        display_name: form.displayName.trim(),
        ...(form.parentDirectory.trim() ? { parent_directory: form.parentDirectory.trim() } : {}),
      },
      signal,
    );
    signal?.throwIfAborted();
    setForm((current) => ({ ...current, workspacePath: result.workspace_path }));
    return result.workspace_path;
  }

  async function launch(): Promise<void> {
    if (launchRequestRef.current) return;
    launchRequestRef.current = true;
    setLaunchPending(true);
    try {
      const result = await client.launchProject({
        workspace_path: await prepareWorkspaceFolder(),
        surface: form.surface,
        project: localConsoleProjectMetadata(form),
        provider: {
          base_url: form.baseUrl.trim(),
          api_key: form.apiKey.trim(),
          model: form.model.trim(),
        },
      });
      closeCreateDialog();
      if (result.join_url !== undefined) {
        markCreatedProjectInvite(
          queries.getQueryData<{ account?: { account_ref: string } }>(queryKeys.me)?.account
            ?.account_ref,
          result.project.relay_project_ref,
        );
        if (desktop) {
          await refreshProjects();
          await navigateDesktopHandoff(result.join_url);
        } else window.location.assign(result.join_url);
      } else {
        await refreshProjects();
        openFeishuConnection(result.project, result.feishu_setup);
      }
    } catch (error) {
      notifications.notify({
        tone: "error",
        title: t("Launch failed"),
        titleCopy: { source: "Launch failed" },
        failure: actionFailureDetails(error),
      });
    } finally {
      launchRequestRef.current = false;
      setLaunchPending(false);
    }
  }

  async function prepareManaged(): Promise<void> {
    if (launchRequestRef.current) return;
    launchRequestRef.current = true;
    const controller = new AbortController();
    managedFlowRef.current = controller;
    setLaunchPending(true);
    let preparedForStart: ManagedProjectPreparation | null = null;
    try {
      const prepared = await client.prepareManagedProject(
        {
          request_ref: managedPreparation?.draft.request_ref ?? createIdempotencyKey(),
          workspace_path: await prepareWorkspaceFolder(controller.signal),
          ...localConsoleProjectMetadata(form),
          surface: form.surface,
          ...(form.existingProjectId === undefined
            ? {}
            : { existing_project_id: form.existingProjectId }),
        },
        controller.signal,
      );
      controller.signal.throwIfAborted();
      validateManagedPreparation(prepared);
      setManagedPreparation(prepared);
      setForm((current) => ({
        ...current,
        displayName: prepared.draft.display_name,
        description: prepared.draft.description ?? "",
      }));
      preparedForStart = prepared;
      window.history.replaceState(
        null,
        "",
        `${connection ? window.location.pathname + window.location.search : "/console"}#managed_request=${prepared.draft.request_ref}`,
      );
    } catch (error) {
      if (controller.signal.aborted) return;
      notifications.notify({
        tone: "error",
        title: t("Trial preparation failed"),
        titleCopy: { source: "Trial preparation failed" },
        failure: actionFailureDetails(error, "create"),
      });
    } finally {
      launchRequestRef.current = false;
      setLaunchPending(false);
      if (managedFlowRef.current === controller) managedFlowRef.current = null;
    }
    if (preparedForStart !== null && !controller.signal.aborted)
      void launchManaged(preparedForStart);
  }

  async function launchManaged(prepared = managedPreparation): Promise<void> {
    if (launchRequestRef.current || managedFlowRef.current || prepared === null) return;
    if (managedFailureNotice.current) notifications.dismiss(managedFailureNotice.current);
    managedFailureNotice.current = null;
    const controller = new AbortController();
    managedFlowRef.current = controller;
    try {
      if (prepared.draft.state === "awaiting_authorization") {
        launchRequestRef.current = true;
        setLaunchPending(true);
        setManagedStage("checking");
        await client.authorizeManagedProject(prepared.draft.request_ref, controller.signal);
        controller.signal.throwIfAborted();
      }
      const result = await startManagedProject({
        client,
        prepared,
        signal: controller.signal,
        onRead: setManagedPreparation,
        onStage: (stage) => {
          setManagedStage(stage);
          // Keep the entire confirmation/readback/start chain single-flight.
          // Aborting HTTP cannot undo work already accepted by native.
          launchRequestRef.current = true;
          setLaunchPending(true);
        },
      });
      closeCreateDialog();
      if (result.join_url !== undefined) {
        markCreatedProjectInvite(
          queries.getQueryData<{ account?: { account_ref: string } }>(queryKeys.me)?.account
            ?.account_ref,
          result.project.relay_project_ref,
        );
        if (desktop) {
          await refreshProjects();
          await navigateDesktopHandoff(result.join_url);
        } else window.location.assign(result.join_url);
      } else {
        await refreshProjects();
        openFeishuConnection(result.project, result.feishu_setup);
      }
    } catch (error) {
      if (!controller.signal.aborted)
        managedFailureNotice.current = notifications.notify({
          tone: "error",
          title: t("Managed launch paused"),
          titleCopy: { source: "Managed launch paused" },
          failure: actionFailureDetails(error, "create"),
        });
    } finally {
      if (managedFlowRef.current === controller) {
        managedFlowRef.current = null;
        launchRequestRef.current = false;
        setLaunchPending(false);
        setManagedStage(null);
      }
    }
  }

  async function restoreAuthorization(project: LocalConsoleProject): Promise<void> {
    if (launchRequestRef.current || managedFlowRef.current || projectActionPending) return;
    launchRequestRef.current = true;
    const controller = new AbortController();
    managedFlowRef.current = controller;
    setRestoringProjectId(project.project_id);
    setProjectActionPending(project.project_id);
    let request = restoreRequests.current.get(project.project_id);
    if (!request) {
      request = {
        input: {
          request_ref: createIdempotencyKey(),
          workspace_path: project.workspace_path,
          display_name: project.display_name,
          surface: project.surface_profile.kind,
          existing_project_id: project.project_id,
        },
        prepared: false,
      };
      restoreRequests.current.set(project.project_id, request);
    }
    try {
      await restoreProjectCredit({
        client,
        request,
        project,
        signal: controller.signal,
        onPrepared: (prepared) => {
          window.history.replaceState(
            null,
            "",
            `${window.location.pathname}${window.location.search}#managed_request=${prepared.draft.request_ref}`,
          );
        },
      });
      restoreRequests.current.delete(project.project_id);
      clearAccessTokenFragment();
      notifications.notify({
        tone: "success",
        title: t("Authorization restored"),
        titleCopy: { source: "Authorization restored" },
      });
    } catch (error) {
      if (creditRestoreRequestEnded(error)) {
        restoreRequests.current.delete(project.project_id);
        clearAccessTokenFragment();
      }
      if (!controller.signal.aborted)
        notifications.notify({
          tone: "error",
          title: t("Could not restore authorization"),
          titleCopy: { source: "Could not restore authorization" },
          failure: actionFailureDetails(error, "settings"),
        });
    } finally {
      // Read actual grant/runtime state even after a lost response; never replay mutations.
      void queries.invalidateQueries({ queryKey: accountManagementKeys.overview });
      if (project.relay_project_ref)
        void queries.invalidateQueries({
          queryKey: queryKeys.hostRoot(project.relay_project_ref as RelayProjectRef),
        });
      await refreshProjects();
      if (managedFlowRef.current === controller) managedFlowRef.current = null;
      launchRequestRef.current = false;
      setProjectActionPending(null);
      setRestoringProjectId(null);
    }
  }

  async function launchExisting(project: LocalConsoleProject): Promise<void> {
    setProjectActionPending(project.project_id);
    try {
      const result = await client.launchProject({ workspace_path: project.workspace_path });
      await refreshProjects();
      if (project.surface_profile.kind === "feishu") {
        openFeishuConnection(result.project, result.feishu_setup);
      } else {
        notifications.notify({
          tone: "success",
          title: t("{0} is ready", { "0": project.display_name }),
          titleCopy: { source: "{0} is ready", values: { "0": project.display_name } },
        });
      }
    } catch (error) {
      const configureProvider =
        error instanceof TuttiApiError && error.code === "provider_configuration_required";
      notifications.notify({
        tone: configureProvider ? "warning" : "error",
        title: configureProvider ? t("Provider required") : t("Launch failed"),
        titleCopy: configureProvider
          ? { source: "Provider required" }
          : { source: "Launch failed" },
        ...(configureProvider
          ? {
              message: t("Use New project with this folder to update its Provider configuration."),
              messageCopy: {
                source: "Use New project with this folder to update its Provider configuration.",
              },
            }
          : { failure: actionFailureDetails(error, "create") }),
      });
    } finally {
      setProjectActionPending(null);
    }
  }

  function openFeishuConnection(
    project: LocalConsoleProject,
    setup?: LocalConsoleFeishuSetup,
  ): void {
    const requestId = ++feishuConnectionRequestRef.current;
    if (setup !== undefined) {
      setFeishuConnection(feishuConnectionFromSetup(project, setup));
      return;
    }

    setFeishuConnection({
      projectId: project.project_id,
      projectName: project.display_name,
      ...(project.relay_project_ref ? { relayProjectRef: project.relay_project_ref } : {}),
      state: "loading",
    });
    void client
      .getFeishuSetup(project.project_id)
      .then((projection) => {
        if (feishuConnectionRequestRef.current === requestId) {
          setFeishuConnection(feishuConnectionFromSetup(project, projection));
        }
      })
      .catch((error: unknown) => {
        if (feishuConnectionRequestRef.current === requestId) {
          setFeishuConnection({
            projectId: project.project_id,
            projectName: project.display_name,
            ...(project.relay_project_ref ? { relayProjectRef: project.relay_project_ref } : {}),
            state: "unavailable",
            unavailableFailure: actionFailureDetails(error, "connect"),
          });
        }
      });
  }

  function changeFeishuConnectionOpen(open: boolean): void {
    if (!open) {
      feishuConnectionRequestRef.current += 1;
      setFeishuConnection(null);
    }
  }

  async function copyFeishuCommand(command: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(command);
      notifications.notify({
        tone: "success",
        title: t("Connection command copied"),
        titleCopy: { source: "Connection command copied" },
      });
    } catch {
      notifications.notify({
        tone: "error",
        title: t("Could not copy connection command"),
        titleCopy: { source: "Could not copy connection command" },
      });
    }
  }

  async function maintainProject(project: LocalConsoleProject, hidden?: boolean): Promise<void> {
    if (projectActionPending || launchPending) return;
    setProjectActionPending(project.project_id);
    try {
      if (hidden === undefined) {
        const folder = await client.pickFolder();
        if (folder.kind === "cancelled") return;
        if (folder.kind !== "selected") throw new UserActionError("folder_picker_unavailable");
        await client.relocateProject(project.project_id, folder.path, project.workspace_path);
      } else {
        await client.setProjectHidden(project.project_id, hidden);
      }
      await refreshProjects();
      if (hidden && desktop) navigate("/projects");
    } catch (error) {
      notifications.notify({
        tone: "error",
        title: t("Could not update project"),
        titleCopy: { source: "Could not update project" },
        failure: actionFailureDetails(error, "settings"),
      });
    } finally {
      setProjectActionPending(null);
    }
  }

  async function copyInvite(project: LocalConsoleProject): Promise<void> {
    setProjectActionPending(project.project_id);
    try {
      const invite = await client.refreshInvite(project.project_id);
      await navigator.clipboard.writeText(
        buildWorkspaceInviteText(
          {
            inviterName: "",
            projectName: project.display_name,
            ...(project.relay_project_ref ? { relayProjectRef: project.relay_project_ref } : {}),
            joinUrl: invite.join_url,
          },
          t,
        ),
      );
      notifications.notify({
        tone: "success",
        title: t("Invitation copied"),
        titleCopy: { source: "Invitation copied" },
      });
    } catch (error) {
      notifications.notify({
        tone: "error",
        title: t("Invite unavailable"),
        titleCopy: { source: "Invite unavailable" },
        failure: actionFailureDetails(error),
      });
    } finally {
      setProjectActionPending(null);
    }
  }

  async function openProject(project: LocalConsoleProject): Promise<void> {
    if (project.open_url === undefined) {
      return;
    }

    const popup = desktop ? null : reserveExternalWindow();
    setProjectActionPending(project.project_id);
    try {
      const result = await client.openProject(project.project_id);
      setProjects((current) =>
        current.map((item) =>
          item.project_id === result.project.project_id ? result.project : item,
        ),
      );
      if (desktop) {
        await navigateDesktopHandoff(result.handoff.url);
      } else if (popup === null) {
        window.location.assign(result.handoff.url);
      } else {
        popup.location.replace(result.handoff.url);
      }

      if (result.host_update === "updated") {
        notifications.notify({
          tone: "success",
          title: t("{0} updated", { "0": project.display_name }),
          titleCopy: { source: "{0} updated", values: { "0": project.display_name } },
        });
      } else if (result.host_update === "deferred_busy") {
        notifications.notify({
          tone: "info",
          title: t("Opened without updating"),
          titleCopy: { source: "Opened without updating" },
          message: t("Try Open again after the current project activity finishes."),
          messageCopy: { source: "Try Open again after the current project activity finishes." },
        });
      } else if (result.host_update === "deferred_unsupported") {
        notifications.notify({
          tone: "info",
          title: t("Opened with the current Host"),
          titleCopy: { source: "Opened with the current Host" },
          message: t("Stop and Resume this project once to enable safe automatic updates."),
          messageCopy: {
            source: "Stop and Resume this project once to enable safe automatic updates.",
          },
        });
      } else if (result.host_update === "deferred_unavailable") {
        notifications.notify({
          tone: "warning",
          title: t("Update deferred"),
          titleCopy: { source: "Update deferred" },
          message: t(
            "The current Host could not be safely restarted, so the project opened as-is.",
          ),
          messageCopy: {
            source: "The current Host could not be safely restarted, so the project opened as-is.",
          },
        });
      }
    } catch (error) {
      popup?.close();
      notifications.notify({
        tone: "error",
        title: t("Open failed"),
        titleCopy: { source: "Open failed" },
        failure: actionFailureDetails(error),
      });
    } finally {
      setProjectActionPending(null);
    }
  }

  async function stopProject(project: LocalConsoleProject): Promise<void> {
    setProjectActionPending(project.project_id);
    try {
      await client.stopProject(project.project_id);
      if (feishuConnection?.projectId === project.project_id) {
        changeFeishuConnectionOpen(false);
      }
      await Promise.all([refreshProjects(), refreshPackageUpdate()]);
      notifications.notify({ tone: "success", title: `${project.display_name} stopped` });
    } catch (error) {
      notifications.notify({
        tone: "error",
        title: t("Stop failed"),
        titleCopy: { source: "Stop failed" },
        failure: actionFailureDetails(error),
      });
    } finally {
      setProjectActionPending(null);
    }
  }

  async function startPackageUpdate(): Promise<void> {
    if (
      packageUpdateStartRef.current ||
      packageUpdate?.status !== "ready" ||
      !packageUpdate.can_update
    ) {
      return;
    }
    packageUpdateStartRef.current = true;
    setPackageUpdateStarting(true);
    try {
      setPackageUpdate(await client.startPackageUpdate());
    } catch (error) {
      if (error instanceof TuttiApiError && error.statusCode === 0) {
        setPackageUpdate({
          ...packageUpdate,
          status: "updating",
          can_update: false,
          phase: "preparing",
        });
      } else {
        notifications.notify({
          tone: "error",
          title: t("Update not started"),
          titleCopy: { source: "Update not started" },
          failure: actionFailureDetails(error),
        });
        await refreshPackageUpdate();
      }
    } finally {
      packageUpdateStartRef.current = false;
      setPackageUpdateStarting(false);
    }
  }

  async function signOut(): Promise<void> {
    if (signOutPending) {
      return;
    }
    setSwitchProject(null);
    setSignOutPending(true);
    try {
      const continuation = await client.createAccountContinuation();
      window.location.replace(
        createLocalConsoleAccountGateUrl({
          accessToken: continuation.access_token,
          localOrigin: window.location.origin,
          webBaseUrl: accountGateWebBaseUrl(),
          intent: "sign_out",
        }),
      );
    } catch (error) {
      setSignOutPending(false);
      notifications.notify({
        tone: "error",
        title: t("Sign out failed"),
        titleCopy: { source: "Sign out failed" },
        failure: actionFailureDetails(error),
      });
    }
  }

  function changeForm(patch: Partial<LocalConsoleCreateDraft>): void {
    if (launchRequestRef.current || managedFlowRef.current) return;
    if (managedPreparation !== null) {
      setManagedPreparation(null);
      clearAccessTokenFragment();
    }
    if (patch.displayName !== undefined) {
      projectNameEditedRef.current = true;
    }
    const providerChanged =
      (patch.baseUrl !== undefined && patch.baseUrl !== form.baseUrl) ||
      (patch.apiKey !== undefined && patch.apiKey !== form.apiKey);
    if (providerChanged) {
      setModels([]);
      providerInputRef.current = {
        baseUrl: patch.baseUrl ?? form.baseUrl,
        apiKey: patch.apiKey ?? form.apiKey,
      };
    }
    setForm((current) => {
      const withWorkspace =
        patch.workspacePath === undefined
          ? current
          : updateLocalConsoleDraftWorkspace(
              current,
              patch.workspacePath,
              projectNameEditedRef.current,
            );
      return {
        ...withWorkspace,
        ...patch,
        ...(providerChanged ? { model: "" } : {}),
      };
    });
  }

  function closeCreateDialog(): void {
    managedFlowRef.current?.abort();
    managedFlowRef.current = null;
    launchRequestRef.current = false;
    setLaunchPending(false);
    setManagedStage(null);
    setManagedPreparation(null);
    clearAccessTokenFragment();
    setCreateOpen(false);
    setCreateStep("project");
    setModels([]);
    providerInputRef.current = { baseUrl: "", apiKey: "" };
    projectNameEditedRef.current = false;
    folderRequestRef.current = null;
    setForm(createLocalConsoleDraft());
  }

  function changeCreateOpen(open: boolean): void {
    if (!open) {
      if (!modelDiscoveryPending && !launchPending) {
        closeCreateDialog();
      }
      return;
    }
    if (!bootstrap?.default_projects_directory) {
      notifications.notify({
        tone: "info",
        title: t("Update Tenso to create a project"),
        titleCopy: { source: "Update Tenso to create a project" },
        message: t("Use Restart and Update on this computer, then try again."),
        messageCopy: { source: "Use Restart and Update on this computer, then try again." },
      });
      return;
    }
    folderRequestRef.current = null;
    projectNameEditedRef.current = false;
    providerInputRef.current = { baseUrl: "", apiKey: "" };
    setModels([]);
    setForm(createLocalConsoleDraft());
    setCreateStep("project");
    setCreateOpen(true);
  }

  function authorizeExisting(project: LocalConsoleProject): void {
    if (launchRequestRef.current || projectActionPending !== null) return;
    setManagedPreparation(null);
    clearAccessTokenFragment();
    setForm({
      ...createLocalConsoleDraft(project.workspace_path),
      displayName: project.display_name,
      surface: project.surface_profile.kind,
      existingProjectId: project.project_id,
    });
    setCreateStep("provider");
    setCreateOpen(true);
  }

  function submitCreate(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (launchRequestRef.current || managedFlowRef.current || modelDiscoveryPending) return;
    if (managedPreparation !== null) {
      void launchManaged();
      return;
    }
    if (!canContinueLocalConsoleStep(createStep, form, desktop)) return;
    const steps = localConsoleCreateSteps(form, desktop);
    const next = steps[steps.indexOf(createStep) + 1];
    if (next !== undefined) {
      setCreateStep(next);
      return;
    }
    if (form.accessMode === "managed") void prepareManaged();
    else void launch();
  }

  function backCreate(): void {
    if (
      managedPreparation !== null ||
      launchRequestRef.current ||
      managedFlowRef.current ||
      modelDiscoveryPending
    )
      return;
    setCreateStep((current) => {
      const steps = localConsoleCreateSteps(form, desktop);
      return steps[Math.max(0, steps.indexOf(current) - 1)]!;
    });
  }

  const packageUpdateAction = localConsolePackageUpdateAction(
    {
      update: packageUpdate,
      checking: packageUpdateChecking,
      starting: packageUpdateStarting,
    },
    t,
  );

  return {
    desktop,
    restoringProjectId,
    ...(bootstrap?.capabilities?.includes("managed_reauthorization_v1")
      ? {
          onRestoreAuthorization: (project: LocalConsoleProject) =>
            void restoreAuthorization(project),
        }
      : {}),
    ...(bootstrap?.capabilities?.includes("managed_to_byok_v1")
      ? {
          onSwitchModelAccess: (project: LocalConsoleProject) => setSwitchProject(project),
          modelAccessDialog: switchProject ? (
            <ProjectProviderSwitch
              key={switchProject.project_id}
              project={switchProject}
              client={client}
              onClose={() => setSwitchProject(null)}
              onRefresh={async () => {
                await refreshProjects();
              }}
            />
          ) : null,
        }
      : {}),
    ...(bootstrap === null
      ? {}
      : {
          version: bootstrap.version,
          defaultProjectsDirectory: bootstrap.default_projects_directory,
        }),
    accountName:
      bootstrap?.account_gate?.status === "ready"
        ? (bootstrap.account_gate.account?.display_name ?? t("Signed in"))
        : t("Signed in"),
    projectCenterHref: new URL("/projects", relayBaseUrl).toString(),
    form,
    managedPrepared: managedPreparation !== null,
    creditNote,
    onDiscoverModels: () => void discoverModels(),
    models,
    projects,
    projectsLoading,
    projectsRestoring,
    sessionLoading: bootstrap === null && sessionError === null,
    sessionError,
    createOpen,
    createStep,
    modelDiscoveryPending,
    launchPending,
    managedStage,
    projectActionPending,
    signOutPending,
    feishuConnection,
    ...(packageUpdateAction === undefined ? {} : { packageUpdateAction }),
    onChange: changeForm,
    onCreateOpenChange: changeCreateOpen,
    onCreateSubmit: submitCreate,
    onCreateBack: backCreate,
    onChooseFolder: () => void chooseFolder(),
    onRefresh: () => void Promise.all([refreshProjects(), refreshPackageUpdate({ refresh: true })]),
    onLaunchExisting: (project) => void launchExisting(project),
    onAuthorizeExisting: authorizeExisting,
    onOpenProject: (project) => void openProject(project),
    ...(bootstrap?.capabilities?.includes("project_restore_priority_v1")
      ? {
          onPrioritizeProjectRestore: (project: LocalConsoleProject) => {
            // A lost priority hint must not block opening or stop background recovery.
            void client.prioritizeProjectRestore(project.project_id).catch(() => undefined);
          },
        }
      : {}),
    onCopyInvite: (project) => void copyInvite(project),
    onConnectFeishu: (project) => openFeishuConnection(project),
    onFeishuConnectionOpenChange: changeFeishuConnectionOpen,
    onCopyFeishuCommand: (command) => void copyFeishuCommand(command),
    onStopProject: (project) => void stopProject(project),
    ...(bootstrap?.capabilities?.includes("project_maintenance_v1")
      ? {
          onSetProjectHidden: (project: LocalConsoleProject, hidden: boolean) =>
            void maintainProject(project, hidden),
          onRelocateProject: (project: LocalConsoleProject) => void maintainProject(project),
        }
      : {}),
    onPackageUpdate: () => void startPackageUpdate(),
    onSignOut: () => void signOut(),
  };
}
