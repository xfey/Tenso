import { useUiText } from "@tutti/ui";
import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import { actionFailureDetails } from "../action-errors.js";
import { useFailureLocale } from "@tutti/ui";
import { commandFailureNotice } from "./command-failure.js";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  createIdempotencyKey,
  ID_PREFIXES,
  isPrefixedId,
  type RelayProjectRef,
} from "@tutti/shared/ids";
import { createAccountAvatarInitials, type AccountAvatarProjection } from "@tutti/shared/domain";
import {
  createHostProjectApiClientFromRelay,
  getProjectPresence,
  workspacePath,
  type HostBootstrapResponse,
  type MessageProjection,
  type ProjectPresenceResponse,
  type SubmitWorklistResponse,
} from "@tutti/api-client";

import {
  completeExecutionProgressPanel,
  executionProgressPanelMatchesCompletion,
  mapActiveApproval,
  mapActiveClarification,
  mapExecutionProgressPanel,
  mapExecutionStatusShortcuts,
  mapMessage,
  mapScratchpad,
  mapScratchpadSubmitProgressPanel,
  type ExecutionProgressPanelView,
  type SidebarStatusShortcutView,
  type WorkspaceMessageAuthorProfile,
} from "../ui/mappers/index.js";
import { WorkspaceChatPageView } from "../ui/pages/index.js";
import { useNotify } from "../notifications.js";
import {
  apiOptions,
  artifactsPath,
  currentPath,
  emptyActiveClarification,
  emptyMessageWindow,
  emptyScratchpad,
  executionActivities,
  fallbackExecutionStatus,
  hasActiveWorkflow,
  HOST_PROJECTION_STALE_TIME_MS,
  invalidateHostQueries,
  queryKeys,
  readableError,
  stageUploadFile,
  navigateToStatusShortcutTarget,
  referencesPath,
  settingsPath,
  skillsPath,
  timelinePath,
  unreadFromReadState,
  useMarkReadOnView,
  useRelayEvents,
  worklistPath,
  navigate,
  type ProcedureActionTracker,
} from "./shared.js";
import type { WorkspaceMemberView } from "../ui/workspace-chrome.js";
import {
  initialMessagePageParam,
  MAIN_CHAT_PAGE_LIMIT,
  mergeMessageHistoryPages,
  messageHistoryRequest,
  nextMessagePageParam,
  previousMessagePageParam,
  type MessageHistoryEntry,
} from "./workspace-message-history.js";
import { consumeInitialChatOnboarding, readWorkspaceOnboarding } from "./workspace-onboarding.js";
import { useWorkspaceArtifactRuntime } from "./workspace-artifact-runtime.js";
import { useTaskRetry } from "./task-retry.js";
import {
  useSubmissionObservation,
  submissionTracker,
  unconfirmedSubmission,
} from "./submission-observation.js";
import { scratchpadSubmitState } from "./scratchpad-submit-state.js";
import { useChatRequestObservation } from "./chat-request-observation.js";

type ScratchpadSubmitNotice = {
  label: string;
  tone: "warning" | "error";
};

const COMPLETION_FEEDBACK_MS = 5_400;
const SUBMIT_WORKLIST_REFETCH_MS = 1500;
// Keep the review pipeline available for a future product pass without exposing
// stale or competing highlight behavior in sent feedback cards today.
const ARTIFACT_FEEDBACK_REVIEW_ENABLED = false;

function completionPanelKey(panel: ExecutionProgressPanelView): string {
  const source = panel.completionSource;
  return source?.activityRef ?? source?.workflowRef ?? source?.taskId ?? panel.key;
}

function submitWorklistDispositionNotice(
  disposition: SubmitWorklistResponse["disposition"],
  t: UiTranslator = englishText,
): ScratchpadSubmitNotice | null {
  switch (disposition.kind) {
    case "accepted":
    case "already_running":
      return null;
    case "scratchpad_empty":
      return { label: t("Scratchpad is empty. Let it refresh before running."), tone: "error" };
    case "stale_scratchpad":
      return {
        label: t("Scratchpad changed. Review the latest snapshot and run again."),
        tone: "error",
      };
    case "provider_not_configured":
      return { label: t("Provider is not configured yet."), tone: "error" };
    case "provider_unavailable":
      return { label: t("Provider unavailable: {0}.", { "0": disposition.reason }), tone: "error" };
    case "interrupted":
      return { label: t("Run was interrupted. Try again."), tone: "error" };
  }
}

function addWorkspaceMember(
  members: Map<string, WorkspaceMemberView>,
  member: {
    key: string;
    displayName: string;
    avatar: AccountAvatarProjection;
  },
): void {
  if (member.displayName.trim() === "" || members.has(member.key)) {
    return;
  }

  members.set(member.key, member);
}

function workspaceMemberFromMessage(
  message: MessageProjection,
  t: UiTranslator = englishText,
): WorkspaceMemberView | null {
  if (message.author.kind !== "human") {
    return null;
  }

  const displayName = message.author.display_name?.trim() || t("Member");
  const key =
    message.author.ref === undefined
      ? `message-author:${displayName.toLocaleLowerCase()}`
      : message.author.ref;
  return {
    key,
    displayName,
    avatar:
      message.author.avatar ??
      ({
        kind: "initials",
        initials: createAccountAvatarInitials(displayName),
        color: "blue",
      } satisfies AccountAvatarProjection),
  };
}

