import { useUiText } from "../failure-notice.js";
import * as Dialog from "@radix-ui/react-dialog";
import { createContext, useContext } from "react";
import { Slot } from "@radix-ui/react-slot";
import { ArrowRight, CircleHelp, Copy, Radio, RefreshCw, Terminal, X } from "lucide-react";
import type { ComponentPropsWithoutRef, MouseEventHandler, ReactElement, ReactNode } from "react";

import { cn } from "../../utils/index.js";
import { ActionButton, IconButton, QuietButton } from "../button.js";
import { FormMessage, InputShell, Tooltip } from "../primitives/index.js";
import { FeishuSetupNote } from "./feishu-setup-note.js";

export {
  HomepageEntryLayout,
  ProductEntryAuthForm,
  ProductEntryFootnote,
  type HomepageEntryLayoutProps,
  type ProductEntryAuthFormProps,
  type ProductEntryFootnoteProps,
} from "./homepage-entry.js";
export {
  HOMEPAGE_MOTION_MEDIA_QUERY,
  HomepageMotion,
  HomepageMotionPlayer,
  useHomepageMotionAvailable,
  type HomepageMotionAssets,
  type HomepageMotionPlayerProps,
  type HomepageMotionProps,
} from "./homepage-motion.js";
export {
  ProductTourDialog,
  ProductTourPill,
  type ProductTourDialogProps,
  type ProductTourPillProps,
} from "./product-tour.js";

import { ProjectListStatusIcon, type ProjectListStatus } from "./project-status-icon.js";
export {
  ProjectListStatusIcon,
  type ProjectListStatus,
  type ProjectListStatusIconProps,
} from "./project-status-icon.js";

export * from "./desktop-content.js";

export type ProductCardProps = ComponentPropsWithoutRef<"section"> & {
  asChild?: boolean;
};

export function ProductCard({ asChild = false, className, ...props }: ProductCardProps) {
  const Component = asChild ? Slot : "section";

  return <Component className={cn("product-card", className)} {...props} />;
}

type ProductCardSlotProps = ComponentPropsWithoutRef<"div"> & {
  children: ReactNode;
};

function ProductCardHeader({ children, className, ...props }: ProductCardSlotProps) {
  return (
    <div className={cn("product-card-header", className)} {...props}>
      {children}
    </div>
  );
}

function ProductCardBody({ children, className, ...props }: ProductCardSlotProps) {
  return (
    <div className={cn("product-card-body", className)} {...props}>
      {children}
    </div>
  );
}

function ProductCardFeedback({ children, className, ...props }: ProductCardSlotProps) {
  return (
    <div className={cn("product-card-feedback", className)} {...props}>
      {children}
    </div>
  );
}

function ProductCardFooter({ children, className, ...props }: ProductCardSlotProps) {
  return (
    <div className={cn("product-card-footer", className)} {...props}>
      {children}
    </div>
  );
}

export type ProductCardSize = "standard" | "wide";

export type AuthCardProps = Omit<ComponentPropsWithoutRef<"form">, "action" | "title"> & {
  title: string;
  description: ReactNode;
  children: ReactNode;
  action: ReactNode;
  feedback?: ReactNode;
  secondaryAction?: ReactNode;
  size?: ProductCardSize;
};

export function AuthCard({
  title,
  description,
  children,
  action,
  feedback,
  secondaryAction,
  size = "standard",
  className,
  ...props
}: AuthCardProps) {
  return (
    <ProductCard
      className={cn("entry-card auth-card", size === "wide" ? "is-wide" : undefined, className)}
      asChild
    >
      <form {...props}>
        <section className="auth-card-intro">
          <ProductCardHeader className="auth-card-header">
            <h1>{title}</h1>
            {description ? <p>{description}</p> : null}
          </ProductCardHeader>
        </section>
        <section className="auth-card-action">
          <div className="auth-card-action-content">
            <ProductCardBody>{children}</ProductCardBody>
            {secondaryAction === undefined ? null : (
              <div className="auth-card-secondary">{secondaryAction}</div>
            )}
            {feedback === undefined ? null : <ProductCardFeedback>{feedback}</ProductCardFeedback>}
            <ProductCardFooter>{action}</ProductCardFooter>
          </div>
        </section>
      </form>
    </ProductCard>
  );
}

