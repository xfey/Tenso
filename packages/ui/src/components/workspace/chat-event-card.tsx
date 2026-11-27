import { Slot } from "@radix-ui/react-slot";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

import { cn } from "../../utils/index.js";

export type ChatEventCardTone = "neutral" | "success" | "warning" | "danger";

export type ChatEventCardProps = ComponentPropsWithoutRef<"div"> & {
  tone?: ChatEventCardTone;
  compact?: boolean;
  asChild?: boolean;
};

export function ChatEventCard({
  tone = "neutral",
  compact = false,
  asChild = false,
  className,
  ...props
}: ChatEventCardProps) {
  const Component = asChild ? Slot : "div";

  return (
    <Component
      className={cn("chat-event-card", `is-${tone}`, compact ? "is-compact" : undefined, className)}
      {...props}
    />
  );
}

export type ChatEventCardHeaderProps = Omit<ComponentPropsWithoutRef<"div">, "title"> & {
  as?: "div" | "summary";
  icon: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  action?: ReactNode;
};

export function ChatEventCardHeader({
  as: Component = "div",
  icon,
  title,
  meta,
  action,
  className,
  ...props
}: ChatEventCardHeaderProps) {
  return (
    <Component className={cn("chat-event-card-header", className)} {...props}>
      <ChatEventCardStatusIcon>{icon}</ChatEventCardStatusIcon>
      <span className="chat-event-card-title">
        <strong>{title}</strong>
        {meta === undefined ? null : <span className="chat-event-card-meta">{meta}</span>}
      </span>
      {action}
    </Component>
  );
}

export function ChatEventCardStatusIcon({ className, ...props }: ComponentPropsWithoutRef<"span">) {
  return <span className={cn("chat-event-card-status-icon", className)} {...props} />;
}

export function ChatEventCardBody({ className, ...props }: ComponentPropsWithoutRef<"div">) {
  return <div className={cn("chat-event-card-body", className)} {...props} />;
}

export function ChatEventCardFooter({ className, ...props }: ComponentPropsWithoutRef<"footer">) {
  return <footer className={cn("chat-event-card-footer", className)} {...props} />;
}
