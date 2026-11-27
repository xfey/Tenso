import { CircleHelp } from "lucide-react";
import { useUiText } from "../failure-notice.js";
import { FormMessage, InlineHelpLink } from "../primitives/index.js";

/** Keep organization invitation configuration in the guide, outside App builds. */
export function FeishuSetupNote({ guideHref }: { guideHref: string }) {
  const t = useUiText();
  return (
    <FormMessage tone="note" className="feishu-setup-note">
      {t("Feishu is in beta. Join the Tenso内测 organization to use it.")}{" "}
      <InlineHelpLink href={guideHref} icon={<CircleHelp aria-hidden="true" />}>
        {t("Feishu setup guide")}
      </InlineHelpLink>
    </FormMessage>
  );
}
