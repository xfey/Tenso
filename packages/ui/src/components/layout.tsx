import { useUiText } from "./failure-notice.js";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

import { cn } from "../utils/index.js";

export type PageCanvasProps = ComponentPropsWithoutRef<"main"> & {
  children: ReactNode;
};

export function PageCanvas({ children, className, ...props }: PageCanvasProps) {
  return (
    <main className={cn("tutti-page-canvas", className)} {...props}>
      {children}
    </main>
  );
}

export type ProductPageProps = ComponentPropsWithoutRef<"main"> & {
  backgroundImageSrc?: string;
  backgroundPattern?: "dots";
  children: ReactNode;
};

export function ProductPage({
  backgroundImageSrc,
  backgroundPattern,
  children,
  className,
  ...props
}: ProductPageProps) {
  return (
    <main
      className={cn(
        "product-page",
        backgroundPattern === "dots" && "has-dot-background",
        className,
      )}
      {...props}
    >
      {backgroundImageSrc === undefined ? null : (
        <img
          alt=""
          aria-hidden="true"
          className="product-page-decor"
          decoding="async"
          draggable={false}
          src={backgroundImageSrc}
        />
      )}
      {children}
    </main>
  );
}

export type ProductAppBarProps = ComponentPropsWithoutRef<"div"> & {
  brand: ReactNode;
  actions?: ReactNode;
};

export function ProductAppBar({ brand, actions, className, ...props }: ProductAppBarProps) {
  return (
    <div className={cn("product-appbar", className)} {...props}>
      {brand}
      {actions === undefined ? null : <div className="product-appbar-actions">{actions}</div>}
    </div>
  );
}

export type ProductShellProps = ComponentPropsWithoutRef<"section"> & {
  children: ReactNode;
};

export function ProductShell({ children, className, ...props }: ProductShellProps) {
  return (
    <section className={cn("product-shell", className)} {...props}>
      {children}
    </section>
  );
}

export type AuthShellProps = ComponentPropsWithoutRef<"section"> & {
  children: ReactNode;
};

export function AuthShell({ children, className, ...props }: AuthShellProps) {
  return (
    <section className={cn("auth-shell", className)} {...props}>
      {children}
    </section>
  );
}

export type WorkspacePageProps = ComponentPropsWithoutRef<"main"> & {
  children: ReactNode;
};

export function WorkspacePage({ children, className, ...props }: WorkspacePageProps) {
  return (
    <main className={cn("workspace-page", className)} {...props}>
      {children}
    </main>
  );
}

export type WorkspaceStageProps = ComponentPropsWithoutRef<"div"> & {
  children: ReactNode;
  rail?: ReactNode;
};

export function WorkspaceStage({ children, rail, className, ...props }: WorkspaceStageProps) {
  return (
    <div className={cn("workspace-stage", rail !== undefined && "has-rail", className)} {...props}>
      {children}
      {rail === undefined ? null : <div className="workspace-stage-rail">{rail}</div>}
    </div>
  );
}

export type WorkspaceShellProps = ComponentPropsWithoutRef<"div"> & {
  sidebar: ReactNode;
  children: ReactNode;
};

export function WorkspaceShell({ sidebar, children, className, ...props }: WorkspaceShellProps) {
  return (
    <div className={cn("workspace-shell", className)} {...props}>
      {sidebar}
      <section className="workspace-main">{children}</section>
    </div>
  );
}

export type ProjectHeaderProps = ComponentPropsWithoutRef<"header"> & {
  kicker?: string;
  title: string;
  meta?: ReactNode;
  action?: ReactNode;
};

export function ProjectHeader({
  kicker,
  title,
  meta,
  action,
  className,
  ...props
}: ProjectHeaderProps) {
  return (
    <header className={cn("project-header", className)} {...props}>
      <div className="project-title">
        {kicker === undefined ? null : <p className="project-line">{kicker}</p>}
        <h1>{title}</h1>
        {meta === undefined ? null : <div className="project-scope">{meta}</div>}
      </div>
      {action === undefined ? null : <div className="project-actions">{action}</div>}
    </header>
  );
}

export type SignalStripItem = {
  label: string;
  value: ReactNode;
  live?: boolean;
};

export type SignalStripProps = ComponentPropsWithoutRef<"div"> & {
  items: SignalStripItem[];
};

export function SignalStrip({ items, className, ...props }: SignalStripProps) {
  const t = useUiText();

  return (
    <div className={cn("signal-strip", className)} aria-label={t("Status")} {...props}>
      {items.map((item) => (
        <div className={item.live === true ? "is-live" : undefined} key={item.label}>
          <span>{item.label}</span>
          <strong>{item.value}</strong>
        </div>
      ))}
    </div>
  );
}

export type DetailListItem = {
  label: string;
  value: ReactNode;
};

export type DetailListProps = ComponentPropsWithoutRef<"dl"> & {
  items: DetailListItem[];
};

export function DetailList({ items, className, ...props }: DetailListProps) {
  return (
    <dl className={cn("detail-list", className)} {...props}>
      {items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
