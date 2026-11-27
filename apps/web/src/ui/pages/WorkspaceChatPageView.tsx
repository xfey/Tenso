import { useUiText } from "@tutti/ui";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type UIEvent,
} from "react";
import { X } from "lucide-react";
import {
  ApprovalRequestCard,
  ArtifactFeedbackCard,
  ChatMessage,
  ChatPanel,
  Composer,
  ExecutionProgressPanel,
  ExecutionScoreCard,
  IconButton,
  InlineEditableText,
  LoadingLines,
  MarkdownMessageContent,
  MentionText,
  QuietButton,
  type MentionOption,
  ReferenceMessageAttachment,
  RoundCard,
  ScratchpadIcon,
  ScratchpadPanel,
  SidebarRailButton,
  TaskResultCard,
  useDesktopLayout,
  useBrowserWorkspaceLayout,
  BottomSheet,
} from "@tutti/ui";
import { createAccountAvatarInitials } from "@tutti/shared/domain";

import { AccountAvatar, TuttiAvatar } from "../avatar.js";
import type {
  ScratchpadView,
  ActiveApprovalView,
  ActiveClarificationView,
  ExecutionProgressPanelView,
  SidebarStatusShortcutView,
  WorkspaceArtifactSignalView,
  WorkspaceMessageView,
} from "../mappers/workspace.js";
import {
  WorkspaceChrome,
  WorkspaceMembers,
  type WorkspaceMemberView,
  type WorkspaceUnreadView,
} from "../workspace-chrome.js";
import { WorkspaceEmptyState } from "../workspace-empty-state.js";
import { selectExecutionScoreTheme } from "../execution-score-theme.js";

export type WorkspaceChatPageViewProps = {
  projectName: string;
  projectDescription?: string;
  members: WorkspaceMemberView[];
  messages: WorkspaceMessageView[];
  scratchpad: ScratchpadView;
  executionProgress?: ExecutionProgressPanelView | null;
  activeApproval?: ActiveApprovalView | null;
  activeClarification: ActiveClarificationView | null;
  clarificationMessagesByRoundId: Record<string, WorkspaceMessageView[]>;
  statusShortcuts: SidebarStatusShortcutView[];
  unread?: WorkspaceUnreadView;
  artifactSignal?: WorkspaceArtifactSignalView;
  draft: string;
  roundDraft: string;
  sendPending: boolean;
  scratchpadSyncPending?: boolean;
  scratchpadActionsDisabled?: boolean;
  scratchpadSubmitPending?: boolean;
  referenceUploadPending?: boolean;
  focusMessageId?: string | null;
  messageHistoryIdentity?: string;
  initialMessagePosition?: "latest" | "start" | "focus";
  hasOlderMessages?: boolean;
  hasNewerMessages?: boolean;
  loadingOlderMessages?: boolean;
  loadingNewerMessages?: boolean;
  historyConnectedToLatest?: boolean;
  roundSendPending?: boolean;
  roundSubmitPending?: boolean;
  submittedRoundId?: string | null;
  approvalDecisionPending?: boolean;
  projectNameSaving?: boolean;
  projectDescriptionSaving?: boolean;
  loading?: boolean;
  unavailable?: boolean;
  onDraftChange: (value: string) => void;
  onMessageFocused?: () => void;
  onInitialMessagePositioned?: () => void;
  onLoadOlderMessages?: () => void;
  onLoadNewerMessages?: () => void;
  onJumpToLatest?: () => void;
  onRoundDraftChange: (value: string) => void;
  onSendMessage: (event: FormEvent<HTMLFormElement>) => void;
  onUploadReferenceFile?: (file: File) => void;
  onOpenReferenceFile?: (path: string) => void;
  onSendRoundMessage: (event: FormEvent<HTMLFormElement>) => void;
  onSubmitRound: () => void;
  onDecideApproval?: (approvalId: string, decisionId: string) => void;
  onSubmitScratchpad: () => void;
  onUpdateProjectDisplayName?: (displayName: string) => Promise<void> | void;
  onUpdateProjectDescription?: (description: string) => Promise<void> | void;
  onOpenProjectCenter?: () => void;
  onOpenWorklist?: () => void;
  onOpenWorklistTask?: (taskId: string) => void;
  onRetryTask?: (taskId: string, runResultId: string) => void;
  onOpenReferences?: () => void;
  onOpenArtifacts?: () => void;
  onOpenResult?: (resultId: string) => void;
  onViewArtifactFeedback?: (messageId: string, annotationIndex: number) => void;
  onOpenSkills?: () => void;
  onOpenTimeline?: () => void;
  onOpenSettings?: () => void;
  onActivateStatusShortcut?: (shortcut: SidebarStatusShortcutView) => void;
};

function activeRoundElementId(roundId: string): string {
  return `round-card-${roundId}`;
}

function activeApprovalElementId(approvalId: string): string {
  return `approval-card-${approvalId}`;
}

function messageElementId(messageId: string): string {
  return `chat-message-${messageId}`;
}

const scratchpadElementId = "workspace-scratchpad";
const EXECUTION_SCORE_HANDOFF_MS = 720;
const PROJECT_NAME_MAX_LENGTH = 80;
const PROJECT_DESCRIPTION_MAX_LENGTH = 160;
const CHAT_OLDER_LOAD_THRESHOLD_PX = 96;
const CHAT_NEWER_LOAD_THRESHOLD_PX = 160;
const CHAT_BOTTOM_EPSILON_PX = 2;

