import { MacDownloadButton } from "@tutti/ui";
import { TUTTI_SUPPORT_CENTER_URL } from "./support-center.js";

export function TensoMacDownload() {
  return (
    <MacDownloadButton
      appleSiliconHref="https://tenso.work/desktop/Tenso-arm64.dmg"
      intelHref="https://tenso.work/desktop/Tenso-x64.dmg"
      guideHref={`${TUTTI_SUPPORT_CENTER_URL}/start/install-tenso`}
    />
  );
}