export type InviteSummaryProps = ComponentPropsWithoutRef<"section"> & {
  projectName: string;
  hostLabel: string;
  hostOnline?: boolean;
  members?: ReactNode;
  invitedBy?: string;
};

export function InviteSummary({
  projectName,
  hostLabel,
  hostOnline = false,
  members,
  invitedBy,
  className,
  ...props
}: InviteSummaryProps) {
  const t = useUiText();

  return (
    <section
      className={cn("invite-summary", className)}
      aria-label={t("Project invitation")}
      {...props}
    >
      <div className="invite-project">
        <h2>{projectName}</h2>
        <p className={cn("project-line", hostOnline ? "is-online" : "is-offline")}>
          <span className="status-dot" aria-hidden="true" />
          {hostLabel}
        </p>
      </div>
      {members === undefined ? null : <div className="invite-members">{members}</div>}
      {invitedBy === undefined ? null : (
        <div className="invite-meta">
          <span>{t("Invited by")}</span>
          <strong>{invitedBy}</strong>
        </div>
      )}
    </section>
  );
}

export type AccountRowProps = ComponentPropsWithoutRef<"div"> & {
  label: string;
  value: ReactNode;
  action?: ReactNode;
};

export function AccountRow({ label, value, action, className, ...props }: AccountRowProps) {
  return (
    <div className={cn("account-row", className)} {...props}>
      <div>
        <span>{label}</span>
        <strong>{value}</strong>
      </div>
      {action}
    </div>
  );
}

export type ProjectCenterCardProps = Omit<ComponentPropsWithoutRef<"section">, "title"> & {
  title: ReactNode;
  accountName?: ReactNode;
  accountAction?: ReactNode;
  children: ReactNode;
};

export function ProjectCenterCard({
  title,
  accountName,
  accountAction,
  children,
  className,
  ...props
}: ProjectCenterCardProps) {
  const t = useUiText();

  return (
    <ProductCard className={cn("project-center-card", className)} {...props}>
      <header className="project-center-card-header">
        <h1>{title}</h1>
        {accountName === undefined && accountAction === undefined ? null : (
          <div
            className="project-center-account"
            aria-label={accountName === undefined ? t("Page actions") : t("Signed in user")}
          >
            {accountName === undefined ? null : (
              <span className="project-center-account-name">{accountName}</span>
            )}
            {accountAction}
          </div>
        )}
      </header>
      {children}
    </ProductCard>
  );
}

export type ProjectCenterHeaderActionProps = ComponentPropsWithoutRef<"div"> & {
  action: ReactElement<{ "aria-describedby"?: string }>;
  description?: ReactNode;
  descriptionId?: string;
  disabledTrigger?: boolean;
};

export function ProjectCenterHeaderAction({
  action,
  description,
  descriptionId,
  disabledTrigger = false,
  className,
  ...props
}: ProjectCenterHeaderActionProps) {
  return (
    <div className={cn("project-center-header-action", className)} {...props}>
      {description === undefined ? (
        action
      ) : (
        <Tooltip
          content={description}
          disabledTrigger={disabledTrigger}
          side="bottom"
          {...(descriptionId === undefined ? {} : { contentId: descriptionId })}
        >
          {action}
        </Tooltip>
      )}
    </div>
  );
}

export type ProjectScopeNavigationItem = {
  id: string;
  label: ReactNode;
  href: string;
  current?: boolean;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
};

export type ProjectScopeNavigationProps = Omit<ComponentPropsWithoutRef<"nav">, "children"> & {
  items: readonly ProjectScopeNavigationItem[];
};

