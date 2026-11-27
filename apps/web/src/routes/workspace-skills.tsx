import { useUiText } from "@tutti/ui";
import { actionFailureDetails } from "../action-errors.js";
import { UserActionError } from "../action-errors.js";
import { WorkspaceConnectorsPage } from "./workspace-connectors.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { RelayProjectRef } from "@tutti/shared/ids";
import {
  createHostProjectApiClientFromRelay,
  workspacePath,
  type SkillProjection,
} from "@tutti/api-client";

import { formatDate, mapExecutionStatusShortcuts } from "../ui/mappers/index.js";
import { WorkspaceSkillsPageView } from "../ui/pages/index.js";
import {
  downloadCatalogSkill,
  readCatalogPreview,
  skillCatalog,
  type CatalogSkill,
} from "../skill-catalog.js";
import { useNotify } from "../notifications.js";
import {
  apiOptions,
  artifactsPath,
  currentPath,
  fallbackExecutionStatus,
  HOST_PROJECTION_STALE_TIME_MS,
  invalidateHostQueries,
  navigate,
  navigateToStatusShortcutTarget,
  queryKeys,
  referencesPath,
  settingsPath,
  skillsPath,
  timelinePath,
  stageUploadFile,
  unreadFromReadState,
  useMarkReadOnView,
  worklistPath,
} from "./shared.js";
import { useWorkspaceArtifactRuntime } from "./workspace-artifact-runtime.js";

export function WorkspaceSkillsPage({ relayProjectRef }: { relayProjectRef: RelayProjectRef }) {
  if (new URLSearchParams(location.search).get("view") === "connectors")
    return <WorkspaceConnectorsPage key={relayProjectRef} relayProjectRef={relayProjectRef} />;
  return <WorkspaceSkillsController key={relayProjectRef} relayProjectRef={relayProjectRef} />;
}

