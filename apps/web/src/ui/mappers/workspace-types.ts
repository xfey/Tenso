import type { MessageProjection } from "@tutti/api-client";
import type { AccountAvatarProjection } from "@tutti/shared/domain";
import type { TaskStatus, RuntimeFailure } from "@tutti/shared/schemas/api";
import type {
  FailureNoticeProps,
  ExecutionProgressStep,
  ExecutionProgressTone,
  ScoreUnit,
  SettingsSheetStatus,
  TaskResultCardGeneratedFile,
  TimelineEventItem,
  TimelineTokenOverview,
  WorklistPageModule,
  WorklistTaskDetail,
} from "@tutti/ui";

export type WorkspaceMessageView = {
  id: string;
  messageKind: MessageProjection["message_kind"];
  isClarificationAnswer?: boolean;
  author: string;
  body: string;
  createdAt?: string;
  time: string;
  requestStatus?: string;
  avatarKind?: "member" | "tutti";
  avatar?: AccountAvatarProjection;
  online: boolean;
  workflowRef?: string;
  referenceFile?: {
    path: string;
    name: string;
    category: "file" | "image";
    mediaType?: string;
    sizeBytes: number;
    imageUrl?: string;
  };
  clarificationCard?: {
    threadId: string;
    roundId: string;
    title?: string;
    summary: string;
    status: "writable" | "sealed";
    isCurrentRound: boolean;
  };
  taskResult?: {
    title: string;
    status: "completed" | "failed";
    taskId: string;
    taskTitle: string;
    summary: string;
    moduleName?: string;
    latestRunResultId?: string;
    finalNote?: string;
    generatedFiles?: TaskResultCardGeneratedFile[];
    errorCode?: string;
    failure?: RuntimeFailure;
    diagnosticId?: string;
    retryState?: "retryable" | "retrying" | "retried";
  };
  artifactFeedback?: {
    artifactTitle: string;
    summary?: string;
    annotations: Array<{
      documentUrl: string;
      comment: string;
      target: {
        elementKind: "control" | "content" | "container";
        tagName: string;
        role?: string;
        accessibleName?: string;
        textExcerpt?: string;
        context?: string[];
      };
      canView: boolean;
    }>;
  };
};

export type ActiveClarificationView = {
  answerRevision?: number;
  threadId: string;
  roundId: string;
  cardMessageId: string;
  title: string;
  summary: string;
  request: string;
  ownerLabel: string;
  status: "writable" | "sealed";
};

export type ActiveApprovalView = {
  approvalId: string;
  title: string;
  summary: string;
  requestedAt?: string;
  detailLabel?: string;
  detail?: string;
  detailCode?: boolean;
  reason?: string;
  status: "pending" | "resolved" | "expired";
  statusLabel: string;
  decisions: Array<{
    decisionId: string;
    label: string;
    tone: "primary" | "neutral" | "danger";
  }>;
  resolutionLabel?: string;
};

export type ScratchpadSectionView = {
  id: string;
  label: string;
  rows: Array<{
    kind: "confirmed" | "question" | "task-change";
    text: string;
  }>;
};

export type ScratchpadPageView = {
  key: string;
  title: string;
  summary: string;
  updatedLabel?: string;
  updatedLabelPrefix?: string;
  footerNote?: {
    text: string;
    tone?: "neutral" | "error";
  };
  submitAvailable: boolean;
  sections: ScratchpadSectionView[];
  submitted?: boolean;
  compiledTasks?: Array<{
    taskId: string;
    title: string;
    moduleName: string;
    status: TaskStatus;
  }>;
};

export type ScratchpadView = Omit<ScratchpadPageView, "key" | "submitted"> & {
  failure?: FailureNoticeProps;
  pages?: ScratchpadPageView[];
};

export type WorklistPageView = {
  modules: WorklistPageModule[];
  taskCount: number;
};

export type WorklistTaskDetailView = WorklistTaskDetail;

export type SettingsView = {
  connectionStatus: SettingsSheetStatus;
  project: {
    displayName: string;
    description: string;
    members: Array<{
      key: string;
      displayName: string;
      avatar: AccountAvatarProjection;
      isSelf?: boolean;
      isOwner?: boolean;
    }>;
  };
  access: {
    inviteLink?: string;
    inviteExpires?: string;
    signedInAs: {
      displayName: string;
      avatar: AccountAvatarProjection;
    };
    role: string;
    joined: string;
  };
  provider: {
    access: string;
    status: string;
    model?: string;
    lastValidated?: string;
    issue?: string;
  };
  tutti: {
    version: string;
  };
};

export type TimelineView = {
  tokenOverview: TimelineTokenOverview;
  items: TimelineEventItem[];
  scoreUnits: ScoreUnit[];
};

export type WorkspaceArtifactSignalView = { status: "live" } | { status: "hidden" };

export type SidebarStatusShortcutView = {
  key: string;
  label: string;
  title?: string;
  tone: "running" | "pending" | "failed" | "done";
  target:
    | { kind: "approval" }
    | { kind: "clarification" }
    | { kind: "scratchpad" }
    | { kind: "worklist" }
    | { kind: "references" }
    | { kind: "task"; taskId: string };
};

export type ExecutionProgressPanelView = {
  failure?: FailureNoticeProps;
  key: string;
  title: string;
  summary: string;
  tone: ExecutionProgressTone;
  steps: ExecutionProgressStep[];
  metaLabel?: string;
  completionTarget?: SidebarStatusShortcutView["target"];
  completionSource?: {
    activityRef?: string;
    workflowRef?: string;
    taskId?: string;
  };
};