export function ProjectScopeNavigation({
  items,
  className,
  ...props
}: ProjectScopeNavigationProps) {
  const t = useUiText();

  return (
    <nav
      className={cn("project-scope-navigation", className)}
      aria-label={t("Project scope")}
      {...props}
    >
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <a
              href={item.href}
              aria-current={item.current === true ? "page" : undefined}
              {...(item.current !== true && item.onClick === undefined
                ? {}
                : {
                    onClick: (event) => {
                      if (item.current === true) {
                        event.preventDefault();
                      }
                      item.onClick?.(event);
                    },
                  })}
            >
              {item.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export type ProjectScopeToolbarProps = ComponentPropsWithoutRef<"section"> & {
  items: readonly ProjectScopeNavigationItem[];
  action: ReactNode;
};

export function ProjectScopeToolbar({
  items,
  action,
  className,
  ...props
}: ProjectScopeToolbarProps) {
  return (
    <section className={cn("project-scope-toolbar", className)} {...props}>
      <ProjectScopeNavigation items={items} />
      <div className="project-scope-toolbar-action">{action}</div>
    </section>
  );
}

export type ProjectLaunchCommandProps = ComponentPropsWithoutRef<"section"> & {
  command: string;
  terminalLabel?: ReactNode;
  copyLabel?: ReactNode;
  copyAriaLabel?: string;
  commandAriaLabel?: string;
  onCopyCommand?: (command: string) => void;
};

export function ProjectLaunchCommand({
  command,
  terminalLabel,
  copyLabel = "Copy",
  copyAriaLabel,
  commandAriaLabel,
  onCopyCommand,
  className,
  ...props
}: ProjectLaunchCommandProps) {
  const t = useUiText();
  commandAriaLabel ??= t("Launch command");
  copyAriaLabel ??= t("Copy launch command");
  terminalLabel ??= t("Install and start in your terminal");

  return (
    <section className={cn("project-launch-terminal", className)} {...props}>
      <div className="project-launch-terminal-bar">
        <span>{terminalLabel}</span>
        {onCopyCommand === undefined ? null : (
          <QuietButton
            className="project-launch-copy-button"
            type="button"
            aria-label={copyAriaLabel}
            onClick={() => onCopyCommand(command)}
          >
            <Copy aria-hidden="true" />
            {copyLabel}
          </QuietButton>
        )}
      </div>
      <pre className="project-launch-command-block" aria-label={commandAriaLabel}>
        <code>
          <span className="project-launch-command-line">
            <span className="project-launch-command-prompt" aria-hidden="true">
              &gt;
            </span>
            <span>{command}</span>
          </span>
        </code>
      </pre>
    </section>
  );
}

export type ProjectLocalHandoffDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  status?: "opening" | "failed";
  description: ReactNode;
  command: string;
  onCopyCommand?: (command: string) => void;
  retryHref?: string;
  onRetry?: MouseEventHandler<HTMLAnchorElement>;
  downloads?: ReactNode;
};

export function ProjectLocalHandoffDialog({
  open,
  onOpenChange,
  status = "opening",
  description,
  command,
  onCopyCommand,
  retryHref,
  onRetry,
  downloads,
}: ProjectLocalHandoffDialogProps) {
  const t = useUiText();

  return (
    <ProductEntryDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("Projects on this computer")}
      description={
        status === "opening" ? t("Opening Tenso…") : t("Tenso did not open in this tab.")
      }
      className="project-local-handoff-dialog-card"
    >
      <div className="project-local-handoff-dialog-body">
        <div className="project-local-handoff-intro">
          <span className="project-local-handoff-icon" aria-hidden="true">
            <Terminal />
          </span>
          <p>{description}</p>
        </div>
        {downloads}
        {downloads ? (
          <details>
            <summary>{t("Install from Terminal")}</summary>
            <ProjectLaunchCommand
              command={command}
              {...(onCopyCommand === undefined ? {} : { onCopyCommand })}
            />
          </details>
        ) : (
          <ProjectLaunchCommand
            command={command}
            {...(onCopyCommand === undefined ? {} : { onCopyCommand })}
          />
        )}
        {status !== "failed" || retryHref === undefined ? null : (
          <div className="project-local-handoff-actions">
            <ActionButton asChild>
              <a href={retryHref} {...(onRetry === undefined ? {} : { onClick: onRetry })}>
                <RefreshCw aria-hidden="true" />
                {t("Retry")}
              </a>
            </ActionButton>
          </div>
        )}
      </div>
    </ProductEntryDialog>
  );
}

export type LocalConsoleFeishuConnectionState =
  | "loading"
  | "pairing_required"
  | "connected"
  | "not_recoverable"
  | "account_handoff_required"
  | "unavailable";

export type LocalConsoleFeishuConnectionDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectName: string;
  state: LocalConsoleFeishuConnectionState;
  command?: string;
  groupUrl?: string;
  unavailableMessage?: ReactNode;
  onCopyCommand?: (command: string) => void;
  guideHref?: string;
};

