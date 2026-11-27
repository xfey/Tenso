import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import type { RelayProjectRef } from "@tutti/shared/ids";

export type HostLocalLaunchStatus = {
  relay?: {
    relay_project_ref: RelayProjectRef;
    join_url?: string;
    join_url_visibility?: "visible_once" | "not_recoverable";
  };
};

export type ProviderSetupOpenTarget =
  | { kind: "join"; joinUrl: string }
  | { kind: "relay_open"; relayProjectRef: RelayProjectRef }
  | { kind: "unavailable"; message: string };

export function setupJoinUrl(status: HostLocalLaunchStatus | undefined): string | undefined {
  const relay = status?.relay;
  if (
    relay?.join_url_visibility === "visible_once" &&
    relay.join_url !== undefined &&
    relay.join_url.trim() !== ""
  ) {
    return relay.join_url;
  }

  return undefined;
}

function sameOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right, left).origin;
  } catch {
    return false;
  }
}

export function providerSetupOpenTarget(
  status: HostLocalLaunchStatus | undefined,
  options: {
    currentOrigin: string;
    relayBaseUrl: string;
  },
  t: UiTranslator = englishText,
): ProviderSetupOpenTarget {
  const joinUrl = setupJoinUrl(status);
  if (joinUrl !== undefined) {
    return { kind: "join", joinUrl };
  }

  const relayProjectRef = status?.relay?.relay_project_ref;
  if (relayProjectRef === undefined) {
    return { kind: "unavailable", message: t("Relay project is unavailable") };
  }

  if (sameOrigin(options.currentOrigin, options.relayBaseUrl)) {
    return { kind: "relay_open", relayProjectRef };
  }

  return {
    kind: "unavailable",
    message: t("Open the latest Join URL printed by tenso launch."),
  };
}