export function mapWorkspaceMembersFromPresence(
  {
    account,
    presence,
    messages = [],
  }: {
    account?: HostBootstrapResponse["session"]["account"] | undefined;
    presence?: ProjectPresenceResponse["presence"] | undefined;
    messages?: MessageProjection[];
  },
  t: UiTranslator = englishText,
): WorkspaceMemberView[] {
  const members = new Map<string, WorkspaceMemberView>();

  if (account !== undefined) {
    addWorkspaceMember(members, {
      key: account.account_ref,
      displayName: account.display_name,
      avatar: account.avatar,
    });
  }

  for (const member of presence?.sample_members ?? []) {
    addWorkspaceMember(members, {
      key: member.account_ref,
      displayName: member.display_name,
      avatar: member.avatar,
    });
  }

  for (const member of presence?.members ?? []) {
    addWorkspaceMember(members, {
      key: member.account_ref,
      displayName: member.display_name,
      avatar: member.avatar,
    });
  }

  for (const message of messages) {
    const member = workspaceMemberFromMessage(message, t);
    if (member !== null) {
      addWorkspaceMember(members, member);
    }
  }

  return [...members.values()];
}

export function mapWorkspaceAuthorProfiles({
  account,
  presence,
}: {
  account?: HostBootstrapResponse["session"]["account"] | undefined;
  presence?: ProjectPresenceResponse["presence"] | undefined;
}): Record<string, WorkspaceMessageAuthorProfile> {
  const profiles: Record<string, WorkspaceMessageAuthorProfile> = {};

  const addProfile = (
    accountRef: string,
    profile: {
      avatar: AccountAvatarProjection;
      displayName: string;
      online: boolean;
    },
  ) => {
    const previous = profiles[accountRef];
    profiles[accountRef] = {
      avatar: profile.avatar,
      displayName: profile.displayName,
      online: previous?.online === true || profile.online,
    };
  };

  if (account !== undefined) {
    addProfile(account.account_ref, {
      avatar: account.avatar,
      displayName: account.display_name,
      online: true,
    });
  }

  for (const member of presence?.members ?? []) {
    addProfile(member.account_ref, {
      avatar: member.avatar,
      displayName: member.display_name,
      online: member.online,
    });
  }

  for (const member of presence?.sample_members ?? []) {
    addProfile(member.account_ref, {
      avatar: member.avatar,
      displayName: member.display_name,
      online: true,
    });
  }



  return profiles;
}