export function LocalConsoleFeishuConnectionDialog({
  open,
  onOpenChange,
  projectName,
  state,
  command,
  groupUrl,
  unavailableMessage,
  onCopyCommand,
  guideHref,
}: LocalConsoleFeishuConnectionDialogProps) {
  const t = useUiText();

  const status =
    state === "loading"
      ? {
          icon: <RefreshCw aria-hidden="true" />,
          message: t("Reading the connection state from the running Host…"),
        }
      : state === "pairing_required"
        ? {
            icon: <Terminal aria-hidden="true" />,
            message: t("In the target Feishu group, send this command once."),
          }
        : state === "connected"
          ? {
              icon: <Radio aria-hidden="true" />,
              message: t("This project is connected to its Feishu project group."),
            }
          : state === "not_recoverable"
            ? {
                icon: <CircleHelp aria-hidden="true" />,
                message: t(
                  "The previous pairing command is no longer available. Stop and Resume this project to issue a new one.",
                ),
              }
            : state === "account_handoff_required"
              ? {
                  icon: <CircleHelp aria-hidden="true" />,
                  message: t(
                    "This Host needs a fresh Tenso account handoff. Sign in to Local Console again, then Stop and Resume the project.",
                  ),
                }
              : {
                  icon: <CircleHelp aria-hidden="true" />,
                  message:
                    unavailableMessage ??
                    t(
                      "The Feishu connection state is temporarily unavailable. Try again from Connect.",
                    ),
                };

  return (
    <ProductEntryDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("Feishu connection")}
      description={t("Connect {0} to a Feishu project group.", { "0": projectName })}
      className="project-local-handoff-dialog-card"
    >
      <div className="project-local-handoff-dialog-body">
        <div className="project-local-handoff-intro" aria-live="polite">
          <span className="project-local-handoff-icon" aria-hidden="true">
            {status.icon}
          </span>
          <p>
            {state === "pairing_required" ? (
              <>{t("First, add the Tenso bot to your Feishu group.")} </>
            ) : null}
            {status.message}
          </p>
        </div>
        {state === "pairing_required" && command !== undefined ? (
          <ProjectLaunchCommand
            command={command}
            terminalLabel={t("Send in the target Feishu group")}
            copyAriaLabel={t("Copy connection command")}
            commandAriaLabel={t("Connection command")}
            {...(onCopyCommand === undefined ? {} : { onCopyCommand })}
          />
        ) : null}
        {state === "connected" && groupUrl !== undefined ? (
          <ActionButton asChild>
            <a href={groupUrl} target="_blank" rel="noopener noreferrer">
              {t("Open in Feishu")}
            </a>
          </ActionButton>
        ) : null}
        {state !== "connected" && guideHref ? <FeishuSetupNote guideHref={guideHref} /> : null}
      </div>
    </ProductEntryDialog>
  );
}

export type ProjectListProps = ComponentPropsWithoutRef<"ul"> & {
  children: ReactNode;
};

export function ProjectList({ children, className, ...props }: ProjectListProps) {
  const t = useUiText();

  return (
    <ul className={cn("project-list", className)} aria-label={t("Recent projects")} {...props}>
      {children}
    </ul>
  );
}

export type ProjectListSurfaceProps = ComponentPropsWithoutRef<"section"> & {
  children: ReactNode;
};

export function ProjectListSurface({ children, className, ...props }: ProjectListSurfaceProps) {
  return (
    <section className={cn("project-list-surface", className)} {...props}>
      <ProjectList>{children}</ProjectList>
    </section>
  );
}

export type ProjectListDetail = {
  label: string;
  value: ReactNode;
};

