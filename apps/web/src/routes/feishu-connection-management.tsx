import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { createRelayApiClient, TuttiApiError } from "@tutti/api-client";
import type { RelayProjectRef } from "@tutti/shared/ids";
import {
  FeishuProjectConnection,
  DesktopSettingsSection,
  ActionFailureNotice,
  useUiText,
} from "@tutti/ui";
import { actionFailureDetails } from "../action-errors.js";
import { apiOptions } from "./shared.js";
const client = createRelayApiClient({ baseUrl: apiOptions.relayBaseUrl });
export function FeishuConnectionSection({
  project,
  fallback,
  navigation,
}: {
  project: RelayProjectRef;
  fallback?: ReactNode;
  navigation?: ReactNode;
}) {
  const t = useUiText();
  const query = useQuery({
    queryKey: ["feishu-connection", project],
    queryFn: ({ signal }) => client.getFeishuConnection(project, false, signal),
    retry: false,
  });
  if (!query.data) {
    if (query.error instanceof TuttiApiError && query.error.statusCode === 404)
      return fallback ?? null;
    return query.error ? (
      <DesktopSettingsSection title={t("Feishu connection")}>
        <ActionFailureNotice {...actionFailureDetails(query.error, "settings")} />
      </DesktopSettingsSection>
    ) : (
      (fallback ?? null)
    );
  }
  return <FeishuProjectConnection connection={query.data} navigation={navigation} />;
}
