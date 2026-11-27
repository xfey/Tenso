import { renderToStaticMarkup } from "react-dom/server";
import { FolderKanban, Music } from "lucide-react";
import { describe, expect, it } from "vitest";

import {
  ActionButton,
  Avatar,
  ApprovalRequestCard,
  ArtifactCommentsAction,
  ArtifactCommentsRail,
  ArtifactFeedbackCard,
  AuthCard,
  AuthShell,
  Button,
  ChatPanel,
  ComboboxShell,
  Composer,
  DetailList,
  ExecutionProgressPanel,
  FormMessage,
  InlineEditableText,
  InlineHelpLink,
  NoticeStack,
  Panel,
  ProductPage,
  ProductTourPill,
  ProjectCenterCard,
  ProjectJoinDialog,
  ProjectListRow,
  ProjectListSurface,
  ProjectLocalHandoffDialog,
  ProjectScopeToolbar,
  ProductEntryFootnote,
  ReferenceMessageAttachment,
  ReferencesPanel,
  RoundCard,
  SettingsSheet,
  SettingsModelEditor,
  SidebarRail,
  SidebarRailButton,
  SidebarRailLink,
  SidebarStatusEntry,
  SignalStrip,
  SkillsPanel,
  StatusTag,
  TaskResultCard,
  TaskRetryAction,
  TaskTag,
  TimelinePagePanel,
  Tooltip,
  tuttiDesignTokens,
  WorklistPagePanel,
} from "./index.js";

