import type { ReactNode } from "react";
import type { FeishuConnection } from "@tutti/shared/schemas/api";
import { useUiText } from "../failure-notice.js";
import { DesktopSettingsSection, DesktopSettingRow } from "../product-pages/desktop-content.js";
export function FeishuProjectConnection({
  connection,
  navigation,
}: {
  connection: FeishuConnection;
  navigation?: ReactNode;
}) {
  const t = useUiText();
  return (
    <DesktopSettingsSection title={t("Feishu connection")}>
      <DesktopSettingRow
        label={
          connection.reason === "group_dissolved"
            ? t("Group unavailable")
            : connection.state === "active"
              ? t("Connected")
              : t("Disconnected")
        }
      >
        {connection.state === "active" ? navigation : null}
      </DesktopSettingRow>
      {connection.state === "disabled" ? (
        <p>{t("New work is paused. Files and history are kept.")}</p>
      ) : null}
    </DesktopSettingsSection>
  );
}
