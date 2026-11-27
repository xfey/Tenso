import type { ChangeEvent, ComponentPropsWithoutRef, ReactNode } from "react";
import { LoaderCircle, UploadCloud } from "lucide-react";

import { cn } from "../../utils/index.js";

export type FileUploadActionVariant = "bare" | "quiet" | "pill" | "action";

export type FileUploadActionProps = Omit<ComponentPropsWithoutRef<"label">, "onChange"> & {
  variant?: FileUploadActionVariant;
  label: string;
  pendingLabel?: string;
  pending?: boolean;
  disabled?: boolean;
  iconOnly?: boolean;
  accept?: string;
  icon?: ReactNode;
  onFileUpload?: ((file: globalThis.File) => void) | undefined;
};

const fileUploadActionClassByVariant: Record<FileUploadActionVariant, string> = {
  bare: "",
  quiet: "quiet-button",
  pill: "pill-action",
  action: "action-button",
};

export function FileUploadAction({
  variant = "pill",
  label,
  pendingLabel = label,
  pending = false,
  disabled = false,
  iconOnly = false,
  accept,
  icon,
  onFileUpload,
  className,
  ...props
}: FileUploadActionProps) {
  const unavailable = disabled || pending || onFileUpload === undefined;
  const resolvedLabel = pending ? pendingLabel : label;
  const handleUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file !== undefined) {
      onFileUpload?.(file);
    }
  };

  return (
    <label
      {...props}
      className={cn(
        fileUploadActionClassByVariant[variant],
        unavailable ? "is-disabled" : undefined,
        className,
      )}
      aria-disabled={unavailable}
      aria-busy={pending}
      aria-label={props["aria-label"] ?? resolvedLabel}
      title={props.title ?? resolvedLabel}
    >
      <input type="file" accept={accept} disabled={unavailable} onChange={handleUpload} />
      {icon ??
        (pending ? (
          <LoaderCircle className="is-spinning" aria-hidden="true" />
        ) : (
          <UploadCloud aria-hidden="true" />
        ))}
      {iconOnly ? null : <span>{resolvedLabel}</span>}
    </label>
  );
}