export type ProjectListRowProps = Omit<ComponentPropsWithoutRef<"button">, "title"> & {
  title: ReactNode;
  status: Exclude<ProjectListStatus, "stopped">;
  details: readonly [ProjectListDetail, ProjectListDetail];
};

export function ProjectListRow({
  title,
  status,
  details,
  className,
  disabled,
  ...props
}: ProjectListRowProps) {
  return (
    <li className="project-list-item">
      <button
        className={cn(
          "project-list-row",
          status === "online" || status === "connecting" ? "is-active" : "is-inactive",
          className,
        )}
        type="button"
        disabled={disabled}
        {...props}
      >
        <ProjectListStatusIcon status={status} />
        <span className="project-list-identity">
          <strong>{title}</strong>
        </span>
        {details.map((detail) => (
          <span className="project-list-detail" key={detail.label}>
            <small>{detail.label}</small>
            <strong>{detail.value}</strong>
          </span>
        ))}
        <ArrowRight aria-hidden="true" />
      </button>
    </li>
  );
}

export type ProjectListStateRowProps = ComponentPropsWithoutRef<"li"> & {
  children: ReactNode;
};

export function ProjectListStateRow({ children, className, ...props }: ProjectListStateRowProps) {
  return (
    <li className={cn("project-list-item project-list-state-row", className)} {...props}>
      {children}
    </li>
  );
}

const ProductEntryDialogsSuspended = createContext(false);

/** Hide portalled forms during a full-window lifecycle notice without discarding their drafts. */
export function ProductEntryDialogScope(props: { suspended: boolean; children: ReactNode }) {
  return (
    <ProductEntryDialogsSuspended.Provider value={props.suspended}>
      {props.children}
    </ProductEntryDialogsSuspended.Provider>
  );
}

export type ProductEntryDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  headerAction?: ReactNode;
  children: ReactNode;
  closeDisabled?: boolean;
  explicitCloseOnly?: boolean;
  className?: string;
};

export function ProductEntryDialog({
  open,
  onOpenChange,
  title,
  description,
  headerAction,
  children,
  closeDisabled = false,
  explicitCloseOnly = false,
  className,
}: ProductEntryDialogProps) {
  const t = useUiText();

  const suspended = useContext(ProductEntryDialogsSuspended);
  return (
    <Dialog.Root
      open={open && !suspended}
      onOpenChange={(nextOpen) => {
        if (nextOpen || !closeDisabled) {
          onOpenChange(nextOpen);
        }
      }}
    >
      <Dialog.Overlay className="product-entry-dialog-overlay" />
      <Dialog.Content
        asChild
        onCloseAutoFocus={(event) => {
          if (suspended) event.preventDefault();
        }}
        {...(description === undefined ? { "aria-describedby": undefined } : {})}
        onEscapeKeyDown={(event) => {
          if (closeDisabled || explicitCloseOnly) {
            event.preventDefault();
          }
        }}
        onInteractOutside={(event) => {
          if (closeDisabled || explicitCloseOnly) {
            event.preventDefault();
          }
        }}
        onPointerDownOutside={(event) => {
          if (closeDisabled || explicitCloseOnly) {
            event.preventDefault();
          }
        }}
      >
        <ProductCard className={cn("product-entry-dialog-card", className)}>
          <header className="product-entry-dialog-header">
            <div>
              <Dialog.Title>{title}</Dialog.Title>
              {description === undefined ? null : (
                <Dialog.Description>{description}</Dialog.Description>
              )}
            </div>
            <div className="product-entry-dialog-actions">
              {headerAction}
              <Dialog.Close asChild>
                <IconButton
                  type="button"
                  label={t("Close")}
                  icon={<X aria-hidden="true" />}
                  disabled={closeDisabled}
                />
              </Dialog.Close>
            </div>
          </header>
          {children}
        </ProductCard>
      </Dialog.Content>
    </Dialog.Root>
  );
}

export type ProjectJoinDialogProps = Omit<ComponentPropsWithoutRef<"form">, "children"> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  inputLabel: string;
  placeholder?: string;
  value: string;
  error?: ReactNode;
  actionLabel?: ReactNode;
  onValueChange: (value: string) => void;
};

