import type { ComponentPropsWithoutRef } from "react";
import { SendHorizontal } from "lucide-react";

import { cn } from "../../utils/index.js";

type ComposerSendButtonProps = Omit<
  ComponentPropsWithoutRef<"button">,
  "children" | "aria-label"
> & {
  label: string;
};

export function ComposerSendButton({ label, className, ...props }: ComposerSendButtonProps) {
  return (
    <button
      type="submit"
      title={label}
      {...props}
      aria-label={label}
      className={cn("composer-tool-button composer-send-button", className)}
    >
      <SendHorizontal aria-hidden="true" />
    </button>
  );
}
