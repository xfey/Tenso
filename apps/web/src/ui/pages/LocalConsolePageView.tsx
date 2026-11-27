import { FeishuAutoGroupDialog } from "../../routes/feishu-auto-group-dialog.js";
import { type ActionFailureNoticeProps } from "@tutti/ui";
import { useUiText } from "@tutti/ui";
import type { FormEvent, ReactNode } from "react";
import {
  ArrowLeft,
  ArrowRight,
  FolderOpen,
  Link,
  Plus,
  RefreshCw,
  Rocket,
  Square,
  Plug,
  Sparkles,
  MessagesSquare,
} from "lucide-react";
import type { LocalConsoleProject } from "@tutti/api-client";
import {
  ActionButton,
  BrandIcon,
  EmptyState,
  FormField,
  IconButton,
  InputShell,
  LoadingLines,
  LocalConsoleCreateDialog,
  type LocalConsoleFeishuConnectionState,
  LocalConsoleFieldGroup,
  LocalConsoleFormGrid,
  LocalConsoleInlineActions,
  LocalConsoleProjectRow,
  LocalConsoleSurfaceSelector,
  LocalConsoleProviderSelector,
  ProductShell,
  PreparationProgress,
  ProjectCenterCard,
  ProjectCenterHeaderAction,
  ProjectListStateRow,
  ProjectListSurface,
  ProjectScopeToolbar,
  QuietButton,
  TextareaShell,
} from "@tutti/ui";

import { formatCalendarDate } from "../mappers/index.js";
import { TuttiProductPage } from "../product-page.js";
import { tuttiLogoUrl } from "../brand-assets.js";
import { LocalConsoleModelFields } from "./LocalConsoleModelFields.js";
import { ProjectAccountSignOutButton } from "./ProjectAccountSignOutButton.js";
import { DesktopProjectFields } from "./DesktopProjectFields.js";
import { TENSO_FEISHU_SETUP_GUIDE_URL } from "../support-center.js";
import {
  localConsoleCreateSteps,
  canContinueLocalConsoleStep,
} from "../mappers/local-console-setup.js";

export type LocalConsoleCreateDraft = {
  workspacePath: string;
  folderMode: "new" | "existing";
  parentDirectory: string;
  displayName: string;
  description: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  surface: "standalone" | "feishu";
  accessMode: "byok" | "managed";
  existingProjectId?: string;
};

export type LocalConsoleCreateStep = "project" | "provider" | "model" | "surface";

export type LocalConsoleFeishuConnectionView = {
  relayProjectRef?: string;
  projectName: string;
  state: LocalConsoleFeishuConnectionState;
  command?: string;
  groupUrl?: string;
  unavailableMessage?: string;
  unavailableFailure?: ActionFailureNoticeProps;
};

export type LocalConsolePackageUpdateAction = {
  label: string;
  disabled: boolean;
  description?: string;
};

export type LocalConsolePageViewProps = {
  desktop?: boolean;
  version?: string;
  defaultProjectsDirectory?: string;
  accountName: string;
  projectCenterHref: string;
  form: LocalConsoleCreateDraft;
  models: string[];
  projects: LocalConsoleProject[];
  projectsLoading: boolean;
  projectsRestoring?: boolean;
  sessionLoading: boolean;
  sessionError: string | null;
  createOpen: boolean;
  createStep: LocalConsoleCreateStep;
  modelDiscoveryPending: boolean;
  launchPending: boolean;
  projectActionPending: string | null;
  signOutPending: boolean;
  packageUpdateAction?: LocalConsolePackageUpdateAction;
  feishuConnection: LocalConsoleFeishuConnectionView | null;
  managedPrepared?: boolean;
  managedStage?: "checking" | "validating" | "launching" | null;
  creditNote?: string;
  onDiscoverModels: () => void;
  onChange: (patch: Partial<LocalConsoleCreateDraft>) => void;
  onCreateOpenChange: (open: boolean) => void;
  onCreateSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCreateBack: () => void;
  onChooseFolder: () => void;
  onRefresh: () => void;
  onLaunchExisting: (project: LocalConsoleProject) => void;
  restoringProjectId?: string | null;
  onRestoreAuthorization?: (project: LocalConsoleProject) => void;
  onAuthorizeExisting?: (project: LocalConsoleProject) => void;
  onOpenProject: (project: LocalConsoleProject) => void;
  onPrioritizeProjectRestore?: (project: LocalConsoleProject) => void;
  onCopyInvite: (project: LocalConsoleProject) => void;
  onConnectFeishu: (project: LocalConsoleProject) => void;
  onFeishuConnectionOpenChange: (open: boolean) => void;
  onCopyFeishuCommand: (command: string) => void;
  onStopProject: (project: LocalConsoleProject) => void;
  onSetProjectHidden?: (project: LocalConsoleProject, hidden: boolean) => void;
  onRelocateProject?: (project: LocalConsoleProject) => void;
  onSwitchModelAccess?: (project: LocalConsoleProject) => void;
  modelAccessDialog?: ReactNode;
  onPackageUpdate: () => void;
  onSignOut: () => void;
};