export function ProjectJoinDialog({
  open,
  onOpenChange,
  inputLabel,
  placeholder,
  value,
  error,
  actionLabel = "Continue",
  onValueChange,
  className,
  ...props
}: ProjectJoinDialogProps) {
  const t = useUiText();

  return (
    <ProductEntryDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("Join a project")}
      description={t("Paste an invitation link or the full invitation message.")}
      className="project-join-dialog-card"
    >
      <form className={cn("project-join-dialog-form", className)} {...props}>
        <div className="project-join-dialog-body">
          <InputShell
            type="text"
            aria-label={inputLabel}
            value={value}
            onChange={(event) => onValueChange(event.target.value)}
            autoFocus
            {...(placeholder === undefined ? {} : { placeholder })}
          />
          {error === undefined || error === null ? null : <FormMessage>{error}</FormMessage>}
        </div>
        <footer className="project-join-dialog-actions">
          <ActionButton type="submit" disabled={value.trim() === ""}>
            {actionLabel}
            <ArrowRight aria-hidden="true" />
          </ActionButton>
        </footer>
      </form>
    </ProductEntryDialog>
  );
}

export type LocalConsoleCreateDialogProps = Omit<
  ComponentPropsWithoutRef<"form">,
  "action" | "title"
> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  steps: readonly string[];
  currentStep: number;
  children: ReactNode;
  action: ReactNode;
  backAction?: ReactNode;
  feedback?: ReactNode;
  closeDisabled?: boolean;
  explicitCloseOnly?: boolean;
  compact?: boolean;
};

/** Shared form rhythm for creation and existing-project model access. */
export function LocalConsoleDialogForm({
  children,
  action,
  backAction,
  feedback,
  className,
  ...props
}: Omit<ComponentPropsWithoutRef<"form">, "action"> & {
  action: ReactNode;
  backAction?: ReactNode;
  feedback?: ReactNode;
}) {
  return (
    <form className={cn("local-console-create-form", className)} {...props}>
      <div className="local-console-create-body">{children}</div>
      {feedback === undefined ? null : (
        <div className="local-console-create-feedback">{feedback}</div>
      )}
      <footer className="local-console-create-actions">
        <div>{backAction}</div>
        <div>{action}</div>
      </footer>
    </form>
  );
}

export function LocalConsoleCreateDialog({
  open,
  onOpenChange,
  steps,
  currentStep,
  children,
  action,
  backAction,
  feedback,
  closeDisabled = false,
  explicitCloseOnly = false,
  compact = false,
  className,
  ...props
}: LocalConsoleCreateDialogProps) {
  const t = useUiText();

  return (
    <ProductEntryDialog
      open={open}
      onOpenChange={onOpenChange}
      title={compact && currentStep > 0 ? t("Model access") : t("New project")}
      {...(compact
        ? {}
        : { description: t("Step {0} of {1}", { "0": currentStep + 1, "1": steps.length }) })}
      closeDisabled={closeDisabled}
      explicitCloseOnly={explicitCloseOnly}
      className={cn("local-console-create-card", compact && "desktop-create-card")}
    >
      {compact ? null : (
        <ol className="local-console-create-steps" aria-label={t("New project steps")}>
          {steps.map((step, index) => (
            <li
              className={cn(
                index === currentStep ? "is-current" : undefined,
                index < currentStep ? "is-complete" : undefined,
              )}
              aria-current={index === currentStep ? "step" : undefined}
              key={step}
            >
              <span aria-hidden="true">{index + 1}</span>
              <small>{step}</small>
            </li>
          ))}
        </ol>
      )}
      <LocalConsoleDialogForm
        className={className}
        action={action}
        backAction={backAction}
        feedback={feedback}
        {...props}
      >
        {children}
      </LocalConsoleDialogForm>
    </ProductEntryDialog>
  );
}

export type LocalConsoleFormGridProps = ComponentPropsWithoutRef<"div"> & {
  children: ReactNode;
};

export function LocalConsoleFormGrid({ children, className, ...props }: LocalConsoleFormGridProps) {
  return (
    <div className={cn("local-console-form-grid", className)} {...props}>
      {children}
    </div>
  );
}

