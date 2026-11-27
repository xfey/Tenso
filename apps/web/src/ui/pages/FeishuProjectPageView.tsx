import { useUiText } from "@tutti/ui";
import { UserLanguageSelect } from "../user-language-select.js";
import { Globe2, LoaderCircle, TriangleAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  ApprovalRequestCard,
  BottomSheet,
  StatusTag,
  QuietButton,
  ArtifactsPanel,
  ArtifactFilesAction,
  ArtifactFilesView,
  type ArtifactFilesViewProps,
  Button,
  EmbeddedProjectSurface,
  EmptyState,
  EmbeddedProjectLoading,
  Tooltip,
  RoundCard,
  ScratchpadPanel,
  ScratchpadSubmitAction,
  WorklistPagePanel,
  type EmbeddedProjectTab,
  type ArtifactPanelState,
  type WorklistPageModule,
  type WorklistTaskDetail,
} from "@tutti/ui";
import { createAccountAvatarInitials } from "@tutti/shared/domain";

import type {
  ActiveApprovalView,
  ActiveClarificationView,
  FeishuProjectStatusView,
  ScratchpadView,
  WorkspaceMessageView,
} from "../mappers/index.js";
import { AccountAvatar, TuttiAvatar } from "../avatar.js";
import { TuttiProductBrand } from "../brand.js";
import {
  FeishuDiagnosticDetails,
  type FeishuDiagnosticState as DiagnosticState,
} from "./FeishuDiagnosticDetails.js";

type ReadyState = {
  kind: "ready";
  projectName: string;
  accountName: string;
  membershipLabel: "owner" | "member";
  hostVersion: string;
  activeTab: EmbeddedProjectTab;
  refreshing: boolean;
  refreshMessage?: DiagnosticState;
  projectStatus: FeishuProjectStatusView;
  scratchpad: ScratchpadView;
  activeClarification?: ActiveClarificationView | null;
  clarificationMessages?: WorkspaceMessageView[];
  roundDraft?: string;
  activeApproval?: ActiveApprovalView | null;
  worklist: {
    modules: WorklistPageModule[];
    taskCount: number;
    detailOpen?: boolean;
    detail?: WorklistTaskDetail;
    detailPlaceholder?: {
      title: string;
      description: string;
    };
  };
  artifacts: ArtifactPanelState;
  artifactError?: string;
};

export type FeishuProjectPageViewProps = {
  resultView?: ArtifactFilesViewProps;
  showResult?: boolean;
  hasWeb?: boolean;
  onShowResult?: (show: boolean) => void;
  supportingContent?: ReactNode;
  state: { kind: "loading" } | ({ kind: "error" } & DiagnosticState) | ReadyState;
  onRetry: () => void;
  onBrandClick: () => void;
  onSelectTab: (tab: EmbeddedProjectTab) => void;
  onSelectTask: (taskId: string) => void;
  onCloseTask?: () => void;
  onSubmitScratchpad?: () => void;
  onRoundDraftChange?: (value: string) => void;
  onSendRoundMessage?: () => void;
  onSubmitRound?: () => void;
  onDecideApproval?: (approvalId: string, decisionId: string) => void;
  onOpenInBrowser?: () => void;
  browserOpenUrl?: string;
  onBrowserOpenLinkClick?: () => void;
  scratchpadSubmitPending?: boolean;
  scratchpadSyncPending?: boolean;
  scratchpadActionsDisabled?: boolean;
  roundSendPending?: boolean;
  roundSubmitPending?: boolean;
  approvalDecisionPending?: boolean;
  browserOpenPending?: boolean;
};

function FeishuRoundMessageAvatar({ message }: { message: WorkspaceMessageView }) {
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
    />
  );
}