function isAvailableProject(project: LocalConsoleProject): boolean {
  return (
    !project.hidden &&
    (project.status === "online" || project.status === "reconnecting") &&
    (project.provider_status === "configured" || project.provider_status === "managed")
  );
}

function isResumableProject(project: LocalConsoleProject): boolean {
  return (
    !project.hidden &&
    (project.status === "stopped" ||
      project.status === "stale" ||
      project.status === "relay-unavailable") &&
    (project.provider_status === "configured" || project.provider_status === "managed")
  );
}

function projectListStatus(project: LocalConsoleProject): "online" | "connecting" | "stopped" {
  return project.status === "online"
    ? "online"
    : project.status === "reconnecting"
      ? "connecting"
      : "stopped";
}

function compareProjectActivity(left: LocalConsoleProject, right: LocalConsoleProject): number {
  const leftTime = Date.parse(left.activity_at ?? "");
  const rightTime = Date.parse(right.activity_at ?? "");
  const leftTimestamp = Number.isNaN(leftTime) ? 0 : leftTime;
  const rightTimestamp = Number.isNaN(rightTime) ? 0 : rightTime;
  return (
    rightTimestamp - leftTimestamp ||
    left.display_name.localeCompare(right.display_name, "en") ||
    left.project_id.localeCompare(right.project_id, "en")
  );
}

export function LocalProjectActions({
  project,
  pending,
  showPrimary = true,
  showInvite = true,
  onLaunch,
  onOpen,
  onCopyInvite,
  onConnectFeishu,
  onStop,
  onAuthorize,
}: {
  project: LocalConsoleProject;
  pending: boolean;
  showPrimary?: boolean;
  showInvite?: boolean;
  onLaunch: () => void;
  onOpen: () => void;
  onCopyInvite: () => void;
  onConnectFeishu: () => void;
  onStop: () => void;
  onAuthorize?: () => void;
}) {
  const t = useUiText();

  const hostIsRunning = project.status === "online" || project.status === "reconnecting";
  if (!hostIsRunning) {
    return (
      <>
        {showPrimary ? (
          <QuietButton
            type="button"
            disabled={pending || !isResumableProject(project)}
            onClick={onLaunch}
          >
            <Rocket aria-hidden="true" />
            {t("Start project")}
          </QuietButton>
        ) : null}
        {onAuthorize === undefined || project.relay_project_ref === undefined ? null : (
          <QuietButton type="button" disabled={pending} onClick={onAuthorize}>
            {project.provider_status === "managed" ? t("Authorize again") : t("Use Tenso credit")}
          </QuietButton>
        )}
      </>
    );
  }

  if (project.surface_profile.kind === "feishu") {
    return (
      <>
        {showPrimary ? (
          <ActionButton type="button" disabled={pending} onClick={onConnectFeishu}>
            <Link aria-hidden="true" />
            {t("Connect")}
          </ActionButton>
        ) : null}
        <QuietButton type="button" disabled={pending} onClick={onStop}>
          <Square aria-hidden="true" />
          {t("Stop")}
        </QuietButton>
      </>
    );
  }

  return (
    <>
      {showPrimary ? (
        <ActionButton
          type="button"
          disabled={pending || project.open_url === undefined}
          onClick={onOpen}
        >
          <ArrowRight aria-hidden="true" />
          {t("Open")}
        </ActionButton>
      ) : null}
      {showInvite ? (
        <QuietButton type="button" disabled={pending} onClick={onCopyInvite}>
          <Link aria-hidden="true" />
          {t("Invite")}
        </QuietButton>
      ) : null}
      <QuietButton type="button" disabled={pending} onClick={onStop}>
        <Square aria-hidden="true" />
        {t("Stop")}
      </QuietButton>
    </>
  );
}

