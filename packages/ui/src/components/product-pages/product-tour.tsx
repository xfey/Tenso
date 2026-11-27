import { useUiText } from "../failure-notice.js";
import * as Dialog from "@radix-ui/react-dialog";
import { CircleHelp, X } from "lucide-react";
import { useEffect, type ComponentPropsWithoutRef } from "react";

import { cn } from "../../utils/index.js";
import { IconButton, QuietButton } from "../button.js";
import {
  HomepageMotionPlayer,
  useHomepageMotionAvailable,
  type HomepageMotionAssets,
} from "./homepage-motion.js";

export type ProductTourPillProps = Omit<ComponentPropsWithoutRef<"aside">, "children"> & {
  onOpen: () => void;
  onDismiss: () => void;
};

export function ProductTourPill({ onOpen, onDismiss, className, ...props }: ProductTourPillProps) {
  const t = useUiText();

  return (
    <aside className={cn("product-tour-pill", className)} aria-label={t("Product tour")} {...props}>
      <QuietButton type="button" className="product-tour-pill-open" onClick={onOpen}>
        <span className="product-tour-pill-icon" aria-hidden="true">
          <CircleHelp />
        </span>
        <span className="product-tour-pill-copy">
          <strong>{t("New to Tenso?")}</strong>
          <span>{t("Take a tour")}</span>
        </span>
      </QuietButton>
      <IconButton
        type="button"
        className="product-tour-pill-dismiss"
        label={t("Dismiss product tour")}
        icon={<X aria-hidden="true" />}
        onClick={onDismiss}
      />
    </aside>
  );
}

export type ProductTourDialogProps = {
  assets: HomepageMotionAssets;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function ProductTourDialog({ assets, open, onOpenChange }: ProductTourDialogProps) {
  const t = useUiText();

  const motionAvailable = useHomepageMotionAvailable();

  useEffect(() => {
    if (open && !motionAvailable) {
      onOpenChange(false);
    }
  }, [motionAvailable, onOpenChange, open]);

  if (!motionAvailable) {
    return null;
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="product-tour-dialog-overlay" />
        <Dialog.Content
          className="product-tour-dialog-content"
          onInteractOutside={(event) => event.preventDefault()}
          onPointerDownOutside={(event) => event.preventDefault()}
        >
          <Dialog.Title className="product-tour-dialog-title">{t("Welcome to Tenso")}</Dialog.Title>
          <Dialog.Close asChild>
            <IconButton
              type="button"
              className="product-tour-dialog-close"
              label={t("Close product tour")}
              icon={<X aria-hidden="true" />}
            />
          </Dialog.Close>
          {open ? (
            <HomepageMotionPlayer
              className="product-tour-dialog-motion"
              assets={assets}
              onComplete={() => onOpenChange(false)}
            />
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