function executionProgressIdentity(progress: ExecutionProgressPanelView): string {
  return (
    progress.completionSource?.activityRef ??
    progress.completionSource?.workflowRef ??
    progress.completionSource?.taskId ??
    progress.key
  );
}

function ExecutionProgressCard({ progress }: { progress: ExecutionProgressPanelView }) {
  const t = useUiText();

  const progressIdentity = executionProgressIdentity(progress);
  const [scoreTheme] = useState(() => selectExecutionScoreTheme(progressIdentity));
  const previousIdentityRef = useRef(progressIdentity);
  const previousToneRef = useRef(progress.tone);
  const [handoffIdentity, setHandoffIdentity] = useState<string | null>(null);

  useEffect(() => {
    const previousIdentity = previousIdentityRef.current;
    const previousTone = previousToneRef.current;
    previousIdentityRef.current = progressIdentity;
    previousToneRef.current = progress.tone;

    if (
      progress.tone !== "running" ||
      previousTone === "pending" ||
      previousIdentity === progressIdentity
    ) {
      setHandoffIdentity(null);
      return;
    }

    setHandoffIdentity(progressIdentity);
    const timer = window.setTimeout(() => {
      setHandoffIdentity((current) => (current === progressIdentity ? null : current));
    }, EXECUTION_SCORE_HANDOFF_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [progress.tone, progressIdentity]);

  if (progress.tone === "running" || progress.tone === "pending" || progress.tone === "complete") {
    const isHandoff = progress.tone === "running" && handoffIdentity === progressIdentity;
    const currentStep =
      progress.steps.find((step) => step.status === "running" || step.status === "pending") ??
      progress.steps.at(-1);
    const completedLabel =
      progress.completionTarget?.kind === "task" ? t("Task completed") : t("Procedure completed");
    const stageDetail =
      progress.tone === "complete"
        ? undefined
        : (currentStep?.detail ?? (progress.tone === "pending" ? progress.summary : undefined));
    const stageDetailPrefix = progress.tone === "complete" ? undefined : currentStep?.detailPrefix;
    const stageActivity = progress.tone === "complete" ? undefined : currentStep?.activityLabel;
    const elapsedLabel = progress.tone === "complete" ? undefined : currentStep?.elapsedLabel;
    const metrics = progress.tone === "complete" ? undefined : currentStep?.metrics;
    const usesLiveDetail =
      progress.tone === "running" && currentStep?.id === "implement" && stageDetail !== undefined;

    return (
      <ExecutionScoreCard
        stageLabel={
          isHandoff
            ? t("Loading the next movement…")
            : progress.tone === "complete"
              ? completedLabel
              : (currentStep?.label ?? progress.summary)
        }
        {...(isHandoff || stageDetail === undefined ? {} : { stageDetail })}
        {...(isHandoff || stageDetailPrefix === undefined ? {} : { stageDetailPrefix })}
        {...(isHandoff || stageActivity === undefined ? {} : { stageActivity })}
        {...(isHandoff || !usesLiveDetail ? {} : { detailMode: "live" })}
        {...(isHandoff || elapsedLabel === undefined ? {} : { elapsedLabel })}
        {...(isHandoff || metrics === undefined ? {} : { metrics })}
        scoreLabel={
          isHandoff
            ? t("Loading the next movement score")
            : progress.tone === "complete"
              ? t("{0} score cadence", { "0": completedLabel })
              : progress.tone === "pending"
                ? t("Execution score paused while waiting for input")
                : t("{0} running score using {1}", {
                    "0": currentStep?.label ?? t("Execution"),
                    "1": scoreTheme.shortName,
                  })
        }
        state={
          isHandoff
            ? "handoff"
            : progress.tone === "complete"
              ? "complete"
              : progress.tone === "pending"
                ? "paused"
                : "running"
        }
        units={scoreTheme.units}
        playbackBpm={scoreTheme.tempo}
        openingClef={scoreTheme.clef}
        keySignatureFifths={scoreTheme.keySignatureFifths}
        timeSignature={scoreTheme.meter}
      />
    );
  }

  return (
    <ExecutionProgressPanel
      title={progress.title}
      failure={progress.failure}
      summary={progress.summary}
      tone={progress.tone}
      steps={progress.steps}
      {...(progress.metaLabel === undefined ? {} : { metaLabel: progress.metaLabel })}
    />
  );
}

function timestampMillis(value: string | undefined): number | null {
  if (value === undefined) {
    return null;
  }

  const millis = Date.parse(value);
  return Number.isNaN(millis) ? null : millis;
}

function approvalInsertIndex(
  approval: ActiveApprovalView | null,
  messages: WorkspaceMessageView[],
): number | null {
  if (approval === null) {
    return null;
  }

  const approvalMillis = timestampMillis(approval.requestedAt);
  if (approvalMillis === null) {
    return messages.length;
  }

  const nextMessageIndex = messages.findIndex((message) => {
    const messageMillis = timestampMillis(message.createdAt);
    return messageMillis !== null && messageMillis > approvalMillis;
  });

  return nextMessageIndex === -1 ? messages.length : nextMessageIndex;
}

function scrollToElement(
  elementId: string,
  { focusSelector }: { focusSelector?: string } = {},
): void {
  const element = typeof document === "undefined" ? null : document.getElementById(elementId);
  if (element === null) {
    return;
  }

  element.scrollIntoView({ block: "center" });
  if (focusSelector !== undefined) {
    const focusTarget = element.querySelector<HTMLElement>(focusSelector);
    focusTarget?.focus({ preventScroll: true });
  }
}

function isWorklistResultNotice(message: WorkspaceMessageView): boolean {
  return (
    message.messageKind === "system_notice" &&
    message.workflowRef !== undefined &&
    (message.body.startsWith("Worklist updated with ") ||
      message.body === "Worklist is already covered by existing tasks.")
  );
}

function addMentionOption(
  options: Map<string, MentionOption>,
  option: MentionOption | undefined,
): void {
  if (option === undefined) {
    return;
  }

  const label = option.label.trim();
  const handle = option.handle?.trim() ?? label;
  if (label === "" || handle === "") {
    return;
  }

  const key = handle.toLocaleLowerCase();
  if (!options.has(key)) {
    options.set(key, { id: option.id, label, handle });
  }
}

function collectMentionOptions({
  members,
  messages,
  clarificationMessagesByRoundId,
}: Pick<
  WorkspaceChatPageViewProps,
  "members" | "messages" | "clarificationMessagesByRoundId"
>): MentionOption[] {
  const options = new Map<string, MentionOption>();
  addMentionOption(options, { id: "tutti", label: "Tenso", handle: "tenso" });

  for (const member of members) {
    addMentionOption(options, { id: member.key, label: member.displayName });
  }

  for (const message of messages) {
    addMentionOption(options, {
      id: `message:${message.author}`,
      label: message.author,
      ...(message.avatarKind === "tutti" ? { handle: "tenso" } : {}),
    });
  }

  for (const roundMessages of Object.values(clarificationMessagesByRoundId)) {
    for (const message of roundMessages) {
      addMentionOption(options, {
        id: `round-message:${message.author}`,
        label: message.author,
        ...(message.avatarKind === "tutti" ? { handle: "tenso" } : {}),
      });
    }
  }

  return [...options.values()];
}

function MessageAvatar({ message }: { message: WorkspaceMessageView }) {
  if (message.avatarKind === "tutti") {
    return <TuttiAvatar label={message.author} />;
  }

  return (
    <AccountAvatar
      avatar={
        message.avatar ?? {
          kind: "initials",
          initials: createAccountAvatarInitials(message.author),
          color: "blue",
        }
      }
      label={message.author}
      online={message.online}
    />
  );
}

export function WorkspaceChatPageView({
  projectName,
  projectDescription = "",
  members,
  messages,
  scratchpad,
  executionProgress = null,
  activeApproval = null,
  activeClarification,
  clarificationMessagesByRoundId,
  statusShortcuts,
  unread,
  artifactSignal,
  draft,
  roundDraft,
  sendPending,
  scratchpadSyncPending = false,
  scratchpadActionsDisabled = false,
  scratchpadSubmitPending = false,
  referenceUploadPending = false,
  focusMessageId = null,
  messageHistoryIdentity = "latest",
  initialMessagePosition = focusMessageId === null ? "latest" : "focus",
  hasOlderMessages = false,
  hasNewerMessages = false,
  loadingOlderMessages = false,
  loadingNewerMessages = false,
  historyConnectedToLatest = true,
  roundSendPending = false,
  roundSubmitPending = false,
  submittedRoundId = null,
  approvalDecisionPending = false,
  projectNameSaving = false,
  projectDescriptionSaving = false,
  loading = false,
  unavailable = false,
  onDraftChange,
  onMessageFocused,
  onInitialMessagePositioned,
  onLoadOlderMessages,
  onLoadNewerMessages,
  onJumpToLatest,
  onUploadReferenceFile,
  onOpenReferenceFile,
  onRoundDraftChange,
  onSendMessage,
  onSendRoundMessage,
  onSubmitRound,
  onDecideApproval,
  onSubmitScratchpad,
  onUpdateProjectDisplayName,
  onUpdateProjectDescription,
  onOpenProjectCenter,
  onOpenWorklist,
  onOpenWorklistTask,
  onRetryTask,
  onOpenReferences,
  onOpenArtifacts,
  onOpenResult,
  onViewArtifactFeedback,
  onOpenSkills,
  onOpenTimeline,
  onOpenSettings,
  onActivateStatusShortcut,
}: WorkspaceChatPageViewProps) {
  const t = useUiText();

  const desktop = useDesktopLayout();
  const browser = useBrowserWorkspaceLayout();
  const [scratchpadOpen, setScratchpadOpen] = useState(false);
  const chatStreamRef = useRef<HTMLDivElement>(null);
  const didPositionInitialChatRef = useRef(false);
  const prependSnapshotRef = useRef<{
    firstMessageId: string | undefined;
    scrollHeight: number;
    scrollTop: number;
  } | null>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const nearBottomRef = useRef(true);
  const previousNewestMessageIdRef = useRef<string | undefined>(undefined);
  const positionedHistoryIdentityRef = useRef(messageHistoryIdentity);
  const pendingStatusShortcutRef = useRef<SidebarStatusShortcutView | null>(null);
  const projectTitle = (
    <InlineEditableText
      className="chat-project-title-edit"
      value={projectName}
      placeholder={t("Untitled project")}
      ariaLabel={t("Edit project name")}
      maxLength={PROJECT_NAME_MAX_LENGTH}
      saving={projectNameSaving}
      disabled={loading}
      {...(onUpdateProjectDisplayName === undefined
        ? {}
        : { onUpdate: onUpdateProjectDisplayName })}
    />
  );
  const projectSubtitle = (
    <InlineEditableText
      className="chat-project-description-edit"
      value={projectDescription}
      placeholder={t("Add a project description")}
      ariaLabel={t("Edit project description")}
      maxLength={PROJECT_DESCRIPTION_MAX_LENGTH}
      allowEmpty
      saving={projectDescriptionSaving}
      disabled={loading}
      {...(onUpdateProjectDescription === undefined
        ? {}
        : { onUpdate: onUpdateProjectDescription })}
    />
  );
  const hasActiveClarificationCard =
    activeClarification !== null &&
    messages.some((message) => message.id === activeClarification.cardMessageId);
  const roundIdByWorkflowRef = new Map<string, string>();
  for (const message of messages) {
    if (message.clarificationCard !== undefined && message.workflowRef !== undefined) {
      roundIdByWorkflowRef.set(message.workflowRef, message.clarificationCard.roundId);
    }
  }
  const legacyResultByRoundId = new Map<string, WorkspaceMessageView>();
  for (const message of messages) {
    if (!isWorklistResultNotice(message) || message.workflowRef === undefined) {
      continue;
    }
    const roundId = roundIdByWorkflowRef.get(message.workflowRef);
    if (roundId === undefined) {
      continue;
    }
    legacyResultByRoundId.set(roundId, {
      ...message,
      id: `round-result:${message.id}`,
      messageKind: "agent_text",
      author: "Tenso",
      avatarKind: "tutti",
      online: false,
    });
  }
  const roundMessages = (roundId: string) => {
    const items = clarificationMessagesByRoundId[roundId] ?? [];
    const legacyResult = legacyResultByRoundId.get(roundId);
    if (legacyResult === undefined || items.some((message) => message.body === legacyResult.body)) {
      return items;
    }

    return [...items, legacyResult];
  };
  const mentionOptions = collectMentionOptions({
    members,
    messages,
    clarificationMessagesByRoundId,
  });
  const handleUploadReferenceFiles =
    onUploadReferenceFile === undefined
      ? undefined
      : (files: File[]) => {
          for (const file of files) {
            onUploadReferenceFile(file);
          }
        };

  useLayoutEffect(() => {
    if (positionedHistoryIdentityRef.current === messageHistoryIdentity) {
      return;
    }

    positionedHistoryIdentityRef.current = messageHistoryIdentity;
    didPositionInitialChatRef.current = false;
    prependSnapshotRef.current = null;
    previousNewestMessageIdRef.current = undefined;
  }, [messageHistoryIdentity]);

  useLayoutEffect(() => {
    const snapshot = prependSnapshotRef.current;
    if (snapshot === null) {
      return;
    }

    const currentFirstMessageId = messages[0]?.id;
    if (currentFirstMessageId !== snapshot.firstMessageId) {
      const stream = chatStreamRef.current;
      if (stream !== null) {
        stream.scrollTop =
          snapshot.scrollTop + Math.max(0, stream.scrollHeight - snapshot.scrollHeight);
        nearBottomRef.current =
          stream.scrollHeight - stream.clientHeight - stream.scrollTop <= CHAT_BOTTOM_EPSILON_PX;
      }
      prependSnapshotRef.current = null;
      return;
    }

    if (!loadingOlderMessages) {
      prependSnapshotRef.current = null;
    }
  }, [loadingOlderMessages, messages]);

  useEffect(() => {
    if (focusMessageId === null) {
      return;
    }
    if (!messages.some((message) => message.id === focusMessageId)) {
      return;
    }

    didPositionInitialChatRef.current = true;
    scrollToElement(messageElementId(focusMessageId));
    const stream = chatStreamRef.current;
    if (stream !== null) {
      nearBottomRef.current =
        stream.scrollHeight - stream.clientHeight - stream.scrollTop <= CHAT_BOTTOM_EPSILON_PX;
    }
    onMessageFocused?.();
  }, [focusMessageId, messages, onMessageFocused]);

  useEffect(() => {
    if (
      didPositionInitialChatRef.current ||
      loading ||
      unavailable ||
      initialMessagePosition !== "latest" ||
      focusMessageId !== null ||
      (messages.length === 0 && activeClarification === null && activeApproval === null)
    ) {
      return;
    }

    const stream = chatStreamRef.current;
    if (stream === null) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      stream.scrollTop = stream.scrollHeight;
      nearBottomRef.current = true;
      didPositionInitialChatRef.current = true;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeApproval, activeClarification, focusMessageId, loading, messages, unavailable]);

  useEffect(() => {
    if (
      didPositionInitialChatRef.current ||
      loading ||
      unavailable ||
      initialMessagePosition !== "start" ||
      focusMessageId !== null
    ) {
      return;
    }

    const stream = chatStreamRef.current;
    if (stream === null) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      stream.scrollTop = 0;
      nearBottomRef.current = stream.scrollHeight <= stream.clientHeight + CHAT_BOTTOM_EPSILON_PX;
      didPositionInitialChatRef.current = true;
      onInitialMessagePositioned?.();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    focusMessageId,
    initialMessagePosition,
    loading,
    messages,
    onInitialMessagePositioned,
    unavailable,
  ]);

  const requestOlderMessages = () => {
    if (
      !hasOlderMessages ||
      loadingOlderMessages ||
      prependSnapshotRef.current !== null ||
      onLoadOlderMessages === undefined
    ) {
      return;
    }

    const stream = chatStreamRef.current;
    if (stream === null) {
      return;
    }

    prependSnapshotRef.current = {
      firstMessageId: messages[0]?.id,
      scrollHeight: stream.scrollHeight,
      scrollTop: stream.scrollTop,
    };
    onLoadOlderMessages();
  };

  const requestNewerMessages = () => {
    if (!hasNewerMessages || loadingNewerMessages || onLoadNewerMessages === undefined) {
      return;
    }
    onLoadNewerMessages();
  };

  const handleChatStreamScroll = (event: UIEvent<HTMLDivElement>) => {
    const stream = event.currentTarget;
    nearBottomRef.current =
      stream.scrollHeight - stream.clientHeight - stream.scrollTop <= CHAT_BOTTOM_EPSILON_PX;
    if (scrollFrameRef.current !== null) {
      window.cancelAnimationFrame(scrollFrameRef.current);
    }

    scrollFrameRef.current = window.requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      if (stream.scrollTop <= CHAT_OLDER_LOAD_THRESHOLD_PX) {
        requestOlderMessages();
        return;
      }

      const distanceFromBottom = stream.scrollHeight - stream.clientHeight - stream.scrollTop;
      if (distanceFromBottom <= CHAT_NEWER_LOAD_THRESHOLD_PX) {
        requestNewerMessages();
      }
    });
  };

  useEffect(() => {
    return () => {
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (
      loading ||
      unavailable ||
      loadingOlderMessages ||
      loadingNewerMessages ||
      !didPositionInitialChatRef.current
    ) {
      return;
    }

    const stream = chatStreamRef.current;
    if (stream === null || stream.scrollHeight > stream.clientHeight + CHAT_BOTTOM_EPSILON_PX) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      if (hasOlderMessages) {
        requestOlderMessages();
      } else if (hasNewerMessages) {
        requestNewerMessages();
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    hasNewerMessages,
    hasOlderMessages,
    loading,
    loadingNewerMessages,
    loadingOlderMessages,
    messages,
    unavailable,
  ]);

  const newestMessageId = messages.at(-1)?.id;
  useEffect(() => {
    const previousNewestMessageId = previousNewestMessageIdRef.current;
    previousNewestMessageIdRef.current = newestMessageId;
    if (
      previousNewestMessageId === undefined ||
      previousNewestMessageId === newestMessageId ||
      !historyConnectedToLatest ||
      !nearBottomRef.current ||
      !didPositionInitialChatRef.current ||
      prependSnapshotRef.current !== null
    ) {
      return;
    }

    const stream = chatStreamRef.current;
    if (stream === null) {
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      stream.scrollTop = stream.scrollHeight;
      nearBottomRef.current = true;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [historyConnectedToLatest, newestMessageId]);

  const renderRoundCard = ({
    key,
    roundId,
    title,
    summary,
    request,
    contextLabel,
    writable,
  }: {
    key: string;
    roundId: string;
    title: string;
    summary: string;
    request: string;
    contextLabel?: string;
    writable: boolean;
  }) => {
    const messagesForRound = roundMessages(roundId);
    const replyCount =
      (activeClarification?.roundId === roundId ? activeClarification.answerRevision : undefined) ??
      messagesForRound.filter(
        (message) => message.isClarificationAnswer ?? message.messageKind === "user_text",
      ).length;

    return (
      <RoundCard
        key={`${key}:${writable ? "writable" : "sealed"}`}
        id={activeRoundElementId(roundId)}
        tabIndex={-1}
        title={title}
        summary={summary}
        request={request}
        {...(contextLabel === undefined ? {} : { contextLabel })}
        messages={messagesForRound.map((message) => ({
          id: message.id,
          author: message.author,
          body: message.body,
          time: message.time,
          avatar: <MessageAvatar message={message} />,
        }))}
        replyCount={replyCount}
        draft={writable ? roundDraft : ""}
        defaultOpen
        readOnly={!writable}
        status={writable ? "pending" : "done"}
        statusLabel={writable ? t("needs input") : t("submitted")}
        mentionOptions={mentionOptions}
        sendPending={writable && roundSendPending}
        submitPending={writable && roundSubmitPending}
        onDraftChange={onRoundDraftChange}
        onSendMessage={onSendRoundMessage}
        onSubmitRound={onSubmitRound}
      />
    );
  };
  const handleStatusShortcutClick = (shortcut: SidebarStatusShortcutView) => {
    if (shortcut.target.kind === "approval" && activeApproval !== null) {
      if (!historyConnectedToLatest) {
        pendingStatusShortcutRef.current = shortcut;
        onJumpToLatest?.();
        return;
      }
      scrollToElement(activeApprovalElementId(activeApproval.approvalId), {
        focusSelector: ".chat-event-card-header",
      });
      return;
    }

    if (shortcut.target.kind === "clarification" && activeClarification !== null) {
      if (!historyConnectedToLatest && !hasActiveClarificationCard) {
        pendingStatusShortcutRef.current = shortcut;
        onJumpToLatest?.();
        return;
      }
      scrollToElement(activeRoundElementId(activeClarification.roundId), {
        focusSelector: ".chat-event-card-header",
      });
      return;
    }

    if (shortcut.target.kind === "scratchpad") {
      scrollToElement(scratchpadElementId);
      return;
    }

    onActivateStatusShortcut?.(shortcut);
  };
  useEffect(() => {
    const shortcut = pendingStatusShortcutRef.current;
    if (!historyConnectedToLatest || loading || shortcut === null) {
      return;
    }

    pendingStatusShortcutRef.current = null;
    const frame = window.requestAnimationFrame(() => {
      if (shortcut.target.kind === "approval" && activeApproval !== null) {
        scrollToElement(activeApprovalElementId(activeApproval.approvalId), {
          focusSelector: ".chat-event-card-header",
        });
      } else if (shortcut.target.kind === "clarification" && activeClarification !== null) {
        scrollToElement(activeRoundElementId(activeClarification.roundId), {
          focusSelector: ".chat-event-card-header",
        });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeApproval, activeClarification, historyConnectedToLatest, loading, messages]);
  const renderActiveClarificationCard = (key: string) =>
    activeClarification === null
      ? null
      : renderRoundCard({
          key,
          roundId: activeClarification.roundId,
          title: activeClarification.title,
          summary: activeClarification.summary,
          request: activeClarification.request,
          contextLabel: activeClarification.ownerLabel,
          writable:
            activeClarification.status === "writable" &&
            activeClarification.roundId !== submittedRoundId,
        });
  const renderActiveApprovalCard = () =>
    activeApproval === null ? null : (
      <ApprovalRequestCard
        key={`approval:${activeApproval.approvalId}:${activeApproval.status}`}
        id={activeApprovalElementId(activeApproval.approvalId)}
        tabIndex={-1}
        title={activeApproval.title}
        summary={activeApproval.summary}
        {...(activeApproval.reason === undefined ? {} : { reason: activeApproval.reason })}
        {...(activeApproval.detail === undefined
          ? {}
          : {
              detail: activeApproval.detail,
              ...(activeApproval.detailLabel === undefined
                ? {}
                : { detailLabel: activeApproval.detailLabel }),
              ...(activeApproval.detailCode === undefined
                ? {}
                : { detailCode: activeApproval.detailCode }),
            })}
        status={activeApproval.status}
        statusLabel={activeApproval.statusLabel}
        decisions={activeApproval.decisions}
        decisionPending={approvalDecisionPending}
        {...(activeApproval.resolutionLabel === undefined
          ? {}
          : { resolutionLabel: activeApproval.resolutionLabel })}
        onDecide={(decisionId) => onDecideApproval?.(activeApproval.approvalId, decisionId)}
      />
    );
  const renderClarificationMessageCard = (message: WorkspaceMessageView) => {
    const card = message.clarificationCard;
    if (card === undefined) {
      return null;
    }
    const active = activeClarification !== null && activeClarification.roundId === card.roundId;

    return renderRoundCard({
      key: message.id,
      roundId: card.roundId,
      title:
        active && activeClarification !== null
          ? activeClarification.title
          : (card.title ?? t("Clarification round {0}", { "0": card.roundId.slice(-4) })),
      summary: active && activeClarification !== null ? activeClarification.summary : card.summary,
      request: active && activeClarification !== null ? activeClarification.request : card.summary,
      ...(active && activeClarification !== null
        ? { contextLabel: activeClarification.ownerLabel }
        : {}),
      writable: active && card.status === "writable" && card.roundId !== submittedRoundId,
    });
  };
  const renderMessage = (message: WorkspaceMessageView) => {
    if (isWorklistResultNotice(message) && roundIdByWorkflowRef.has(message.workflowRef ?? "")) {
      return null;
    }

    if (message.messageKind === "clarification_card") {
      return renderClarificationMessageCard(message);
    }

    if (activeClarification !== null && message.id === activeClarification.cardMessageId) {
      return renderActiveClarificationCard(message.id);
    }

    if (message.taskResult !== undefined) {
      return (
        <TaskResultCard
          id={messageElementId(message.id)}
          tabIndex={-1}
          className={message.id === focusMessageId ? "is-focused" : undefined}
          key={message.id}
          {...(onOpenResult &&
          message.taskResult.status === "completed" &&
          message.taskResult.latestRunResultId
            ? { onOpenResult: () => onOpenResult(message.taskResult!.latestRunResultId!) }
            : {})}
          title={message.taskResult.title}
          status={message.taskResult.status}
          taskId={message.taskResult.taskId}
          taskTitle={message.taskResult.taskTitle}
          summary={message.taskResult.summary}
          failure={message.taskResult.failure}
          diagnosticId={message.taskResult.diagnosticId}
          {...(message.taskResult.moduleName === undefined
            ? {}
            : { moduleName: message.taskResult.moduleName })}
          {...(message.taskResult.finalNote === undefined
            ? {}
            : { finalNote: message.taskResult.finalNote })}
          {...(message.taskResult.generatedFiles === undefined
            ? {}
            : { generatedFiles: message.taskResult.generatedFiles })}
          {...(message.taskResult.errorCode === undefined
            ? {}
            : { errorCode: message.taskResult.errorCode })}
          {...(message.taskResult.retryState === undefined
            ? {}
            : { retryState: message.taskResult.retryState })}
          {...(message.taskResult.retryState === undefined ||
          message.taskResult.latestRunResultId === undefined ||
          onRetryTask === undefined
            ? {}
            : {
                onRetry: () =>
                  onRetryTask(message.taskResult!.taskId, message.taskResult!.latestRunResultId!),
              })}
          {...(onOpenWorklistTask === undefined ? {} : { onOpenTask: onOpenWorklistTask })}
        />
      );
    }

    const referenceFile = message.referenceFile;

    return (
      <ChatMessage
        id={messageElementId(message.id)}
        tabIndex={-1}
        author={message.author}
        time={message.time}
        {...(message.requestStatus === undefined ? {} : { requestStatus: message.requestStatus })}
        avatar={<MessageAvatar message={message} />}
        className={message.id === focusMessageId ? "is-focused" : undefined}
        key={message.id}
      >
        {message.artifactFeedback !== undefined ? (
          <ArtifactFeedbackCard
            artifactTitle={message.artifactFeedback.artifactTitle}
            annotations={message.artifactFeedback.annotations}
            {...(message.artifactFeedback.summary === undefined
              ? {}
              : { summary: message.artifactFeedback.summary })}
            {...(onViewArtifactFeedback === undefined
              ? {}
              : {
                  onViewAnnotation: (annotationIndex) =>
                    onViewArtifactFeedback(message.id, annotationIndex),
                })}
          />
        ) : referenceFile === undefined ? (
          message.messageKind === "agent_text" ? (
            <MarkdownMessageContent>{message.body}</MarkdownMessageContent>
          ) : (
            <p>
              <MentionText>{message.body}</MentionText>
            </p>
          )
        ) : (
          <ReferenceMessageAttachment
            name={referenceFile.name}
            category={referenceFile.category}
            {...(referenceFile.imageUrl === undefined ? {} : { imageUrl: referenceFile.imageUrl })}
            onClick={() => onOpenReferenceFile?.(referenceFile.path)}
          />
        )}
      </ChatMessage>
    );
  };
  const activeApprovalInsertIndex = historyConnectedToLatest
    ? approvalInsertIndex(activeApproval, messages)
    : null;
  const renderChatTimeline = () => {
    const hasVisibleActiveControl =
      (activeClarification !== null && (hasActiveClarificationCard || historyConnectedToLatest)) ||
      (activeApproval !== null && historyConnectedToLatest);
    if (
      messages.length === 0 &&
      !hasVisibleActiveControl &&
      !loadingOlderMessages &&
      !loadingNewerMessages
    ) {
      return <WorkspaceEmptyState>{t("No messages yet")}</WorkspaceEmptyState>;
    }

    return (
      <>
        {loadingOlderMessages ? (
          <div className="chat-history-status" role="status">
            {t("Loading earlier messages…")}
          </div>
        ) : null}
        {!historyConnectedToLatest || hasActiveClarificationCard
          ? null
          : renderActiveClarificationCard("active-round")}
        {messages.map((message, index) => (
          <Fragment key={`timeline:${message.id}`}>
            {activeApprovalInsertIndex === index ? renderActiveApprovalCard() : null}
            {renderMessage(message)}
          </Fragment>
        ))}
        {activeApprovalInsertIndex === messages.length ? renderActiveApprovalCard() : null}
        {loadingNewerMessages ? (
          <div className="chat-history-status" role="status">
            {t("Loading newer messages…")}
          </div>
        ) : null}
      </>
    );
  };
  const renderScratchpadPanel = (id: string, compact = false) => (
    <ScratchpadPanel
      id={id}
      tabIndex={-1}
      compact={compact}
      presentation={desktop ? "rail" : "panel"}
      title={scratchpad.title}
      summary={scratchpad.summary}
      sections={scratchpad.sections}
      submitAvailable={scratchpad.submitAvailable}
      {...(scratchpad.pages === undefined ? {} : { pages: scratchpad.pages })}
      failure={scratchpad.failure}
      {...(scratchpad.footerNote === undefined ? {} : { footerNote: scratchpad.footerNote })}
      {...(scratchpad.updatedLabelPrefix === undefined
        ? {}
        : { updatedLabelPrefix: scratchpad.updatedLabelPrefix })}
      syncPending={scratchpadSyncPending}
      actionsDisabled={scratchpadActionsDisabled}
      submitPending={scratchpadSubmitPending}
      onSubmitScratchpad={onSubmitScratchpad}
      {...(onOpenWorklistTask === undefined ? {} : { onOpenCompiledTask: onOpenWorklistTask })}
      empty={
        desktop ? (
          <p className="desktop-scratchpad-empty">{t("Your ideas take shape here as you chat.")}</p>
        ) : (
          <WorkspaceEmptyState>
            {t("Scratchpad empty. Discuss your ideas together.")}
          </WorkspaceEmptyState>
        )
      }
      {...(scratchpad.updatedLabel === undefined ? {} : { updatedLabel: scratchpad.updatedLabel })}
    />
  );

  const chatPanelActions = (
    <div className="chat-panel-actions">
      {desktop ? null : <WorkspaceMembers members={members} />}
    </div>
  );
  const mobileScratchpadAction = (
    <SidebarRailButton
      className={
        scratchpadSyncPending ? "mobile-scratchpad-trigger is-syncing" : "mobile-scratchpad-trigger"
      }
      type="button"
      label={scratchpadOpen ? t("Close Scratchpad") : t("Open Scratchpad")}
      active={scratchpadOpen}
      aria-expanded={scratchpadOpen}
      aria-controls={`${scratchpadElementId}-mobile-sheet`}
      icon={<ScratchpadIcon aria-hidden="true" />}
      onClick={() => setScratchpadOpen((open) => !open)}
    />
  );

  return (
    <WorkspaceChrome
      activePage="chat"
      statusShortcuts={statusShortcuts}
      mobileContext={{ title: projectName, action: mobileScratchpadAction }}
      desktopContext={{
        title: projectTitle,
        actions: browser ? (
          <span className="browser-scratchpad-action">{mobileScratchpadAction}</span>
        ) : (
          chatPanelActions
        ),
      }}
      {...(unread === undefined ? {} : { unread })}
      {...(artifactSignal === undefined ? {} : { artifactSignal })}
      onOpenProjectCenter={onOpenProjectCenter}
      onOpenWorklist={onOpenWorklist}
      onOpenReferences={onOpenReferences}
      onOpenArtifacts={onOpenArtifacts}
      onOpenSkills={onOpenSkills}
      onOpenTimeline={onOpenTimeline}
      onOpenSettings={onOpenSettings}
      onActivateStatusShortcut={handleStatusShortcutClick}
      getStatusShortcutAriaControls={(shortcut) =>
        shortcut.target.kind === "approval" && activeApproval !== null && historyConnectedToLatest
          ? activeApprovalElementId(activeApproval.approvalId)
          : shortcut.target.kind === "clarification" &&
              activeClarification !== null &&
              (historyConnectedToLatest || hasActiveClarificationCard)
            ? activeRoundElementId(activeClarification.roundId)
            : shortcut.target.kind === "scratchpad"
              ? scratchpadElementId
              : undefined
      }
    >
      <section
        className="workspace-grid is-tutti chat-workspace-grid"
        aria-label={t("Chat workspace")}
      >
        {loading ? (
          <ChatPanel
            presentation={desktop ? "conversation" : "panel"}
            title={projectTitle}
            subtitle={projectSubtitle}
            actions={chatPanelActions}
          >
            <LoadingLines />
          </ChatPanel>
        ) : unavailable ? (
          <ChatPanel
            presentation={desktop ? "conversation" : "panel"}
            title={projectTitle}
            subtitle={projectSubtitle}
            actions={chatPanelActions}
          >
            <WorkspaceEmptyState>{t("Workspace unavailable")}</WorkspaceEmptyState>
          </ChatPanel>
        ) : (
          <ChatPanel
            presentation={desktop ? "conversation" : "panel"}
            title={projectTitle}
            subtitle={projectSubtitle}
            actions={chatPanelActions}
            streamRef={chatStreamRef}
            onStreamScroll={handleChatStreamScroll}
            streamOverlay={
              hasNewerMessages && onJumpToLatest !== undefined ? (
                <QuietButton className="chat-jump-latest" type="button" onClick={onJumpToLatest}>
                  {t("Jump to latest")}
                </QuietButton>
              ) : undefined
            }
            dropUploadPending={referenceUploadPending}
            {...(handleUploadReferenceFiles === undefined
              ? {}
              : { onDropFiles: handleUploadReferenceFiles })}
            composer={
              <Composer
                value={draft}
                pending={sendPending}
                uploadPending={referenceUploadPending}
                mentionOptions={mentionOptions}
                onValueChange={onDraftChange}
                onComposerSubmit={onSendMessage}
                {...(onUploadReferenceFile === undefined
                  ? {}
                  : { onFileUpload: onUploadReferenceFile })}
              />
            }
            empty={<WorkspaceEmptyState>{t("No messages yet")}</WorkspaceEmptyState>}
          >
            {renderChatTimeline()}
          </ChatPanel>
        )}

        <div
          className={
            executionProgress === null ? "chat-side-column" : "chat-side-column has-progress"
          }
        >
          {renderScratchpadPanel(scratchpadElementId)}
          {executionProgress === null ? null : desktop ? (
            <ExecutionProgressPanel
              presentation="compact"
              title={executionProgress.title}
              failure={executionProgress.failure}
              summary={executionProgress.summary}
              tone={executionProgress.tone}
              steps={executionProgress.steps}
            />
          ) : (
            <ExecutionProgressCard progress={executionProgress} />
          )}
        </div>
      </section>
      {browser ? (
        <BottomSheet
          id={`${scratchpadElementId}-mobile-sheet`}
          className="browser-scratchpad-sheet"
          open={scratchpadOpen}
          title={t("Scratchpad")}
          onClose={() => setScratchpadOpen(false)}
        >
          {renderScratchpadPanel(`${scratchpadElementId}-mobile`, true)}
          {executionProgress ? (
            <ExecutionProgressPanel
              presentation="compact"
              title={executionProgress.title}
              summary={executionProgress.summary}
              tone={executionProgress.tone}
              failure={executionProgress.failure}
              steps={executionProgress.steps}
            />
          ) : null}
        </BottomSheet>
      ) : scratchpadOpen ? (
        <div className="mobile-scratchpad-layer is-open" id={`${scratchpadElementId}-mobile-sheet`}>
          <button
            className="mobile-scratchpad-backdrop"
            type="button"
            aria-label={t("Close Scratchpad")}
            onClick={() => setScratchpadOpen(false)}
          />
          <section
            className="mobile-scratchpad-card"
            role="dialog"
            aria-modal="true"
            aria-label={t("Scratchpad")}
          >
            <div className="mobile-scratchpad-card-head">
              <h2>{t("Scratchpad")}</h2>
              <IconButton
                className="mobile-scratchpad-close"
                type="button"
                label={t("Close Scratchpad")}
                icon={<X aria-hidden="true" />}
                onClick={() => setScratchpadOpen(false)}
              />
            </div>
            <div className="mobile-scratchpad-card-body">
              {renderScratchpadPanel(`${scratchpadElementId}-mobile`, true)}
            </div>
          </section>
        </div>
      ) : null}
    </WorkspaceChrome>
  );
}