function LocalConsoleScopeActions({
  createDisabled,
  packageUpdateAction,
  projectsLoading,
  onCreate,
  onPackageUpdate,
  onRefresh,
}: {
  createDisabled: boolean;
  packageUpdateAction?: LocalConsolePackageUpdateAction;
  projectsLoading: boolean;
  onCreate: () => void;
  onPackageUpdate: () => void;
  onRefresh: () => void;
}) {
  const t = useUiText();

  return (
    <>
      {packageUpdateAction === undefined ? null : (
        <ProjectCenterHeaderAction
          description={packageUpdateAction.description}
          descriptionId="local-console-package-update-description"
          disabledTrigger={packageUpdateAction.disabled}
          aria-live="polite"
          action={
            <QuietButton
              type="button"
              disabled={packageUpdateAction.disabled}
              onClick={onPackageUpdate}
            >
              {packageUpdateAction.label}
            </QuietButton>
          }
        />
      )}
      <IconButton
        type="button"
        label={t("Refresh projects")}
        icon={<RefreshCw aria-hidden="true" />}
        disabled={projectsLoading}
        onClick={onRefresh}
      />
      <ActionButton type="button" disabled={createDisabled} onClick={onCreate}>
        <Plus aria-hidden="true" />
        {t("New project")}
      </ActionButton>
    </>
  );
}

