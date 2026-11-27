import { useUiText } from "../failure-notice.js";
import * as Dialog from "@radix-ui/react-dialog";
import { useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { QuietButton } from "../button.js";

/** Controlled details surface; owns focus/scroll presentation only. */
export function BottomSheet({
  open,
  id,
  className,
  title,
  onClose,
  children,
}: {
  open: boolean;
  id?: string;
  className?: string;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const t = useUiText();

  const returnFocus = useRef<HTMLElement | null>(null);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="bottom-sheet-overlay" />
        <Dialog.Content
          id={id}
          className={`bottom-sheet${className ? ` ${className}` : ""}`}
          aria-describedby={undefined}
          onOpenAutoFocus={() => {
            returnFocus.current =
              document.activeElement instanceof HTMLElement ? document.activeElement : null;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (returnFocus.current?.isConnected) returnFocus.current.focus();
          }}
        >
          <header className="bottom-sheet-header">
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close asChild>
              <QuietButton
                className="bottom-sheet-close"
                type="button"
                aria-label={t("Close details")}
              >
                <X aria-hidden="true" />
              </QuietButton>
            </Dialog.Close>
          </header>
          <div className="bottom-sheet-body">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
