import { formatCredits } from "@tutti/shared/utils";
import { creditBalanceText, creditUsageGroups } from "../mappers/managed-account.js";
import {
  useUiText,
  ActionFailureNotice,
  CreditTopUp,
  type CreditTopUpProps,
  type ActionFailureNoticeProps,
} from "@tutti/ui";
import { UserLanguageSelect } from "../user-language-select.js";
import {
  ActionButton,
  EmptyState,
  IconButton,
  InlineHelpLink,
  LocalConsoleFieldGroup,
  LocalConsoleInlineActions,
  LoadingLines,
  ProductCardBody,
  ProductDisclosure,
  ProductEntryDialog,
  ProductEntrySummary,
  ProductMetricList,
  QuietButton,
} from "@tutti/ui";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import type { ManagedAccountOverview, ManagedAccountUsage } from "@tutti/api-client";
import { managedAccountGroups, type AccountRevocationTarget } from "../mappers/managed-account.js";
import type { ProjectCenterProjectView } from "../mappers/project-center.js";
import { AccountSecurityView, ProjectCreditAccess } from "./AccountAccessView.js";

export type AccountPanel = "credits" | "account" | "project";

export function AccountPanelsView(props: {
  panel: AccountPanel | null;
  project: ProjectCenterProjectView | undefined;
  accountName: string;
  email: string;
  loading: boolean;
  pending: boolean;
  logoutPending: boolean;
  overview: ManagedAccountOverview | undefined;
  usage: ManagedAccountUsage | undefined;
  payments?: CreditTopUpProps;
  overviewError: ActionFailureNoticeProps | null;
  usageError: ActionFailureNoticeProps | null;
  confirmation: AccountRevocationTarget | null;
  onSelectRevoke: (target: AccountRevocationTarget | null) => void;
  onConfirmRevoke: () => void;
  onRefresh: () => void;
  onSignOut: () => void;
  onClose: () => void;
}) {
  const t = useUiText();

  const confirmation = props.confirmation;
  const confirmationTitle =
    confirmation?.kind === "session"
      ? t("Sign out this browser?")
      : confirmation?.kind === "installation"
        ? t("Disable this computer’s Tenso credit?")
        : t("Disable Tenso credit for this project?");
  const confirmationDescription =
    confirmation?.kind === "session"
      ? t("Projects running on your computers will continue.")
      : confirmation?.kind === "installation"
        ? t(
            "Stops new model access for your projects on this computer. Files stay intact; requests already running may finish.",
          )
        : t(
            "Stops new model access for “{0}”. Files and membership stay intact; requests already running may finish.",
            { "0": confirmation?.label ?? t("this project") },
          );
  return (
    <ProductEntryDialog
      className="product-account-dialog"
      open={props.panel !== null}
      onOpenChange={(open) => {
        if (!open) {
          if (confirmation) props.onSelectRevoke(null);
          else props.onClose();
        }
      }}
      title={
        confirmation
          ? confirmationTitle
          : props.panel === "credits"
            ? t("Credits")
            : props.panel === "account"
              ? t("Account")
              : (props.project?.displayName ?? t("Project details"))
      }
      description={
        confirmation
          ? confirmationDescription
          : props.panel === "project" && props.project?.surface === "feishu"
            ? t("Use this project in its Feishu group.")
            : undefined
      }
      closeDisabled={props.pending || props.logoutPending}
      headerAction={
        confirmation || props.panel !== "credits" ? undefined : (
          <IconButton
            type="button"
            label={t("Refresh account")}
            icon={<RefreshCw aria-hidden="true" />}
            disabled={props.loading || props.pending}
            onClick={props.onRefresh}
          />
        )
      }
    >
      <ProductCardBody>
        {confirmation ? (
          <LocalConsoleInlineActions>
            <QuietButton
              type="button"
              disabled={props.pending}
              onClick={() => props.onSelectRevoke(null)}
            >
              {t("Cancel")}
            </QuietButton>
            <ActionButton type="button" disabled={props.pending} onClick={props.onConfirmRevoke}>
              {props.pending
                ? t("Updating…")
                : confirmation.kind === "session"
                  ? t("Sign out browser")
                  : t("Confirm disable")}
            </ActionButton>
          </LocalConsoleInlineActions>
        ) : (
          <>
            {props.panel === "credits" ? (
              <>
                {props.usageError ? (
                  <ActionFailureNotice {...props.usageError} />
                ) : props.usage?.state === "ready" ? (
                  <>
                    <ProductMetricList
                      items={[
                        {
                          label: props.usage.credits
                            ? t("Available Credits")
                            : t("Available test credit"),
                          value: creditBalanceText(props.usage, t.locale),
                        },
                      ]}
                    />
                  </>
                ) : props.usage?.state === "not_initialized" ? (
                  <EmptyState>{t("No Tenso credit yet.")}</EmptyState>
                ) : (
                  <LoadingLines />
                )}
                {props.payments ? <CreditTopUp {...props.payments} /> : null}
                {!props.usageError && props.usage?.state === "ready" ? (
                  <>
                    {props.usage.credits ? (
                      <ProductDisclosure title={t("Recent usage")}>
                        <ProductEntrySummary
                          items={creditUsageGroups(props.usage, t.locale).map((group) => ({
                            label: `${props.overview?.delegations.find((d) => d.relay_project_ref === group.projectRef)?.project_name ?? t("Project")} · ${group.date}`,
                            value: `${group.amount} Credits`,
                          }))}
                        />
                        {props.usage.credits.recent.length === 0 ? (
                          <EmptyState>{t("No usage yet")}</EmptyState>
                        ) : null}
                        {props.usage.credits.has_more ? (
                          <small>{t("Latest 50 requests")}</small>
                        ) : null}
                      </ProductDisclosure>
                    ) : null}
                    <ProductDisclosure title={t("Usage details")}>
                      <ProductEntrySummary
                        items={[
                          {
                            label: t("Used · all time"),
                            value: props.usage.credits
                              ? formatCredits(props.usage.credits.used_microcredits, t.locale)
                              : props.usage.used.toLocaleString(t.locale),
                          },
                          {
                            label: t("Requests · all time"),
                            value: props.usage.request_count.toLocaleString(t.locale),
                          },
                        ]}
                      />
                    </ProductDisclosure>
                  </>
                ) : null}
                <small>
                  {!props.payments ? (
                    <>
                      {t("Top-ups will be available soon")}
                      {" · "}
                    </>
                  ) : null}
                  <InlineHelpLink
                    href="https://how.tenso.work/start/create-a-project"
                    icon={<ArrowUpRight aria-hidden="true" />}
                  >
                    {t("Use your own model endpoint")}
                  </InlineHelpLink>
                </small>
              </>
            ) : null}
            {props.panel === "project" ? (
              <>
                {props.project ? (
                  <ProductEntrySummary
                    items={[
                      {
                        label: t("Surface"),
                        value:
                          props.project.surface === "feishu" ? t("Feishu") : t("Tenso Workspace"),
                      },
                      { label: t("Your role"), value: props.project.membershipLabel },
                      {
                        label: t("Host"),
                        value:
                          props.project.hostStatus === "online"
                            ? t("Online")
                            : props.project.hostStatus === "offline"
                              ? t("Offline")
                              : t("Unknown"),
                      },
                    ]}
                  />
                ) : (
                  <EmptyState>{t("Project unavailable.")}</EmptyState>
                )}
                {props.overviewError ? (
                  <ActionFailureNotice {...props.overviewError} />
                ) : !props.overview ? (
                  <LoadingLines />
                ) : props.project ? (
                  <ProjectCreditAccess
                    groups={
                      managedAccountGroups(
                        props.overview.delegations.filter(
                          (row) => row.relay_project_ref === props.project?.relayProjectRef,
                        ),
                      ).projects
                    }
                    pending={props.pending}
                    onSelect={props.onSelectRevoke}
                  />
                ) : null}
              </>
            ) : null}
            {props.panel === "account" ? (
              <>
                <ProductEntrySummary
                  items={[
                    { label: t("Name"), value: props.accountName },
                    { label: t("Email"), value: props.email },
                  ]}
                />
                <LocalConsoleFieldGroup title={t("Language")}>
                  <UserLanguageSelect />
                </LocalConsoleFieldGroup>
                <ProductDisclosure title={t("Security")}>
                  {props.overviewError ? (
                    <ActionFailureNotice {...props.overviewError} />
                  ) : !props.overview ? (
                    <LoadingLines />
                  ) : (
                    <AccountSecurityView
                      overview={props.overview}
                      pending={props.pending}
                      onSelect={props.onSelectRevoke}
                    />
                  )}
                </ProductDisclosure>
                <LocalConsoleFieldGroup title={t("Sign out")}>
                  <small>{t("Signing out won’t stop your projects.")}</small>
                  <QuietButton
                    type="button"
                    disabled={props.logoutPending || props.pending}
                    onClick={props.onSignOut}
                  >
                    {t("Sign out")}
                  </QuietButton>
                </LocalConsoleFieldGroup>
              </>
            ) : null}
            {props.panel !== "credits" && props.overview?.truncated ? (
              <small>
                {t("Only recent access records are shown. Contact support for older records.")}
              </small>
            ) : null}
          </>
        )}
      </ProductCardBody>
    </ProductEntryDialog>
  );
}