function WorkspaceSkillsController({ relayProjectRef }: { relayProjectRef: RelayProjectRef }) {
  const t = useUiText();

  const queryClientRef = useQueryClient();
  const notifications = useNotify();
  const artifactRuntime = useWorkspaceArtifactRuntime();
  const hostClient = useMemo(
    () => createHostProjectApiClientFromRelay({ ...apiOptions, relayProjectRef }),
    [relayProjectRef],
  );
  const search = new URL(currentPath(), window.location.origin).searchParams;
  const requestedSkillName = search.get("skill") ?? undefined;
  const requestedCatalogName = search.get("catalog") ?? undefined;
  const mutationBusy = useRef(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const downloadController = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => downloadController.current?.abort(), [relayProjectRef]);
  const bootstrapQuery = useQuery({
    queryKey: queryKeys.bootstrap(relayProjectRef),
    queryFn: () => hostClient.getBootstrap(),
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const skillsQuery = useQuery({
    queryKey: queryKeys.skills(relayProjectRef),
    queryFn: () => hostClient.getSkills(),
    enabled: bootstrapQuery.isSuccess,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const executionStatusQuery = useQuery({
    queryKey: queryKeys.executionStatus(relayProjectRef),
    queryFn: () => hostClient.getExecutionStatus(),
    enabled: bootstrapQuery.isSuccess,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const readStateQuery = useQuery({
    queryKey: queryKeys.readState(relayProjectRef),
    queryFn: () => hostClient.getReadState(),
    enabled: bootstrapQuery.isSuccess,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const skills = skillsQuery.data?.items ?? [];

  const marketplace = skillCatalog.filter(
    (entry) => !skills.some((skill) => skill.name === entry.name),
  );
  const selectedMarket = requestedCatalogName
    ? marketplace.find((skill) => skill.name === requestedCatalogName)
    : skills.length === 0
      ? marketplace[0]
      : undefined;
  const selectedSkillName = selectedMarket
    ? undefined
    : (skills.find((skill) => skill.name === (requestedSkillName ?? requestedCatalogName))?.name ??
      skills[0]?.name);
  const previewQuery = useQuery({
    queryKey: ["skill-catalog-preview", selectedMarket?.name, selectedMarket?.previewSha256],
    queryFn: ({ signal }) => readCatalogPreview(selectedMarket as CatalogSkill, signal),
    enabled: selectedMarket !== undefined,
    staleTime: Infinity,
    retry: false,
  });

  const skillDetailQuery = useQuery({
    queryKey:
      selectedSkillName === undefined
        ? queryKeys.skillDetail(relayProjectRef, "none")
        : queryKeys.skillDetail(relayProjectRef, selectedSkillName),
    queryFn: () => hostClient.getSkill(selectedSkillName as string),
    enabled: bootstrapQuery.isSuccess && selectedSkillName !== undefined,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const installedDetail = skillDetailQuery.data?.skill;
  const updateEntry =
    installedDetail?.installation?.source === "catalog"
      ? skillCatalog.find(
          (entry) =>
            entry.name === installedDetail.name &&
            entry.sha256 !== installedDetail.installation?.package_sha256,
        )
      : undefined;
  const updatePreviewQuery = useQuery({
    queryKey: ["skill-catalog-preview", updateEntry?.name, updateEntry?.previewSha256],
    queryFn: ({ signal }) => readCatalogPreview(updateEntry as CatalogSkill, signal),
    enabled: updateEntry !== undefined,
    staleTime: Infinity,
    retry: false,
  });
  const managementSupported =
    bootstrapQuery.data?.workspace.capabilities.skill_management_v1 === true;
  type ImportRequest = {
    source: File | CatalogSkill;
    path: string;
    expectedName?: string;
    expectedRevision?: string;
    updating?: boolean;
  };
  const importMutation = useMutation({
    retry: false,
    mutationFn: async ({ source, expectedName, expectedRevision, updating }: ImportRequest) => {
      let file: File;
      if (source instanceof File) {
        file = source;
      } else {
        const controller = new AbortController();
        downloadController.current = controller;
        file = await downloadCatalogSkill(source, controller.signal);
        const latest = await hostClient.getSkills();
        queryClientRef.setQueryData(queryKeys.skills(relayProjectRef), latest);
        if (!updating && latest.items.some((skill) => skill.name === source.name)) {
          throw new UserActionError("skill_already_installed");
        }
        controller.signal.throwIfAborted();
      }
      const upload = await stageUploadFile({ relayProjectRef, purpose: "skill_zip", file });
      return hostClient.importSkillZip({
        ...upload,
        ...(managementSupported
          ? {
              expected_revision: expectedRevision ?? null,
              ...(expectedName ? { expected_name: expectedName } : {}),
              ...(source instanceof File ? {} : { catalog_id: source.name }),
            }
          : {}),
      });
    },
    onMutate: ({ source }) =>
      notifications.notify({
        tone: "loading",
        title: source instanceof File ? t("Importing skill") : t("Installing skill"),
        titleCopy:
          source instanceof File ? { source: "Importing skill" } : { source: "Installing skill" },
        message: source.name,
      }),
    onSuccess: (response, request, noticeId) => {
      invalidateHostQueries(queryClientRef, relayProjectRef, response.invalidates);
      const skillName =
        response.result?.skill.name ??
        (response.disposition.kind === "created" || response.disposition.kind === "replaced"
          ? response.disposition.skill_name
          : undefined);
      if (skillName) {
        if (currentPath() === request.path) navigate(skillsPath(relayProjectRef, skillName));
      }
      notifications.update(noticeId, {
        tone: "success",
        title: t("Skill installed"),
        titleCopy: { source: "Skill installed" },
        message: skillName ?? request.source.name,
      });
    },
    onError: (error, _request, noticeId) => {
      notifications.update(noticeId, {
        tone: "error",
        title: t("Skill install failed"),
        titleCopy: { source: "Skill install failed" },
        failure: actionFailureDetails(error, "upload"),
      });
    },
    onSettled: async () => {
      await queryClientRef.invalidateQueries({ queryKey: queryKeys.skills(relayProjectRef) });
      mutationBusy.current = false;
    },
  });
  const deleteMutation = useMutation({
    retry: false,
    mutationFn: ({ name, revision }: { name: string; path: string; revision?: string }) =>
      hostClient.deleteSkill({
        skill_name: name,
        ...(managementSupported && revision ? { expected_revision: revision } : {}),
      }),
    onMutate: ({ name }) =>
      notifications.notify({
        tone: "loading",
        title: t("Removing skill"),
        titleCopy: { source: "Removing skill" },
        message: name,
      }),
    onSuccess: (response, request, noticeId) => {
      invalidateHostQueries(queryClientRef, relayProjectRef, response.invalidates);
      if (currentPath() === request.path) navigate(skillsPath(relayProjectRef));
      notifications.update(noticeId, {
        tone: "success",
        title: t("Skill removed"),
        titleCopy: { source: "Skill removed" },
        message: request.name,
      });
    },
    onError: (error, _request, noticeId) => {
      notifications.update(noticeId, {
        tone: "error",
        title: t("Skill removal failed"),
        titleCopy: { source: "Skill removal failed" },
        failure: actionFailureDetails(error, "upload"),
      });
    },
    onSettled: async () => {
      await queryClientRef.invalidateQueries({ queryKey: queryKeys.skills(relayProjectRef) });
      mutationBusy.current = false;
    },
  });
  const beginImport = (source: File | CatalogSkill) => {
    if (mutationBusy.current || !skillsQuery.isSuccess) return;
    mutationBusy.current = true;
    const detail = source instanceof File ? skillDetailQuery.data?.skill : undefined;
    importMutation.mutate({
      source,
      path: currentPath(),
      ...(detail?.revision ? { expectedName: detail.name, expectedRevision: detail.revision } : {}),
    });
  };
  const bootstrap = bootstrapQuery.data;
  const generatedAt = bootstrap?.generated_at ?? new Date(0).toISOString();
  const readState = readStateQuery.data ?? bootstrap?.snapshots.read_state;
  useMarkReadOnView({
    enabled: bootstrapQuery.isSuccess,
    hostClient,
    relayProjectRef,
    readState,
    scope: "skills",
  });
  const executionStatus =
    executionStatusQuery.data ??
    bootstrap?.snapshots.execution_status ??
    fallbackExecutionStatus(generatedAt, t);

  const skillRows = skills.map((skill: SkillProjection) => ({
    name: skill.name,
    description: skill.description,
    ...(skill.short_description === undefined ? {} : { shortDescription: skill.short_description }),
    selected: skill.name === selectedSkillName,
    ...(skill.updated_at === undefined
      ? {}
      : { updatedLabel: t("Updated {0}", { "0": formatDate(skill.updated_at, t) }) }),
  }));
  const selectedSkill = skills.find((skill) => skill.name === selectedSkillName);
  const detail = (() => {
    if (selectedMarket)
      return {
        title: t(selectedMarket.title),
        description: t(selectedMarket.description),
        publisher: selectedMarket.publisher,
        license: selectedMarket.license,
        requirements: t(selectedMarket.requirements),
        ...(previewQuery.data === undefined
          ? {
              unavailableReason: previewQuery.isLoading
                ? t("Loading instructions")
                : t("Instructions unavailable"),
            }
          : { skillMd: previewQuery.data }),
      };
    const detailSkill = skillDetailQuery.data?.skill;
    if (detailSkill !== undefined) {
      return {
        title: detailSkill.name,
        description: detailSkill.description,
        ...(detailSkill.updated_at === undefined
          ? {}
          : { updatedLabel: t("Updated {0}", { "0": formatDate(detailSkill.updated_at, t) }) }),
        skillMd: detailSkill.skill_md,
        installationLabel:
          detailSkill.installation?.source === "catalog"
            ? `${detailSkill.installation.repository} · ${detailSkill.installation.version}`
            : t("Imported"),
        locallyModified: detailSkill.locally_modified === true,
        ...(updatePreviewQuery.data && updateEntry
          ? { updatePreview: updatePreviewQuery.data }
          : {}),
        updateAvailable:
          managementSupported &&
          detailSkill.installation?.source === "catalog" &&
          skillCatalog.some(
            (entry) =>
              entry.name === detailSkill.name &&
              entry.sha256 !== detailSkill.installation?.package_sha256,
          ),
      };
    }
    if (selectedSkillName === undefined) {
      return {
        title: skills.length === 0 ? t("No skills") : t("No skill selected"),
        unavailableReason: skills.length === 0 ? t("No user skills") : t("Select a skill"),
      };
    }
    return {
      title: selectedSkill?.name ?? selectedSkillName,
      ...(selectedSkill?.description === undefined
        ? {}
        : { description: selectedSkill.description }),
      unavailableReason: skillDetailQuery.isLoading ? t("Loading") : t("Skill unavailable"),
    };
  })();
  const hasSkillsData = skillsQuery.data !== undefined;
  const unavailable =
    !hasSkillsData && (bootstrapQuery.error !== null || skillsQuery.error !== null);

  return (
    <WorkspaceSkillsPageView
      statusShortcuts={mapExecutionStatusShortcuts(executionStatus, t)}
      unread={unreadFromReadState(readState)}
      artifactSignal={artifactRuntime.sidebarSignal}
      skills={skillRows}
      detail={detail}
      marketplace={marketplace.map((entry) => ({
        name: entry.name,
        title: t(entry.title),
        description: t(entry.summary),
        publisher: entry.publisher,
        selected: entry.name === selectedMarket?.name,
      }))}
      actionsDisabled={!skillsQuery.isSuccess || skillsQuery.isError || checkingUpdates}
      installPending={
        importMutation.isPending && !(importMutation.variables?.source instanceof File)
      }
      uploadPending={importMutation.isPending && importMutation.variables?.source instanceof File}
      deletePending={deleteMutation.isPending}
      loading={!hasSkillsData && (bootstrapQuery.isLoading || skillsQuery.isLoading)}
      unavailable={unavailable}
      onOpenProjectCenter={() => navigate("/projects")}
      onOpenConnectors={() => navigate(`${skillsPath(relayProjectRef)}?view=connectors`)}
      onOpenChat={() => navigate(workspacePath(relayProjectRef))}
      onOpenWorklist={() => navigate(worklistPath(relayProjectRef))}
      onOpenReferences={() => navigate(referencesPath(relayProjectRef))}
      onOpenArtifacts={() => navigate(artifactsPath(relayProjectRef))}
      onOpenTimeline={() => navigate(timelinePath(relayProjectRef))}
      onOpenSettings={() => navigate(settingsPath(relayProjectRef))}
      onActivateStatusShortcut={(shortcut) =>
        navigateToStatusShortcutTarget(relayProjectRef, shortcut)
      }
      onSelectSkill={(skillName) => {
        navigate(skillsPath(relayProjectRef, skillName));
      }}
      onSelectMarketSkill={(name) =>
        navigate(`${skillsPath(relayProjectRef)}?catalog=${encodeURIComponent(name)}`)
      }
      onInstallSkill={(name) => {
        const entry = marketplace.find((skill) => skill.name === name);
        if (entry) beginImport(entry);
      }}
      onCheckUpdates={
        managementSupported
          ? () => {
              if (mutationBusy.current) return;
              mutationBusy.current = true;
              setCheckingUpdates(true);
              const controller = new AbortController();
              downloadController.current = controller;
              void (async () => {
                const list = await skillsQuery.refetch();
                if (list.error) throw list.error;
                let updates = 0;
                // At most the curated catalog, on explicit request. No background archive downloads.
                for (const entry of skillCatalog) {
                  if (!list.data?.items.some((skill) => skill.name === entry.name)) continue;
                  controller.signal.throwIfAborted();
                  const response = await hostClient.getSkill(entry.name);
                  controller.signal.throwIfAborted();
                  queryClientRef.setQueryData(
                    queryKeys.skillDetail(relayProjectRef, entry.name),
                    response,
                  );
                  if (
                    response.skill.installation?.source === "catalog" &&
                    response.skill.installation.package_sha256 !== entry.sha256
                  )
                    updates++;
                }
                notifications.notify({
                  tone: "info",
                  title: updates ? t("Skill updates available") : t("Skills are up to date"),
                  titleCopy: {
                    source: updates ? "Skill updates available" : "Skills are up to date",
                  },
                });
              })()
                .catch((error) => {
                  if (!controller.signal.aborted)
                    notifications.notify({
                      tone: "error",
                      title: t("Could not check for updates"),
                      titleCopy: { source: "Could not check for updates" },
                      failure: actionFailureDetails(error, "upload"),
                    });
                })
                .finally(() => {
                  mutationBusy.current = false;
                  setCheckingUpdates(false);
                });
            }
          : undefined
      }
      onUpdateSkill={
        managementSupported
          ? (name) => {
              const skill = skillDetailQuery.data?.skill;
              const entry = skillCatalog.find((item) => item.name === name);
              if (
                mutationBusy.current ||
                !entry ||
                skill?.name !== name ||
                !skill.revision ||
                skill.locally_modified
              )
                return;
              mutationBusy.current = true;
              importMutation.mutate({
                source: entry,
                expectedName: name,
                expectedRevision: skill.revision,
                updating: true,
                path: currentPath(),
              });
            }
          : undefined
      }
      onUploadSkill={beginImport}
      onDeleteSkill={(name) => {
        if (mutationBusy.current || !skillsQuery.isSuccess) return;
        const revision = skillDetailQuery.data?.skill.revision;
        if (managementSupported && !revision) return;
        mutationBusy.current = true;
        deleteMutation.mutate({ name, path: currentPath(), ...(revision ? { revision } : {}) });
      }}
    />
  );
}
