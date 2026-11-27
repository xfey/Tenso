import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { cn } from "../../utils/cn.js";

export function ProductCardBody({ className, ...props }: ComponentPropsWithoutRef<"div">) {
  return <div className={cn("product-card-body", className)} {...props} />;
}

export function ProductEntrySummary({
  items,
}: {
  items: readonly { label: string; value: ReactNode; mono?: boolean }[];
}) {
  return (
    <dl className="product-entry-summary">
      {items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd className={item.mono ? "is-mono" : undefined}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ProductMetricList({
  items,
}: {
  items: readonly { label: string; value: ReactNode }[];
}) {
  return (
    <dl className="product-metric-list">
      {items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ProductAccessRow({
  title,
  description,
  children,
  action,
}: {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="product-access-row">
      <div className="product-access-identity">
        <strong>{title}</strong>
        {description === undefined ? null : <small>{description}</small>}
        {children}
      </div>
      {action === undefined ? null : <div className="product-access-action">{action}</div>}
    </div>
  );
}
