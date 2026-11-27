import { useUiText } from "@tutti/ui";
import { useQuery } from "@tanstack/react-query";
import { getMe, readAccountProjects, type LocalConsoleProject } from "@tutti/api-client";
import { DesktopSettingsSection, ActionFailureNotice } from "@tutti/ui";
import { managedAccountGroups } from "../ui/mappers/managed-account.js";
import { ProjectCreditAccess } from "../ui/pages/AccountAccessView.js";
import { AccountPanelsView } from "../ui/pages/AccountPanelsView.js";
import type { LocalConsolePageViewProps } from "../ui/pages/LocalConsolePageView.js";
import { DesktopProjectModelSource } from "../ui/pages/DesktopProjectDetailsView.js";
import { useAccountManagement, useManagedAccountOverview } from "./account-management.js";
import { apiOptions, queryKeys } from "./shared.js";

type LocalAccessProps = {
  project: LocalConsoleProject;
  local: LocalConsolePageViewProps;
};

/** Share the account query; absence/error/truncation is never proof of disabled access. */
export function ProjectModelSource(props: LocalAccessProps) {
  const me = useQuery({ queryKey: queryKeys.me, queryFn: () => getMe(apiOptions) });
  const accountRef = me.error === null ? (me.data?.account?.account_ref ?? null) : null;
  const matchingOrigin =
    props.project.relay_origin === new URL(apiOptions.relayBaseUrl, location.origin).origin;
  const overview = useManagedAccountOverview(matchingOrigin ? accountRef : null);
  const rows =
    matchingOrigin && overview.error === null && !overview.data?.truncated
      ? (overview.data?.delegations.filter(
          (row) => row.relay_project_ref === props.project.relay_project_ref,
        ) ?? [])
      : [];
  const disabled = rows.length > 0 && rows.every((row) => row.state !== "active");
  return <DesktopProjectModelSource {...props} authorizationDisabled={disabled} />;
}

/** Account-owned model grants remain accessible even while this project's Host is stopped. */
export function ProjectModelAccess({
  relayProjectRef,
  embedded = false,
  localAccess,
}: {
  relayProjectRef: string;
  embedded?: boolean;
  localAccess?: LocalAccessProps | undefined;
}) {
  const t = useUiText();

  const me = useQuery({ queryKey: queryKeys.me, queryFn: () => getMe(apiOptions) });
  const account = me.error === null ? me.data?.account : undefined;
  const management = useAccountManagement(account?.account_ref ?? null, true);
  const ownership = useQuery({
    queryKey: [...queryKeys.accountProjects, account?.account_ref],
    queryFn: ({ signal }) =>
      readAccountProjects({ baseUrl: apiOptions.relayBaseUrl, credentials: "include" }, signal),
    enabled: !!account && !!localAccess,
  });
  const canRestore =
    ownership.error === null &&
    ownership.data?.projects.some(
      (row) => row.relay_project_ref === relayProjectRef && row.role === "owner",
    ) &&
    localAccess?.project.relay_project_ref === relayProjectRef &&
    localAccess.project.relay_origin === new URL(apiOptions.relayBaseUrl, location.origin).origin &&
    localAccess.project.provider_status === "managed" &&
    !management.overview?.truncated;
  const groups = management.overview
    ? managedAccountGroups(
        management.overview.delegations.filter((row) => row.relay_project_ref === relayProjectRef),
      ).projects
    : [];
  if (!account || (!groups.length && !management.overviewError)) return null;
  const content = management.overviewError ? (
    <ActionFailureNotice {...management.overviewError} />
  ) : (
    <ProjectCreditAccess
      compact
      groups={groups}
      pending={
        management.pending ||
        !!localAccess?.local.projectActionPending ||
        !!localAccess?.local.launchPending
      }
      restoring={
        localAccess?.local.restoringProjectId === localAccess?.project.project_id && !!localAccess
      }
      onRestore={
        canRestore && localAccess?.local.onRestoreAuthorization
          ? () => localAccess.local.onRestoreAuthorization!(localAccess.project)
          : undefined
      }
      onSelect={management.selectRevoke}
    />
  );
  return (
    <>
      {embedded ? (
        content
      ) : (
        <DesktopSettingsSection title={t("Model access")}>{content}</DesktopSettingsSection>
      )}
      <AccountPanelsView
        {...management}
        panel={management.confirmation ? "project" : null}
        project={undefined}
        accountName={account.display_name}
        email={account.email}
        logoutPending={false}
        onSelectRevoke={management.selectRevoke}
        onConfirmRevoke={management.confirmRevoke}
        onRefresh={management.refresh}
        onSignOut={() => {}}
        onClose={() => management.selectRevoke(null)}
      />
    </>
  );
}
