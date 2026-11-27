import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDownToLine, ArrowUpRight, Laptop } from "lucide-react";
import { QuietButton } from "../button.js";
import { useUiText } from "../failure-notice.js";
import { ProductEntryDialog } from "./index.js";

/** Download destinations are supplied by the app; no architecture guessing or API access. */
export function MacDownloadButton(props: {
  appleSiliconHref: string;
  intelHref: string;
  guideHref: string;
}) {
  const t = useUiText();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <QuietButton
        className="mac-download-trigger"
        type="button"
        onClick={(event) => {
          trigger.current = event.currentTarget;
          setOpen(true);
        }}
      >
        <ArrowDownToLine aria-hidden="true" />
        {t("Download for macOS")}
      </QuietButton>
      {open && typeof document !== "undefined"
        ? createPortal(
            <ProductEntryDialog
              open={open}
              onOpenChange={(next) => {
                setOpen(next);
                if (!next) trigger.current?.focus();
              }}
              title={t("Download Tenso")}
              description={t("macOS 13.5 or later")}
              className="mac-download-dialog"
            >
              <div className="mac-download-options">
                {[
                  {
                    href: props.appleSiliconHref,
                    label: "Apple Silicon",
                    detail: t("M1 and later"),
                  },
                  { href: props.intelHref, label: "Intel Mac", detail: "Intel" },
                ].map((option) => (
                  <a className="mac-download-option" key={option.href} href={option.href}>
                    <Laptop aria-hidden="true" />
                    <span>
                      <strong>{option.label}</strong>
                      <small>{option.detail}</small>
                    </span>
                    <ArrowDownToLine aria-hidden="true" />
                  </a>
                ))}
              </div>
              <a
                className="mac-download-guide"
                href={props.guideHref}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t("Installation guide")}
                <ArrowUpRight aria-hidden="true" />
              </a>
            </ProductEntryDialog>,
            document.body,
          )
        : null}
    </>
  );
}
