import { useCloseDesktopNavigation } from "../layout/desktop.js";
import { useUiText } from "../failure-notice.js";
import { useEffect, useRef, type ReactNode, type ComponentPropsWithoutRef } from "react";
import {
  ChevronRight,
  Folder,
  FolderOpen,
  LogIn,
  MoreHorizontal,
  Plus,
  Clock3,
} from "lucide-react";
import { cn } from "../../utils/index.js";
import { FormField, InputShell } from "../primitives/index.js";
import { ActionButton, TextButton } from "../button.js";

/** Equally discoverable creation and invitation entries in the project sidebar. */
export function DesktopProjectEntryActions(props: {
  createDisabled?: boolean;
  createHref?: string | undefined;
  createLabel?: string | undefined;
  onCreate: () => void;
  onJoin: () => void;
}) {
  const t = useUiText();
  const closeNavigation = useCloseDesktopNavigation();
  const create = () => {
    closeNavigation?.();
    props.onCreate();
  };
  const join = () => {
    closeNavigation?.();
    props.onJoin();
  };

  return (
    <div className="desktop-project-entry-actions">
      {props.createHref ? (
        <a
          href={props.createHref}
          aria-label={props.createLabel ?? t("New project")}
          onClick={create}
        >
          <Plus aria-hidden="true" /> {props.createLabel ?? t("New")}
        </a>
      ) : (
        <button
          type="button"
          aria-label={props.createLabel ?? t("New project")}
          disabled={props.createDisabled}
          onClick={create}
        >
          <Plus aria-hidden="true" /> {props.createLabel ?? t("New")}
        </button>
      )}
      <button type="button" aria-label={t("Join project")} onClick={join}>
        <LogIn aria-hidden="true" /> {t("Join")}
      </button>
    </div>
  );
}

/** A full-window lifecycle notice; the caller retains project and native authority. */
export function DesktopQuitNotice(props: {
  message: string;
  projects: { id: string; name: string; onOpen: () => void }[];
  onBack: () => void;
  onWindowDrag?: () => void;
}) {
  const t = useUiText();

  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    ref.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return (
    <div
      className="desktop-notice-page"
      onMouseDown={(event) => {
        if (
          event.button === 0 &&
          event.isTrusted &&
          event.target instanceof Element &&
          !event.target.closest("button, a")
        )
          props.onWindowDrag?.();
      }}
    >
      <section className="desktop-exit-notice" aria-label={t("Quit Tenso")} tabIndex={-1} ref={ref}>
        <Clock3 className="desktop-notice-icon" aria-hidden="true" />
        <h1>{t("Before you quit")}</h1>
        <p>{props.message}</p>
        {props.projects.length ? (
          <div className="desktop-notice-projects">
            {props.projects.map((project) => (
              <button type="button" key={project.id} onClick={project.onOpen}>
                <Folder aria-hidden="true" />
                <span>{project.name}</span>
                <ChevronRight aria-hidden="true" />
              </button>
            ))}
          </div>
        ) : null}
        <ActionButton type="button" onClick={props.onBack}>
          {t("Back to Tenso")}
        </ActionButton>
      </section>
    </div>
  );
}

/** Controlled presentation; directory allocation and picker authority stay with the caller. */
export function ProjectLocationFields(props: {
  name: string;
  location: string;
  existingFolder: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  onNameChange: (name: string) => void;
  onChooseLocation: () => void;
  onToggleFolderMode: () => void;
  children?: ReactNode;
}) {
  const t = useUiText();

  return (
    <div className="desktop-project-fields">
      <FormField label={t("Project name")}>
        <InputShell
          autoComplete="off"
          value={props.name}
          maxLength={80}
          disabled={props.disabled}
          onChange={(event) => props.onNameChange(event.target.value)}
          placeholder={t("e.g. Weekend notes")}
          autoFocus={props.autoFocus}
        />
      </FormField>
      <div className="desktop-folder-options">
        <button
          type="button"
          className="desktop-saved-location"
          disabled={props.disabled}
          onClick={props.onChooseLocation}
          aria-label={t("Change project location: {0}", {
            "0": props.location || t("Choose folder"),
          })}
        >
          <span>
            {props.existingFolder && !props.location
              ? t("Choose project folder")
              : t("Saved in {0}", { "0": props.location })}
          </span>
          <ChevronRight aria-hidden="true" />
        </button>
        <details className="desktop-folder-menu">
          <summary aria-label={t("Folder options")}>
            <MoreHorizontal aria-hidden="true" />
          </summary>
          <button type="button" disabled={props.disabled} onClick={props.onToggleFolderMode}>
            {props.existingFolder ? t("Create a new folder") : t("Use an existing folder")}
          </button>
        </details>
      </div>
      {props.children}
    </div>
  );
}