export function WorkspacePage({ relayProjectRef }: { relayProjectRef: RelayProjectRef }) {
  const t = useUiText();

  const queryClientRef = useQueryClient();
  const notifications = useNotify();
  const failureLocale = useFailureLocale();
  const artifactRuntime = useWorkspaceArtifactRuntime();
  const hostClient = useMemo(
    () => createHostProjectApiClientFromRelay({ ...apiOptions, relayProjectRef }),
    [relayProjectRef],
  );
  const taskRetry = useTaskRetry({ hostClient, relayProjectRef });
  const [messageDraft, setMessageDraft] = useState("");
  const [roundDraft, setRoundDraft] = useState("");
  const [submittedRoundId, setSubmittedRoundId] = useState<string | null>(null);
  const [scratchpadSubmitTracker, setScratchpadSubmitTracker] =
    useState<ProcedureActionTracker>(null);
  const [completedProgressPanel, setCompletedProgressPanel] =
    useState<ExecutionProgressPanelView | null>(null);
  const [progressNow, setProgressNow] = useState(() => Date.now());
  const [focusMessageId, setFocusMessageId] = useState<string | null>(null);
  const requestedMessageIdValue = new URL(currentPath(), window.location.origin).searchParams.get(
    "message",
  );
  const requestedMessageId =
    requestedMessageIdValue !== null && isPrefixedId(requestedMessageIdValue, ID_PREFIXES.message)
      ? requestedMessageIdValue
      : undefined;
  const [messageHistoryEntry, setMessageHistoryEntry] = useState<MessageHistoryEntry>(() =>
    requestedMessageId === undefined
      ? { kind: "latest" }
      : { kind: "around", messageId: requestedMessageId },
  );
  const messageCommandRef = useRef<{
    body: string;
    commandId: ReturnType<typeof createIdempotencyKey>;
  } | null>(null);
  const lastActiveProgressPanelRef = useRef<ExecutionProgressPanelView | null>(null);
  const completedConclusionKeyRef = useRef<string | null>(null);
  const [resolvedOnboardingIdentity, setResolvedOnboardingIdentity] = useState<string | null>(null);
  const scratchpadSubmitTracking = scratchpadSubmitTracker !== null;
  useEffect(() => {
    if (
      requestedMessageId !== undefined &&
      (messageHistoryEntry.kind !== "around" ||
        messageHistoryEntry.messageId !== requestedMessageId)
    ) {
      setMessageHistoryEntry({ kind: "around", messageId: requestedMessageId });
    }
  }, [messageHistoryEntry, requestedMessageId]);

  const showLatestMessages = (focusMessage: string | null = null) => {
    setMessageHistoryEntry({ kind: "latest" });
    setFocusMessageId(focusMessage);
    if (requestedMessageId !== undefined) {
      navigate(workspacePath(relayProjectRef), { replace: true });
    }
  };
  const bootstrapQuery = useQuery({
    queryKey: queryKeys.bootstrap(relayProjectRef),
    queryFn: () => hostClient.getBootstrap(),
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const bootstrapAccountRef = bootstrapQuery.data?.session.account.account_ref;
  const onboardingIdentity =
    bootstrapAccountRef === undefined ? null : `${bootstrapAccountRef}:${relayProjectRef}`;
  const onboardingResolved =
    requestedMessageId !== undefined ||
    (onboardingIdentity !== null && resolvedOnboardingIdentity === onboardingIdentity);
  useEffect(() => {
    if (onboardingIdentity === null || resolvedOnboardingIdentity === onboardingIdentity) {
      return;
    }

    if (requestedMessageId === undefined && bootstrapAccountRef !== undefined) {
      const onboarding = readWorkspaceOnboarding(bootstrapAccountRef, relayProjectRef);
      setMessageHistoryEntry(
        onboarding.start_chat_pending ? { kind: "start" } : { kind: "latest" },
      );
    }
    setResolvedOnboardingIdentity(onboardingIdentity);
  }, [
    bootstrapAccountRef,
    onboardingIdentity,
    relayProjectRef,
    requestedMessageId,
    resolvedOnboardingIdentity,
  ]);
  const messagesQuery = useInfiniteQuery({
    queryKey: queryKeys.messageHistory(relayProjectRef, messageHistoryEntry, MAIN_CHAT_PAGE_LIMIT),
    queryFn: ({ pageParam }) => hostClient.getMessages(messageHistoryRequest(pageParam)),
    initialPageParam: initialMessagePageParam(messageHistoryEntry),
    getPreviousPageParam: (firstPage) => previousMessagePageParam(firstPage),
    getNextPageParam: (lastPage) => nextMessagePageParam(lastPage),
    enabled: bootstrapQuery.isSuccess && onboardingResolved,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const scratchpadQuery = useQuery({
    queryKey: queryKeys.scratchpad(relayProjectRef),
    queryFn: () => hostClient.getScratchpad(),
    enabled: bootstrapQuery.isSuccess,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
    refetchInterval: scratchpadSubmitTracking ? SUBMIT_WORKLIST_REFETCH_MS : false,
  });
  const activeClarificationQuery = useQuery({
    queryKey: queryKeys.activeClarification(relayProjectRef),
    queryFn: () => hostClient.getActiveClarification(),
    enabled: bootstrapQuery.isSuccess,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
    refetchInterval: scratchpadSubmitTracking ? SUBMIT_WORKLIST_REFETCH_MS : false,
  });
  const activeApprovalQuery = useQuery({
    queryKey: queryKeys.activeApproval(relayProjectRef),
    queryFn: () => hostClient.getActiveApproval(),
    enabled: bootstrapQuery.isSuccess,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const executionStatusQuery = useQuery({
    queryKey: queryKeys.executionStatus(relayProjectRef),
    queryFn: () => hostClient.getExecutionStatus(),
    enabled: bootstrapQuery.isSuccess,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
    refetchInterval: scratchpadSubmitTracking ? SUBMIT_WORKLIST_REFETCH_MS : false,
  });
  const readStateQuery = useQuery({
    queryKey: queryKeys.readState(relayProjectRef),
    queryFn: () => hostClient.getReadState(),
    enabled: bootstrapQuery.isSuccess,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const presenceQuery = useQuery({
    queryKey: queryKeys.projectPresence(relayProjectRef),
    queryFn: () => getProjectPresence(apiOptions, relayProjectRef),
    enabled: bootstrapQuery.isSuccess,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
    refetchInterval: 60_000,
  });
  useRelayEvents(bootstrapQuery.isSuccess);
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
        message: `${displayName}: ${readableError(error)}`,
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
  const sendMessageMutation = useMutation({
    mutationFn: ({
      body,
      commandId,
    }: {
      body: string;
      commandId: ReturnType<typeof createIdempotencyKey>;
    }) => hostClient.sendMainChatMessage({ body }, { commandId }),
    onSuccess: (response, variables) => {
      messageCommandRef.current = null;
      setMessageDraft((current) => (current.trim() === variables.body ? "" : current));
      if (response.result?.message !== undefined) {
        if (messageHistoryEntry.kind === "latest" && !messagesQuery.hasNextPage) {
          setFocusMessageId(response.result.message.id);
        } else {
          showLatestMessages(response.result.message.id);
        }
      }
      invalidateHostQueries(queryClientRef, relayProjectRef, response.invalidates);
    },
    onError: (error) => {
      notifications.notify({
        tone: "error",
        title: t("Message send failed"),
        titleCopy: { source: "Message send failed" },
        failure: actionFailureDetails(error),
      });
    },
  });
  const uploadReferenceMutation = useMutation({
    mutationFn: async (file: File) => {
      const upload = await stageUploadFile({
        relayProjectRef,
        purpose: "reference_file",
        file,
      });
      return hostClient.uploadReferenceFile(upload);
    },
    onMutate: (file) =>
      notifications.notify({
        tone: "loading",
        title: t("Uploading reference"),
        titleCopy: { source: "Uploading reference" },
        message: file.name,
      }),
    onSuccess: (response, file, noticeId) => {
      const message = response.result?.message;
      if (message !== undefined) {
        if (messageHistoryEntry.kind === "latest" && !messagesQuery.hasNextPage) {
          setFocusMessageId(message.id);
        } else {
          showLatestMessages(message.id);
        }
      }
      invalidateHostQueries(queryClientRef, relayProjectRef, response.invalidates);
      notifications.update(noticeId, {
        tone: "success",
        title: t("Reference uploaded"),
        titleCopy: { source: "Reference uploaded" },
        message: response.result?.file.name ?? file.name,
      });
    },
    onError: (error, _file, noticeId) => {
      notifications.update(noticeId, {
        tone: "error",
        title: t("Reference upload failed"),
        titleCopy: { source: "Reference upload failed" },
        failure: actionFailureDetails(error),
      });
    },
  });
  const submissionObservation = useSubmissionObservation({
    enabled: bootstrapQuery.data?.workspace.capabilities.request_status_v1 === true,
    key: queryKeys.worklist(relayProjectRef),
    tracker: scratchpadSubmitTracker,
    read: (query, signal) => hostClient.getWorklistSubmission(query, signal),
  });
  const submitCommandRef = useRef(createIdempotencyKey());
  const submitClickLocked = useRef(false);
  const submitWorklistMutation = useMutation({
    mutationFn: (expectedScratchpadUpdatedAt: string | undefined) =>
      hostClient.submitWorklist(
        expectedScratchpadUpdatedAt === undefined
          ? {}
          : { expected_scratchpad_updated_at: expectedScratchpadUpdatedAt },
        { commandId: submitCommandRef.current },
      ),
    onMutate: () => {
      setScratchpadSubmitTracker({ kind: "request" });
      return notifications.notify({
        tone: "loading",
        title: t("Running Scratchpad"),
        titleCopy: { source: "Running Scratchpad" },
      });
    },
    onSuccess: (response, _variables, noticeId) => {
      if (response.disposition.kind === "accepted") {
        setScratchpadSubmitTracker(submissionTracker(response, submitCommandRef.current));
        notifications.update(noticeId, {
          tone: "success",
          title: t("Scratchpad run started"),
          titleCopy: { source: "Scratchpad run started" },
          message: t("Tenso is preparing Worklist tasks."),
          messageCopy: { source: "Tenso is preparing Worklist tasks." },
        });
      } else if (response.disposition.kind === "already_running") {
        setScratchpadSubmitTracker(submissionTracker(response, submitCommandRef.current));
        notifications.update(noticeId, {
          tone: "info",
          title: t("Already running"),
          titleCopy: { source: "Already running" },
          message: t("Tenso is already processing work."),
          messageCopy: { source: "Tenso is already processing work." },
        });
      } else {
        setScratchpadSubmitTracker(null);
        const disposition = submitWorklistDispositionNotice(response.disposition, t);
        notifications.update(noticeId, {
          tone: disposition?.tone ?? "warning",
          title: t("Scratchpad run blocked"),
          titleCopy: { source: "Scratchpad run blocked" },
          ...(disposition?.label === undefined ? {} : { message: disposition.label }),
        });
      }
      invalidateHostQueries(queryClientRef, relayProjectRef, response.invalidates);
    },
    onError: (error, _variables, noticeId) => {
      setScratchpadSubmitTracker(
        unconfirmedSubmission(
          error,
          bootstrapQuery.data?.workspace.capabilities.request_status_v1 === true,
          submitCommandRef.current,
        ),
      );
      notifications.update(noticeId, {
        tone: "warning",
        ...commandFailureNotice(error, failureLocale, t),
      });
    },
    onSettled: () => {
      submitClickLocked.current = false;
    },
  });
  const bootstrap = bootstrapQuery.data;
  const onlineAuthorProfiles = mapWorkspaceAuthorProfiles({
    account: bootstrap?.session.account,
    presence: presenceQuery.data?.presence,
  });
  const generatedAt = bootstrap?.generated_at ?? new Date(0).toISOString();
  const queriedMainChat =
    messagesQuery.data === undefined
      ? undefined
      : mergeMessageHistoryPages(messagesQuery.data.pages, MAIN_CHAT_PAGE_LIMIT);
  const mainChat =
    queriedMainChat ??
    (onboardingResolved && messageHistoryEntry.kind === "latest"
      ? bootstrap?.snapshots.main_chat
      : undefined) ??
    emptyMessageWindow();
  const hasOlderMessages =
    messagesQuery.data !== undefined && messagesQuery.hasPreviousPage === true;
  const chatRequestLabels = useChatRequestObservation({
    enabled: bootstrap?.workspace.capabilities.request_status_v1 === true,
    key: ["host", relayProjectRef],
    messages: mainChat.items,
    read: (id, signal) => hostClient.getChatRequestStatus(id, signal),
  });
  const hasNewerMessages = messagesQuery.data !== undefined && messagesQuery.hasNextPage === true;
  const historyConnectedToLatest =
    messageHistoryEntry.kind === "latest" ||
    (messageHistoryEntry.kind === "start" && !hasNewerMessages) ||
    (messageHistoryEntry.kind === "around" && mainChat.items.length > 0 && !hasNewerMessages);
  const messageHistoryIdentity =
    messageHistoryEntry.kind === "around"
      ? `around:${messageHistoryEntry.messageId}`
      : messageHistoryEntry.kind;
  const initialMessagePosition =
    messageHistoryEntry.kind === "around"
      ? "focus"
      : messageHistoryEntry.kind === "start"
        ? "start"
        : "latest";
  const messageHistoryLoading =
    bootstrap !== undefined &&
    (!onboardingResolved ||
      (queriedMainChat === undefined &&
        messagesQuery.isLoading &&
        (messageHistoryEntry.kind !== "latest" || bootstrap.snapshots.main_chat === undefined)));
  const scratchpad = scratchpadQuery.data ?? bootstrap?.snapshots.scratchpad ?? emptyScratchpad();
  const readState = readStateQuery.data ?? bootstrap?.snapshots.read_state;
  useMarkReadOnView({
    enabled: bootstrapQuery.isSuccess,
    hostClient,
    relayProjectRef,
    readState,
    scope: "chat",
  });
  const activeClarification =
    activeClarificationQuery.data ??
    bootstrap?.snapshots.active_clarification ??
    emptyActiveClarification();
  const activeApproval = activeApprovalQuery.data ??
    bootstrap?.snapshots.active_approval ?? { state: "none" as const };
  const activeRoundId =
    activeClarification.state === "active" ? activeClarification.round.id : undefined;
  useEffect(() => {
    if (
      submittedRoundId !== null &&
      (activeRoundId === undefined || submittedRoundId !== activeRoundId)
    ) {
      setSubmittedRoundId(null);
    }
  }, [activeRoundId, submittedRoundId]);
  const activeTaskCompileClarification =
    activeClarification.state === "active" &&
    activeClarification.thread.owner.kind === "task_compile";
  const clarificationRoundIds = useMemo(() => {
    const ids = new Set<string>();
    for (const message of mainChat.items) {
      if (message.clarification_card !== undefined) {
        ids.add(message.clarification_card.round_id);
      }
    }
    if (activeRoundId !== undefined) {
      ids.add(activeRoundId);
    }

    return [...ids];
  }, [activeRoundId, mainChat.items]);
  const roundMessageQueries = useQueries({
    queries: clarificationRoundIds.map((roundId) => ({
      queryKey: queryKeys.clarificationRoundMessages(relayProjectRef, roundId),
      queryFn: () =>
        hostClient.getClarificationRoundMessages(roundId, { anchor: "start", limit: 100 }),
      enabled: bootstrapQuery.isSuccess,
    })),
  });
  const sendRoundMessageMutation = useMutation({
    mutationFn: ({ roundId, body }: { roundId: string; body: string }) =>
      hostClient.sendClarificationRoundMessage(roundId, { body }),
    onSuccess: (response) => {
      setRoundDraft("");
      invalidateHostQueries(queryClientRef, relayProjectRef, response.invalidates);
    },
    onError: (error) => {
      notifications.notify({
        tone: "error",
        title: t("Reply send failed"),
        titleCopy: { source: "Reply send failed" },
        failure: actionFailureDetails(error),
      });
    },
  });
  const submitRoundMutation = useMutation({
    mutationFn: (roundId: string) =>
      hostClient.submitClarificationRound(
        roundId,
        activeClarification.state === "active" &&
          activeClarification.round.answer_revision !== undefined
          ? { expected_answer_revision: activeClarification.round.answer_revision }
          : {},
      ),
    onMutate: (roundId) => {
      setSubmittedRoundId(roundId);
      return notifications.notify({
        tone: "loading",
        title: t("Submitting reply"),
        titleCopy: { source: "Submitting reply" },
      });
    },
    onSuccess: (response, roundId, noticeId) => {
      invalidateHostQueries(queryClientRef, relayProjectRef, response.invalidates);
      const accepted =
        response.disposition.kind === "accepted" ||
        response.disposition.kind === "already_submitted";
      if (!accepted) setSubmittedRoundId((current) => (current === roundId ? null : current));
      notifications.update(noticeId, {
        tone: accepted ? "success" : "warning",
        title: accepted ? t("Reply submitted") : t("Reply not submitted"),
        titleCopy: accepted ? { source: "Reply submitted" } : { source: "Reply not submitted" },
        ...(accepted
          ? {}
          : {
              message:
                response.disposition.kind === "no_answers"
                  ? t("Add an answer before submitting.")
                  : t("The clarification or its answers changed. Review it and submit again."),
            }),
      });
    },
    onError: (error, roundId, noticeId) => {
      setSubmittedRoundId((current) => (current === roundId ? null : current));
      notifications.update(noticeId, {
        tone: "error",
        title: t("Reply submit failed"),
        titleCopy: { source: "Reply submit failed" },
        failure: actionFailureDetails(error),
      });
    },
  });
  const decideApprovalMutation = useMutation({
    mutationFn: ({ approvalId, decisionId }: { approvalId: string; decisionId: string }) =>
      hostClient.decideApproval(approvalId, { decision_id: decisionId }),
    onMutate: () =>
      notifications.notify({
        tone: "loading",
        title: t("Sending decision"),
        titleCopy: { source: "Sending decision" },
      }),
    onSuccess: (response, _variables, noticeId) => {
      invalidateHostQueries(queryClientRef, relayProjectRef, response.invalidates);
      notifications.update(noticeId, {
        tone: "success",
        title: t("Decision sent"),
        titleCopy: { source: "Decision sent" },
      });
    },
    onError: (error, _variables, noticeId) => {
      notifications.update(noticeId, {
        tone: "error",
        title: t("Decision failed"),
        titleCopy: { source: "Decision failed" },
        failure: actionFailureDetails(error),
      });
    },
  });
  const clarificationMessagesByRoundId = Object.fromEntries(
    clarificationRoundIds.map((roundId, index) => [
      roundId,
      (roundMessageQueries[index]?.data ?? emptyMessageWindow()).items.map((message) =>
        mapMessage(
          message,
          {
            authorProfiles: onlineAuthorProfiles,
            taskRetryState: taskRetry.stateFor,
          },
          t,
        ),
      ),
    ]),
  );
  const workspaceMembers = mapWorkspaceMembersFromPresence(
    {
      account: bootstrap?.session.account,
      presence: presenceQuery.data?.presence,
      messages: [
        ...mainChat.items,
        ...roundMessageQueries.flatMap((query) => query.data?.items ?? []),
      ],
    },
    t,
  );
  const executionStatus =
    executionStatusQuery.data ??
    bootstrap?.snapshots.execution_status ??
    fallbackExecutionStatus(generatedAt, t);
  const activeActivities = executionActivities(executionStatus);
  const activeScratchpadRefresh = hasActiveWorkflow(executionStatus, "scratchpad_refresh");
  const activeForegroundScratchpadRefresh = hasActiveWorkflow(
    executionStatus,
    "scratchpad_refresh",
    "foreground",
  );
  const activeTaskCompile = hasActiveWorkflow(executionStatus, "task_compile", "foreground");
  const activeProjectContextBootstrap = hasActiveWorkflow(
    executionStatus,
    "project_context_bootstrap",
    "foreground",
  );
  const trackedScratchpadSubmitActivityRef =
    scratchpadSubmitTracker?.kind === "activity" ? scratchpadSubmitTracker.activityRef : undefined;
  const submitState = scratchpadSubmitState({
    tracker: scratchpadSubmitTracker,
    execution: executionStatus,
    scratchpad,
    clarification: activeClarification,
    approval: activeApproval,
    ...(submissionObservation.request === undefined
      ? {}
      : { submission: submissionObservation.request }),
  });
  useEffect(() => {
    if (scratchpadSubmitTracker === null || scratchpadSubmitTracker.kind === "request") return;
    if (!submitState.settled) return;
    setScratchpadSubmitTracker(null);
    if (submitState.failure !== undefined)
      notifications.notify({
        tone: "error",
        title: t("Run"),
        titleCopy: { source: "Run" },
        message:
          submissionObservation.note ??
          t("Tasks could not be prepared. Check the latest request status."),
      });
  }, [
    scratchpadSubmitTracker,
    submissionObservation.note,
    submissionObservation.isSuccess,
    submissionObservation.request,
    submitState.settled,
    submitState.failure,
    notifications,
  ]);
  const trackedSubmitActivityActive =
    trackedScratchpadSubmitActivityRef !== undefined &&
    activeActivities.some((activity) => {
      return activity.activity_ref === trackedScratchpadSubmitActivityRef;
    });
  const activeScratchpadRefreshFromSubmit =
    (trackedSubmitActivityActive &&
      activeActivities.some((activity) => {
        return (
          activity.activity_ref === trackedScratchpadSubmitActivityRef &&
          activity.workflow_kind === "scratchpad_refresh"
        );
      })) ||
    (scratchpadSubmitTracker !== null && activeForegroundScratchpadRefresh);
  const scratchpadSyncPending = activeScratchpadRefresh;
  const scratchpadSubmitPending = submitWorklistMutation.isPending || submitState.submitPending;
  const progressTickerActive =
    executionStatus.status !== "idle" || scratchpadSubmitPending || completedProgressPanel !== null;
  useEffect(() => {
    if (!progressTickerActive) {
      return;
    }

    setProgressNow(Date.now());
    const timer = window.setInterval(() => {
      setProgressNow(Date.now());
    }, 1_000);

    return () => {
      window.clearInterval(timer);
    };
  }, [progressTickerActive]);
  const activeProcedureRunning = activeActivities.some((activity) => {
    return (
      activity.activity_kind === "procedure" && (activity.lane ?? "foreground") === "foreground"
    );
  });
  const activeRunRunning = activeActivities.some((activity) => activity.activity_kind === "run");
  const scratchpadActionsDisabled =
    submitState.actionsDisabled ||
    ((activeRunRunning || activeProcedureRunning) &&
      !scratchpadSyncPending &&
      !scratchpadSubmitPending);
  const executionStatusShortcuts = mapExecutionStatusShortcuts(executionStatus, t);
  const submitStatusLabel = activeTaskCompileClarification
    ? t("Needs input")
    : activeScratchpadRefreshFromSubmit
      ? t("Compiling Worklist tasks")
      : activeProjectContextBootstrap
        ? t("Preparing project context")
        : activeTaskCompile
          ? t("Compiling Worklist tasks")
          : t("Preparing Worklist");
  const submitStatusShortcut: SidebarStatusShortcutView = {
    key: "scratchpad-submit",
    label: submitStatusLabel,
    title: activeTaskCompileClarification
      ? t("Needs input")
      : t("Preparing Scratchpad for Worklist."),
    tone: activeTaskCompileClarification ? "pending" : "running",
    target: activeTaskCompileClarification ? { kind: "clarification" } : { kind: "scratchpad" },
  };
  const activeStatusShortcuts =
    scratchpadSubmitPending && executionStatusShortcuts.length === 0
      ? [submitStatusShortcut]
      : executionStatusShortcuts;
  const executionProgressPanel = mapExecutionProgressPanel(
    executionStatus,
    { now: progressNow },
    t,
  );
  const scratchpadSubmitActivity = activeActivities.find((activity) => {
    if ((activity.lane ?? "foreground") !== "foreground") {
      return false;
    }
    if (activity.workflow_kind === "project_context_bootstrap" && activeProjectContextBootstrap) {
      return true;
    }
    if (activity.workflow_kind === "task_compile" && activeTaskCompile) {
      return true;
    }
    if (activity.workflow_kind === "scratchpad_refresh" && activeScratchpadRefreshFromSubmit) {
      return true;
    }

    return (
      trackedScratchpadSubmitActivityRef !== undefined &&
      activity.activity_ref === trackedScratchpadSubmitActivityRef
    );
  });
  const scratchpadSubmitProgressPanel = scratchpadSubmitPending
    ? mapScratchpadSubmitProgressPanel(
        {
          activeScratchpadRefreshFromSubmit,
          activeProjectContextBootstrap,
          activeTaskCompile,
          activeTaskCompileClarification,
          now: progressNow,
          ...(scratchpadSubmitActivity?.started_at === undefined
            ? {}
            : { startedAt: scratchpadSubmitActivity.started_at }),
          ...(scratchpadSubmitActivity === undefined ||
          executionStatus.runtime?.activity_ref !== scratchpadSubmitActivity.activity_ref
            ? {}
            : { runtime: executionStatus.runtime }),
        },
        t,
      )
    : null;
  const activeProgressPanel = scratchpadSubmitProgressPanel ?? executionProgressPanel;
  useEffect(() => {
    if (activeProgressPanel === null) {
      return;
    }

    lastActiveProgressPanelRef.current = activeProgressPanel;
    setCompletedProgressPanel(null);
  }, [activeProgressPanel]);
  useEffect(() => {
    if (!activeScratchpadRefresh || activeProgressPanel !== null) {
      return;
    }

    const lastActivePanel = lastActiveProgressPanelRef.current;
    if (lastActivePanel?.completionSource === undefined) {
      return;
    }

    const completionKey = `hidden:${completionPanelKey(lastActivePanel)}`;
    if (completedConclusionKeyRef.current === completionKey) {
      return;
    }

    completedConclusionKeyRef.current = completionKey;
    const completedPanel = completeExecutionProgressPanel(
      lastActivePanel,
      lastActivePanel.summary,
      t,
    );
    setCompletedProgressPanel(completedPanel);
    lastActiveProgressPanelRef.current = null;

    const timer = window.setTimeout(() => {
      setCompletedProgressPanel((current) =>
        current?.key === completedPanel.key ? null : current,
      );
    }, COMPLETION_FEEDBACK_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [activeProgressPanel, activeScratchpadRefresh]);
  useEffect(() => {
    if (activeProgressPanel !== null || executionStatus.status !== "idle") {
      return;
    }

    const conclusion = executionStatus.last_conclusion;
    if (conclusion?.kind !== "completed") {
      return;
    }

    const conclusionKey =
      conclusion.activity_ref ??
      `${conclusion.kind}:${conclusion.task_id ?? "none"}:${conclusion.occurred_at}`;
    if (completedConclusionKeyRef.current === conclusionKey) {
      return;
    }

    const lastActivePanel = lastActiveProgressPanelRef.current;
    if (lastActivePanel === null) {
      return;
    }
    if (!executionProgressPanelMatchesCompletion(lastActivePanel, conclusion)) {
      lastActiveProgressPanelRef.current = null;
      return;
    }

    completedConclusionKeyRef.current = conclusionKey;
    const completedPanel = completeExecutionProgressPanel(lastActivePanel, conclusion.summary, t);
    setCompletedProgressPanel(completedPanel);

    const timer = window.setTimeout(() => {
      setCompletedProgressPanel((current) =>
        current?.key === completedPanel.key ? null : current,
      );
      lastActiveProgressPanelRef.current = null;
    }, COMPLETION_FEEDBACK_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    activeProgressPanel,
    executionStatus.last_conclusion?.activity_ref,
    executionStatus.last_conclusion?.kind,
    executionStatus.last_conclusion?.occurred_at,
    executionStatus.last_conclusion?.summary,
    executionStatus.last_conclusion?.task_id,
    executionStatus.status,
  ]);
  const visibleProgressPanel = activeProgressPanel ?? completedProgressPanel;
  const completedStatusShortcut: SidebarStatusShortcutView | null =
    completedProgressPanel === null
      ? null
      : {
          key: "completed",
          label: t("Completed"),
          tone: "done",
          target: completedProgressPanel.completionTarget ?? { kind: "scratchpad" },
        };
  const statusShortcuts =
    completedStatusShortcut === null
      ? activeStatusShortcuts
      : [completedStatusShortcut, ...activeStatusShortcuts];

  const sendMessage = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const body = messageDraft.trim();
    if (body !== "" && !sendMessageMutation.isPending) {
      const command =
        messageCommandRef.current?.body === body
          ? messageCommandRef.current
          : { body, commandId: createIdempotencyKey() };
      messageCommandRef.current = command;
      sendMessageMutation.mutate(command);
    }
  };
  const sendRoundMessage = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const body = roundDraft.trim();
    if (body !== "" && activeRoundId !== undefined && !sendRoundMessageMutation.isPending) {
      sendRoundMessageMutation.mutate({ roundId: activeRoundId, body });
    }
  };
  const messageHistoryUnavailable =
    onboardingResolved &&
    queriedMainChat === undefined &&
    messagesQuery.error !== null &&
    (messageHistoryEntry.kind !== "latest" || bootstrap?.snapshots.main_chat === undefined);
  const unavailable =
    (bootstrap === undefined && bootstrapQuery.error !== null) || messageHistoryUnavailable;
  useEffect(() => {
    if (requestedMessageId === undefined) {
      return;
    }

    setFocusMessageId(requestedMessageId);
  }, [requestedMessageId]);
  const artifactFeedbackPreviewGeneration =
    ARTIFACT_FEEDBACK_REVIEW_ENABLED &&
    bootstrap?.workspace.capabilities.artifact_feedback === true &&
    artifactRuntime.artifact?.status === "declared" &&
    artifactRuntime.artifact.preview.status === "ready"
      ? artifactRuntime.artifact.preview_generation
      : undefined;
  return (
    <WorkspaceChatPageView
      projectName={bootstrap?.workspace.project.display_name ?? t("Workspace")}
      projectDescription={bootstrap?.workspace.project.description ?? ""}
      members={workspaceMembers}
      messages={mainChat.items.map((message) =>
        mapMessage(
          message,
          {
            ...(chatRequestLabels[message.id] === undefined
              ? {}
              : { requestStatus: chatRequestLabels[message.id]! }),
            authorProfiles: onlineAuthorProfiles,
            taskRetryState: taskRetry.stateFor,
            referenceAssetUrl: (path, variant, version) =>
              hostClient.viewerAssetUrl({
                path,
                variant,
                v: version,
              }),
            ...(artifactFeedbackPreviewGeneration === undefined
              ? {}
              : { artifactFeedbackPreviewGeneration }),
          },
          t,
        ),
      )}
      scratchpad={{
        ...mapScratchpad(
          scratchpad,
          mainChat.items,
          submissionObservation.request?.status === "failed"
            ? undefined
            : submissionObservation.note,
          t,
        ),
        ...(submissionObservation.request?.status === "failed"
          ? {
              failure: {
                context: "submission",
                code: submissionObservation.request.failure.code,
                diagnosticId: submissionObservation.request.failure.diagnostic_id,
              },
            }
          : {}),
      }}
      executionProgress={visibleProgressPanel}
      activeApproval={mapActiveApproval(activeApproval, t)}
      activeClarification={mapActiveClarification(activeClarification, t)}
      clarificationMessagesByRoundId={clarificationMessagesByRoundId}
      statusShortcuts={statusShortcuts}
      unread={unreadFromReadState(readState)}
      artifactSignal={artifactRuntime.sidebarSignal}
      draft={messageDraft}
      roundDraft={roundDraft}
      sendPending={sendMessageMutation.isPending}
      focusMessageId={focusMessageId}
      messageHistoryIdentity={messageHistoryIdentity}
      initialMessagePosition={initialMessagePosition}
      hasOlderMessages={hasOlderMessages}
      hasNewerMessages={hasNewerMessages}
      loadingOlderMessages={messagesQuery.isFetchingPreviousPage}
      loadingNewerMessages={messagesQuery.isFetchingNextPage}
      historyConnectedToLatest={historyConnectedToLatest}
      submittedRoundId={submittedRoundId}
      referenceUploadPending={uploadReferenceMutation.isPending}
      scratchpadSyncPending={scratchpadSyncPending}
      scratchpadActionsDisabled={scratchpadActionsDisabled}
      scratchpadSubmitPending={scratchpadSubmitPending}
      roundSendPending={sendRoundMessageMutation.isPending}
      roundSubmitPending={submitRoundMutation.isPending}
      approvalDecisionPending={decideApprovalMutation.isPending}
      projectNameSaving={updateProjectNameMutation.isPending}
      projectDescriptionSaving={updateProjectDescriptionMutation.isPending}
      loading={(bootstrap === undefined && bootstrapQuery.isLoading) || messageHistoryLoading}
      unavailable={unavailable}
      onDraftChange={(value) => {
        if (messageCommandRef.current?.body !== value.trim()) {
          messageCommandRef.current = null;
        }
        setMessageDraft(value);
      }}
      onMessageFocused={() => setFocusMessageId(null)}
      onInitialMessagePositioned={() => {
        if (
          messageHistoryEntry.kind === "start" &&
          messagesQuery.isSuccess &&
          bootstrapAccountRef !== undefined
        ) {
          consumeInitialChatOnboarding(bootstrapAccountRef, relayProjectRef);
        }
      }}
      onLoadOlderMessages={() => {
        void messagesQuery.fetchPreviousPage();
      }}
      onLoadNewerMessages={() => {
        void messagesQuery.fetchNextPage({ cancelRefetch: false });
      }}
      onJumpToLatest={() => showLatestMessages()}
      onUploadReferenceFile={(file) => uploadReferenceMutation.mutate(file)}
      onOpenReferenceFile={(path) => navigate(referencesPath(relayProjectRef, path))}
      onRoundDraftChange={setRoundDraft}
      onSendMessage={sendMessage}
      onSendRoundMessage={sendRoundMessage}
      onSubmitRound={() => {
        if (activeRoundId !== undefined) {
          submitRoundMutation.mutate(activeRoundId);
        }
      }}
      onDecideApproval={(approvalId, decisionId) =>
        decideApprovalMutation.mutate({ approvalId, decisionId })
      }
      onSubmitScratchpad={() => {
        if (submitClickLocked.current || scratchpadSubmitPending || scratchpadActionsDisabled)
          return;
        submitClickLocked.current = true;
        submitCommandRef.current = createIdempotencyKey();
        submitWorklistMutation.mutate(scratchpad.updated_at);
      }}
      onUpdateProjectDisplayName={async (displayName) => {
        await updateProjectNameMutation.mutateAsync(displayName);
      }}
      onUpdateProjectDescription={async (description) => {
        await updateProjectDescriptionMutation.mutateAsync(description);
      }}
      onOpenProjectCenter={() => navigate("/projects")}
      onOpenWorklist={() => navigate(worklistPath(relayProjectRef))}
      onOpenWorklistTask={(taskId) => navigate(worklistPath(relayProjectRef, taskId))}
      onRetryTask={(taskId, runResultId) => taskRetry.retry(taskId, runResultId)}
      onOpenReferences={() => navigate(referencesPath(relayProjectRef))}
      {...(bootstrap?.workspace.capabilities.completed_results_v1
        ? {
            onOpenResult: (resultId: string) =>
              navigate(`${artifactsPath(relayProjectRef)}?result=${encodeURIComponent(resultId)}`),
          }
        : {})}
      onOpenArtifacts={() => navigate(artifactsPath(relayProjectRef))}
      onViewArtifactFeedback={(messageId, annotationIndex) => {
        const feedback = mainChat.items.find((message) => message.id === messageId)?.refs
          ?.artifact_feedback;
        const annotation = feedback?.annotations[annotationIndex];
        if (feedback === undefined || annotation === undefined) {
          return;
        }
        artifactRuntime.requestFeedbackActivation({
          messageId,
          annotationIndex,
          previewGeneration: feedback.preview_generation,
          documentUrl: annotation.document_url,
          target: annotation.target,
        });
        navigate(artifactsPath(relayProjectRef));
      }}
      onOpenSkills={() => navigate(skillsPath(relayProjectRef))}
      onOpenTimeline={() => navigate(timelinePath(relayProjectRef))}
      onOpenSettings={() => navigate(settingsPath(relayProjectRef))}
      onActivateStatusShortcut={(shortcut) =>
        navigateToStatusShortcutTarget(relayProjectRef, shortcut)
      }
    />
  );
}
