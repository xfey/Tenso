import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import type {
  HostSessionResponse,
  HostWorkspaceResponse,
  ProjectPresenceResponse,
  ProviderConfigProjection,
} from "@tutti/api-client";

import type { SettingsView } from "./workspace-types.js";

type InvalidProviderConfig = Extract<ProviderConfigProjection, { status: "invalid" }>;
type ProviderIssueCode = NonNullable<InvalidProviderConfig["invalid_reason_code"]>;

const settingsDateTimeOptions: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "short",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
};

const connectionStatusLabels: Record<HostWorkspaceResponse["relay"]["status"], string> = {
  connected: "Connected",
  reconnecting: "Reconnecting",
  unavailable: "Unavailable",
};

const providerStatusLabels: Record<
  ProviderConfigProjection["status"],
  SettingsView["provider"]["status"]
> = {
  configured: "Configured",
  invalid: "Needs attention",
  not_configured: "Not configured",
  managed: "Configured",
};

const providerIssueLabels: Record<ProviderIssueCode, string> = {
  provider_auth_invalid: "API key is invalid",
  provider_quota_or_billing_required: "Quota or billing needs attention",
  provider_rate_limited: "Provider rate limit reached",
  provider_model_unavailable: "Selected model is unavailable",
  provider_network_error: "Provider could not be reached",
  provider_request_rejected: "Model request was rejected",
  unknown: "Provider validation failed",
};

export function formatSettingsDateTime(iso: string, t: UiTranslator = englishText): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) {
    return iso;
  }

  return new Intl.DateTimeFormat(
    t.locale === "en" ? "en-US" : "zh-CN",
    settingsDateTimeOptions,
  ).format(date);
}

function membershipRoleLabel(
  label: HostSessionResponse["membership"]["label"],
  t: UiTranslator = englishText,
): SettingsView["access"]["role"] {
  return label === "owner" ? t("Owner") : t("Member");
}

function mapProviderSettings(
  providerConfig: ProviderConfigProjection,
  t: UiTranslator = englishText,
): SettingsView["provider"] {
  if (providerConfig.status === "managed") {
    return {
      access: t("Tenso credit"),
      status: t(providerStatusLabels.managed),
    };
  }
  if (providerConfig.status === "not_configured") {
    return { access: t("Custom endpoint"), status: t(providerStatusLabels[providerConfig.status]) };
  }

  return {
    access: t("Custom endpoint"),
    status: t(providerStatusLabels[providerConfig.status]),
    ...(providerConfig.default_model === undefined ? {} : { model: providerConfig.default_model }),
    ...(providerConfig.validated_at === undefined
      ? {}
      : { lastValidated: formatSettingsDateTime(providerConfig.validated_at, t) }),
    ...(providerConfig.status !== "invalid" || providerConfig.invalid_reason_code === undefined
      ? {}
      : { issue: t(providerIssueLabels[providerConfig.invalid_reason_code]) }),
  };
}

function mapProjectMembers(
  session: HostSessionResponse,
  presence: ProjectPresenceResponse["presence"] | undefined,
): SettingsView["project"]["members"] {
  const members = (presence?.members ?? []).map((member) => ({
    key: member.account_ref,
    displayName: member.display_name,
    avatar: member.avatar,
    isSelf: member.account_ref === session.account.account_ref,
    isOwner: member.label === "owner",
  }));

  if (members.some((member) => member.key === session.account.account_ref)) {
    return members;
  }

  return [
    ...members,
    {
      key: session.account.account_ref,
      displayName: session.account.display_name,
      avatar: session.account.avatar,
      isSelf: true,
      isOwner: session.membership.label === "owner",
    },
  ];
}

export function mapSettingsView(
  workspace: HostWorkspaceResponse,
  session: HostSessionResponse,
  providerConfig: ProviderConfigProjection,
  presence?: ProjectPresenceResponse["presence"],
  t: UiTranslator = englishText,
): SettingsView {
  return {
    connectionStatus: {
      label: t(connectionStatusLabels[workspace.relay.status]),
      tone: workspace.relay.status === "connected" ? "live" : "warning",
    },
    project: {
      displayName: workspace.project.display_name,
      description: workspace.project.description ?? "",
      members: mapProjectMembers(session, presence),
    },
    access: {
      ...(workspace.relay.join_url === undefined ? {} : { inviteLink: workspace.relay.join_url }),
      ...(workspace.relay.join_token_expires_at === undefined
        ? {}
        : { inviteExpires: formatSettingsDateTime(workspace.relay.join_token_expires_at, t) }),
      signedInAs: {
        displayName: session.account.display_name,
        avatar: session.account.avatar,
      },
      role: membershipRoleLabel(session.membership.label, t),
      joined: formatSettingsDateTime(session.membership.joined_at, t),
    },
    provider: mapProviderSettings(providerConfig, t),
    tutti: { version: workspace.server.version },
  };
}
