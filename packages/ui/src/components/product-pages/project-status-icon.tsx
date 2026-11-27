import { useUiText } from "../failure-notice.js";
import type { ComponentPropsWithoutRef } from "react";
import { CircleHelp, Power, Radio, RefreshCw, WifiOff } from "lucide-react";
import { cn } from "../../utils/index.js";

export type ProjectListStatus = "online" | "connecting" | "stopped" | "offline" | "unknown";

export type ProjectListStatusIconProps = ComponentPropsWithoutRef<"span"> & {
  status: ProjectListStatus;
};

export function ProjectListStatusIcon({ status, className, ...props }: ProjectListStatusIconProps) {
  const t = useUiText();

  const label =
    status === "online"
      ? t("Online")
      : status === "connecting"
        ? t("Connecting")
        : status === "stopped"
          ? t("Stopped")
          : status === "offline"
            ? t("Offline")
            : t("Status unknown");
  const icon =
    status === "online" ? (
      <Radio aria-hidden="true" />
    ) : status === "connecting" ? (
      <RefreshCw aria-hidden="true" />
    ) : status === "stopped" ? (
      <Power aria-hidden="true" />
    ) : status === "offline" ? (
      <WifiOff aria-hidden="true" />
    ) : (
      <CircleHelp aria-hidden="true" />
    );

  return (
    <span
      className={cn("project-list-status-icon", `is-${status}`, className)}
      aria-label={label}
      role="img"
      {...props}
    >
      {icon}
    </span>
  );
}
