import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { readCreditHistory } from "@tutti/api-client";
import { formatCredits } from "@tutti/shared/utils";
import { RefreshCw } from "lucide-react";
import {
  DesktopSettingsContent,
  DesktopSettingsSection,
  DesktopSettingAction,
  CreditTopUp,
  SegmentedNavigation,
  IconButton,
  QuietButton,
  ActionFailureNotice,
  useUiText,
} from "@tutti/ui";
import { actionFailureDetails } from "../action-errors.js";
import { creditBalanceText } from "../ui/mappers/managed-account.js";
import type { useAccountManagement } from "./account-management.js";
import type { useAccountPayments } from "./account-payments.js";
import { accountTransport } from "./account-profile.js";

function period(days: number) {
  const to = new Date(Date.now() - 2000).toISOString();
  return { from: new Date(Date.parse(to) - days * 86400_000).toISOString(), to };
}
export function AccountCreditsPage(props: {
  account: string;
  management: ReturnType<typeof useAccountManagement>;
  payments: ReturnType<typeof useAccountPayments>;
}) {
  const t = useUiText(),
    [tab, setTab] = useState<"usage" | "topups">("usage"),
    [days, setDays] = useState(30),
    [range, setRange] = useState(() => period(30));
  const [project, setProject] = useState<string | undefined>();
  const history = useInfiniteQuery({
    queryKey: ["account-credit-history", props.account, range, project],
    initialPageParam: { offset: 0, snapshot: undefined as string | undefined },
    queryFn: ({ pageParam, signal }) =>
      readCreditHistory(
        accountTransport,
        {
          ...range,
          ...(project ? { project_ref: project } : {}),
          offset: pageParam.offset,
          ...(pageParam.snapshot ? { snapshot: pageParam.snapshot } : {}),
        },
        signal,
      ),
    getNextPageParam: (last) =>
      last.next_offset === null ? undefined : { offset: last.next_offset, snapshot: last.as_of },
    enabled: tab === "usage",
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  const summary = history.data?.pages[0];
  const amount = (value: number) =>
    value > 0 && value < 1000000 ? "<1" : formatCredits(value, t.locale);
  const date = (iso: string) =>
    new Date(iso).toLocaleString(t.locale, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  const orderStatus = {
    credited: "Added",
    pending: "Awaiting payment",
    creating: "Preparing payment…",
    expired: "Expired",
    crediting: "Adding credit…",
    review: "Checking order",
    unavailable: "Unavailable",
  };
  return (
    <DesktopSettingsContent aria-label={t("Credits")}>
      <div className="account-credits-heading">
        <div>
          <span className="desktop-setting-note">{t("Available credit")}</span>
          <div className="account-credit-balance">
            {props.management.usage?.state === "ready"
              ? creditBalanceText(props.management.usage, t.locale)
              : "—"}
            <small>Credits</small>
          </div>
        </div>
        <IconButton
          appearance="plain"
          label={t("Refresh")}
          icon={<RefreshCw />}
          disabled={history.isFetching || props.management.loading}
          onClick={() => {
            setRange(period(days));
            props.management.refresh();
            props.payments.refresh();
          }}
        />
      </div>
      {props.management.usageError ? (
        <ActionFailureNotice {...props.management.usageError} />
      ) : null}
      {props.management.usage?.state === "not_initialized" ? (
        <p className="desktop-setting-note">{t("No Tenso credit yet.")}</p>
      ) : null}
      <CreditTopUp {...props.payments} showHistory={false} />
      <div className="account-credit-toolbar">
        <SegmentedNavigation
          label={t("Credit history")}
          value={tab}
          items={[
            { value: "usage", label: t("Usage") },
            { value: "topups", label: t("Top-up history") },
          ]}
          onSelect={setTab}
        />
        {tab === "usage" ? (
          <select
            className="account-credit-period"
            aria-label={t("Time period")}
            value={days}
            onChange={(e) => {
              const value = Number(e.target.value);
              setDays(value);
              setRange(period(value));
              setProject(undefined);
            }}
          >
            {[7, 30, 90].map((value) => (
              <option key={value} value={value}>
                {t("Last {0} days", { "0": value })}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      {tab === "usage" ? (
        <>
          {history.error ? (
            <ActionFailureNotice {...actionFailureDetails(history.error, "credit_read")} />
          ) : null}
          {history.isPending ? (
            <p className="desktop-setting-note" role="status">
              {t("Loading usage…")}
            </p>
          ) : summary ? (
            <>
              <div className="account-credit-summary">
                <span>
                  {t("Used")}
                  <strong>{amount(summary.total_microcredits)} Credits</strong>
                </span>
                <span>
                  {t("Requests")}
                  <strong>{summary.request_count.toLocaleString(t.locale)}</strong>
                </span>
              </div>
              {summary.projects.length ? (
                <DesktopSettingsSection title={t("By project")}>
                  <div className="account-credit-projects">
                    {summary.projects.map((row) => (
                      <DesktopSettingAction
                        key={row.project_ref ?? "unknown"}
                        label={row.project_name ?? t("Other usage")}
                        value={`${amount(row.microcredits)} Credits`}
                        disabled={!row.project_ref}
                        onClick={() =>
                          setProject((current) =>
                            current === row.project_ref
                              ? undefined
                              : (row.project_ref ?? undefined),
                          )
                        }
                      />
                    ))}
                  </div>
                </DesktopSettingsSection>
              ) : (
                <p className="desktop-setting-note">{t("No usage in this period")}</p>
              )}
              {summary.entries.length || project ? (
                <DesktopSettingsSection
                  title={
                    project
                      ? (summary.projects.find((p) => p.project_ref === project)?.project_name ??
                        t("Usage details"))
                      : t("Usage details")
                  }
                >
                  {project ? (
                    <QuietButton onClick={() => setProject(undefined)}>
                      {t("All projects")}
                    </QuietButton>
                  ) : null}
                  {!summary.entries.length ? (
                    <p className="desktop-setting-note">{t("No usage in this period")}</p>
                  ) : null}
                  {history.data?.pages
                    .flatMap((page) => page.entries)
                    .map((row) => (
                      <details className="account-credit-detail" key={row.entry_ref}>
                        <summary>
                          <span>{date(row.occurred_at)}</span>
                          <span>−{amount(row.microcredits)} Credits</span>
                        </summary>
                        <p>
                          {summary.projects.find((p) => p.project_ref === row.project_ref)
                            ?.project_name ?? t("Other usage")}{" "}
                          · {row.model}
                        </p>
                        {row.input_tokens !== undefined || row.output_tokens !== undefined ? (
                          <p>
                            {t("Input {0} · Output {1} tokens", {
                              "0": (row.input_tokens ?? 0).toLocaleString(t.locale),
                              "1": (row.output_tokens ?? 0).toLocaleString(t.locale),
                            })}
                          </p>
                        ) : null}
                      </details>
                    ))}
                  {history.hasNextPage ? (
                    <QuietButton
                      disabled={history.isFetchingNextPage}
                      onClick={() => void history.fetchNextPage()}
                    >
                      {t(history.isFetchingNextPage ? "Loading…" : "Load more")}
                    </QuietButton>
                  ) : null}
                </DesktopSettingsSection>
              ) : null}
            </>
          ) : null}
        </>
      ) : (
        <div className="account-credit-projects">
          {props.payments.orders.length ? (
            props.payments.orders.map((order) => (
              <DesktopSettingAction
                key={order.ref}
                label={`${order.amount} · ${order.date}`}
                value={`${t(orderStatus[order.status])} · ${order.credits} Credits`}
                onClick={() => props.payments.onSelect(order.ref)}
              />
            ))
          ) : (
            <p className="desktop-setting-note">{t("No top-ups yet")}</p>
          )}
          {props.payments.more ? (
            <p className="desktop-setting-note">{t("Latest 50 orders")}</p>
          ) : null}
        </div>
      )}
    </DesktopSettingsContent>
  );
}