export type LocalConsoleInlineActionsProps = ComponentPropsWithoutRef<"div"> & {
  children: ReactNode;
};

export function LocalConsoleInlineActions({
  children,
  className,
  ...props
}: LocalConsoleInlineActionsProps) {
  return (
    <div className={cn("local-console-inline-actions", className)} {...props}>
      {children}
    </div>
  );
}

export { LocalConsoleProviderSelector } from "./provider-selector.js";

export type LocalConsoleFieldGroupProps = ComponentPropsWithoutRef<"section"> & {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
};

export function ProductDisclosure({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <details className="local-console-field-group product-disclosure">
      <summary>{title}</summary>
      <div className="local-console-field-group-body">{children}</div>
    </details>
  );
}

export function LocalConsoleFieldGroup({
  title,
  description,
  children,
  className,
  ...props
}: LocalConsoleFieldGroupProps) {
  return (
    <section className={cn("local-console-field-group", className)} {...props}>
      <header>
        <strong>{title}</strong>
        {description === undefined ? null : <small>{description}</small>}
      </header>
      <div className="local-console-field-group-body">{children}</div>
    </section>
  );
}

export {
  LocalConsoleSurfaceSelector,
  type LocalConsoleSurfaceSelectorProps,
} from "./surface-selector.js";
export { ProductChoiceCards } from "./choice-cards.js";
export {
  ProductCardBody,
  ProductEntrySummary,
  ProductMetricList,
  ProductAccessRow,
} from "./content.js";

export type LocalConsoleProjectPathProps = Omit<ComponentPropsWithoutRef<"span">, "children"> & {
  path: string;
};

export function LocalConsoleProjectPath({
  path,
  className,
  ...props
}: LocalConsoleProjectPathProps) {
  const separatorIndex = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const hasTrailingName = separatorIndex > 0 && separatorIndex < path.length - 1;

  return (
    <span className={cn("local-console-project-path", className)} title={path} {...props}>
      {hasTrailingName ? (
        <>
          <span className="local-console-project-path-prefix">{path.slice(0, separatorIndex)}</span>
          <span className="local-console-project-path-separator">{path[separatorIndex]}</span>
          <span className="local-console-project-path-name">{path.slice(separatorIndex + 1)}</span>
        </>
      ) : (
        <span className="local-console-project-path-name">{path}</span>
      )}
    </span>
  );
}

export type LocalConsoleProjectRowProps = ComponentPropsWithoutRef<"li"> & {
  title: ReactNode;
  status: "online" | "connecting" | "stopped";
  path: string;
  createdLabel: ReactNode;
  modelLabel?: ReactNode;
  surfaceLabel?: ReactNode;
  actions: ReactNode;
};

export function LocalConsoleProjectRow({
  title,
  status,
  path,
  createdLabel,
  modelLabel,
  surfaceLabel,
  actions,
  className,
  ...props
}: LocalConsoleProjectRowProps) {
  return (
    <li className={cn("project-list-item", "local-console-project-item", className)} {...props}>
      <div
        className={cn(
          "local-console-project-row",
          status === "stopped" ? "is-inactive" : "is-active",
        )}
      >
        <ProjectListStatusIcon status={status} />
        <span className="project-list-identity">
          <span className="local-console-project-title">
            <strong>{title}</strong>
          </span>
          {modelLabel === undefined && surfaceLabel === undefined ? null : (
            <span className="local-console-project-signals">
              {modelLabel === undefined ? null : (
                <small className="local-console-provider-model">{modelLabel}</small>
              )}
              {surfaceLabel === undefined ? null : (
                <small className="local-console-project-surface">{surfaceLabel}</small>
              )}
            </span>
          )}
        </span>
        <span className="local-console-project-metadata">
          <strong className="local-console-project-date">{createdLabel}</strong>
          <LocalConsoleProjectPath path={path} />
        </span>
        <span className="local-console-project-actions">{actions}</span>
      </div>
    </li>
  );
}

export { ActionButton, QuietButton };
export { ProductAccountActions, ProjectOverviewRow } from "./project-overview.js";
export * from "./project-studio.js";
export { MacDownloadButton } from "./mac-download.js";