describe("ui package components", () => {
  it("renders buttons with design-system variants", () => {
    const markup = renderToStaticMarkup(
      <Button variant="action" type="button">
        Send
      </Button>,
    );

    expect(markup).toContain("action-button");
    expect(markup).toContain('type="button"');
  });

  it("renders controlled Artifact comment controls and human chat card surfaces", () => {
    const target = {
      elementKind: "control" as const,
      tagName: "button",
      role: "button",
      accessibleName: "Invite",
      context: ["Members"],
    };
    const actions = renderToStaticMarkup(
      <>
        <ArtifactCommentsAction active={false} />
        <ArtifactCommentsAction active />
      </>,
    );
    const rail = renderToStaticMarkup(
      <ArtifactCommentsRail
        author="Ada"
        avatar={<Avatar label="Ada" initials="AD" tone="green" />}
        comment="Increase the visual priority."
        annotations={[
          {
            key: "note-1",
            documentUrl: "/members",
            comment: "Increase the visual priority.",
            time: "2026-08-24 10:30",
            target,
          },
        ]}
        selectedTarget={target}
        selectedTime="2026-08-24 10:31"
        onCommentChange={() => undefined}
        onAddAnnotation={() => undefined}
        onCancelSelection={() => undefined}
        onRemoveAnnotation={() => undefined}
        onReset={() => undefined}
      />,
    );
    const card = renderToStaticMarkup(
      <ArtifactFeedbackCard
        artifactTitle="Team settings"
        summary="Make the member flow clearer."
        annotations={[
          {
            documentUrl: "/members",
            comment: "Increase the visual priority.",
            target,
            canView: true,
          },
        ]}
        onViewAnnotation={() => undefined}
      />,
    );

    expect(actions).toContain("Comments");
    expect(actions).toContain("Submit change feedback");
    expect(rail).toContain("artifact-comments-rail");
    expect(rail).toContain("artifact-comment-card is-sent");
    expect(rail).toContain("Comment for selected element");
    expect(rail).toContain("Cancel selected element");
    expect(rail).toContain("Remove comment 1");
    expect(rail).not.toContain("Close comments");
    expect(rail).not.toContain("Overall note");
    expect(rail).not.toContain("of 8");
    expect(card).toContain("artifact-feedback-card");
    expect(card).toContain("Team settings");
    expect(card).toContain("View in Artifact");
    expect(card).not.toContain("selector_path");
    expect(card).not.toContain("preview_generation");
  });

  it("renders the product tour prompt as sibling open and dismiss controls", () => {
    const markup = renderToStaticMarkup(
      <ProductTourPill onOpen={() => undefined} onDismiss={() => undefined} />,
    );

    expect(markup).toContain('aria-label="Product tour"');
    expect(markup).toContain("New to Tenso?");
    expect(markup).toContain("Take a tour");
    expect(markup).toContain('aria-label="Dismiss product tour"');
    expect(markup.match(/<button/g)).toHaveLength(2);
  });

  it("renders an accessible bounded combobox list below its input", () => {
    const markup = renderToStaticMarkup(
      <ComboboxShell
        aria-label="Model"
        value=""
        options={["model-a", "model-b"]}
        onValueChange={() => undefined}
        maxVisibleOptions={8}
        defaultOpen
      />,
    );

    expect(markup).toContain('role="combobox"');
    expect(markup).toContain('aria-expanded="true"');
    expect(markup).toContain('role="listbox"');
    expect(markup).toContain('role="option"');
    expect(markup).toContain("model-a");
    expect(markup).toContain("--combobox-visible-options:8");
  });

  it("renders an external inline help link with explicit safe tab behavior", () => {
    const markup = renderToStaticMarkup(
      <InlineHelpLink href="https://docs.example.test" icon={<span aria-hidden="true">?</span>}>
        Responses API
      </InlineHelpLink>,
    );

    expect(markup).toContain('class="inline-help-link"');
    expect(markup).toContain('target="_blank"');
    expect(markup).toContain('rel="noopener noreferrer"');
    expect(markup).toContain("Responses API");
  });

  it("associates shared tooltip content with disabled and keyboard-focusable triggers", () => {
    const markup = renderToStaticMarkup(
      <Tooltip content="Wait for active work." contentId="update-tip" disabledTrigger side="bottom">
        <Button type="button" disabled>
          Restart and Update
        </Button>
      </Tooltip>,
    );

    expect(markup).toContain("tooltip-trigger is-bottom");
    expect(markup).toContain('tabindex="0"');
    expect(markup).toContain('aria-describedby="update-tip"');
    expect(markup).toContain('class="tooltip-content" id="update-tip" role="tooltip"');
    expect(markup).toContain("Wait for active work.");
  });

  it("renders panel structure with kicker, action, and body", () => {
    const markup = renderToStaticMarkup(
      <Panel kicker="WORKSPACE" title="Group Chat" action={<Button type="button">Refresh</Button>}>
        <p>Ready</p>
      </Panel>,
    );

    expect(markup).toContain("panel");
    expect(markup).toContain("panel-header");
    expect(markup).toContain("WORKSPACE");
    expect(markup).toContain("Group Chat");
    expect(markup).toContain("Refresh");
  });

  it("maps task status tags to semantic tone classes", () => {
    const markup = renderToStaticMarkup(
      <>
        <StatusTag tone="sync">Live</StatusTag>
        <TaskTag status="failed">Failed</TaskTag>
      </>,
    );

    expect(markup).toContain("is-sync");
    expect(markup).toContain("task-tag");
    expect(markup).toContain("is-failed");
    expect(markup).toContain("is-error");
  });

  it("renders unified notices with semantic tone and dismiss control", () => {
    const markup = renderToStaticMarkup(
      <NoticeStack
        notices={[
          {
            id: "notice_success",
            tone: "success",
            title: "Reference uploaded",
            message: "brief.md",
            durationMs: 3000,
          },
          {
            id: "notice_loading",
            tone: "loading",
            title: "Uploading skill",
            persistent: true,
            dismissible: false,
          },
        ]}
        onDismiss={() => undefined}
      />,
    );

    expect(markup).toContain("notice-stack");
    expect(markup).toContain("notice-toast is-success");
    expect(markup).toContain("Reference uploaded");
    expect(markup).toContain("brief.md");
    expect(markup).toContain("notice-toast is-loading is-persistent");
    expect(markup).toContain("Uploading skill");
    expect(markup).toContain("notice-toast-close");
  });

  it("renders avatars and sidebar controls without business state", () => {
    const markup = renderToStaticMarkup(
      <SidebarRail
        brand="T"
        mobileTitle="Workspace"
        mobileMeta="Chat"
        mobileAction={
          <SidebarRailButton label="Scratchpad" icon={<FolderKanban aria-hidden="true" />} />
        }
        status={
          <SidebarStatusEntry
            icon={<Music aria-hidden="true" />}
            label="Running task"
            tone="running"
          />
        }
        footer={<Avatar label="Ada" tone="green" icon={<Music aria-hidden="true" />} online />}
      >
        <SidebarRailButton
          label="Worklist"
          active
          badge={{ label: "Unread worklist updates" }}
          icon={<FolderKanban aria-hidden="true" />}
        />
      </SidebarRail>,
    );

    expect(markup).toContain("sidebar");
    expect(markup).toContain("workspace-mobile-context");
    expect(markup).toContain("workspace-mobile-action");
    expect(markup).toContain("sidebar-nav sidebar-primary-group");
    expect(markup).toContain("Workspace");
    expect(markup).toContain("sidebar-button is-active");
    expect(markup).toContain("sidebar-button-badge");
    expect(markup).toContain('aria-label="Worklist, Unread worklist updates"');
    expect(markup).not.toContain('title="Worklist"');
    expect(markup).toContain("sidebar-status-entry is-running");
    expect(markup).toContain('aria-label="Running task"');
    expect(markup).not.toContain('title="Running task"');
    expect(markup).toContain('role="tooltip"');
    expect(markup).toContain("tooltip-trigger is-right");
    expect(markup).toContain("avatar");
    expect(markup).toContain("avatar-tone-green");
    expect(markup).toContain("is-online");
  });

  it("renders semantic rail links and low-emphasis product footnotes", () => {
    const markup = renderToStaticMarkup(
      <>
        <SidebarRailLink
          href="https://how.tenso.work"
          target="_blank"
          rel="noopener noreferrer"
          label="Support Center"
          icon={<Music aria-hidden="true" />}
        />
        <ProductEntryFootnote>
          New to Tenso? <a href="https://how.tenso.work">Read the docs</a>.
        </ProductEntryFootnote>
      </>,
    );

    expect(markup).toContain('<a href="https://how.tenso.work"');
    expect(markup).toContain('aria-label="Support Center"');
    expect(markup).toContain('data-label="Support Center"');
    expect(markup).toContain("tooltip-trigger is-right");
    expect(markup).toContain('role="tooltip"');
    expect(markup).toContain('target="_blank"');
    expect(markup).toContain('rel="noopener noreferrer"');
    expect(markup).toContain("product-entry-footnote");
    expect(markup).toContain("Read the docs");
  });

  it("renders signal and detail primitives for projection data", () => {
    const markup = renderToStaticMarkup(
      <>
        <SignalStrip items={[{ label: "HOST", value: "Online", live: true }]} />
        <DetailList items={[{ label: "Provider", value: "configured" }]} />
      </>,
    );

    expect(markup).toContain("signal-strip");
    expect(markup).toContain("Online");
    expect(markup).toContain("detail-list");
    expect(markup).toContain("Provider");
  });

  it("renders product pages with the supplied decorative background asset", () => {
    const markup = renderToStaticMarkup(
      <ProductPage backgroundImageSrc="/product-background.svg">
        <section>Entry</section>
      </ProductPage>,
    );

    expect(markup).toContain("product-page");
    expect(markup).toContain("product-page-decor");
    expect(markup).toContain("/product-background.svg");
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain("Entry");
  });

  it("renders the shared dot background without an image asset", () => {
    const markup = renderToStaticMarkup(
      <ProductPage backgroundPattern="dots">
        <section>Homepage</section>
      </ProductPage>,
    );

    expect(markup).toContain("product-page has-dot-background");
    expect(markup).not.toContain("product-page-decor");
    expect(markup).toContain("Homepage");
  });

  it("composes product cards through shared surfaces and semantic slots", () => {
    const markup = renderToStaticMarkup(
      <>
        <AuthShell aria-label="Project setup">
          <AuthCard
            title="Project setup"
            description="Configure the provider."
            size="wide"
            feedback={<FormMessage>Provider unavailable</FormMessage>}
            action={<ActionButton type="submit">Save</ActionButton>}
          >
            <span>Provider fields</span>
          </AuthCard>
        </AuthShell>
        <ProjectCenterCard title="Projects" accountName="Ada">
          <ProjectScopeToolbar
            items={[
              { id: "joined", label: "Joined projects", href: "/projects", current: true },
              { id: "local", label: "This computer", href: "tenso://projects" },
            ]}
            action={<ActionButton type="button">Join project</ActionButton>}
          />
          <ProjectListSurface>
            <ProjectListRow
              title="Available project"
              status="online"
              details={[
                { label: "Role", value: "Owner" },
                { label: "Opened", value: "May 20" },
              ]}
            />
            <ProjectListRow
              title="Offline project"
              status="offline"
              details={[
                { label: "Role", value: "Member" },
                { label: "Opened", value: "May 19" },
              ]}
              disabled
            />
          </ProjectListSurface>
        </ProjectCenterCard>
        <ProjectLocalHandoffDialog
          open
          onOpenChange={() => undefined}
          description="Tenso runs locally to create and host projects."
          command="npm install -g @xfey/tenso && tenso"
          onCopyCommand={() => undefined}
        />
        <ProjectJoinDialog
          open
          onOpenChange={() => undefined}
          inputLabel="Invitation link or message"
          value=""
          onValueChange={() => undefined}
        />
      </>,
    );

    expect(markup).toContain("auth-shell");
    expect(markup).toContain("product-card entry-card auth-card is-wide");
    expect(markup).toContain("auth-card-intro");
    expect(markup).toContain("auth-card-action");
    expect(markup).toContain("auth-card-action-content");
    expect(markup).toContain("product-card-header auth-card-header");
    expect(markup).toContain("product-card-body");
    expect(markup).toContain("product-card-feedback");
    expect(markup).toContain("product-card-footer");
    expect(markup).toContain('class="form-error" role="alert"');
    expect(markup).toContain("project-center-card");
    expect(markup).toContain("project-scope-navigation");
    expect(markup).toContain("project-scope-toolbar");
    expect(markup).toContain("project-scope-toolbar-action");
    expect(markup).toContain("project-local-handoff-dialog-card");
    expect(markup).toContain("project-launch-terminal");
    expect(markup).toContain("Opening Tenso…");
    expect(markup).toContain("Install and start in your terminal");
    expect(markup).toContain('href="tenso://projects"');
    expect(markup).toContain('aria-current="page"');
    expect(markup).toContain("project-launch-command-block");
    expect(markup).toContain("npm install -g @xfey/tenso &amp;&amp; tenso");
    expect(markup).not.toContain("@latest");
    expect(markup).toContain("project-launch-command-prompt");
    expect(markup.match(/project-launch-command-prompt/gu)).toHaveLength(1);
    expect(markup).toContain("Copy launch command");
    expect(markup).toContain("project-list");
    expect(markup).toContain("project-list-surface");
    expect(markup).toContain("project-list-status-icon is-online");
    expect(markup).toContain("project-list-status-icon is-offline");
    expect(markup).toContain("project-list-row is-inactive");
    expect(markup).toContain('aria-label="Online" role="img"');
    expect(markup).toContain('aria-label="Offline" role="img"');
    expect(markup).not.toContain("Host online");
    expect(markup).not.toContain("Host offline");
    expect(markup).not.toContain("project-list-section");
    expect(markup).not.toContain("project-list-disclosure");
  });

  it("keeps desktop continuation failure and retry on the shared handoff surface", () => {
    const markup = renderToStaticMarkup(
      <ProjectLocalHandoffDialog
        open
        onOpenChange={() => undefined}
        status="failed"
        description="Tenso did not return to this tab."
        command="npm install -g @xfey/tenso && tenso"
        retryHref="tenso://projects?continuation=retry"
        onRetry={() => undefined}
      />,
    );

    expect(markup).toContain("project-local-handoff-dialog-card");
    expect(markup).toContain("project-local-handoff-actions");
    expect(markup).toContain("Tenso did not open in this tab.");
    expect(markup).toContain('href="tenso://projects?continuation=retry"');
    expect(markup).toContain("Retry");
  });

  it("enables the Project Center join action after invitation input", () => {
    const markup = renderToStaticMarkup(
      <ProjectJoinDialog
        open
        onOpenChange={() => undefined}
        inputLabel="Invitation link or message"
        value="https://tenso.work/join/visible-token"
        onValueChange={() => undefined}
      />,
    );

    expect(markup).toContain('type="submit"');
    expect(markup).not.toContain('disabled=""');
  });

  it("renders execution progress as a workspace panel", () => {
    const markup = renderToStaticMarkup(
      <ExecutionProgressPanel
        title="Tenso is working on"
        summary="Build the first flow"
        tone="running"
        steps={[
          { id: "prepare", label: "Preparing workspace", status: "done" },
          {
            id: "implement",
            label: "Implementing with Codex",
            status: "running",
            elapsedLabel: "12m18s",
            detailPrefix: "166k tokens",
            detail: "Editing project files",
            activityLabel: "Thinking for 12s",
          },
          { id: "validate", label: "Validating result", status: "waiting" },
          { id: "save", label: "Saving result", status: "waiting" },
        ]}
      />,
    );

    expect(markup).toContain("execution-progress-panel is-running");
    expect(markup).toContain("execution-progress-step is-running");
    expect(markup).toContain("Implementing with Codex");
    expect(markup).toContain("(12m18s)");
    expect(markup).toContain("166k tokens");
    expect(markup).toContain(" · ");
    expect(markup).toContain("Editing project files");
    expect(markup).toContain("execution-progress-step-activity");
    expect(markup).toContain("Thinking for 12s");
    expect(markup).not.toContain("--execution-progress-value");
    expect(markup).not.toContain("execution-progress-head");
  });

  it("renders approval decisions with shared action and quiet button styles", () => {
    const markup = renderToStaticMarkup(
      <ApprovalRequestCard
        title="Approve command"
        summary="Remove the temporary trigger file."
        status="pending"
        statusLabel="needs approval"
        detailLabel="Codex wants to run"
        detail="rm /tmp/tutti-approval-trigger.txt"
        detailCode
        decisions={[
          { decisionId: "allow_once", label: "Allow once", tone: "primary" },
          { decisionId: "cancel", label: "Cancel run", tone: "danger" },
        ]}
        onDecide={() => undefined}
      />,
    );

    expect(markup).toContain("chat-approval-card-actions");
    expect(markup).toContain("chat-approval-card-decision is-primary");
    expect(markup).toContain("chat-event-card is-warning chat-approval-card is-fixed-open");
    expect(markup).toContain("message is-chat-event");
    expect(markup).toContain("action-button");
    expect(markup).toContain("quiet-button");
    expect(markup).toContain("lucide-check");
    expect(markup).toContain("lucide-x");
    expect(markup).toContain("chat-approval-card-decision is-danger");
    expect(markup).not.toContain("chat-event-card-toggle");
  });

  it("renders reference files without API state", () => {
    const markup = renderToStaticMarkup(
      <ReferencesPanel
        files={[
          {
            path: "docs/reference/images/mockup.png",
            name: "mockup.png",
            meta: "image/png · 1 KB",
            category: "image",
            selected: false,
            thumbnailUrl:
              "/viewer/assets?path=docs%2Freference%2Fimages%2Fmockup.png&variant=thumbnail&v=blob123",
          },
          {
            path: "docs/reference/brief.md",
            name: "brief.md",
            meta: "8 bytes",
            category: "file",
            selected: true,
            extension: "md",
          },
          {
            path: "docs/reference/reports/weekly/summary.md",
            name: "weekly/summary.md",
            meta: "12 bytes",
            category: "file",
            folderGroup: "reports",
            extension: "md",
          },
        ]}
        detail={{ title: "brief.md", meta: "8 bytes", content: "# Brief\n" }}
        onUploadFile={() => undefined}
        onFileSortModeChange={() => undefined}
      />,
    );

    expect(markup).toContain("references-panel");
    expect(markup).toContain("file-drop-upload-zone");
    expect(markup).toContain("Drop reference files to upload");
    expect(markup).toContain("reference-image-strip");
    expect(markup).toContain("reference-image-tile");
    expect(markup).toContain("reference-row is-selected");
    expect(markup).toContain("reference-folder-group");
    expect(markup).toContain("weekly/summary.md");
    expect(markup).toContain("reference-detail-card");
    expect(markup).toContain("reference-upload-button");
    expect(markup).toContain("action-button");
  });

  it("renders user skills with zip upload and SKILL.md detail", () => {
    const markup = renderToStaticMarkup(
      <SkillsPanel
        marketplace={[
          {
            name: "frontend-design",
            title: "Frontend design",
            description: "Build polished interfaces.",
          },
        ]}
        skills={[
          {
            name: "review-helper",
            description: "Review project decisions.",
            shortDescription: "Review decisions",
            selected: true,
          },
        ]}
        detail={{
          title: "review-helper",
          description: "Review project decisions.",
          skillMd: "---\nname: review-helper\n---\n# Review Helper\n",
        }}
        onDeleteSkill={() => undefined}
        onUploadSkill={() => undefined}
      />,
    );

    expect(markup).toContain("skills-panel");
    expect(markup).toContain("Installed");
    expect(markup).toContain('aria-label="Select installed skill review-helper"');
    expect(markup).toContain('aria-label="Skill markdown for review-helper"');
    expect(markup).toContain("review-helper");
    expect(markup).toContain("Instructions");
    expect(markup).toContain('accept=".zip,application/zip,application/x-zip-compressed"');
    expect(markup).toContain("quiet-button reference-upload-button");
    expect(markup).toContain("skill-delete-button");
    expect(markup).toContain("Discover");
    expect(markup).not.toContain("lucide-panel-top-open");
    expect(markup).not.toContain("built-in");
  });

  it("renders composer and round card with stable debug-friendly labels", () => {
    const markup = renderToStaticMarkup(
      <>
        <Composer
          value=""
          onValueChange={() => undefined}
          onComposerSubmit={(event) => event.preventDefault()}
        />
        <RoundCard
          title="Clarify scope"
          summary="Needs input"
          request="Which scope?"
          messages={[]}
          draft=""
          contextLabel="Task-bound clarification task_01ARZ3NDEKTSV4RRFFQ69G5FAV"
          onDraftChange={() => undefined}
          onSendMessage={(event) => event.preventDefault()}
          onSubmitRound={() => undefined}
        />
      </>,
    );

    expect(markup).toContain('aria-label="Message composer"');
    expect(markup).toContain('aria-label="Message"');
    expect(markup).toContain('aria-label="Round message"');
    expect(markup).toContain('data-max-rows="4"');
    expect(markup).toContain("chat-event-composer-input-shell");
    expect(markup).toContain("composer-tool-button composer-send-button chat-event-send-button");
    expect(markup).toContain("No replies");
    expect(markup).toContain("chat-event-primary-action");
    expect(markup).toContain('aria-label="Reply before submitting round"');
    expect(markup).toMatch(/<button(?=[^>]*chat-event-primary-action)(?=[^>]*disabled="")[^>]*>/u);
    expect(markup).not.toContain("round-actions");
    expect(markup).toContain("Task-bound clarification task_01ARZ3NDEKTSV4RRFFQ69G5FAV");
  });

  it("renders the chat panel as a reference file drop zone", () => {
    const markup = renderToStaticMarkup(
      <ChatPanel
        title="Launch Room"
        subtitle={
          <InlineEditableText
            value=""
            placeholder="Add a project description"
            ariaLabel="Edit project description"
            maxLength={160}
            allowEmpty
            onUpdate={() => undefined}
          />
        }
        onDropFiles={() => undefined}
      >
        <p>Ready</p>
      </ChatPanel>,
    );

    expect(markup).toContain("chat-panel");
    expect(markup).toContain("panel-title-copy");
    expect(markup).toContain("panel-subtitle");
    expect(markup).toContain("inline-editable-text is-empty");
    expect(markup).toContain("Add a project description");
    expect(markup).toContain("file-drop-upload-zone");
    expect(markup).toContain("Drop references to upload");
  });

  it("renders the full Worklist panel with task detail and run result history", () => {
    const markup = renderToStaticMarkup(
      <WorklistPagePanel
        modules={[
          {
            label: "Frontend",
            rows: [
              { id: "task_todo", title: "Build homepage", status: "todo", selected: true },
              { id: "task_done", title: "Confirm scope", status: "done" },
            ],
          },
        ]}
        taskCount={2}
        detail={{
          taskId: "task_todo",
          title: "Build homepage",
          status: "todo",
          summary: "Create the first public page.",
          contractRows: [{ label: "GOAL", value: "Ship the homepage shell." }],
          resultRows: [{ label: "STATUS", value: "none" }],
          runResults: [
            {
              id: "run_result_1",
              title: "Finished",
              meta: "2026-05-20 10:00",
              status: "done",
            },
          ],
        }}
        onSelectTask={() => undefined}
      />,
    );

    expect(markup).toContain("worklist-page-panel");
    expect(markup).toContain("task-board-body");
    expect(markup).toContain("task-detail-card");
    expect(markup).not.toContain("Task timeline");
    expect(markup).not.toContain("View timeline");
    expect(markup).toContain("Evidence");
    expect(markup).not.toContain("<summary>details</summary>");
    expect(markup).toContain("run-result-list");
    expect(markup).toContain("run-result-item-head");
    expect(markup).not.toContain("SUMMARY");
    expect(markup).not.toContain("<p>Completed.</p>");
    expect(markup).toContain("2 tasks");
  });

  it("renders the shared Retry action consistently for Chat and Worklist", () => {
    const chat = renderToStaticMarkup(
      <TaskResultCard
        status="failed"
        title="Task failed"
        taskId="task_failed"
        taskTitle="Build homepage"
        summary="Checks failed."
        retryState="retryable"
        onRetry={() => undefined}
      />,
    );
    const worklist = renderToStaticMarkup(
      <WorklistPagePanel
        modules={[
          {
            label: "Frontend",
            rows: [
              { id: "task_failed", title: "Build homepage", status: "failed", selected: true },
            ],
          },
        ]}
        taskCount={1}
        detail={{
          taskId: "task_failed",
          title: "Build homepage",
          status: "failed",
          summary: "Checks failed.",
          contractRows: [],
          resultRows: [],
          runResults: [],
          retryAction: { state: "retryable", onRetry: () => undefined },
        }}
      />,
    );
    const retrying = renderToStaticMarkup(
      <TaskRetryAction state="retrying" onClick={() => undefined} />,
    );
    const retried = renderToStaticMarkup(
      <TaskRetryAction state="retried" onClick={() => undefined} />,
    );

    expect(chat).toContain("chat-task-result-card-actions");
    expect(worklist).toContain("task-detail-retry-row");
    expect(chat).toContain('aria-label="Retry"');
    expect(worklist).toContain('aria-label="Retry"');
    expect(retrying).toContain('aria-label="Retrying"');
    expect(retrying).toContain('aria-busy="true"');
    expect(retrying).toContain("disabled");
    expect(retried).toContain('aria-label="Retried"');
    expect(retried).toContain("disabled");
    expect(chat.match(/aria-label="Retry"/g)).toHaveLength(1);
    expect(chat).toContain("Copy diagnostics");
  });

  it("renders Settings sheet rows without owning settings state", () => {
    const markup = renderToStaticMarkup(
      <SettingsSheet
        statuses={[{ label: "connected", tone: "live" }]}
        sections={[
          {
            id: "settings-project",
            title: "Project",
            rows: [
              {
                label: "Project name",
                value: "Launch Room",
              },
              {
                label: "Invite link",
                value: "https://relay.tutti.test/join/visible",
              },
            ],
          },
        ]}
      />,
    );

    expect(markup).toContain("settings-sheet");
    expect(markup).toContain("settings-section");
    expect(markup).toContain("settings-row");
    expect(markup).toContain("Settings");
    expect(markup).toContain("connected");
    expect(markup).not.toContain("Project settings");
    expect(markup).not.toContain("<code");
    expect(markup).not.toContain("settings-summary-card");
    expect(markup).not.toContain("settings-timeline");
  });

  it("keeps the Settings model value read-only unless editing is explicitly allowed", () => {
    const memberMarkup = renderToStaticMarkup(
      <SettingsModelEditor value="model-a" options={[]} maxLength={256} />,
    );
    const ownerMarkup = renderToStaticMarkup(
      <SettingsModelEditor
        value="model-a"
        options={["model-a", "model-b"]}
        maxLength={256}
        canEdit
        onUpdate={() => ({ kind: "saved" })}
      />,
    );

    expect(memberMarkup).toContain("settings-model-readonly");
    expect(memberMarkup).not.toContain("Change");
    expect(ownerMarkup).toContain("settings-model-change-button");
    expect(ownerMarkup).toContain('aria-label="Change model from model-a"');
    expect(ownerMarkup).toContain(">model-a</button>");
    expect(ownerMarkup).not.toContain(">Change</button>");
  });

  it("renders Timeline page panel overview and event rows", () => {
    const markup = renderToStaticMarkup(
      <TimelinePagePanel
        tokenOverview={{
          totalLabel: "150",
        }}
        scoreUnits={[
          {
            id: "task_update:1",
            symbols: [{ kind: "note", pitches: [{ staffStep: 4 }], duration: "quarter" }],
          },
        ]}
        items={[
          {
            id: "task_update:1",
            title: "Build page",
            taskId: "task_01",
            taskTitle: "Build page",
            kind: "task_update",
            stageLabel: "Task completed",
            occurredAt: "May 13, 2026",
            tone: "success",
            tokenLabel: "100 tokens",
            trace: {
              tone: "success",
              origin: {
                title: "Task source",
                sourceCount: 2,
                snippets: [
                  {
                    id: "msg-1",
                    author: "Ada",
                    body: "Use task-level trace cards.",
                    createdAt: "May 13, 2026",
                    onClick: () => undefined,
                  },
                  {
                    id: "msg-2",
                    author: "Lin",
                    body: "Keep the audit summary compact.",
                    createdAt: "May 13, 2026",
                    onClick: () => undefined,
                  },
                ],
              },
              decisions: [
                { id: "decision-1", title: "Consensus", summary: "Keep task context visible." },
                { id: "decision-2", title: "Task change", summary: "Show the final result." },
                { id: "decision-3", title: "Constraint", summary: "Keep evidence readable." },
                { id: "decision-4", title: "Follow-up", summary: "Hide raw ledger fields." },
              ],
              clarification: {
                title: "Timeline scope",
                summary: "Confirm first release scope.",
                request: "Should filters ship now?",
                status: "resolved",
                answerCount: 4,
                answers: [
                  {
                    id: "msg-3",
                    author: "Lin",
                    body: "Keep filters hidden.",
                    createdAt: "May 13, 2026",
                    onClick: () => undefined,
                  },
                  {
                    id: "msg-4",
                    author: "Ada",
                    body: "Keep the task grouping.",
                    createdAt: "May 13, 2026",
                  },
                  {
                    id: "msg-5",
                    author: "Lin",
                    body: "Keep the score index.",
                    createdAt: "May 13, 2026",
                  },
                  {
                    id: "msg-6",
                    author: "Ada",
                    body: "Keep raw provider events hidden.",
                    createdAt: "May 13, 2026",
                  },
                ],
              },
              contract: {
                goal: "Build a readable audit surface.",
                scope: [
                  "Keep task context visible.",
                  "Show the implementation result.",
                  "Show verification evidence.",
                  "Show promotion evidence.",
                  "Keep long scope lists expandable.",
                  "Avoid nested cards.",
                ],
              },
              result: { summary: "Implemented the page." },
              changes: {
                items: [
                  { status: "added", path: "src/page.tsx" },
                  { status: "deleted", path: "legacy.txt" },
                  {
                    status: "renamed",
                    previousPath: "src/old.tsx",
                    path: "src/new.tsx",
                  },
                  { status: "modified", path: "src/page.test.tsx" },
                  { status: "modified", path: "docs/design/timeline.html" },
                  { status: "modified", path: "docs/design/DESIGN.md" },
                  { status: "added", path: "src/audit.ts" },
                ],
                totalCount: 7,
                truncated: false,
              },
              verification: {
                checks: "skipped",
                skipReasonCode: "no_validation_command_found",
                skipReasonSummary: "No safe validation scripts were found.",
              },
              promotion: {
                status: "promoted",
                commitShortOid: "abc1234",
                reasonCode: "fast_forward",
                summary: "Promoted by fast-forward after checks.",
              },
              links: [
                {
                  id: "worklist:task_01",
                  label: "Open Worklist Task",
                  onClick: () => undefined,
                },
                { id: "repo:src/page.tsx", label: "Open changed file" },
              ],
            },
          },
        ]}
        defaultExpandedItemIds={["task_update:1"]}
      />,
    );

    expect(markup).toContain("timeline-panel");
    expect(markup).not.toContain("Audit trail");
    expect(markup).not.toContain("Follow each task from accepted context");
    expect(markup).toContain("Task traceability");
    expect(markup).toContain("score-staff-engraving");
    expect(markup).toContain("data-score-width");
    expect(markup).toContain("timeline-task-group");
    expect(markup).not.toContain("Project history");
    expect(markup).not.toContain("timeline-overview-head");
    expect(markup).not.toContain("Trace score");
    expect(markup).toContain("timeline-overview-token");
    expect(markup).toContain("Total tokens");
    expect(markup).toContain("150");
    expect(markup).not.toContain("timeline-token-chart");
    expect(markup).not.toContain("timeline-breakdown-card");
    expect(markup).toContain("timeline-event-item");
    expect(markup).toContain("timeline-event-status-icon is-success");
    expect(markup).toContain("lucide-check");
    expect(markup).toContain("is-success");
    expect(markup).toContain("timeline-trace-card is-success");
    expect(markup).toContain("Implemented the page.");
    expect(markup).not.toContain("src/page.tsx");
    expect(markup).toContain("Show 2 source messages");
    expect(markup).not.toContain("Use task-level trace cards.");
    expect(markup).toContain("Accepted Context");
    expect(markup).toContain("scope-chip is-neutral");
    expect(markup).toContain("Consensus");
    expect(markup).not.toContain("Hide raw ledger fields.");
    expect(markup).toContain("Show 1 more context item");
    expect(markup).toContain("Clarification");
    expect(markup).toContain("Timeline scope");
    expect(markup).toContain("resolved");
    expect(markup).toContain("4 answers");
    expect(markup).toContain("timeline-trace-snippet-button");
    expect(markup).not.toContain("Keep raw provider events hidden.");
    expect(markup).toContain("Show 1 more answer");
    expect(markup).not.toContain("legacy.txt");
    expect(markup).not.toContain("src/old.tsx -&gt; src/new.tsx");
    expect(markup).toContain("Show 3 more scope items");
    expect(markup).toContain("Show 7 file changes");
    expect(markup).toContain("No safe validation scripts were found.");
    expect(markup).toContain("Promoted by fast-forward after checks.");
    expect(markup).toContain(">skipped</span>");
    expect(markup).toContain(">promoted</span>");
    expect(markup).not.toContain("no_validation_command_found");
    expect(markup).not.toContain("fast_forward");
    expect(markup).not.toContain("abc1234");
    expect(markup).toContain("Open Worklist Task");
    expect(markup).not.toContain("Open changed file");
    expect(markup).not.toContain("task_01");
    expect(markup).not.toContain("Scope truncated.");
    expect(markup).not.toContain("docs/design/DESIGN.md");
    expect(markup.match(/1 record/g)).toHaveLength(1);
    expect(markup).not.toContain("timeline-filter-button");
    expect(markup).not.toContain("timeline-event-details");
    expect(markup).not.toContain(">Completed</");
    expect(markup).toContain("Task completed");
    expect(markup).toContain("Build page");
    expect(markup).toContain("timeline-trace-path");
    expect(markup).toContain("100 tokens");
  });

  it("renders the chat composer reference upload as an icon-only control", () => {
    const markup = renderToStaticMarkup(
      <Composer
        value="@Ada please review"
        mentionOptions={[{ id: "ada", label: "Ada" }]}
        onValueChange={() => undefined}
        onComposerSubmit={() => undefined}
        onFileUpload={() => undefined}
      />,
    );

    expect(markup).toContain("composer-input-shell");
    expect(markup).toContain("composer-tools");
    expect(markup).toContain("composer-mention-button");
    expect(markup).toContain("composer-upload-button");
    expect(markup).toContain("mention-input");
    expect(markup).toContain("mention-input-editor");
    expect(markup).toContain('aria-label="Mention people"');
    expect(markup).toContain('aria-label="Upload image"');
    expect(markup).toContain('aria-label="Upload file"');
    expect(markup).toContain('accept="image/*"');
    expect(markup).toContain('aria-label="Send message"');
    expect(markup).not.toContain(">Upload</span>");
  });

  it("renders reference message attachments without API state", () => {
    const markup = renderToStaticMarkup(
      <ReferenceMessageAttachment
        name="mockup.png"
        category="image"
        imageUrl="/viewer/assets?path=docs%2Freference%2Fimages%2Fmockup.png&variant=thumbnail&v=blob123"
      />,
    );

    expect(markup).toContain("reference-message-card is-image");
    expect(markup).toContain("reference-message-image");
    expect(markup).toContain("mockup.png");
    expect(markup).not.toContain("image/png");
  });

  it("exports design tokens aligned with the design reference", () => {
    expect(tuttiDesignTokens.color.action).toBe("#00CE8C");
    expect(tuttiDesignTokens.color.overlay).toBe("rgba(17, 24, 39, 0.28)");
    expect(tuttiDesignTokens.radius.panel).toBe("14px");
    expect(tuttiDesignTokens.radius.chatItem).toBe("8px");
    expect(tuttiDesignTokens.spacing.sidebarWidth).toBe("82px");
  });
});