export function FeishuProjectPageView({
  resultView,
  showResult = false,
  hasWeb = false,
  onShowResult,
  supportingContent,
  state,
  onRetry,
  onBrandClick,
  onSelectTab,
  onSelectTask,
  onCloseTask,
  onSubmitScratchpad,
  onRoundDraftChange,
  onSendRoundMessage,
  onSubmitRound,
  onDecideApproval,
  onOpenInBrowser,
  browserOpenUrl,
  onBrowserOpenLinkClick,
  scratchpadSubmitPending = false,
  scratchpadSyncPending = false,
  scratchpadActionsDisabled = false,
  roundSendPending = false,
  roundSubmitPending = false,
  approvalDecisionPending = false,
  browserOpenPending = false,
}: FeishuProjectPageViewProps) {
  const t = useUiText();

  const [inputOpen, setInputOpen] = useState(false);
  if (state.kind === "loading") {
    return (
      <EmbeddedProjectSurface
        options={<UserLanguageSelect />}
        brand={<TuttiProductBrand label={t("Back to project")} onClick={onBrandClick} />}
        projectName={t("Opening Tenso")}
        showProjectName={false}
      >
        <EmbeddedProjectLoading label={t("Opening Tenso")} />
      </EmbeddedProjectSurface>
    );
  }

  if (state.kind === "error") {
    return (
      <EmbeddedProjectSurface
        options={<UserLanguageSelect />}
        brand={<TuttiProductBrand label={t("Back to project")} onClick={onBrandClick} />}
        projectName={t("Tenso isn’t available")}
        showProjectName={false}
        onRefresh={onRetry}
      >
        <EmptyState
          icon={<TriangleAlert aria-hidden="true" />}
          tone="warning"
          details={
            <FeishuDiagnosticDetails diagnostic={state} showMessage={false} onRetry={onRetry} />
          }
        >
          {state.messageSource ? t(state.messageSource) : state.message}
        </EmptyState>
      </EmbeddedProjectSurface>
    );
  }

  const activeClarification = state.activeClarification ?? null;
  const clarificationMessages = state.clarificationMessages ?? [];
  const activeApproval = state.activeApproval ?? null;

  return (
    <EmbeddedProjectSurface
      activeTab={state.activeTab}
      options={<UserLanguageSelect />}
      actions={
        <>
          {state.activeTab === "project" ? (
            <ScratchpadSubmitAction
              page={state.scratchpad.pages?.at(-1) ?? state.scratchpad}
              actionsDisabled={scratchpadActionsDisabled || onSubmitScratchpad === undefined}
              submitPending={scratchpadSubmitPending}
              syncPending={scratchpadSyncPending}
              {...(onSubmitScratchpad === undefined ? {} : { onSubmitScratchpad })}
            />
          ) : null}
          {state.activeTab === "artifacts" && onOpenInBrowser !== undefined ? (
            <Tooltip
              content={browserOpenPending ? t("Opening in browser") : t("Open in browser")}
              side="left"
            >
              {browserOpenUrl === undefined ? (
                <QuietButton
                  className="embedded-project-browser-action"
                  disabled={browserOpenPending}
                  onClick={onOpenInBrowser}
                  type="button"
                >
                  {browserOpenPending ? (
                    <LoaderCircle aria-hidden="true" className="is-spinning" />
                  ) : (
                    <Globe2 aria-hidden="true" />
                  )}
                  <span>{browserOpenPending ? t("Opening in browser") : t("Open in browser")}</span>
                </QuietButton>
              ) : (
                <Button asChild className="embedded-project-browser-action">
                  <a
                    aria-label={t("Open in browser")}
                    title={t("Open in browser")}
                    href={browserOpenUrl}
                    onClick={onBrowserOpenLinkClick}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    <Globe2 aria-hidden="true" />
                    <span>{t("Open in browser")}</span>
                  </a>
                </Button>
              )}
            </Tooltip>
          ) : null}
        </>
      }
      brand={
        activeClarification !== null || activeApproval !== null ? (
          <QuietButton
            className="embedded-project-status-action"
            aria-label={t("Review required input")}
            onClick={() => setInputOpen(true)}
          >
            <StatusTag
              tone={
                state.projectStatus.state === "idle"
                  ? "warning"
                  : (state.projectStatus.tone ?? "neutral")
              }
            >
              {state.projectStatus.state === "idle" ? t("Needs input") : state.projectStatus.label}
            </StatusTag>
          </QuietButton>
        ) : state.projectStatus.state !== "idle" ? (
          <StatusTag tone={state.projectStatus.tone ?? "neutral"} title={state.projectStatus.label}>
            {state.projectStatus.state === "running" ? (
              <LoaderCircle aria-hidden="true" className="is-spinning" />
            ) : null}
            <span>{state.projectStatus.label}</span>
          </StatusTag>
        ) : (
          <TuttiProductBrand label={t("Back to project")} onClick={onBrandClick} />
        )
      }
      projectName={state.projectName}
      showProjectName={false}
      refreshing={state.refreshing}
      onRefresh={onRetry}
      onSelectTab={onSelectTab}
    >
      {state.refreshMessage === undefined ? null : (
        <div className="embedded-project-refresh-message" role="status">
          <FeishuDiagnosticDetails
            diagnostic={state.refreshMessage}
            onRetry={onRetry}
            retrying={state.refreshing}
          />
        </div>
      )}
      <BottomSheet
        open={inputOpen && (activeClarification !== null || activeApproval !== null)}
        title={t("Needs your input")}
        onClose={() => setInputOpen(false)}
      >
        {activeClarification === null ? null : (
          <RoundCard
            title={activeClarification.title}
            summary={activeClarification.summary}
            request={activeClarification.request}
            contextLabel={activeClarification.ownerLabel}
            messages={clarificationMessages.map((message) => ({
              id: message.id,
              author: message.author,
              body: message.body,
              time: message.time,
              avatar: <FeishuRoundMessageAvatar message={message} />,
            }))}
            replyCount={
              activeClarification.answerRevision ??
              clarificationMessages.filter(
                (message) => message.isClarificationAnswer ?? message.messageKind === "user_text",
              ).length
            }
            draft={state.roundDraft ?? ""}
            defaultOpen
            readOnly={activeClarification.status !== "writable"}
            status={activeClarification.status === "writable" ? "pending" : "done"}
            statusLabel={
              activeClarification.status === "writable" ? t("needs input") : t("submitted")
            }
            sendPending={roundSendPending}
            submitPending={roundSubmitPending}
            onDraftChange={(value) => onRoundDraftChange?.(value)}
            onSendMessage={(event) => {
              event.preventDefault();
              onSendRoundMessage?.();
            }}
            onSubmitRound={() => onSubmitRound?.()}
          />
        )}
        {activeApproval === null ? null : (
          <ApprovalRequestCard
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
        )}
      </BottomSheet>
      {state.activeTab === "timeline" ? (
        <div className="embedded-project-supporting">{supportingContent}</div>
      ) : state.activeTab === "project" ? (
        <div className="embedded-project-stack">
          <ScratchpadPanel
            {...state.scratchpad}
            presentation="document"
            compact
            empty={<EmptyState>{t("Start with a conversation in the group.")}</EmptyState>}
            showSubmitAction={false}
            submitPending={scratchpadSubmitPending}
            syncPending={scratchpadSyncPending}
            actionsDisabled={scratchpadActionsDisabled || onSubmitScratchpad === undefined}
            {...(onSubmitScratchpad === undefined ? {} : { onSubmitScratchpad })}
            onOpenCompiledTask={onSelectTask}
          />
        </div>
      ) : state.activeTab === "work" ? (
        <div className="embedded-project-work">
          <WorklistPagePanel
            layout="sheet"
            detailOpen={state.worklist.detailOpen ?? false}
            {...(onCloseTask === undefined ? {} : { onCloseDetail: onCloseTask })}
            modules={state.worklist.modules}
            taskCount={state.worklist.taskCount}
            {...(state.worklist.detail === undefined ? {} : { detail: state.worklist.detail })}
            {...(state.worklist.detailPlaceholder === undefined
              ? {}
              : { detailPlaceholder: state.worklist.detailPlaceholder })}
            empty={<EmptyState>{t("No Tasks")}</EmptyState>}
            onSelectTask={onSelectTask}
          />
        </div>
      ) : (
        <div className="embedded-project-artifacts">
          {hasWeb &&
          resultView &&
          onShowResult &&
          (showResult || (resultView.result?.files.length ?? 0) > 0) ? (
            <div className="artifact-files-toolbar">
              <ArtifactFilesAction showFiles={showResult} onChange={onShowResult} />
            </div>
          ) : null}
          {showResult && resultView ? <ArtifactFilesView {...resultView} /> : null}
          <div className="artifact-web-surface" hidden={showResult}>
            <ArtifactsPanel
              presentation="preview"
              viewport="phone"
              state={state.artifacts}
              error={state.artifactError ?? null}
            />
          </div>
        </div>
      )}
    </EmbeddedProjectSurface>
  );
}
