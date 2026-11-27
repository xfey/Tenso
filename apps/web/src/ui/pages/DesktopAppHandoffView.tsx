import { ActionButton, QuietButton, ProductEntryDialog, useUiText } from "@tutti/ui";
import { TensoMacDownload } from "../mac-download.js";

/** Navigation only. Installation detection and local-machine connections are not required. */
export function DesktopAppHandoffView(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  href: string;
  create?: boolean;
}) {
  const t = useUiText();
  return (
    <ProductEntryDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={props.create ? t("Create in App") : t("Open in App")}
    >
      <div className="desktop-app-handoff">
        <p>{t("Create and manage local projects in the Tenso app.")}</p>
        <ActionButton asChild>
          <a href={props.href}>{t("Open Tenso")}</a>
        </ActionButton>
        <TensoMacDownload />
        <QuietButton asChild>
          <a
            href="https://how.tenso.work/start/linux-cli"
            target="_blank"
            rel="noopener noreferrer"
          >
            Linux / CLI
          </a>
        </QuietButton>
      </div>
    </ProductEntryDialog>
  );
}
