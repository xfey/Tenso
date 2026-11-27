import { useUiText } from "./failure-notice.js";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

import { cn } from "../utils/index.js";
import { Tooltip } from "./primitives/index.js";

export type SidebarRailProps = ComponentPropsWithoutRef<"aside"> & {
  brand: ReactNode;
  children: ReactNode;
  status?: ReactNode;
  footer?: ReactNode;
  mobileTitle?: ReactNode;
  mobileMeta?: ReactNode;
  mobileAction?: ReactNode;
};

export function SidebarRail({
  brand,
  children,
  status,
  footer,
  mobileTitle,
  mobileMeta,
  mobileAction,
  className,
  ...props
}: SidebarRailProps) {
  const t = useUiText();

  return (
    <aside className={cn("sidebar", className)} aria-label={t("Workspace navigation")} {...props}>
      <div className="workspace-logo">{brand}</div>
      {mobileTitle === undefined && mobileMeta === undefined ? null : (
        <div className="workspace-mobile-context">
          {mobileTitle === undefined ? null : <strong>{mobileTitle}</strong>}
          {mobileMeta === undefined ? null : <span>{mobileMeta}</span>}
        </div>
      )}
      {status === undefined ? null : (
        <nav className="sidebar-status-group" aria-label={t("Status shortcuts")}>
          {status}
        </nav>
      )}
      {mobileAction === undefined ? null : (
        <div className="workspace-mobile-action">{mobileAction}</div>
      )}
      <nav className="sidebar-nav sidebar-primary-group" aria-label={t("Pages")}>
        {children}
      </nav>
      {footer === undefined ? null : (
        <nav className="sidebar-footer" aria-label={t("Workspace utilities")}>
          {footer}
        </nav>
      )}
    </aside>
  );
}

export type SidebarRailButtonProps = Omit<ComponentPropsWithoutRef<"button">, "title"> & {
  icon: ReactNode;
  label: string;
  active?: boolean;
  badge?:
    | boolean
    | {
        label?: string;
        text?: string;
        variant?: "dot" | "pill";
      };
};

export type SidebarRailLinkProps = Omit<ComponentPropsWithoutRef<"a">, "title"> & {
  icon: ReactNode;
  label: string;
};

export function SidebarRailLink({ icon, label, className, ...props }: SidebarRailLinkProps) {
  return (
    <Tooltip content={label} data-label={label} side="right">
      <a
        {...props}
        aria-label={label}
        data-label={label}
        className={cn("sidebar-button", className)}
      >
        {icon}
      </a>
    </Tooltip>
  );
}

export function SidebarRailButton({
  icon,
  label,
  active = false,
  badge = false,
  className,
  ...props
}: SidebarRailButtonProps) {
  const t = useUiText();

  const badgeView = typeof badge === "object" ? badge : undefined;
  const badgeLabel = badgeView?.label ?? t("Unread updates");
  const badgeVariant = badgeView?.variant ?? "dot";
  const ariaLabel = badge === false ? label : `${label}, ${badgeLabel}`;

  return (
    <Tooltip
      content={label}
      data-label={label}
      disabledTrigger={props.disabled === true}
      side="right"
    >
      <button
        {...props}
        aria-label={ariaLabel}
        data-label={label}
        className={cn("sidebar-button", active ? "is-active" : undefined, className)}
        type={props.type ?? "button"}
      >
        {icon}
        {badge === false ? null : (
          <span
            className={cn("sidebar-button-badge", badgeVariant === "pill" ? "is-pill" : undefined)}
            aria-hidden="true"
          >
            {badgeVariant === "pill" ? badgeView?.text : null}
          </span>
        )}
      </button>
    </Tooltip>
  );
}

export type SidebarStatusTone = "running" | "pending" | "failed" | "done";

export type SidebarStatusEntryProps = Omit<ComponentPropsWithoutRef<"button">, "title"> & {
  icon: ReactNode;
  label: string;
  tone: SidebarStatusTone;
};

export function SidebarStatusEntry({
  icon,
  label,
  tone,
  className,
  ...props
}: SidebarStatusEntryProps) {
  return (
    <Tooltip
      content={label}
      data-label={label}
      disabledTrigger={props.disabled === true}
      side="right"
    >
      <button
        {...props}
        aria-label={label}
        data-label={label}
        className={cn("sidebar-status-entry", `is-${tone}`, className)}
        type={props.type ?? "button"}
      >
        {icon}
      </button>
    </Tooltip>
  );
}