export function LocalConsolePageView({
  desktop = false,
  version,
  defaultProjectsDirectory = "~/Tenso",
  accountName,
  projectCenterHref,
  form,
  models,
  projects,
  projectsLoading,
  sessionLoading,
  sessionError,
  createOpen,
  createStep,
  modelDiscoveryPending,
  launchPending,
  projectActionPending,
  signOutPending,
  packageUpdateAction,
  onChange,
  onCreateOpenChange,
  onCreateSubmit,
  onCreateBack,
  onChooseFolder,
  onRefresh,
  onLaunchExisting,
  onAuthorizeExisting,
  onOpenProject,
  onCopyInvite,
  onConnectFeishu,
  onFeishuConnectionOpenChange,
  onStopProject,
  onPackageUpdate,
  onSignOut,
  feishuConnection,
  managedPrepared = false,
  managedStage,
  creditNote,
  onDiscoverModels,
  renderSurface,
  onSwitchModelAccess,
  modelAccessDialog,
}: LocalConsolePageViewProps & { renderSurface?: (dialogs: ReactNode) => ReactNode }) {
  const t = useUiText();

  const steps = localConsoleCreateSteps(form, desktop);
  const authorizationReady = managedPrepared;
  const currentStep = steps.indexOf(createStep);
  const finalStep = currentStep === steps.length - 1;
  const createPending = modelDiscoveryPending || launchPending;
  const canContinue = canContinueLocalConsoleStep(createStep, form, desktop);
  const availableProjects = projects.filter(isAvailableProject).sort(compareProjectActivity);
  const resumableProjects = projects.filter(isResumableProject).sort(compareProjectActivity);
  const visibleProjects = [...availableProjects, ...resumableProjects];

  const projectRow = (project: LocalConsoleProject) => (
    <LocalConsoleProjectRow
      title={project.display_name}
      status={projectListStatus(project)}
      path={project.workspace_path}
      createdLabel={formatCalendarDate(project.created_at, t)}
      {...(project.provider_model?.trim() ? { modelLabel: project.provider_model.trim() } : {})}
      {...(project.surface_profile.kind === "feishu" ? { surfaceLabel: "Feishu" } : {})}
      actions={
        <>
          <LocalProjectActions
            project={project}
            pending={projectActionPending === project.project_id}
            onLaunch={() => onLaunchExisting(project)}
            onOpen={() => onOpenProject(project)}
            onCopyInvite={() => onCopyInvite(project)}
            onConnectFeishu={() => onConnectFeishu(project)}
            onStop={() => onStopProject(project)}
            {...(onAuthorizeExisting === undefined
              ? {}
              : { onAuthorize: () => onAuthorizeExisting(project) })}
          />
          {project.provider_status === "managed" && onSwitchModelAccess ? (
            <QuietButton
              onClick={() => onSwitchModelAccess(project)}
              disabled={!!projectActionPending}
            >
              {t("Custom endpoint")}
            </QuietButton>
          ) : null}
        </>
      }
      key={project.project_id}
    />
  );

  const dialogs = (
    <>
      {modelAccessDialog}
      <LocalConsoleCreateDialog
        compact={desktop}
        open={createOpen}
        onOpenChange={onCreateOpenChange}
        steps={steps.map((step) =>
          step === "surface" ? t("Collaborate") : step[0]!.toUpperCase() + step.slice(1),
        )}
        currentStep={Math.max(0, currentStep)}
        closeDisabled={createPending}
        explicitCloseOnly
        onSubmit={onCreateSubmit}
        backAction={
          authorizationReady || currentStep === 0 ? undefined : (
            <QuietButton type="button" disabled={createPending} onClick={onCreateBack}>
              <ArrowLeft aria-hidden="true" />
              {t("Back")}
            </QuietButton>
          )
        }
        action={
          desktop && launchPending ? undefined : (
            <ActionButton
              type="submit"
              disabled={
                !canContinue || createPending || sessionLoading || managedStage === "checking"
              }
            >
              {finalStep ? <Rocket aria-hidden="true" /> : <ArrowRight aria-hidden="true" />}
              {authorizationReady
                ? managedStage === "checking"
                  ? t("Checking access")
                  : managedStage === "validating"
                    ? t("Checking model access")
                    : managedStage === "launching"
                      ? t("Starting project")
                      : t("Check and continue")
                : finalStep
                  ? launchPending
                    ? t("Preparing")
                    : t("Launch and continue")
                  : form.existingProjectId !== undefined
                    ? t("Launch and continue")
                    : t("Continue")}
            </ActionButton>
          )
        }
      >
        {desktop && launchPending ? (
          <PreparationProgress
            key={managedStage ?? "starting"}
            label={
              managedStage === "validating"
                ? t("Checking model access…")
                : managedStage === "launching"
                  ? t("Starting project…")
                  : t("Checking access…")
            }
          />
        ) : (
          <>
            {createStep === "project" && desktop && !authorizationReady ? (
              <DesktopProjectFields
                form={form}
                defaultProjectsDirectory={defaultProjectsDirectory}
                onChange={onChange}
                onChooseFolder={onChooseFolder}
                disabled={createPending}
              />
            ) : null}
            {createStep === "project" && !desktop ? (
              <LocalConsoleFieldGroup title={t("What would you like to make?")}>
                <LocalConsoleFormGrid>
                  <FormField label={t("Project name")} className="local-console-field-wide">
                    <InputShell
                      autoComplete="off"
                      value={form.displayName}
                      maxLength={80}
                      onChange={(event) => onChange({ displayName: event.target.value })}
                      placeholder={t("Give your project a name")}
                      autoFocus
                    />
                  </FormField>
                  <div className="local-console-field-wide local-console-field-group-body">
                    {form.folderMode === "new" ? (
                      <>
                        <p>
                          {t("Tenso will create a folder for your project in")}{" "}
                          <strong>{form.parentDirectory || defaultProjectsDirectory}</strong>.
                        </p>
                        <details className="product-disclosure">
                          <summary>{t("Change location")}</summary>
                          <div className="local-console-field-group-body">
                            <LocalConsoleInlineActions>
                              <InputShell
                                aria-label={t("Save projects in")}
                                autoComplete="off"
                                value={form.parentDirectory}
                                placeholder={defaultProjectsDirectory}
                                onChange={(event) =>
                                  onChange({ parentDirectory: event.target.value })
                                }
                              />
                              <QuietButton type="button" onClick={onChooseFolder}>
                                <FolderOpen aria-hidden="true" />
                                {t("Choose location")}
                              </QuietButton>
                            </LocalConsoleInlineActions>
                            {form.parentDirectory ? (
                              <QuietButton
                                type="button"
                                onClick={() => onChange({ parentDirectory: "" })}
                              >
                                {t("Use default location")}
                              </QuietButton>
                            ) : null}
                          </div>
                        </details>
                        <QuietButton
                          type="button"
                          onClick={() => onChange({ folderMode: "existing" })}
                        >
                          {t("Use an existing project folder")}
                        </QuietButton>
                      </>
                    ) : (
                      <>
                        <FormField label={t("Existing project folder")}>
                          <LocalConsoleInlineActions>
                            <InputShell
                              aria-label={t("Existing project folder")}
                              autoComplete="off"
                              value={form.workspacePath}
                              placeholder={t("Choose the folder containing your project")}
                              onChange={(event) => onChange({ workspacePath: event.target.value })}
                            />
                            <QuietButton type="button" onClick={onChooseFolder}>
                              <FolderOpen aria-hidden="true" />
                              {t("Choose folder")}
                            </QuietButton>
                          </LocalConsoleInlineActions>
                        </FormField>
                        <p>{t("Tenso will work in this folder, using the files already there.")}</p>
                        <QuietButton type="button" onClick={() => onChange({ folderMode: "new" })}>
                          {t("Create a new folder instead")}
                        </QuietButton>
                      </>
                    )}
                  </div>
                  <details className="local-console-field-wide product-disclosure">
                    <summary>{t("Add a description (optional)")}</summary>
                    <FormField label={t("Project description")}>
                      <TextareaShell
                        value={form.description}
                        maxLength={160}
                        onChange={(event) => onChange({ description: event.target.value })}
                        placeholder={t("What would you like to build?")}
                      />
                    </FormField>
                  </details>
                </LocalConsoleFormGrid>
              </LocalConsoleFieldGroup>
            ) : null}

            {(createStep === "provider" || (desktop && createStep === "project")) &&
            !authorizationReady ? (
              <section className={desktop ? "desktop-model-access" : undefined}>
                {desktop ? <h3>{t("Model access")}</h3> : null}
                {form.existingProjectId === undefined ? null : <p>{form.displayName}</p>}
                <LocalConsoleProviderSelector
                  compact={desktop}
                  value={form.accessMode}
                  onValueChange={(accessMode) => onChange({ accessMode })}
                  tuttiLogo={
                    desktop ? <Sparkles aria-hidden="true" /> : <BrandIcon src={tuttiLogoUrl} />
                  }
                  customIcon={<Plug aria-hidden="true" />}
                  creditNote={creditNote}
                  disabled={createPending}
                  customDisabled={form.existingProjectId !== undefined}
                />
                {form.accessMode === "managed" ? <ManagedSetupNotice compact={desktop} /> : null}
                {desktop && form.accessMode === "byok" ? (
                  <LocalConsoleModelFields
                    compact
                    form={form}
                    models={models}
                    pending={createPending}
                    onChange={onChange}
                    onDiscover={onDiscoverModels}
                  />
                ) : null}
              </section>
            ) : null}

            {createStep === "model" ? (
              <LocalConsoleModelFields
                form={form}
                models={models}
                pending={createPending}
                onChange={onChange}
                onDiscover={onDiscoverModels}
              />
            ) : null}

            {authorizationReady && launchPending ? (
              <PreparationProgress
                key={managedStage ?? "waiting"}
                label={
                  managedStage === "validating"
                    ? t("Checking model access…")
                    : managedStage === "launching"
                      ? t("Starting project…")
                      : t("Checking access…")
                }
              />
            ) : authorizationReady ? (
              <>
                <p role="status">{t("Managed launch paused")}</p>
              </>
            ) : null}

            {createStep === "surface" && !authorizationReady ? (
              <>
                <LocalConsoleSurfaceSelector
                  guideHref={TENSO_FEISHU_SETUP_GUIDE_URL}
                  value={form.surface}
                  disabled={createPending}
                  onValueChange={(surface) => onChange({ surface })}
                  tuttiLogo={
                    desktop ? <Sparkles aria-hidden="true" /> : <BrandIcon src={tuttiLogoUrl} />
                  }
                  feishuIcon={<MessagesSquare aria-hidden="true" />}
                />
                <p>
                  {t(
                    "Each project uses one collaboration surface. This choice cannot be changed later.",
                  )}
                </p>
              </>
            ) : null}
          </>
        )}
      </LocalConsoleCreateDialog>
      {feishuConnection === null ? null : (
        <FeishuAutoGroupDialog
          projectName={feishuConnection.projectName}
          {...(feishuConnection.relayProjectRef
            ? { relayProjectRef: feishuConnection.relayProjectRef }
            : {})}
          onClose={() => onFeishuConnectionOpenChange(false)}
        />
      )}
    </>
  );
  if (renderSurface) return renderSurface(dialogs);

  return (
    <TuttiProductPage onBrandClick={onRefresh}>
      <ProductShell>
        <ProjectCenterCard
          className="local-console-card"
          title={t("Projects")}
          accountName={accountName}
          accountAction={
            <>
              <QuietButton asChild>
                <a
                  href={new URL("/projects?panel=credits", projectCenterHref).toString()}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {creditNote ?? t("Credits")}
                </a>
              </QuietButton>
              <ProjectAccountSignOutButton pending={signOutPending} onSignOut={onSignOut} />
            </>
          }
          aria-label={t("Tenso Local Console")}
        >
          <ProjectScopeToolbar
            items={[
              { id: "joined", label: t("Your projects"), href: projectCenterHref },
              { id: "local", label: t("This computer"), href: "/console", current: true },
            ]}
            action={
              <LocalConsoleScopeActions
                createDisabled={sessionLoading || sessionError !== null}
                projectsLoading={projectsLoading}
                onCreate={() => onCreateOpenChange(true)}
                onPackageUpdate={onPackageUpdate}
                onRefresh={onRefresh}
                {...(packageUpdateAction === undefined ? {} : { packageUpdateAction })}
              />
            }
          />
          <ProjectListSurface aria-label={t("Projects on this computer")}>
            {projectsLoading || sessionLoading ? (
              <ProjectListStateRow aria-label={t("Loading local projects")}>
                <LoadingLines />
              </ProjectListStateRow>
            ) : sessionError !== null ? (
              <ProjectListStateRow>
                <EmptyState>{sessionError}</EmptyState>
              </ProjectListStateRow>
            ) : visibleProjects.length === 0 ? (
              <ProjectListStateRow>
                <EmptyState>{t("No available projects on this computer.")}</EmptyState>
              </ProjectListStateRow>
            ) : (
              visibleProjects.map(projectRow)
            )}
          </ProjectListSurface>
          {version === undefined ? null : (
            <footer
              className="local-console-version"
              aria-label={t("Tenso version {0}", { "0": version })}
            >
              Tenso {version}
            </footer>
          )}
        </ProjectCenterCard>

        {dialogs}
      </ProductShell>
    </TuttiProductPage>
  );
}

function ManagedSetupNotice({ compact = false }: { compact?: boolean }) {
  const t = useUiText();

  if (compact)
    return (
      <p className="desktop-consent">
        {t("Uses your Tenso credit for team and background AI work. Revoke access in Account.")}
      </p>
    );
  return (
    <p>
      {t(
        "Uses your Tenso credit for team and background AI work. Manage access in project settings.",
      )}
    </p>
  );
}
