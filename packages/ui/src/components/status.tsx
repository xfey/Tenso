import type { ComponentPropsWithoutRef, ReactNode } from "react";

import { cn } from "../utils/index.js";

export type StatusTone = "neutral" | "live" | "sync" | "warning" | "error" | "success";

export type StatusTagProps = ComponentPropsWithoutRef<"span"> & {
  tone?: StatusTone;
  children: ReactNode;
};

export function StatusTag({ tone = "neutral", className, children, ...props }: StatusTagProps) {
  return (
    <span className={cn("scope-chip", `is-${tone}`, className)} {...props}>
      {children}
    </span>
  );
}

export type TaskStatus = "todo" | "running" | "pending" | "done" | "failed";

export type TaskTagProps = Omit<StatusTagProps, "tone"> & {
  status: TaskStatus;
};

const taskStatusTone: Record<TaskStatus, StatusTone> = {
  todo: "neutral",
  running: "sync",
  pending: "warning",
  done: "success",
  failed: "error",
};

export function TaskTag({ status, children, className, ...props }: TaskTagProps) {
  return (
    <StatusTag
      tone={taskStatusTone[status]}
      className={cn("task-tag", `is-${status}`, className)}
      {...props}
    >
      {children}
    </StatusTag>
  );
}
