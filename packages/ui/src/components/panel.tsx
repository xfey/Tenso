import type { ComponentPropsWithoutRef, ReactNode } from "react";

import { cn } from "../utils/index.js";

export type PanelProps = Omit<ComponentPropsWithoutRef<"article">, "title"> & {
  kicker?: string;
  title: string;
  icon?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  frameless?: boolean;
};

export function Panel({
  kicker,
  title,
  icon,
  action,
  children,
  frameless = false,
  className,
  ...props
}: PanelProps) {
  return (
    <article
      className={cn("panel", frameless ? "is-frameless" : undefined, className)}
      aria-label={frameless ? title : undefined}
      {...props}
    >
      {frameless ? null : (
        <header className="panel-header">
          <div className="panel-title">
            {icon === undefined ? null : <IconTile icon={icon} />}
            <div>
              {kicker === undefined ? null : <p className="field-label">{kicker}</p>}
              <h3>{title}</h3>
            </div>
          </div>
          {action === undefined ? null : <div className="panel-actions">{action}</div>}
        </header>
      )}
      {children}
    </article>
  );
}

export type IconTileProps = ComponentPropsWithoutRef<"span"> & {
  icon: ReactNode;
};

export function IconTile({ icon, className, ...props }: IconTileProps) {
  return (
    <span className={cn("icon-tile", className)} {...props}>
      {icon}
    </span>
  );
}
