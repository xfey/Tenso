import { useUiText } from "../failure-notice.js";
import type { ComponentPropsWithoutRef } from "react";
import { Check, LoaderCircle, RotateCw } from "lucide-react";

import { useFailureLocale } from "../failure-notice.js";
import { cn } from "../../utils/index.js";
import { QuietButton } from "../button.js";

export type TaskRetryActionState = "retryable" | "retrying" | "retried";

export type TaskRetryActionProps = Omit<ComponentPropsWithoutRef<"button">, "children"> & {
  state: TaskRetryActionState;
};

export function TaskRetryAction({
  state,
  className,
  disabled,
  onClick,
  ...props
}: TaskRetryActionProps) {
  const t = useUiText();

  const locale = useFailureLocale();
  const pending = state === "retrying";
  const complete = state === "retried";
  const label =
    locale === "zh-Hans"
      ? pending
        ? "正在重试"
        : complete
          ? "已重试"
          : "重试"
      : pending
        ? t("Retrying")
        : complete
          ? t("Retried")
          : t("Retry");

  return (
    <QuietButton
      {...props}
      onClick={onClick}
      className={cn("task-retry-action", className)}
      disabled={disabled === true || onClick === undefined || pending || complete}
      aria-label={label}
      aria-busy={pending ? "true" : undefined}
      type="button"
    >
      {pending ? (
        <LoaderCircle className="is-spinning" aria-hidden="true" />
      ) : complete ? (
        <Check aria-hidden="true" />
      ) : (
        <RotateCw aria-hidden="true" />
      )}
      <span>{label}</span>
    </QuietButton>
  );
}
