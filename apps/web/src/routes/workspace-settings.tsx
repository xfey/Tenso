import { ProjectMembersSection } from "./project-members.js";
import { useUiText } from "@tutti/ui";
import { actionFailureDetails } from "../action-errors.js";
import { ProjectModelAccess, ProjectModelSource } from "./project-model-access.js";
import { useDesktopEntry } from "./desktop-root.js";
import { DesktopProjectMachineSection } from "./desktop-project.js";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { RelayProjectRef } from "@tutti/shared/ids";
import {
  createHostProjectApiClientFromRelay,
  getProjectPresence,
  workspacePath,
} from "@tutti/api-client";

import { mapExecutionStatusShortcuts, mapSettingsView } from "../ui/mappers/index.js";
import { WorkspaceSettingsPageView } from "../ui/pages/index.js";
import { useNotify } from "../notifications.js";
import {
  apiOptions,
  artifactsPath,
  fallbackExecutionStatus,
  HOST_PROJECTION_STALE_TIME_MS,
  invalidateHostQueries,
  navigate,
  navigateToStatusShortcutTarget,
  queryKeys,
  readableError,
  referencesPath,
  skillsPath,
  timelinePath,
  unreadFromReadState,
  useRelayEvents,
  worklistPath,
} from "./shared.js";
import { useWorkspaceArtifactRuntime } from "./workspace-artifact-runtime.js";