/** Lightweight initial state; project navigation belongs to the App sidebar. */
export function DesktopStart(props: {
  error?: string | undefined;
  action?: ReactNode;
  title?: string;
}) {
  const t = useUiText();

  return (
    <section className="desktop-start" aria-label={t("Get started")}>
      <FolderOpen aria-hidden="true" />
      <h1>{props.title ?? t("A space for your next idea")}</h1>
      {props.error ? <p>{props.error}</p> : null}
      {props.action}
    </section>
  );
}

/** Shared project-settings canvas, with the page title supplied by the App toolbar. */
export function DesktopSettingsContent({
  className,
  ...props
}: ComponentPropsWithoutRef<"section">) {
  return <section className={cn("desktop-settings-content", className)} {...props} />;
}

export function DesktopSettingsSection(props: {
  id?: string;
  title: string;
  action?: ReactNode;
  tone?: "subtle";
  children: ReactNode;
}) {
  return (
    <section
      id={props.id}
      className={cn("desktop-settings-section", props.tone === "subtle" && "is-subtle")}
      aria-label={props.title}
    >
      <div className="desktop-settings-section-heading">
        <h2>{props.title}</h2>
        {props.action}
      </div>
      {props.children}
    </section>
  );
}

export function DesktopSettingRow(props: { label: ReactNode; children?: ReactNode }) {
  return (
    <div className="desktop-setting-row">
      <div className="desktop-setting-label">{props.label}</div>
      {props.children}
    </div>
  );
}

/** Compact metadata for settings rows; long values retain their full hover text. */
export function DesktopSettingValue(props: { value: string; detail?: string }) {
  return (
    <span
      className="desktop-setting-inline-value"
      title={props.detail ? `${props.value} (${props.detail})` : props.value}
    >
      {props.value}
      {props.detail ? <span className="desktop-setting-detail"> ({props.detail})</span> : null}
    </span>
  );
}

/** A trailing setting action, shared by member and model-access controls. */
export function DesktopSettingInlineAction({
  children,
  className,
  ...props
}: ComponentPropsWithoutRef<"button">) {
  return (
    <TextButton className={cn("desktop-setting-inline-action", className)} {...props}>
      <span>{children}</span>
      <ChevronRight aria-hidden="true" />
    </TextButton>
  );
}

export function DesktopSettingAction(props: {
  label: string;
  value?: ReactNode;
  hint?: string;
  disabled?: boolean;
  onClick: () => void;
  tone?: "danger";
}) {
  return (
    <button
      type="button"
      className={`desktop-setting-row is-button${props.tone === "danger" ? " is-danger" : ""}`}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <span>{props.label}</span>
      <span className="desktop-setting-value">
        {props.value}
        {props.hint ? <span className="desktop-setting-action-hint">{props.hint}</span> : null}
      </span>
      <ChevronRight aria-hidden="true" />
    </button>
  );
}

/** Native disclosure only stores expansion; children retain their own controllers. */
export function DesktopSettingsDisclosure(props: {
  title: string;
  value?: ReactNode;
  children: ReactNode;
}) {
  return (
    <details className="desktop-setting-disclosure">
      <summary>
        <span>{props.title}</span>
        <span className="desktop-setting-value">{props.value}</span>
        <ChevronRight aria-hidden="true" />
      </summary>
      {props.children}
    </details>
  );
}

export function DesktopSettingSwitch(props: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <label className="desktop-setting-row">
      <span>{props.label}</span>
      <input
        type="checkbox"
        role="switch"
        aria-label={props.label}
        checked={props.checked}
        disabled={props.disabled}
        onChange={(event) => props.onCheckedChange(event.target.checked)}
      />
    </label>
  );
}

/** Estimated visual progress only; completion is controlled by the caller's real lifecycle. */
export function PreparationProgress({ label }: { label?: string }) {
  const t = useUiText();
  label ??= t("Loading Tenso");

  return (
    <div className="preparation-progress" role="status">
      <p>{label}</p>
      <div className="preparation-progress-track" role="progressbar" aria-label={label}>
        <span />
      </div>
    </div>
  );
}
