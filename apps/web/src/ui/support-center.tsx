import { useUiText } from "@tutti/ui";
import { CircleHelp } from "lucide-react";
import { ProductEntryFootnote, SidebarRailLink } from "@tutti/ui";

export const TUTTI_SUPPORT_CENTER_URL = "https://how.tenso.work";
export const TENSO_FEISHU_SETUP_GUIDE_URL = `${TUTTI_SUPPORT_CENTER_URL}/feishu/start-a-project`;
export const TUTTI_CREATE_PROJECT_PROVIDER_GUIDE_URL = `${TUTTI_SUPPORT_CENTER_URL}/start/create-a-project#choose-model-access`;

const externalSupportLinkProps = {
  href: TUTTI_SUPPORT_CENTER_URL,
  target: "_blank",
  rel: "noopener noreferrer",
} as const;

export function TuttiDocsPrompt() {
  const t = useUiText();

  return (
    <ProductEntryFootnote>
      <a
        {...externalSupportLinkProps}
        aria-label={t("Read the Tenso documentation (opens in a new tab)")}
      >
        {t("Documentation")}
      </a>
    </ProductEntryFootnote>
  );
}

export function TuttiSupportCenterSidebarLink() {
  const t = useUiText();

  return (
    <SidebarRailLink
      {...externalSupportLinkProps}
      label={t("Support Center")}
      icon={<CircleHelp aria-hidden="true" />}
    />
  );
}