export function WorkspaceSettingsPage({ relayProjectRef }: { relayProjectRef: RelayProjectRef }) {
  const t = useUiText();

  const desktop = useDesktopEntry();
  const localProjects = desktop?.local?.projects.filter(
    (project) =>
      project.relay_origin === new URL(apiOptions.relayBaseUrl, window.location.origin).origin &&
      project.relay_project_ref === relayProjectRef &&
      project.surface_profile.kind === "standalone",
  );
  const localProject = localProjects?.length === 1 ? localProjects[0] : undefined;
  const queryClientRef = useQueryClient();
  const notifications = useNotify();
  const artifactRuntime = useWorkspaceArtifactRuntime();
  const [providerModelOptions, setProviderModelOptions] = useState<string[]>([]);
  const hostClient = useMemo(
    () => createHostProjectApiClientFromRelay({ ...apiOptions, relayProjectRef }),
    [relayProjectRef],
  );
  const bootstrapQuery = useQuery({
    queryKey: queryKeys.bootstrap(relayProjectRef),
    queryFn: () => hostClient.getBootstrap(),
  });
  const workspaceQuery = useQuery({
    queryKey: queryKeys.hostWorkspace(relayProjectRef),
    queryFn: () => hostClient.getWorkspace(),
    enabled: bootstrapQuery.isSuccess,
  });
  const sessionQuery = useQuery({
    queryKey: queryKeys.hostSession(relayProjectRef),
    queryFn: () => hostClient.getSession(),
    enabled: bootstrapQuery.isSuccess,
  });
  const providerConfigQuery = useQuery({
    queryKey: queryKeys.providerConfig(relayProjectRef),
    queryFn: () => hostClient.getProviderConfig(),
    enabled: bootstrapQuery.isSuccess,
  });
  const providerUsageQuery = useQuery({
    queryKey: queryKeys.providerUsage(relayProjectRef),
    queryFn: () => hostClient.getProviderUsage(),
    enabled: bootstrapQuery.isSuccess,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const executionStatusQuery = useQuery({
    queryKey: queryKeys.executionStatus(relayProjectRef),
    queryFn: () => hostClient.getExecutionStatus(),
    enabled: bootstrapQuery.isSuccess,
  });
  const readStateQuery = useQuery({
    queryKey: queryKeys.readState(relayProjectRef),
    queryFn: () => hostClient.getReadState(),
    enabled: bootstrapQuery.isSuccess,
  });
  const presenceQuery = useQuery({
    queryKey: queryKeys.projectPresence(relayProjectRef),
    queryFn: () => getProjectPresence(apiOptions, relayProjectRef),
    enabled: bootstrapQuery.isSuccess,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
    refetchInterval: 60_000,
  });
  useRelayEvents(true);
  const updateProjectNameMutation = useMutation({
    mutationFn: (displayName: string) =>
      hostClient.updateProjectDisplayName({ display_name: displayName }),
    onMutate: (displayName) =>
      notifications.notify({
        tone: "loading",
        title: t("Saving project name"),
        titleCopy: { source: "Saving project name" },
        message: displayName,
      }),
    onSuccess: (response, displayName, noticeId) => {
      invalidateHostQueries(
        queryClientRef,
        relayProjectRef,
        response.invalidates ?? [{ kind: "workspace" }, { kind: "bootstrap" }],
      );
      notifications.update(noticeId, {
        tone: "success",
        title: t("Project name saved"),
        titleCopy: { source: "Project name saved" },
        message: displayName,
      });
    },
    onError: (error, displayName, noticeId) => {
      notifications.update(noticeId, {
        tone: "error",
        title: t("Project name save failed"),
        titleCopy: { source: "Project name save failed" },
        failure: actionFailureDetails(error, "settings"),
      });
    },
  });
  const updateProjectDescriptionMutation = useMutation({
    mutationFn: (description: string) => hostClient.updateProjectDescription({ description }),
    onMutate: (description) =>
      notifications.notify({
        tone: "loading",
        title: t("Saving project description"),
        titleCopy: { source: "Saving project description" },
        ...(description.length === 0 ? {} : { message: description }),
      }),
    onSuccess: (response, description, noticeId) => {
      invalidateHostQueries(
        queryClientRef,
        relayProjectRef,
        response.invalidates ?? [{ kind: "workspace" }, { kind: "bootstrap" }],
      );
      notifications.update(noticeId, {
        tone: "success",
        title: t("Project description saved"),
        titleCopy: { source: "Project description saved" },
        ...(description.length === 0 ? {} : { message: description }),
      });
    },
    onError: (error, _description, noticeId) => {
      notifications.update(noticeId, {
        tone: "error",
        title: t("Project description save failed"),
        titleCopy: { source: "Project description save failed" },
        failure: actionFailureDetails(error),
      });
    },
  });
  const discoverProviderModelsMutation = useMutation({
    mutationFn: () => hostClient.getProviderModels(),
    onSuccess: (response) => {
      if (response.status === "available") {
        setProviderModelOptions(response.models);
        return;
      }

      setProviderModelOptions([]);
      notifications.notify({
        tone: "warning",
        title: t("Model list unavailable"),
        titleCopy: { source: "Model list unavailable" },
        message: t("You can still enter a model name manually."),
        messageCopy: { source: "You can still enter a model name manually." },
      });
    },
    onError: (error) => {
      setProviderModelOptions([]);
      notifications.notify({
        tone: "warning",
        title: t("Model list unavailable"),
        titleCopy: { source: "Model list unavailable" },
        message: t("{0} You can still enter a model name manually.", { "0": readableError(error) }),
        messageCopy: {
          source: "{0} You can still enter a model name manually.",
          values: { "0": readableError(error) },
        },
      });
    },
  });
  const updateProviderModelMutation = useMutation({
    mutationFn: (input: { defaultModel: string; expectedDefaultModel: string }) =>
      hostClient.updateProviderDefaultModel({
        default_model: input.defaultModel,
        expected_default_model: input.expectedDefaultModel,
      }),
    onMutate: (input) =>
      notifications.notify({
        tone: "loading",
        title: t("Validating model"),
        titleCopy: { source: "Validating model" },
        message: input.defaultModel,
      }),
    onSuccess: (response, input, noticeId) => {
      invalidateHostQueries(queryClientRef, relayProjectRef, response.invalidates);
      switch (response.disposition.kind) {
        case "updated":
        case "unchanged":
          notifications.update(noticeId, {
            tone: "success",
            title:
              response.disposition.kind === "updated" ? t("Model saved") : t("Model unchanged"),
            titleCopy:
              response.disposition.kind === "updated"
                ? { source: "Model saved" }
                : { source: "Model unchanged" },
            message: input.defaultModel,
          });
          break;
        case "stale_default_model":
          notifications.update(noticeId, {
            tone: "warning",
            title: t("Model changed elsewhere"),
            titleCopy: { source: "Model changed elsewhere" },
            message: t("The current model is {0}. Review and save again.", {
              "0": response.disposition.current_default_model,
            }),
            messageCopy: {
              source: "The current model is {0}. Review and save again.",
              values: {
                "0": response.disposition.current_default_model,
              },
            },
          });
          break;
        case "validation_failed":
          notifications.update(noticeId, {
            tone: "error",
            title: t("Model validation failed"),
            titleCopy: { source: "Model validation failed" },
            failure: { facts: { code: response.disposition.reason }, context: "settings" },
          });
          break;
        case "provider_unavailable":
          notifications.update(noticeId, {
            tone: "error",
            title: t("Provider unavailable"),
            titleCopy: { source: "Provider unavailable" },
            message: t("The project provider configuration is not ready."),
            messageCopy: { source: "The project provider configuration is not ready." },
          });
          break;
        case "interrupted":
          notifications.update(noticeId, {
            tone: "warning",
            title: t("Model update interrupted"),
            titleCopy: { source: "Model update interrupted" },
            message: t("Try saving again."),
            messageCopy: { source: "Try saving again." },
          });
          break;
      }
    },
    onError: (error, _input, noticeId) => {
      notifications.update(noticeId, {
        tone: "error",
        title: t("Model update failed"),
        titleCopy: { source: "Model update failed" },
        failure: actionFailureDetails(error),
      });
    },
  });
  const bootstrap = bootstrapQuery.data;
  const generatedAt = bootstrap?.generated_at ?? new Date(0).toISOString();
  const readState = readStateQuery.data ?? bootstrap?.snapshots.read_state;
  const workspace = workspaceQuery.data ?? bootstrap?.workspace;
  const session = sessionQuery.data ?? bootstrap?.session;
  const providerConfig = providerConfigQuery.data ?? bootstrap?.provider_config;

  const executionStatus =
    executionStatusQuery.data ??
    bootstrap?.snapshots.execution_status ??
    fallbackExecutionStatus(generatedAt, t);
  const settings =
    workspace === undefined || session === undefined || providerConfig === undefined
      ? undefined
      : mapSettingsView(workspace, session, providerConfig, presenceQuery.data?.presence, t);
  const unavailable =
    settings === undefined &&
    (bootstrapQuery.error !== null ||
      workspaceQuery.error !== null ||
      sessionQuery.error !== null ||
      providerConfigQuery.error !== null);
  const providerModelEditable =
    desktop?.native === true &&
    session?.membership.label === "owner" &&
    workspace?.capabilities.provider_model_update === true &&
    providerConfig?.status === "configured";
  const currentProviderModel =
    providerConfig?.status === "configured" ? providerConfig.default_model : undefined;
  const displayedProviderModelOptions =
    currentProviderModel === undefined || providerModelOptions.includes(currentProviderModel)
      ? providerModelOptions
      : [currentProviderModel, ...providerModelOptions];

  return (
    <WorkspaceSettingsPageView
      members={<ProjectMembersSection relayProjectRef={relayProjectRef} embedded />}
      providerUsage={providerUsageQuery.error ? undefined : providerUsageQuery.data}
      projectAccess={
        <ProjectModelAccess
          relayProjectRef={relayProjectRef}
          embedded
          localAccess={
            desktop?.local && localProject
              ? { project: localProject, local: desktop.local }
              : undefined
          }
        />
      }
      modelSource={
        desktop?.local && localProject ? (
          <ProjectModelSource project={localProject} local={desktop.local} />
        ) : undefined
      }
      machineSettings={
        desktop?.local && localProject ? (
          <DesktopProjectMachineSection project={localProject} local={desktop.local} />
        ) : undefined
      }
      {...(settings === undefined ? {} : { settings })}
      statusShortcuts={mapExecutionStatusShortcuts(executionStatus, t)}
      unread={unreadFromReadState(readState)}
      artifactSignal={artifactRuntime.sidebarSignal}
      loading={
        settings === undefined &&
        (bootstrapQuery.isLoading ||
          workspaceQuery.isLoading ||
          sessionQuery.isLoading ||
          providerConfigQuery.isLoading)
      }
      unavailable={unavailable}
      projectNameSaving={updateProjectNameMutation.isPending}
      projectDescriptionSaving={updateProjectDescriptionMutation.isPending}
      providerModelOptions={displayedProviderModelOptions}
      providerModelEditable={providerModelEditable}
      providerModelDiscovering={discoverProviderModelsMutation.isPending}
      providerModelSaving={updateProviderModelMutation.isPending}
      onOpenProjectCenter={() => navigate("/projects")}
      onOpenChat={() => navigate(workspacePath(relayProjectRef))}
      onOpenWorklist={() => navigate(worklistPath(relayProjectRef))}
      onOpenReferences={() => navigate(referencesPath(relayProjectRef))}
      onOpenArtifacts={() => navigate(artifactsPath(relayProjectRef))}
      onOpenSkills={() => navigate(skillsPath(relayProjectRef))}
      onOpenTimeline={() => navigate(timelinePath(relayProjectRef))}
      onActivateStatusShortcut={(shortcut) =>
        navigateToStatusShortcutTarget(relayProjectRef, shortcut)
      }
      onUpdateProjectDisplayName={async (displayName) => {
        await updateProjectNameMutation.mutateAsync(displayName);
      }}
      onUpdateProjectDescription={async (description) => {
        await updateProjectDescriptionMutation.mutateAsync(description);
      }}
      {...(!providerModelEditable
        ? {}
        : {
            onDiscoverProviderModels: async () => {
              setProviderModelOptions([]);
              await discoverProviderModelsMutation.mutateAsync();
            },
            onUpdateProviderDefaultModel: async (
              defaultModel: string,
              expectedDefaultModel: string,
            ) => {
              try {
                const response = await updateProviderModelMutation.mutateAsync({
                  defaultModel,
                  expectedDefaultModel,
                });
                if (
                  response.disposition.kind === "updated" ||
                  response.disposition.kind === "unchanged"
                ) {
                  return { kind: "saved" as const };
                }
                if (response.disposition.kind === "stale_default_model") {
                  return {
                    kind: "stale" as const,
                    currentValue: response.disposition.current_default_model,
                  };
                }
                return { kind: "failed" as const };
              } catch {
                return { kind: "failed" as const };
              }
            },
          })}
    />
  );
}
