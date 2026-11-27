import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { createRelayProjectRef } from "@tutti/shared/ids";
import { LocalConsoleFeishuConnectionDialog, LocalConsoleProviderSelector } from "@tutti/ui";
import { LocalProjectActions } from "./LocalConsolePageView.js";

import {
  FeishuProjectPageView,
  HomepagePageView,
  LoginPageView,
  LocalConsolePageView,
  ProjectCenterPageView,
  WorkspaceArtifactsPageView,
  WorkspaceChatPageView,
  WorkspaceReferencesPageView,
  WorkspaceSettingsPageView,
  WorkspaceSkillsPageView,
  WorkspaceTimelinePageView,
  WorkspaceWorklistPageView,
} from "./index.js";

const alexAvatar = { kind: "initials" as const, initials: "AL", color: "blue" as const };
const adaAvatar = { kind: "initials" as const, initials: "AD", color: "green" as const };

describe("Phase 4.5 page views", () => {
  it.each([
    { kind: "feishu" as const, status: "online" as const, primary: "Connect", secondary: ["Stop"] },
    {
      kind: "standalone" as const,
      status: "online" as const,
      primary: "Open",
      secondary: ["Invite", "Stop"],
    },
    {
      kind: "standalone" as const,
      status: "stopped" as const,
      primary: "Start project",
      secondary: ["Use Tenso credit"],
    },
  ])(
    "keeps $primary on the Studio row without duplicating it in inline details",
    ({ kind, status, primary, secondary }) => {
      const props = {
        project: {
          project_id: "prj_inline",
          surface_profile: { kind, version: 1 as const },
          display_name: "Example",
          workspace_path: "/workspace/example",
          status,
          provider_status: "configured" as const,
          relay_project_ref: createRelayProjectRef(),
          open_url: "https://tutti.example/projects?open=example",
        },
        pending: false,
        onLaunch: vi.fn(),
        onOpen: vi.fn(),
        onCopyInvite: vi.fn(),
        onConnectFeishu: vi.fn(),
        onStop: vi.fn(),
        onAuthorize: vi.fn(),
      };
      const originalConsole = renderToStaticMarkup(<LocalProjectActions {...props} />);
      const inline = renderToStaticMarkup(<LocalProjectActions {...props} showPrimary={false} />);
      expect(originalConsole).toContain(primary);
      expect(inline).not.toContain(primary);
      for (const label of secondary) expect(inline).toContain(label);
      if (kind === "feishu") expect(inline).not.toContain("Invite");
    },
  );
  it.each([undefined, "prj_existing"])(
    "offers Tenso or a custom endpoint, without product grades (%s)",
    (existingProjectId) => {
      const markup = renderToStaticMarkup(
        <LocalConsoleProviderSelector
          value="managed"
          onValueChange={vi.fn()}
          tuttiLogo={<span>Tenso</span>}
          customIcon={<span>Custom</span>}
          customDisabled={existingProjectId !== undefined}
        />,
      );
      expect(markup).toContain("Tenso credit");
      expect(markup).toContain("Custom endpoint");
      expect(markup).not.toMatch(/Light|High|Max|Tenso tier/);
      const inputs = markup.match(/<input\b[^>]*>/gu)!;
      expect(inputs).toHaveLength(2);
      expect(inputs.find((input) => input.includes('value="managed"'))).toContain('checked=""');
      expect(inputs.find((input) => input.includes('value="byok"'))!.includes('disabled=""')).toBe(
        existingProjectId !== undefined,
      );
      expect(markup).not.toContain('type="password"');
    },
  );
  it("renders a bounded Feishu project entry without Standalone workspace navigation", () => {
    const state = {
      kind: "ready" as const,
      projectName: "Launch Room",
      accountName: "Ada",
      membershipLabel: "member" as const,
      hostVersion: "0.1.103",
      activeTab: "project" as const,
      refreshing: false,
      projectStatus: {
        state: "idle" as const,
        label: "Idle",
        summary: "No project activity is running.",
        tone: "neutral" as const,
      },
      scratchpad: {
        title: "Launch scope",
        summary: "The team agreed on the first release scope.",
        submitAvailable: false,
        sections: [
          {
            id: "confirmed",
            label: "CONFIRMED",
            rows: [{ kind: "confirmed" as const, text: "The first release stays read-only." }],
          },
        ],
      },
      worklist: {
        taskCount: 3,
        modules: [
          {
            label: "Launch",
            rows: [
              { id: "task-a", title: "Prepare release", status: "todo" as const },
              { id: "task-b", title: "Verify build", status: "running" as const },
              { id: "task-c", title: "Publish", status: "done" as const },
            ],
          },
        ],
      },
      artifacts: { status: "not_declared" as const },
    };
    const projectMarkup = renderToStaticMarkup(
      <FeishuProjectPageView
        state={state}
        onRetry={vi.fn()}
        onBrandClick={vi.fn()}
        onSelectTab={vi.fn()}
        onSelectTask={vi.fn()}
      />,
    );
    const workMarkup = renderToStaticMarkup(
      <FeishuProjectPageView
        state={{ ...state, activeTab: "work" }}
        onRetry={vi.fn()}
        onBrandClick={vi.fn()}
        onSelectTab={vi.fn()}
        onSelectTask={vi.fn()}
      />,
    );
    const artifactsMarkup = renderToStaticMarkup(
      <FeishuProjectPageView
        state={{
          ...state,
          activeTab: "artifacts",
          artifacts: {
            status: "declared",
            title: "Launch review",
            previewStatus: "ready",
            previewUrl: "https://fixture.preview.tenso.work/__tutti_preview_bootstrap",
          },
        }}
        onRetry={vi.fn()}
        onBrandClick={vi.fn()}
        onSelectTab={vi.fn()}
        onSelectTask={vi.fn()}
        onOpenInBrowser={vi.fn()}
      />,
    );

    for (const markup of [projectMarkup, workMarkup, artifactsMarkup]) {
      expect(markup).not.toContain("Launch Room");
      expect(markup).not.toContain("embedded-project-identity");
      expect(markup).toContain("Refresh project");
    }
    expect(projectMarkup).not.toContain("Open in browser");
    expect(projectMarkup).not.toContain("Ada · Member");
    expect(projectMarkup).not.toContain("Project status");
    expect(projectMarkup).not.toContain(">Idle<");
    expect(projectMarkup).toContain("More options");
    for (const label of ["Project", "Tasks", "Artifacts", "Timeline"])
      expect(projectMarkup).toContain(`>${label}<`);
    expect(projectMarkup).not.toContain(">Skills<");
    expect(projectMarkup).not.toContain("References");
    expect(projectMarkup).toContain("Launch scope");
    expect(workMarkup).toContain("Prepare release");
    expect(workMarkup).not.toContain("Selected task details");
    expect(projectMarkup).not.toContain("Joined projects");
    expect(projectMarkup).not.toContain("Chat");
    expect(projectMarkup).toContain(">Run<");
    expect(workMarkup).not.toContain("Retry");
    expect(artifactsMarkup).toContain("Open in browser");
    expect(artifactsMarkup).toContain("Launch review artifact preview");
    expect(artifactsMarkup).toContain("is-phone-preview");
    expect(artifactsMarkup).not.toContain('aria-label="Preview size"');
    expect(artifactsMarkup).not.toContain("Restart");
    expect(artifactsMarkup).not.toContain("Stop");

    const browserFallbackMarkup = renderToStaticMarkup(
      <FeishuProjectPageView
        state={{ ...state, activeTab: "artifacts" }}
        onRetry={vi.fn()}
        onBrandClick={vi.fn()}
        onSelectTab={vi.fn()}
        onSelectTask={vi.fn()}
        onOpenInBrowser={vi.fn()}
        browserOpenUrl="https://tenso.work/feishu?project=fixture&lk_jump_to_browser=true"
      />,
    );
    expect(browserFallbackMarkup).toContain('target="_blank"');
    expect(browserFallbackMarkup).toContain('rel="noopener noreferrer"');
    expect(browserFallbackMarkup).toContain("lk_jump_to_browser=true");
  });

  it("renders Feishu Scratchpad, clarification, and approval actions without Chat chrome", () => {
    const markup = renderToStaticMarkup(
      <FeishuProjectPageView
        state={{
          kind: "ready",
          projectName: "Launch Room",
          accountName: "Ada",
          membershipLabel: "owner",
          hostVersion: "0.1.103",
          activeTab: "project",
          refreshing: false,
          projectStatus: {
            state: "pending",
            label: "Needs input",
            summary: "The current task needs project input.",
            tone: "warning",
          },
          scratchpad: {
            title: "Launch scope",
            summary: "The launch scope is ready.",
            submitAvailable: true,
            sections: [],
          },
          activeClarification: {
            threadId: "clar_thread_example",
            roundId: "clar_round_example",
            cardMessageId: "msg_example",
            title: "Choose the launch environment",
            summary: "Tenso needs one deployment target.",
            request: "Which environment should be used?",
            ownerLabel: "Task-bound clarification",
            status: "writable",
          },
          clarificationMessages: [
            {
              id: "msg_reply",
              messageKind: "user_text",
              author: "Ada",
              body: "Use staging.",
              createdAt: "2026-08-31T10:00:00.000Z",
              time: "10:00",
              avatarKind: "member",
              avatar: adaAvatar,
              online: false,
            },
          ],
          roundDraft: "",
          activeApproval: {
            approvalId: "approval_example",
            title: "Approve the deployment check",
            summary: "This command needs approval.",
            requestedAt: "2026-08-31T10:01:00.000Z",
            status: "pending",
            statusLabel: "needs approval",
            decisions: [
              { decisionId: "allow-once", label: "Allow once", tone: "primary" },
              { decisionId: "deny", label: "Deny", tone: "danger" },
            ],
          },
          worklist: { taskCount: 0, modules: [] },
          artifacts: { status: "not_declared" },
        }}
        onRetry={vi.fn()}
        onBrandClick={vi.fn()}
        onSelectTab={vi.fn()}
        onSelectTask={vi.fn()}
        onSubmitScratchpad={vi.fn()}
        onRoundDraftChange={vi.fn()}
        onSendRoundMessage={vi.fn()}
        onSubmitRound={vi.fn()}
        onDecideApproval={vi.fn()}
      />,
    );

    expect(markup).toContain("Review required input");
    expect(markup).not.toContain("Choose the launch environment");
    expect(markup).not.toContain("Approve the deployment check");
    expect(markup).toContain(">Run<");
    expect(markup).not.toContain("Workspace navigation");
    expect(markup).not.toContain("Joined projects");
  });

  it("renders bounded Feishu diagnostics on the recoverable error surface", () => {
    const markup = renderToStaticMarkup(
      <FeishuProjectPageView
        state={{
          kind: "error",
          message: "Check your Feishu connection and try again.",
          diagnosticId: `fdiag_${"a".repeat(32)}`,
          webRelease: "e3-diagnostics-1",
          stage: "scratchpad",
          errorKind: "response_parse_error",
          httpStatus: 200,
          reasonCode: "invalid_json_response",
          platformStage: "conversation_membership",
          platformCode: 99,
        }}
        onRetry={vi.fn()}
        onBrandClick={vi.fn()}
        onSelectTab={vi.fn()}
        onSelectTask={vi.fn()}
      />,
    );

    expect(markup).toContain("Feishu diagnostic details");
    expect(markup).toContain(`fdiag_${"a".repeat(32)}`);
    expect(markup).toContain("e3-diagnostics-1");
    expect(markup).toContain("scratchpad");
    expect(markup).toContain("response_parse_error");
    expect(markup).toContain("invalid_json_response");
    expect(markup).toContain("conversation_membership");
    expect(markup).toContain("99");
  });

  it("renders the anonymous homepage with a desktop motion stage and auth rail", () => {
    const markup = renderToStaticMarkup(
      <HomepagePageView
        phase="identity"
        form={{ email: "", displayName: "", code: "" }}
        pending={false}
        error={null}
        submitDisabled={true}
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        onBrandClick={vi.fn()}
      />,
    );

    expect(markup).toContain("homepage-entry-page");
    expect(markup).toContain("has-dot-background");
    expect(markup).not.toContain("product-page-decor");
    expect(markup).toContain("homepage-entry-visual-column");
    expect(markup).toContain("homepage-motion-frame");
    expect(markup).toContain("homepage-entry-auth-rail");
    expect(markup).toContain("homepage-entry-auth-footnote");
    expect(markup).toContain("homepage-entry-mobile-footnote");
    expect(markup).toContain("Documentation");
    expect(markup).toContain("Download for macOS");
    expect(markup).toContain('href="https://how.tenso.work"');
    expect(markup).toContain('target="_blank"');
    expect(markup).toContain('rel="noopener noreferrer"');
    expect(markup).toContain("product-entry-auth-form");
    expect(markup).toContain("homepage-entry-mobile");
    expect(markup).toContain("entry-card auth-card");
    expect(markup).not.toContain("motion-player-title");
    expect(markup).not.toContain("motion-progress");
  });

  it("renders Local Console as a project list with refresh before the named create action", () => {
    const markup = renderToStaticMarkup(
      <LocalConsolePageView
        version="0.1.75"
        accountName="Alex"
        projectCenterHref="https://tenso.work/projects"
        form={{
          workspacePath: "/workspace/site",
          folderMode: "existing" as const,
          parentDirectory: "",
          displayName: "site",
          description: "",
          baseUrl: "",
          apiKey: "",
          model: "",
          surface: "standalone",
          accessMode: "byok",
        }}
        models={[]}
        projects={[]}
        projectsLoading={false}
        sessionLoading={false}
        sessionError={null}
        createOpen={false}
        createStep="project"
        modelDiscoveryPending={false}
        launchPending={false}
        projectActionPending={null}
        signOutPending={false}
        feishuConnection={null}
        packageUpdateAction={{
          label: "Restart and Update",
          disabled: true,
          description: "Wait for active project work or questions to finish.",
        }}
        onChange={vi.fn()}
        onCreateOpenChange={vi.fn()}
        onCreateSubmit={vi.fn()}
        onCreateBack={vi.fn()}
        onChooseFolder={vi.fn()}
        onDiscoverModels={vi.fn()}
        onRefresh={vi.fn()}
        onLaunchExisting={vi.fn()}
        onOpenProject={vi.fn()}
        onCopyInvite={vi.fn()}
        onConnectFeishu={vi.fn()}
        onFeishuConnectionOpenChange={vi.fn()}
        onCopyFeishuCommand={vi.fn()}
        onStopProject={vi.fn()}
        onPackageUpdate={vi.fn()}
        onSignOut={vi.fn()}
      />,
    );

    expect(markup).toContain("project-center-card");
    expect(markup).toContain("Alex");
    expect(markup).toContain("Sign out");
    expect(markup).toContain('aria-label="Refresh projects"');
    expect(markup).toContain("New project");
    expect(markup).toContain("Restart and Update");
    expect(markup).toContain("tooltip-trigger is-bottom");
    expect(markup).toContain('role="tooltip"');
    expect(markup).toContain('tabindex="0"');
    expect(markup).toContain("Wait for active project work or questions to finish.");
    expect(markup).toContain('class="local-console-version"');
    expect(markup).toContain('aria-label="Tenso version 0.1.75"');
    expect(markup).toContain("Tenso 0.1.75");
    expect(markup).not.toContain("form-note");
    expect(markup.indexOf("Restart and Update")).toBeLessThan(
      markup.indexOf('aria-label="Refresh projects"'),
    );
    expect(markup.indexOf('aria-label="Refresh projects"')).toBeLessThan(
      markup.indexOf("New project"),
    );
    expect(markup).not.toContain("local-console-create-card");
    expect(markup).not.toContain("New folder");
    expect(markup).not.toContain("This machine");
    expect(markup).not.toContain(
      "Choose an existing folder, verify its Provider, and start the project Host.",
    );
    expect(markup).not.toContain("Use an existing folder to launch a Tenso project.");
    expect(markup).not.toContain("https://api.openai.com");
    expect(markup).not.toContain("gpt-5.5");
    expect(markup.match(/product-card/g)).toHaveLength(1);
  });

  it("renders clear project and Provider guidance in the create flow", () => {
    const sharedProps = {
      accountName: "Alex",
      projectCenterHref: "https://tenso.work/projects",
      form: {
        workspacePath: "/workspace/site",
        folderMode: "existing" as const,
        parentDirectory: "",
        displayName: "site",
        description: "",
        baseUrl: "",
        apiKey: "",
        model: "",
        surface: "standalone" as const,
        accessMode: "byok" as const,
      },
      models: [],
      projects: [],
      projectsLoading: false,
      sessionLoading: false,
      sessionError: null,
      createOpen: true,
      modelDiscoveryPending: false,
      launchPending: false,
      projectActionPending: null,
      signOutPending: false,
      feishuConnection: null,
      onChange: vi.fn(),
      onCreateOpenChange: vi.fn(),
      onCreateSubmit: vi.fn(),
      onCreateBack: vi.fn(),
      onChooseFolder: vi.fn(),
      onDiscoverModels: vi.fn(),
      onRefresh: vi.fn(),
      onLaunchExisting: vi.fn(),
      onOpenProject: vi.fn(),
      onCopyInvite: vi.fn(),
      onConnectFeishu: vi.fn(),
      onFeishuConnectionOpenChange: vi.fn(),
      onCopyFeishuCommand: vi.fn(),
      onStopProject: vi.fn(),
      onPackageUpdate: vi.fn(),
      onSignOut: vi.fn(),
    };
    const detailsMarkup = renderToStaticMarkup(
      <LocalConsolePageView
        {...sharedProps}
        form={{ ...sharedProps.form, folderMode: "new", workspacePath: "" }}
        createStep="project"
      />,
    );
    const folderMarkup = renderToStaticMarkup(
      <LocalConsolePageView {...sharedProps} createStep="project" />,
    );
    const providerMarkup = renderToStaticMarkup(
      <LocalConsolePageView {...sharedProps} createStep="provider" />,
    );
    const surfaceMarkup = renderToStaticMarkup(
      <LocalConsolePageView {...sharedProps} createStep="surface" />,
    );
    const modelMarkup = renderToStaticMarkup(
      <LocalConsolePageView {...sharedProps} createStep="model" />,
    );

    expect(folderMarkup).toContain("Existing project folder");
    expect(folderMarkup).toContain("using the files already there");
    expect(detailsMarkup).toContain("What would you like to make?");
    expect(detailsMarkup).toContain("Change location");
    expect(detailsMarkup).toContain("~/Tenso");
    expect(detailsMarkup).toContain("Use an existing project folder");
    expect(detailsMarkup).toContain("Add a description (optional)");
    expect(detailsMarkup).not.toContain("Collaboration surface");
    expect(surfaceMarkup).toContain("Step 2 of 4");
    expect(surfaceMarkup).toContain("Where will this project be used?");
    expect(surfaceMarkup).toContain("product-choice-cards");
    expect(surfaceMarkup).toContain("Tenso Workspace");
    expect(surfaceMarkup).toContain("Feishu");
    expect(surfaceMarkup).toContain("Collaborate in Tenso&#x27;s own workspace");
    expect(surfaceMarkup).toContain("Collaborate in your Feishu group");
    expect(surfaceMarkup).toContain("Continue");
    expect(providerMarkup).toContain("product-choice-cards");
    expect(providerMarkup).toContain("Use Tenso credit for this project");
    expect(providerMarkup).toContain("Use your own API key and model");
    expect(providerMarkup).not.toContain('type="password"');
    expect(modelMarkup).toContain("Step 4 of 4");
    expect(modelMarkup).toContain("OpenAI Responses API");
    expect(modelMarkup).toContain("Credentials stay on this computer.");
    expect(modelMarkup).toContain(
      'href="https://how.tenso.work/start/create-a-project#choose-model-access"',
    );
    expect(modelMarkup).toContain('target="_blank"');
    expect(modelMarkup).toContain("inline-help-link");
  });

  it("renders the model step with one continuous project list and hides unavailable records", () => {
    const markup = renderToStaticMarkup(
      <LocalConsolePageView
        accountName="Alex"
        projectCenterHref="https://tenso.work/projects"
        form={{
          workspacePath: "/workspace/site",
          folderMode: "existing" as const,
          parentDirectory: "",
          displayName: "Website MVP",
          description: "A small website.",
          baseUrl: "https://provider.example/v1",
          apiKey: "local-secret",
          model: "",
          surface: "standalone",
          accessMode: "byok",
        }}
        models={["model-a", "model-b"]}
        projects={[
          {
            project_id: "prj_available_older",
            surface_profile: { kind: "standalone", version: 1 },
            display_name: "Available older",
            workspace_path: "/workspace/older",
            status: "online",
            provider_status: "configured",
            provider_model: "gpt-5.5",
            activity_at: "2026-07-26T09:00:00.000Z",
            open_url: "https://tutti.example/projects?open=older",
            created_at: "2026-07-24T09:00:00.000Z",
          },
          {
            project_id: "prj_unavailable",
            surface_profile: { kind: "standalone", version: 1 },
            display_name: "Unavailable project",
            workspace_path: "/workspace/missing",
            status: "workspace-missing",
            provider_status: "configured",
            provider_model: "gpt-5.5",
          },
          {
            project_id: "prj_resumable",
            surface_profile: { kind: "standalone", version: 1 },
            display_name: "Resumable project",
            workspace_path: "/workspace/resumable",
            status: "stopped",
            provider_status: "configured",
            provider_model: "gpt-5.5",
            activity_at: "2026-07-27T08:00:00.000Z",
          },
          {
            project_id: "prj_available_newer",
            surface_profile: { kind: "standalone", version: 1 },
            display_name: "Available newer",
            workspace_path: "/workspace/newer",
            status: "reconnecting",
            provider_status: "configured",
            provider_model: "gpt-5.5",
            host_version: "0.1.33",
            update_required: true,
            activity_at: "2026-07-27T10:00:00.000Z",
            open_url: "https://tutti.example/projects?open=newer",
            created_at: "2026-07-27T10:00:00.000Z",
          },
        ]}
        projectsLoading={false}
        sessionLoading={false}
        sessionError={null}
        createOpen={true}
        createStep="model"
        onDiscoverModels={vi.fn()}
        modelDiscoveryPending={false}
        launchPending={false}
        projectActionPending={null}
        signOutPending={false}
        feishuConnection={null}
        onChange={vi.fn()}
        onCreateOpenChange={vi.fn()}
        onCreateSubmit={vi.fn()}
        onCreateBack={vi.fn()}
        onChooseFolder={vi.fn()}
        onRefresh={vi.fn()}
        onLaunchExisting={vi.fn()}
        onOpenProject={vi.fn()}
        onCopyInvite={vi.fn()}
        onConnectFeishu={vi.fn()}
        onFeishuConnectionOpenChange={vi.fn()}
        onCopyFeishuCommand={vi.fn()}
        onStopProject={vi.fn()}
        onPackageUpdate={vi.fn()}
        onSignOut={vi.fn()}
      />,
    );

    expect(markup).toContain("local-console-create-card");
    expect(markup).toContain("Step 4 of 4");
    expect(markup).toContain("Model");
    expect(markup).toContain('role="combobox"');
    expect(markup).toContain('aria-autocomplete="list"');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).not.toContain("<datalist");
    expect(markup).toContain("Launch and continue");
    expect(markup).not.toContain(">Reconnecting<");
    expect(markup).not.toContain(">Online<");
    expect(markup).not.toContain(">Stopped<");
    expect(markup).toContain("gpt-5.5");
    expect(markup).not.toContain(">Update</span>");
    expect(markup).not.toContain("Host update available");
    expect(markup).toContain("Jul 27, 2026");
    expect(markup).toContain("local-console-project-metadata");
    expect(markup).toContain("local-console-project-date");
    expect(markup).toContain('class="local-console-project-path"');
    expect(markup).toContain("local-console-provider-model");
    expect(markup).toContain("local-console-project-path-prefix");
    expect(markup).toContain("local-console-project-path-name");
    expect(markup).toContain("lucide-arrow-right");
    expect(markup).toContain("project-list-surface");
    expect(markup).toContain("project-list-status-icon is-connecting");
    expect(markup).toContain("project-list-status-icon is-stopped");
    expect(markup).toContain("local-console-project-row is-inactive");
    expect(markup).not.toContain("project-list-section");
    expect(markup).not.toContain("Ready to resume");
    expect(markup).not.toContain("Unavailable project");
    expect(markup).not.toContain("Update available</small>");
    expect(markup.indexOf("Available newer")).toBeLessThan(markup.indexOf("Available older"));
    expect(markup.indexOf("Available older")).toBeLessThan(markup.indexOf("Resumable project"));
  });

  it("keeps a running Feishu project on the machine-management surface", () => {
    const markup = renderToStaticMarkup(
      <LocalConsolePageView
        accountName="Alex"
        projectCenterHref="https://tenso.work/projects"
        form={{
          workspacePath: "/workspace/feishu-project",
          folderMode: "existing" as const,
          parentDirectory: "",
          displayName: "Feishu project",
          description: "",
          baseUrl: "",
          apiKey: "",
          model: "",
          surface: "feishu",
          accessMode: "byok",
        }}
        models={[]}
        projects={[
          {
            project_id: "prj_feishu",
            surface_profile: { kind: "feishu", version: 1 },
            display_name: "Feishu project",
            workspace_path: "/workspace/feishu-project",
            status: "online",
            provider_status: "configured",
            provider_model: "gpt-5.5",
            created_at: "2026-08-26T00:00:00.000Z",
          },
        ]}
        projectsLoading={false}
        sessionLoading={false}
        sessionError={null}
        createOpen={false}
        createStep="project"
        modelDiscoveryPending={false}
        launchPending={false}
        projectActionPending={null}
        signOutPending={false}
        feishuConnection={{
          projectName: "Feishu project",
          state: "pairing_required",
          command: "/tenso connect ABCDEFGHJKLMNPQRSTUV",
        }}
        onDiscoverModels={vi.fn()}
        onChange={vi.fn()}
        onCreateOpenChange={vi.fn()}
        onCreateSubmit={vi.fn()}
        onCreateBack={vi.fn()}
        onChooseFolder={vi.fn()}
        onRefresh={vi.fn()}
        onLaunchExisting={vi.fn()}
        onOpenProject={vi.fn()}
        onCopyInvite={vi.fn()}
        onConnectFeishu={vi.fn()}
        onFeishuConnectionOpenChange={vi.fn()}
        onCopyFeishuCommand={vi.fn()}
        onStopProject={vi.fn()}
        onPackageUpdate={vi.fn()}
        onSignOut={vi.fn()}
      />,
    );

    expect(markup).toContain("Feishu project");
    expect(markup).toContain("local-console-project-surface");
    expect(markup).toContain(">Feishu<");
    expect(markup).toContain(">Connect<");
    expect(markup).toContain(">Stop<");
    expect(markup).toContain("Connect Feishu");
    expect(markup).not.toContain("/tenso connect ABCDEFGHJKLMNPQRSTUV");
    expect(markup).not.toContain(">Open<");
    expect(markup).not.toContain(">Invite<");
    expect(markup).not.toContain(">Start project<");
  });

  it("does not render an old Feishu command for connected or unrecoverable states", () => {
    const connected = renderToStaticMarkup(
      <LocalConsoleFeishuConnectionDialog
        open
        onOpenChange={vi.fn()}
        projectName="Feishu project"
        state="connected"
        command="/tenso connect SHOULD-NOT-RENDER"
      />,
    );
    const unrecoverable = renderToStaticMarkup(
      <LocalConsoleFeishuConnectionDialog
        open
        onOpenChange={vi.fn()}
        projectName="Feishu project"
        state="not_recoverable"
        command="/tenso connect SHOULD-NOT-RENDER"
      />,
    );

    expect(connected).toContain("connected to its Feishu project group");
    expect(connected).not.toContain("SHOULD-NOT-RENDER");
    expect(unrecoverable).toContain("Stop and Resume this project");
    expect(unrecoverable).not.toContain("SHOULD-NOT-RENDER");
  });

  it("renders standalone login through the shared Homepage auth entry structure", () => {
    const markup = renderToStaticMarkup(
      <LoginPageView
        phase="identity"
        form={{ email: "", displayName: "", code: "" }}
        pending={false}
        error={null}
        submitDisabled={true}
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        onBrandClick={vi.fn()}
      />,
    );

    expect(markup).toContain("homepage-entry-page");
    expect(markup).toContain("has-dot-background");
    expect(markup).not.toContain("product-page-decor");
    expect(markup).toContain("homepage-entry-visual-column");
    expect(markup).toContain("homepage-motion-frame");
    expect(markup).toContain("homepage-entry-auth-rail");
    expect(markup).toContain("product-entry-auth-form");
    expect(markup).toContain("homepage-entry-mobile");
    expect(markup).toContain("entry-card auth-card");
    expect(markup).toContain("Email");
    expect(markup).not.toContain("Display name");
    expect(markup).not.toContain("avatar-customizer");
    expect(markup).not.toContain("audio-lines");
    expect(markup).not.toContain("workspace-shell");
  });

  it("renders profile completion as a display-name auth card", () => {
    const markup = renderToStaticMarkup(
      <LoginPageView
        phase="profile"
        form={{ email: "", displayName: "", code: "" }}
        pending={false}
        error={null}
        submitDisabled={true}
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        onBrandClick={vi.fn()}
      />,
    );

    expect(markup).toContain("Choose display name");
    expect(markup).toContain("Display name");
    expect(markup).toContain('placeholder="Your name"');
    expect(markup).not.toContain("This name cannot be changed yet.");
    expect(markup).not.toContain("Shawn Fey");
    expect(markup).not.toContain("Code");
  });

  it("renders login verification as an email code step without a sample numeric code", () => {
    const markup = renderToStaticMarkup(
      <LoginPageView
        phase="code"
        form={{ email: "alex@example.test", displayName: "", code: "" }}
        pending={false}
        error={null}
        submitDisabled={true}
        challengeEmailHint="a***@example.test"
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        onBrandClick={vi.fn()}
      />,
    );

    expect(markup).toContain("Email verification code");
    expect(markup).toContain("Enter your email verification code.");
    expect(markup).not.toContain("a***@example.test");
    expect(markup).toContain('placeholder="Enter email code"');
    expect(markup).toContain("Verify email code");
    expect(markup).not.toContain("123456");
  });

  it("renders Project Center with shared project scopes instead of workspace chrome", () => {
    const relayProjectRef = createRelayProjectRef();
    const unknownProjectRef = createRelayProjectRef();
    const offlineProjectRef = createRelayProjectRef();
    const markup = renderToStaticMarkup(
      <ProjectCenterPageView
        account={{ displayName: "Alex" }}
        projects={[
          {
            relayProjectRef,
            displayName: "Launch Room",
            hostStatus: "online",
            membershipLabel: "Owner",
            lastOpenedLabel: "May 19, 10:00",
            canOpen: true,
          },
          {
            relayProjectRef: unknownProjectRef,
            displayName: "Unknown Room",
            hostStatus: "unknown",
            membershipLabel: "Member",
            lastOpenedLabel: "May 18, 10:00",
            canOpen: false,
          },
          {
            relayProjectRef: offlineProjectRef,
            displayName: "Offline Room",
            hostStatus: "offline",
            membershipLabel: "Member",
            lastOpenedLabel: "May 18, 09:00",
            canOpen: false,
          },
        ]}
        loading={false}
        error={null}
        openPending={false}
        logoutPending={false}
        joinLinkForm={{
          value: "",
          error: null,
          onChange: vi.fn(),
          onSubmit: vi.fn(),
        }}
        joinOpen={false}
        localScopeHref="tenso://projects"
        localHandoffOpen
        localHandoffStatus="opening"
        localHandoffRetryHref="tenso://projects"
        onJoinOpenChange={vi.fn()}
        onLocalHandoffOpenChange={vi.fn()}
        onLocalScopeSelect={vi.fn()}
        onCopyLaunchCommand={vi.fn()}
        onBrandClick={vi.fn()}
        onLogout={vi.fn()}
        onOpenProject={vi.fn()}
      />,
    );

    expect(markup).toContain("project-studio");
    expect(markup).not.toContain("product-page-decor");
    expect(markup).not.toContain("studio-filters");
    expect(markup).toContain("studio-toolbar");
    expect(markup).toContain("studio-heading-actions");
    expect(markup).toContain("project-local-handoff-dialog-card");
    expect(markup).toContain("Your projects");
    expect(markup).toContain("This computer");
    expect(markup).toContain('href="tenso://projects"');
    expect(markup).toContain("npm install -g @xfey/tenso &amp;&amp; tenso");
    expect(markup).not.toContain("@latest");
    expect(markup).toContain("Opening Tenso…");
    expect(markup).toContain(
      "Open Tenso when prompted. Allow this page to connect to your local network if your browser asks.",
    );
    expect(markup).toContain("Install and start in your terminal");
    expect(markup).toContain("project-launch-command-prompt");
    expect(markup.match(/project-launch-command-prompt/gu)).toHaveLength(1);
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain("studio-projects");
    expect(markup).toContain("studio-project-row");
    expect(markup).not.toContain("studio-details");
    expect(markup).not.toContain("studio-project-item is-selected");
    expect(markup).toContain("project-list-status-icon is-online");
    expect(markup).not.toContain("project-list-status-icon is-unknown");
    expect(markup).not.toContain("project-list-status-icon is-offline");
    expect(markup).toContain("Currently unavailable");
    expect(markup).toContain("(2)");
    expect(markup).not.toContain("Host online");
    expect(markup).not.toContain("Host offline");
    expect(markup).not.toContain("Unknown Room");
    expect(markup).not.toContain("Offline Room");
    expect(markup).not.toContain("project-list-disclosure");
    expect(markup).toContain("product-card");
    expect(markup).not.toContain("workspace-shell");
  });

  it("renders Project Center empty state beneath the shared scope toolbar", () => {
    const markup = renderToStaticMarkup(
      <ProjectCenterPageView
        account={{ displayName: "Alex" }}
        projects={[]}
        loading={false}
        error={null}
        openPending={false}
        logoutPending={false}
        joinLinkForm={{
          value: "",
          error: null,
          onChange: vi.fn(),
          onSubmit: vi.fn(),
        }}
        joinOpen={false}
        localScopeHref="tenso://projects"
        localHandoffOpen={false}
        localHandoffStatus="opening"
        localHandoffRetryHref="tenso://projects"
        onJoinOpenChange={vi.fn()}
        onLocalHandoffOpenChange={vi.fn()}
        onLocalScopeSelect={vi.fn()}
        onCopyLaunchCommand={vi.fn()}
        onBrandClick={vi.fn()}
        onLogout={vi.fn()}
        onOpenProject={vi.fn()}
      />,
    );

    expect(markup).toContain("project-studio");
    expect(markup).not.toContain("product-page-decor");
    expect(markup).not.toContain("studio-filters");
    expect(markup).toContain("studio-toolbar");
    expect(markup).not.toContain("product-card");
    expect(markup).toContain("Join project");
    expect(markup).toContain("studio-projects");
    expect(markup).toContain("empty-state");
    expect(markup).toContain("No projects yet.");
    expect(markup).not.toContain("project-list-row is-active");
    expect(markup).not.toContain("workspace-shell");
  });

  it("collapses offline account projects and their details without claiming the list is empty", () => {
    const markup = renderToStaticMarkup(
      <ProjectCenterPageView
        account={{ displayName: "Alex" }}
        projects={[
          {
            relayProjectRef: createRelayProjectRef(),
            displayName: "Offline Room",
            hostStatus: "offline",
            membershipLabel: "Member",
            lastOpenedLabel: "May 18, 09:00",
            canOpen: false,
          },
        ]}
        loading={false}
        error={null}
        openPending={false}
        logoutPending={false}
        joinLinkForm={{
          value: "",
          error: null,
          onChange: vi.fn(),
          onSubmit: vi.fn(),
        }}
        joinOpen={false}
        localScopeHref="tenso://projects"
        localHandoffOpen={false}
        localHandoffStatus="opening"
        localHandoffRetryHref="tenso://projects"
        onJoinOpenChange={vi.fn()}
        onLocalHandoffOpenChange={vi.fn()}
        onLocalScopeSelect={vi.fn()}
        onCopyLaunchCommand={vi.fn()}
        onBrandClick={vi.fn()}
        onLogout={vi.fn()}
        onOpenProject={vi.fn()}
      />,
    );

    expect(markup).not.toContain("Offline Room");
    expect(markup).not.toContain("project-list-status-icon is-offline");
    expect(markup).not.toContain("studio-project-row");
    expect(markup).not.toContain("studio-details");
    expect(markup).toContain("Currently unavailable");
    expect(markup).toContain("(1)");
    expect(markup).not.toContain("No projects yet.");
    expect(markup).not.toContain("project-list-disclosure");
  });

  it("renders the Project Center invitation input inside the shared dialog", () => {
    const markup = renderToStaticMarkup(
      <ProjectCenterPageView
        account={{ displayName: "Alex" }}
        projects={[]}
        loading={false}
        error={null}
        openPending={false}
        logoutPending={false}
        joinLinkForm={{
          value: "",
          error: null,
          onChange: vi.fn(),
          onSubmit: vi.fn(),
        }}
        joinOpen
        localScopeHref="tenso://projects"
        localHandoffOpen={false}
        localHandoffStatus="opening"
        localHandoffRetryHref="tenso://projects"
        onJoinOpenChange={vi.fn()}
        onLocalHandoffOpenChange={vi.fn()}
        onLocalScopeSelect={vi.fn()}
        onCopyLaunchCommand={vi.fn()}
        onBrandClick={vi.fn()}
        onLogout={vi.fn()}
        onOpenProject={vi.fn()}
      />,
    );

    expect(markup).toContain("project-join-dialog-card");
    expect(markup).toContain('aria-label="Invitation link or message"');
    expect(markup).toContain("Paste an invitation link or message");
    expect(markup).toContain("project-join-dialog-actions");
    expect(markup).toContain('type="submit" disabled=""');
  });

  it("renders Workspace Chat with sample workspace classes and no status strip", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceChatPageView
        projectName="Launch Room"
        members={[{ key: "account", displayName: "Alex", avatar: alexAvatar }]}
        messages={[
          {
            id: "message",
            messageKind: "user_text",
            author: "Alex",
            body: "hello @tenso",
            time: "10:00",
            avatar: alexAvatar,
            online: true,
          },
        ]}
        scratchpad={{
          title: "Current Scratchpad",
          summary: "Scope is ready.",
          submitAvailable: true,
          sections: [
            {
              id: "scratchpad-confirmed",
              label: "CONFIRMED",
              rows: [{ kind: "confirmed", text: "Keep the MVP focused." }],
            },
          ],
        }}
        executionProgress={{
          key: "run:task",
          title: "Tenso is working on",
          summary: "Build the first flow",
          tone: "running",
          metaLabel: "Implementing with Codex",
          steps: [
            { id: "prepare", label: "Preparing workspace", status: "done" },
            {
              id: "implement",
              label: "Implementing with Codex",
              status: "running",
              detailPrefix: "166k tokens",
              detail: "Editing project files",
            },
            { id: "validate", label: "Validating result", status: "waiting" },
            { id: "save", label: "Saving result", status: "waiting" },
          ],
        }}
        activeClarification={null}
        clarificationMessagesByRoundId={{}}
        statusShortcuts={[
          {
            key: "pending",
            label: "Needs input",
            tone: "pending",
            target: { kind: "clarification" },
          },
          {
            key: "failed",
            label: "Run failed",
            tone: "failed",
            target: { kind: "task", taskId: "task" },
          },
          {
            key: "running",
            label: "Running",
            tone: "running",
            target: { kind: "task", taskId: "task" },
          },
        ]}
        draft=""
        roundDraft=""
        sendPending={false}
        onDraftChange={vi.fn()}
        onRoundDraftChange={vi.fn()}
        onSendMessage={vi.fn()}
        onSendRoundMessage={vi.fn()}
        onSubmitRound={vi.fn()}
        onSubmitScratchpad={vi.fn()}
      />,
    );

    expect(markup).toContain("workspace-page");
    expect(markup).toContain("workspace-shell");
    expect(markup).not.toContain("product-page-decor");
    expect(markup).toContain("workspace-logo");
    expect(markup).toContain('data-label="Chat"');
    expect(markup).toContain("lucide-messages-square");
    expect(markup).not.toContain('lucide-message-square"');
    expect(markup).toContain('data-label="Worklist"');
    expect(markup).toContain('data-label="Timeline"');
    expect(markup).toContain('data-label="Support Center"');
    expect(markup).toContain('aria-label="Support Center"');
    expect(markup).toContain('href="https://how.tenso.work"');
    expect(markup).toContain('target="_blank"');
    expect(markup).toContain('rel="noopener noreferrer"');
    expect(markup.indexOf('data-label="Support Center"')).toBeLessThan(
      markup.indexOf('data-label="Settings"'),
    );
    expect(markup).toContain("mobile-scratchpad-trigger");
    expect(markup).not.toContain("mobile-workspace-titlebar");
    expect(markup).toContain("Open Scratchpad");
    expect(markup).toContain("chat-workspace-grid");
    expect(markup).toContain("chat-stream-frame");
    expect(markup).toContain("message-byline");
    expect(markup).toContain("message-mention");
    expect(markup).toContain("@tenso");
    expect(markup).toContain("scratchpad-row");
    expect(markup).toContain("chat-side-column has-progress");
    expect(markup).toContain("execution-progress-panel execution-score-card is-score-running");
    expect(markup).toContain("running-score is-running");
    expect(markup).not.toContain("Next:");
    expect(markup).toContain("Implementing with Codex");
    expect(markup).toContain("166k tokens");
    expect(markup).toContain("execution-progress-step-detail-prefix");
    expect(markup).toContain("Editing project files");
    expect(markup).toContain("execution-score-live-detail");
    expect(markup).toContain("lucide-triangle-alert");
    expect(markup).toContain("lucide-circle-x");
    expect(markup).toContain("lucide-loader-circle");
    expect(markup).not.toContain("signal-strip");
  });

  it("keeps current control cards out of a disconnected history window", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceChatPageView
        projectName="Launch Room"
        members={[]}
        messages={[]}
        scratchpad={{
          title: "Current Scratchpad",
          summary: "Scope is ready.",
          submitAvailable: true,
          sections: [],
        }}
        activeApproval={{
          approvalId: "approval_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          title: "Current approval must stay at latest",
          summary: "Do not inject this into old history.",
          status: "pending",
          statusLabel: "needs approval",
          decisions: [],
        }}
        activeClarification={{
          threadId: "thread",
          roundId: "round",
          cardMessageId: "newer-card",
          title: "Current clarification must stay at latest",
          summary: "Do not inject this into old history.",
          request: "Choose a scope.",
          ownerLabel: "Task clarification",
          status: "writable",
        }}
        clarificationMessagesByRoundId={{}}
        statusShortcuts={[
          {
            key: "approval",
            label: "Needs approval",
            tone: "pending",
            target: { kind: "approval" },
          },
        ]}
        draft=""
        roundDraft=""
        sendPending={false}
        hasNewerMessages
        historyConnectedToLatest={false}
        onDraftChange={vi.fn()}
        onRoundDraftChange={vi.fn()}
        onSendMessage={vi.fn()}
        onSendRoundMessage={vi.fn()}
        onSubmitRound={vi.fn()}
        onSubmitScratchpad={vi.fn()}
        onJumpToLatest={vi.fn()}
      />,
    );

    expect(markup).toContain("Jump to latest");
    expect(markup).toContain("No messages yet");
    expect(markup).not.toContain("Current approval must stay at latest");
    expect(markup).not.toContain("Current clarification must stay at latest");
    expect(markup).not.toContain('aria-controls="approval-card-');
  });

  it("renders lightweight directional history loading feedback", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceChatPageView
        projectName="Launch Room"
        members={[]}
        messages={[]}
        scratchpad={{
          title: "Current Scratchpad",
          summary: "Scope is ready.",
          submitAvailable: true,
          sections: [],
        }}
        activeClarification={null}
        clarificationMessagesByRoundId={{}}
        statusShortcuts={[]}
        draft=""
        roundDraft=""
        sendPending={false}
        loadingOlderMessages
        loadingNewerMessages
        onDraftChange={vi.fn()}
        onRoundDraftChange={vi.fn()}
        onSendMessage={vi.fn()}
        onSendRoundMessage={vi.fn()}
        onSubmitRound={vi.fn()}
        onSubmitScratchpad={vi.fn()}
      />,
    );

    expect(markup).toContain("Loading earlier messages…");
    expect(markup).toContain("Loading newer messages…");
    expect(markup.match(/role="status"/gu)).toHaveLength(2);
  });

  it("renders task result cards and Scratchpad submitted receipt in Workspace Chat", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceChatPageView
        projectName="Launch Room"
        members={[{ key: "account", displayName: "Alex", avatar: alexAvatar }]}
        messages={[
          {
            id: "compile-message",
            messageKind: "agent_text",
            author: "Tenso",
            body: "Compiled 1 task into Worklist",
            time: "10:00",
            avatarKind: "tutti",
            online: false,
            taskResult: {
              title: "Task completed",
              status: "completed",
              taskId: "task_homepage",
              taskTitle: "Build homepage",
              summary: "Stable run summary.",
              finalNote: "Created the public page.",
              moduleName: "Frontend",
            },
          },
          {
            id: "failed-message",
            messageKind: "agent_text",
            author: "Tenso",
            body: "Task failed",
            time: "10:01",
            avatarKind: "tutti",
            online: false,
            taskResult: {
              title: "Task failed",
              status: "failed",
              taskId: "task_checks",
              taskTitle: "Run package checks",
              summary: "The validation command failed.",
              moduleName: "Testing",
              errorCode: "checks_failed",
            },
          },
        ]}
        scratchpad={{
          title: "Landing page MVP scope",
          summary: "Keep the first release scoped.",
          submitAvailable: false,
          sections: [],
          pages: [
            {
              key: "receipt:workflow",
              title: "Landing page MVP scope",
              summary: "Keep the first release scoped.",
              submitAvailable: false,
              submitted: true,
              sections: [],
              compiledTasks: [
                {
                  taskId: "task_homepage",
                  title: "Build homepage",
                  moduleName: "Frontend",
                  status: "todo",
                },
              ],
            },
          ],
        }}
        activeClarification={null}
        clarificationMessagesByRoundId={{}}
        statusShortcuts={[]}
        draft=""
        roundDraft=""
        sendPending={false}
        onDraftChange={vi.fn()}
        onRoundDraftChange={vi.fn()}
        onSendMessage={vi.fn()}
        onSendRoundMessage={vi.fn()}
        onSubmitRound={vi.fn()}
        onSubmitScratchpad={vi.fn()}
        onOpenWorklist={vi.fn()}
        onOpenWorklistTask={vi.fn()}
        onOpenArtifacts={vi.fn()}
      />,
    );

    expect(markup).toContain("chat-task-result-card is-completed");
    expect(markup).toContain("chat-task-result-card is-failed");
    expect(markup).toContain("message is-chat-event is-task-result");
    expect(markup).toContain("Task completed");
    expect(markup).toContain("Task failed");
    expect(markup).toContain("Build homepage");
    expect(markup).toContain("Run package checks");
    expect(markup).toContain("checks_failed");
    expect(markup).toContain("Created the public page.");
    expect(markup).not.toContain("Stable run summary.");
    expect(markup).not.toContain("worklist-compile-card");
    expect(markup).not.toContain("artifact-preview-card");
    expect(markup).toContain("scratchpad-submitted-receipt");
    expect(markup).toContain("Submitted to Worklist");
    expect(markup).toContain("scratchpad-submitted-task-list");
    expect(markup).not.toContain("scratchpad-submitted-status");
  });

  it("renders active approval cards with pending actions and resolved status", () => {
    const pendingMarkup = renderToStaticMarkup(
      <WorkspaceChatPageView
        projectName="Launch Room"
        members={[]}
        messages={[]}
        scratchpad={{
          title: "Current Scratchpad",
          summary: "Scope is ready.",
          submitAvailable: true,
          sections: [],
        }}
        executionProgress={{
          key: "pending:approval_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          title: "Tenso is working on",
          summary: "Approve the command to continue implementation.",
          tone: "pending",
          steps: [{ id: "waiting_for_input", label: "Needs input", status: "pending" }],
        }}
        activeApproval={{
          approvalId: "approval_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          title: "Approve command",
          summary: "The command installs dependencies needed for the task.",
          detailLabel: "Codex wants to run",
          detail: "npm install",
          detailCode: true,
          status: "pending",
          statusLabel: "needs approval",
          decisions: [
            { decisionId: "allow_once", label: "Allow once", tone: "primary" },
            { decisionId: "deny", label: "Deny", tone: "danger" },
          ],
        }}
        activeClarification={null}
        clarificationMessagesByRoundId={{}}
        statusShortcuts={[
          {
            key: "pending",
            label: "Needs input",
            tone: "pending",
            target: { kind: "approval" },
          },
        ]}
        draft=""
        roundDraft=""
        sendPending={false}
        onDraftChange={vi.fn()}
        onRoundDraftChange={vi.fn()}
        onSendMessage={vi.fn()}
        onSendRoundMessage={vi.fn()}
        onSubmitRound={vi.fn()}
        onDecideApproval={vi.fn()}
        onSubmitScratchpad={vi.fn()}
      />,
    );

    expect(pendingMarkup).toContain("chat-event-card is-warning chat-approval-card is-fixed-open");
    expect(pendingMarkup).toContain("message is-chat-event");
    expect(pendingMarkup).toContain("needs approval");
    expect(pendingMarkup).toContain("Approve command");
    expect(pendingMarkup).toContain("npm install");
    expect(pendingMarkup).toContain("Allow once");
    expect(pendingMarkup).toContain("Deny");
    expect(pendingMarkup).toContain(
      'aria-controls="approval-card-approval_01ARZ3NDEKTSV4RRFFQ69G5FAV"',
    );
    expect(pendingMarkup).not.toContain("chat-event-card-toggle");
    expect(pendingMarkup).not.toContain("No messages yet");
    expect(pendingMarkup).toContain("execution-score-card is-score-paused");
    expect(pendingMarkup).toContain("running-score is-paused");
    expect(pendingMarkup).toContain("Approve the command to continue implementation.");

    const resolvedMarkup = renderToStaticMarkup(
      <WorkspaceChatPageView
        projectName="Launch Room"
        members={[]}
        messages={[]}
        scratchpad={{
          title: "Current Scratchpad",
          summary: "Scope is ready.",
          submitAvailable: true,
          sections: [],
        }}
        activeApproval={{
          approvalId: "approval_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          title: "Approve command",
          summary: "Codex wants to run a command.",
          status: "resolved",
          statusLabel: "resolved",
          decisions: [],
          resolutionLabel: "Allowed once by Ada",
        }}
        activeClarification={null}
        clarificationMessagesByRoundId={{}}
        statusShortcuts={[]}
        draft=""
        roundDraft=""
        sendPending={false}
        onDraftChange={vi.fn()}
        onRoundDraftChange={vi.fn()}
        onSendMessage={vi.fn()}
        onSendRoundMessage={vi.fn()}
        onSubmitRound={vi.fn()}
        onSubmitScratchpad={vi.fn()}
      />,
    );

    expect(resolvedMarkup).toContain("chat-event-card is-success chat-approval-card");
    expect(resolvedMarkup).toContain("resolved");
    expect(resolvedMarkup).toContain("Allowed once by Ada");
    expect(resolvedMarkup).not.toContain("Allow once");
  });

  it("renders Tenso agent replies with the system avatar and markdown content", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceChatPageView
        projectName="Launch Room"
        members={[]}
        messages={[
          {
            id: "agent-message",
            messageKind: "agent_text",
            author: "Tenso",
            body: "核心入口 @Alex：\n\n- `source/index.ts`\n- **类型守卫** helpers",
            time: "10:02",
            avatarKind: "tutti",
            online: false,
          },
        ]}
        scratchpad={{
          title: "Current Scratchpad",
          summary: "Scratchpad empty. Discuss your ideas together.",
          submitAvailable: false,
          sections: [],
        }}
        activeClarification={null}
        clarificationMessagesByRoundId={{}}
        statusShortcuts={[]}
        draft=""
        roundDraft=""
        sendPending={false}
        onDraftChange={vi.fn()}
        onRoundDraftChange={vi.fn()}
        onSendMessage={vi.fn()}
        onSendRoundMessage={vi.fn()}
        onSubmitRound={vi.fn()}
        onSubmitScratchpad={vi.fn()}
      />,
    );

    expect(markup).toContain("is-system");
    expect(markup).toContain("avatar-tone-green");
    expect(markup).toContain("avatar-image");
    expect(markup).toContain("tutti_avatar.png");
    expect(markup).toContain("message-markdown");
    expect(markup).toContain("message-mention");
    expect(markup).toContain("@Alex");
    expect(markup).toContain("<ul>");
    expect(markup).toContain("<strong>");
  });

  it("renders legacy worklist terminal feedback as an ordinary message", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceChatPageView
        projectName="Launch Room"
        members={[]}
        messages={[
          {
            id: "worklist-feedback",
            messageKind: "agent_text",
            author: "Tenso",
            body: "Completed 1 task",
            time: "10:02",
            avatarKind: "tutti",
            online: false,
          },
        ]}
        scratchpad={{
          title: "Current Scratchpad",
          summary: "Scratchpad empty. Discuss your ideas together.",
          submitAvailable: false,
          sections: [],
        }}
        activeClarification={null}
        clarificationMessagesByRoundId={{}}
        statusShortcuts={[]}
        draft=""
        roundDraft=""
        sendPending={false}
        onDraftChange={vi.fn()}
        onRoundDraftChange={vi.fn()}
        onSendMessage={vi.fn()}
        onSendRoundMessage={vi.fn()}
        onSubmitRound={vi.fn()}
        onSubmitScratchpad={vi.fn()}
      />,
    );

    expect(markup).toContain("Completed 1 task");
    expect(markup).toContain("message-markdown");
    expect(markup).not.toContain("worklist-feedback-card");
    expect(markup).not.toContain("round-card");
  });

  it("renders Workspace References with sample reference classes", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceReferencesPageView
        statusShortcuts={[]}
        unread={{ chat: true, worklist: true, references: true, skills: true }}
        artifactSignal={{ status: "live" }}
        files={[
          {
            path: "docs/reference/brief.md",
            name: "brief.md",
            meta: "8 B",
            selected: true,
            extension: "md",
          },
        ]}
        detail={{ title: "brief.md", meta: "8 B", content: "# Brief\n" }}
        uploadPending={false}
        unavailable={false}
        onOpenChat={vi.fn()}
        onSelectFile={vi.fn()}
        onUploadFile={vi.fn()}
      />,
    );

    expect(markup).toContain("workspace-page");
    expect(markup).toContain("references-workspace-grid");
    expect(markup).toContain("references-panel");
    expect(markup).toContain("is-headerless");
    expect(markup).toContain("reference-row is-selected");
    expect(markup).toContain("reference-detail-card");
    expect(markup).toContain("reference-upload-button");
    expect(markup).toContain("action-button reference-upload-button");
    expect(markup.match(/sidebar-button-badge/gu) ?? []).toHaveLength(4);
    expect(markup).toContain("sidebar-button-badge is-pill");
    expect(markup).toContain(">Live</span>");
    expect(markup).toContain('aria-label="Chat, Unread messages"');
    expect(markup).toContain('aria-label="Worklist, Unread worklist updates"');
    expect(markup).toContain('aria-label="Artifacts, Live preview available"');
    expect(markup).not.toContain('aria-label="References, New reference files"');
    expect(markup).toContain('aria-label="Skills, New skill updates"');
    expect(markup).not.toContain("project-header");
    expect(markup).not.toContain("Refresh reference summaries");
  });

  it("renders Workspace References empty state with the shared watermark", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceReferencesPageView
        statusShortcuts={[]}
        files={[]}
        uploadPending={false}
        unavailable={false}
        onOpenChat={vi.fn()}
        onSelectFile={vi.fn()}
        onUploadFile={vi.fn()}
      />,
    );

    expect(markup).toContain("reference-board-empty");
    expect(markup).toContain("empty-state-watermark");
    expect(markup).toContain("No reference files");
    expect(markup).not.toContain("No file selected");
  });

  it("renders Workspace transport unavailability as a neutral watermark state", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceReferencesPageView
        statusShortcuts={[]}
        files={[]}
        uploadPending={false}
        unavailable
        onOpenChat={vi.fn()}
        onSelectFile={vi.fn()}
        onUploadFile={vi.fn()}
      />,
    );

    expect(markup).toContain("empty-state-watermark");
    expect(markup).toContain("Workspace unavailable");
    expect(markup).not.toContain("is-error");
    expect(markup).not.toContain("SSE reconnecting");
  });

  it("renders Workspace Skills with user skill list and zip upload", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceSkillsPageView
        statusShortcuts={[]}
        skills={[
          {
            name: "project-review",
            description: "Review collaboration context.",
            selected: true,
          },
        ]}
        detail={{
          title: "project-review",
          description: "Review collaboration context.",
          skillMd: "---\nname: project-review\n---\n# Project Review\n",
        }}
        uploadPending={false}
        deletePending={false}
        unavailable={false}
        onOpenChat={vi.fn()}
        onOpenWorklist={vi.fn()}
        onOpenReferences={vi.fn()}
        onSelectSkill={vi.fn()}
        onUploadSkill={vi.fn()}
        onDeleteSkill={vi.fn()}
      />,
    );

    expect(markup).toContain("references-workspace-grid");
    expect(markup).toContain("skills-panel");
    expect(markup).toContain("is-headerless");
    expect(markup).toContain("skill-card is-selected");
    expect(markup).toContain("project-review");
    expect(markup).toContain("Instructions");
    expect(markup).toContain('accept=".zip,application/zip,application/x-zip-compressed"');
    expect(markup).toContain("Installed");
    expect(markup).toContain("Discover");
    expect(markup).not.toContain("claudeskills.info");
    expect(markup).not.toContain("Skill communities");
    expect(markup).toContain("skill-delete-button");
    expect(markup).toContain('data-label="Skills"');
    expect(markup).toContain("sidebar-button is-active");
    expect(markup).not.toContain("project-header");
    expect(markup).not.toContain("built-in");
  });

  it("renders Workspace Skills empty state with the shared watermark", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceSkillsPageView
        statusShortcuts={[]}
        skills={[]}
        uploadPending={false}
        deletePending={false}
        unavailable={false}
        onOpenChat={vi.fn()}
        onOpenWorklist={vi.fn()}
        onOpenReferences={vi.fn()}
        onSelectSkill={vi.fn()}
        onUploadSkill={vi.fn()}
        onDeleteSkill={vi.fn()}
      />,
    );

    expect(markup).toContain("skills-empty");
    expect(markup).toContain("empty-state-watermark");
    expect(markup).toContain("No skills");
    expect(markup).not.toContain("No skill selected");
  });

  it("renders Workspace Artifacts with a sandboxed preview frame", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceArtifactsPageView
        statusShortcuts={[]}
        unread={{ chat: true }}
        state={{
          status: "declared",
          title: "Landing Page",
          previewStatus: "ready",
          previewUrl: "https://opaque.preview.tenso.work/bootstrap",
        }}
        unavailable={false}
        onOpenChat={vi.fn()}
        onOpenWorklist={vi.fn()}
        onOpenReferences={vi.fn()}
      />,
    );

    expect(markup).toContain("artifacts-workspace-grid");
    expect(markup).toContain("artifacts-panel");
    expect(markup).toContain("artifact-preview-frame");
    expect(markup).toContain("artifact-iframe");
    expect(markup).toContain('sandbox="allow-scripts allow-forms allow-same-origin"');
    expect(markup).toContain("Landing Page");
    expect(markup).toContain('data-label="Artifacts"');
    expect(markup).toContain('aria-label="Artifacts, Live preview available"');
    expect(markup).toContain("sidebar-button-badge is-pill");
    expect(markup).toContain(">Live</span>");
    expect(markup).toContain("sidebar-button is-active");
    expect(markup).not.toContain("artifact-browser-bar");
    expect(markup).not.toContain("artifact-side-panel");
    expect(markup).not.toContain("project-header");
    expect(markup).not.toContain("activity_ref");
    expect(markup).not.toContain("run_workspace");
  });

  it("composes Artifact comments through the shared overlay and header action", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceArtifactsPageView
        statusShortcuts={[]}
        state={{
          status: "declared",
          title: "Landing Page",
          previewStatus: "ready",
          previewUrl: "https://opaque.preview.tenso.work/bootstrap",
        }}
        feedback={{
          supported: true,
          ready: true,
          open: true,
          canSubmit: true,
          author: { displayName: "Alex", avatar: alexAvatar },
          onOpen: vi.fn(),
          onSubmit: vi.fn(),
          rail: {
            comment: "Increase the visual priority.",
            annotations: [],
            selectedTarget: {
              elementKind: "control",
              tagName: "button",
              role: "button",
              accessibleName: "Invite",
            },
            selectedTime: "2026-08-24 10:30",
            onCommentChange: vi.fn(),
            onCancelSelection: vi.fn(),
            onAddAnnotation: vi.fn(),
            onRemoveAnnotation: vi.fn(),
            onReset: vi.fn(),
          },
        }}
        onOpenChat={vi.fn()}
        onOpenWorklist={vi.fn()}
        onOpenReferences={vi.fn()}
      />,
    );

    expect(markup).toContain("Submit change feedback");
    expect(markup).toContain("artifact-board-body");
    expect(markup).not.toContain("has-drawer");
    expect(markup).toContain("workspace-stage-rail");
    expect(markup).toContain("artifact-comments-rail");
    expect(markup).toContain("Cancel selected element");
    expect(markup).not.toContain("Close comments");
    expect(markup).toContain("Comment for selected element");
    expect(markup).not.toContain(">Ready<");
  });

  it("renders Workspace Artifacts loading status as a text-only tag", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceArtifactsPageView
        statusShortcuts={[]}
        state={{ status: "loading" }}
        loading
        unavailable={false}
        onOpenChat={vi.fn()}
        onOpenWorklist={vi.fn()}
        onOpenReferences={vi.fn()}
      />,
    );

    expect(markup).toContain("artifact-empty-preview");
    expect(markup).toContain("empty-state-watermark");
    expect(markup).toContain("Loading artifact");
    expect(markup).toContain("task-tag is-running");
    expect(markup).not.toContain("lucide-loader-circle");
    expect(markup).not.toContain(">Live</span>");
  });

  it("hides Live while the Artifact is updating", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceArtifactsPageView
        statusShortcuts={[]}
        state={{ status: "updating" }}
        unavailable={false}
        onOpenChat={vi.fn()}
        onOpenWorklist={vi.fn()}
        onOpenReferences={vi.fn()}
      />,
    );

    expect(markup).toContain("Artifact is updating");
    expect(markup).not.toContain(">Live</span>");
    expect(markup).not.toContain("Live preview available");
  });

  it("renders Workspace Worklist as the active full task ledger", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceWorklistPageView
        statusShortcuts={[]}
        modules={[
          {
            label: "Frontend",
            rows: [
              {
                id: "task_todo",
                title: "Build homepage",
                status: "todo",
                selected: true,
              },
              { id: "task_done", title: "Confirm scope", status: "done" },
            ],
          },
        ]}
        taskCount={2}
        detail={{
          taskId: "task_homepage",
          title: "Build homepage",
          status: "todo",
          summary: "Create the public page.",
          contractRows: [{ label: "GOAL", value: "Ship the homepage." }],
          resultRows: [{ label: "STATUS", value: "none" }],
          runResults: [],
        }}
        unavailable={false}
        onOpenChat={vi.fn()}
        onOpenReferences={vi.fn()}
        onOpenSettings={vi.fn()}
        onSelectTask={vi.fn()}
      />,
    );

    expect(markup).toContain("worklist-workspace-grid");
    expect(markup).toContain("worklist-page-panel");
    expect(markup).not.toContain("mobile-workspace-titlebar");
    expect(markup).toContain("is-headerless");
    expect(markup).toContain("task-detail-card");
    expect(markup).not.toContain("worklist-status-summary");
    expect(markup).not.toContain("task-row-summary");
    expect(markup).toContain("Evidence");
    expect(markup).toContain("Run result history");
    expect(markup).toContain("No run result yet.");
    expect(markup).toContain('data-label="Worklist"');
    expect(markup).toContain("sidebar-button is-active");
    expect(markup).not.toContain("project-header");
  });

  it("renders Workspace Worklist empty state with the shared watermark", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceWorklistPageView
        statusShortcuts={[]}
        modules={[]}
        taskCount={0}
        unavailable={false}
        onOpenChat={vi.fn()}
        onOpenReferences={vi.fn()}
        onOpenSettings={vi.fn()}
        onSelectTask={vi.fn()}
      />,
    );

    expect(markup).toContain("worklist-page-empty");
    expect(markup).toContain("empty-state-watermark");
    expect(markup).toContain("No compiled tasks");
    expect(markup).not.toContain("No task selected");
  });

  it("renders Workspace Settings from projection rows and project edit surface", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceSettingsPageView
        settings={{
          connectionStatus: { label: "Connected", tone: "live" },
          project: {
            displayName: "Launch Room",
            description: "",
            members: [
              { key: "ada", displayName: "Ada", avatar: adaAvatar },
              { key: "alex", displayName: "Alex", avatar: alexAvatar },
            ],
          },
          access: {
            inviteLink: "https://relay.tutti.test/join/visible",
            inviteExpires: "Aug 15, 2026, 09:30",
            signedInAs: { displayName: "Ada", avatar: adaAvatar },
            role: "Owner",
            joined: "Aug 13, 2026, 09:30",
          },
          provider: {
            access: "Custom endpoint",
            status: "Configured",
            model: "gpt-5.5",
            lastValidated: "Aug 14, 2026, 09:30",
          },
          tutti: { version: "0.1.75" },
        }}
        statusShortcuts={[]}
        unavailable={false}
        providerModelEditable
        providerModelOptions={["gpt-5.5", "gpt-5-mini"]}
        onDiscoverProviderModels={vi.fn()}
        onUpdateProviderDefaultModel={vi.fn(() => Promise.resolve({ kind: "saved" as const }))}
        onOpenChat={vi.fn()}
        onOpenWorklist={vi.fn()}
        onOpenReferences={vi.fn()}
      />,
    );

    expect(markup).toContain("settings-workspace-grid");
    expect(markup).toContain("settings-sheet");
    expect(markup).not.toContain("settings-summary-card");
    expect(markup).not.toContain("settings-timeline");
    expect(markup).not.toContain("https://relay.tutti.test/join/visible");
    expect(markup).not.toContain("Invite expires");
    expect(markup).not.toContain("Token usage");
    expect(markup).toContain("Launch Room");
    expect(markup).toContain("Add a project description");
    expect(markup).toContain("Host version");
    expect(markup).toContain("0.1.75");
    expect(markup).toContain("is-headerless");
    expect(markup).toContain("settings-row");
    expect(markup).toContain("project-member-identity");
    expect(markup).toContain("project-members-list");
    expect(markup).toContain("Members");
    expect(markup).toContain("Alex");
    expect(markup).not.toContain("settings-link-copy-button");
    expect(markup).toContain(">Settings</h3>");
    expect(markup).toContain("Project name");
    expect(markup).toContain("Model access");
    expect(markup).toContain("settings-model-change-button");
    expect(markup).toContain('aria-label="Change model from gpt-5.5"');
    expect(markup).not.toContain(">Change</button>");
    expect(markup).not.toContain("Signed in as");
    expect(markup).not.toContain("Aug 13, 2026, 09:30");
    expect(markup).not.toContain("display_name");
    expect(markup).not.toContain("membership.label");
    expect(markup).not.toContain("joined_at");
    expect(markup).not.toContain("redacted_key");
    expect(markup).not.toContain("sk-proj...abcd");
    expect(markup).not.toContain("<code");
    expect(markup).not.toContain(">Copy<");
    expect(markup).not.toContain("client_session_id");
    expect(markup).not.toContain("api_key_input");
    expect(markup).not.toContain("credential_ref");
    expect(markup).not.toContain("sk-proj-example-secret");
    expect(markup).not.toContain("/Users/example");
    expect(markup).not.toContain("ada@example.test");
    expect(markup).not.toContain("project-header");
  });

  it("renders Workspace Timeline with token overview and event rows", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceTimelinePageView
        timeline={{
          scoreUnits: [
            {
              id: "task_update:1",
              label: "Task completed: Build page",
              symbols: [{ kind: "note", duration: "quarter", pitches: [{ staffStep: 1 }] }],
            },
          ],
          tokenOverview: {
            totalLabel: "150",
          },
          items: [
            {
              id: "task_update:1",
              title: "Build page",
              taskId: "task_01",
              taskTitle: "Build page",
              kind: "task_update",
              stageLabel: "Task completed",
              occurredAt: "May 13, 2026, 00:03",
              tone: "success",
              tokenLabel: "100 tokens",
            },
          ],
        }}
        statusShortcuts={[]}
        unavailable={false}
        onOpenChat={vi.fn()}
        onOpenWorklist={vi.fn()}
        onOpenReferences={vi.fn()}
      />,
    );

    expect(markup).toContain("timeline-workspace-grid");
    expect(markup).not.toContain("mobile-workspace-titlebar");
    expect(markup).toContain("Timeline");
    expect(markup).not.toContain("Audit trail");
    expect(markup).not.toContain("Follow each task from accepted context");
    expect(markup).toContain("Task traceability");
    expect(markup).toContain("timeline-audit-header");
    expect(markup).toContain("timeline-score-index");
    expect(markup).toContain("Timeline event score");
    expect(markup).toContain("score-staff-engraving");
    expect(markup).toContain("data-score-width");
    expect(markup).toContain("timeline-task-group");
    expect(markup).not.toContain("Project history");
    expect(markup).not.toContain("Trace score");
    expect(markup).toContain("timeline-overview-token");
    expect(markup).not.toContain("Token usage overview");
    expect(markup).not.toContain("timeline-token-chart");
    expect(markup).not.toContain("timeline-breakdown-card");
    expect(markup).not.toContain("timeline-filter-button");
    expect(markup).toContain("Total tokens");
    expect(markup).toContain("Task completed");
    expect(markup).toContain("Build page");
    expect(markup).not.toContain("Details");
    expect(markup).toContain("100 tokens");
    expect(markup).toContain('data-label="Timeline"');
    expect(markup).toContain("sidebar-button is-active");
  });

  it("renders active clarification at the original card message position", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceChatPageView
        projectName="Launch Room"
        members={[]}
        messages={[
          {
            id: "before",
            messageKind: "user_text",
            author: "Alex",
            body: "Before card",
            time: "10:00",
            avatar: alexAvatar,
            online: true,
          },
          {
            id: "card",
            messageKind: "clarification_card",
            author: "Tenso",
            body: "Needs input",
            time: "10:01",
            avatarKind: "tutti",
            online: false,
            clarificationCard: {
              threadId: "thread",
              roundId: "round",
              title: "Clarify scope",
              summary: "Needs input",
              status: "writable",
              isCurrentRound: true,
            },
          },
          {
            id: "after",
            messageKind: "user_text",
            author: "Mina",
            body: "After card",
            time: "10:02",
            avatar: { kind: "initials", initials: "MI", color: "green" },
            online: true,
          },
        ]}
        scratchpad={{
          title: "Current Scratchpad",
          summary: "Scope is ready.",
          submitAvailable: true,
          sections: [],
        }}
        activeClarification={{
          threadId: "thread",
          roundId: "round",
          cardMessageId: "card",
          title: "Clarify scope",
          summary: "Needs input",
          request: "Which scope should go first?",
          ownerLabel: "Task-bound clarification task_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          status: "writable",
        }}
        clarificationMessagesByRoundId={{
          round: [
            {
              id: "round-message",
              messageKind: "clarification_request",
              author: "Tenso",
              body: "Which scope should go first?",
              time: "10:01",
              avatarKind: "tutti",
              online: false,
            },
          ],
        }}
        statusShortcuts={[
          {
            key: "pending",
            label: "Needs input",
            tone: "pending",
            target: { kind: "clarification" },
          },
        ]}
        draft=""
        roundDraft=""
        sendPending={false}
        onDraftChange={vi.fn()}
        onRoundDraftChange={vi.fn()}
        onSendMessage={vi.fn()}
        onSendRoundMessage={vi.fn()}
        onSubmitRound={vi.fn()}
        onSubmitScratchpad={vi.fn()}
      />,
    );

    const roundCardIndex = markup.indexOf('id="round-card-round"');
    expect(markup.indexOf("Before card")).toBeLessThan(roundCardIndex);
    expect(roundCardIndex).toBeLessThan(markup.indexOf("After card"));
    expect(markup).toContain('id="round-card-round"');
    expect(markup).toContain('aria-controls="round-card-round"');
    expect(markup).toContain("chat-event-card is-warning chat-clarification-card is-fixed-open");
    expect(markup).toContain("chat-event-composer-input-shell");
    expect(markup).not.toContain("round-actions");
    expect(markup).toContain("Task-bound clarification task_01ARZ3NDEKTSV4RRFFQ69G5FAV");
  });

  it("renders a just-submitted active clarification as expanded round history", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceChatPageView
        projectName="Launch Room"
        members={[]}
        messages={[
          {
            id: "card",
            messageKind: "clarification_card",
            author: "Tenso",
            body: "Needs input",
            time: "10:01",
            avatarKind: "tutti",
            online: false,
            clarificationCard: {
              threadId: "thread",
              roundId: "round",
              title: "Clarify scope",
              summary: "Needs input",
              status: "writable",
              isCurrentRound: true,
            },
          },
        ]}
        scratchpad={{
          title: "Current Scratchpad",
          summary: "Scope is ready.",
          submitAvailable: true,
          sections: [],
        }}
        activeClarification={{
          threadId: "thread",
          roundId: "round",
          cardMessageId: "card",
          title: "Clarify scope",
          summary: "Needs input",
          request: "Which scope should go first?",
          ownerLabel: "Task-bound clarification task_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          status: "writable",
        }}
        submittedRoundId="round"
        clarificationMessagesByRoundId={{
          round: [
            {
              id: "round-message",
              messageKind: "clarification_request",
              author: "Tenso",
              body: "Which scope should go first?",
              time: "10:01",
              avatarKind: "tutti",
              online: false,
            },
          ],
        }}
        statusShortcuts={[]}
        draft=""
        roundDraft=""
        sendPending={false}
        onDraftChange={vi.fn()}
        onRoundDraftChange={vi.fn()}
        onSendMessage={vi.fn()}
        onSendRoundMessage={vi.fn()}
        onSubmitRound={vi.fn()}
        onSubmitScratchpad={vi.fn()}
      />,
    );

    expect(markup).toContain("chat-event-card is-success chat-clarification-card");
    expect(markup).toContain('open=""');
    expect(markup).toContain("chat-event-card-toggle");
    expect(markup).not.toContain("is-fixed-open");
    expect(markup).not.toContain("chat-event-composer-input-shell");
    expect(markup).not.toContain("chat-event-primary-action");
  });

  it("renders sealed clarification cards as expanded read-only round history", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceChatPageView
        projectName="Launch Room"
        members={[]}
        messages={[
          {
            id: "card",
            messageKind: "clarification_card",
            author: "Tenso",
            body: "Needs input",
            time: "10:01",
            avatarKind: "tutti",
            online: false,
            workflowRef: "wf_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            clarificationCard: {
              threadId: "thread",
              roundId: "round",
              title: "Clarify scope",
              summary: "Needs input",
              status: "sealed",
              isCurrentRound: false,
            },
          },
          {
            id: "legacy-result",
            messageKind: "system_notice",
            author: "Member",
            body: "Worklist updated with 1 new task(s).",
            time: "10:04",
            avatar: { kind: "initials", initials: "ME", color: "neutral" },
            online: false,
            workflowRef: "wf_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          },
        ]}
        scratchpad={{
          title: "Current Scratchpad",
          summary: "Scope is ready.",
          submitAvailable: true,
          sections: [],
        }}
        activeClarification={null}
        clarificationMessagesByRoundId={{
          round: [
            {
              id: "round-message",
              messageKind: "clarification_request",
              author: "Tenso",
              body: "Which scope should go first?",
              time: "10:01",
              avatarKind: "tutti",
              online: false,
            },
          ],
        }}
        statusShortcuts={[]}
        draft=""
        roundDraft=""
        sendPending={false}
        onDraftChange={vi.fn()}
        onRoundDraftChange={vi.fn()}
        onSendMessage={vi.fn()}
        onSendRoundMessage={vi.fn()}
        onSubmitRound={vi.fn()}
        onSubmitScratchpad={vi.fn()}
      />,
    );

    expect(markup).toContain("chat-event-card is-success chat-clarification-card");
    expect(markup).toContain('open=""');
    expect(markup).toContain("submitted");
    expect(markup).toContain("Worklist updated with 1 new task(s).");
    expect(markup).not.toContain("Reply in this round");
    expect(markup).not.toContain(">Needs input</p>");
    expect(markup).not.toContain(">Member</span>");
  });
});
