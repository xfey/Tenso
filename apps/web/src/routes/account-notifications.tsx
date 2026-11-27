import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { readAccountNotifications } from "@tutti/api-client";
import type { RelayAccountRef, RelayProjectRef } from "@tutti/shared/ids";
import { relayProjectRouteSegment } from "@tutti/shared/ids";
import {
  DesktopSettingsSection,
  DesktopSettingSwitch,
  ActionFailureNotice,
  useUiText,
} from "@tutti/ui";
import {
  requestNotificationPermissionOnInteraction,
  setNotificationAccount,
  showSystemNotification,
} from "../system-notifications.js";
import { actionFailureDetails } from "../action-errors.js";
import { useAccountProfile, accountTransport } from "./account-profile.js";
import { navigate, useAppRoute } from "./shared.js";

export function AccountNotificationSettings(props: { account: RelayAccountRef }) {
  const t = useUiText(),
    state = useAccountProfile(props.account),
    data = state.profile.data;
  return (
    <DesktopSettingsSection title={t("Notifications")}>
      <DesktopSettingSwitch
        label={t("Project notifications")}
        checked={data?.notifications_enabled ?? false}
        disabled={!data || state.change.isPending}
        onCheckedChange={(enabled) => {
          if (data)
            state.change.mutate({
              action: "notifications",
              expected_version: data.version,
              enabled,
            });
        }}
      />
      {state.profile.error || state.change.error ? (
        <ActionFailureNotice {...actionFailureDetails(state.change.error ?? state.profile.error)} />
      ) : null}
    </DesktopSettingsSection>
  );
}

type Notice = {
  id: string;
  project: string | null;
  title: string;
  body: string;
  path: string;
};
/** Device-level receipt IDs only; never stores messages or project truth. Web Locks
 * serialize claims across tabs. A short BroadcastChannel probe suppresses alerts
 * when any tab is already showing the relevant project. */
export function useAccountNotifications(account: RelayAccountRef | null) {
  const t = useUiText(),
    route = useAppRoute(),
    state = useAccountProfile(account);
  useEffect(() => {
    if (account && state.profile.data?.notifications_enabled)
      return requestNotificationPermissionOnInteraction();
  }, [account, state.profile.data?.notifications_enabled]);
  const notices = useQuery({
    queryKey: ["relay", "account-notifications", account],
    queryFn: ({ signal }) => readAccountNotifications(accountTransport, signal),
    enabled: !!account,
    staleTime: 30_000,
  });
  const current = useRef({
    account,
    route,
    enabled: state.profile.data?.notifications_enabled ?? false,
  });
  current.current = { account, route, enabled: state.profile.data?.notifications_enabled ?? false };
  const channel = useRef<BroadcastChannel | null>(null),
    locallySeen = useRef(new Set<string>()),
    invitationBaseline = useRef<{ account: string | null; ids: Set<string> }>({
      account: null,
      ids: new Set(),
    });
  useEffect(() => {
    void setNotificationAccount(account).catch(() => {});
    locallySeen.current.clear();
    if (!account) return;
    const bus =
      typeof BroadcastChannel !== "undefined"
        ? new BroadcastChannel(`tenso.notifications.${account}`)
        : null;
    channel.current = bus;
    const listener = (event: MessageEvent) => {
      const data: unknown = event.data;
      if (
        data &&
        typeof data === "object" &&
        "kind" in data &&
        data.kind === "probe" &&
        "id" in data &&
        typeof data.id === "string" &&
        "project" in data &&
        (data.project === null || typeof data.project === "string") &&
        visible(data.project)
      )
        bus?.postMessage({ kind: "viewing", id: data.id });
    };
    bus?.addEventListener("message", listener);
    return () => {
      channel.current = null;
      bus?.close();
    };
  }, [account]);
  function visible(project: string | null) {
    const r = current.current.route;
    return (
      document.visibilityState === "visible" &&
      document.hasFocus() &&
      (project
        ? "relayProjectRef" in r && r.relayProjectRef === project
        : r.kind === "project_center" && r.panel === "account")
    );
  }
  useEffect(() => {
    if (!account || !state.profile.data || !notices.data || !state.invitations.data) return;
    const pending: Notice[] = notices.data.notifications
      .filter((row) => Date.now() - Date.parse(row.occurred_at) < 10 * 60_000)
      .map((row) => ({
        id: row.notification_ref,
        project: row.project_ref,
        title: row.project_name,
        body: t(
          row.kind === "completed"
            ? "Work completed"
            : row.kind === "failed"
              ? "A task needs your attention"
              : "Your reply is needed",
        ),
        path: `/projects?open=${relayProjectRouteSegment(row.project_ref as RelayProjectRef)}`,
      }));
    const previous = invitationBaseline.current;
    for (const invite of state.invitations.data.invitations)
      if (previous.account === account && !previous.ids.has(invite.invitation_ref))
        pending.push({
          id: invite.invitation_ref,
          project: null,
          title: t("Project invitation"),
          body: t("{0} invited you to {1}", { "0": invite.inviter_name, "1": invite.project_name }),
          path: "/projects?panel=account",
        });
    invitationBaseline.current = {
      account,
      ids: new Set(state.invitations.data.invitations.map((row) => row.invitation_ref)),
    };
    async function process(notice: Notice) {
      if (current.current.account !== account || locallySeen.current.has(notice.id)) return;
      locallySeen.current.add(notice.id);
      const key = `tenso.notification-receipts.${account}`;
      const claim = async () => {
        if (current.current.account !== account) return;
        let receipts: Record<string, number> = {};
        try {
          const raw: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
          if (raw && typeof raw === "object" && !Array.isArray(raw))
            receipts = Object.fromEntries(
              Object.entries(raw).filter(
                (entry): entry is [string, number] =>
                  typeof entry[1] === "number" && entry[1] > Date.now() - 86400_000,
              ),
            );
        } catch {
          /* Optional storage. */
        }
        if (receipts[notice.id]) return;
        receipts[notice.id] = Date.now();
        try {
          localStorage.setItem(
            key,
            JSON.stringify(Object.fromEntries(Object.entries(receipts).slice(-500))),
          );
        } catch {
          /* In-memory dedup remains. */
        }
        if (!current.current.enabled || visible(notice.project)) return;
        let elsewhere = false;
        const bus = channel.current;
        const reply = (event: MessageEvent) => {
          const data: unknown = event.data;
          if (
            data &&
            typeof data === "object" &&
            "kind" in data &&
            data.kind === "viewing" &&
            "id" in data &&
            data.id === notice.id
          )
            elsewhere = true;
        };
        if (bus) {
          bus.addEventListener("message", reply);
          bus.postMessage({ kind: "probe", id: notice.id, project: notice.project });
          await new Promise((resolve) => setTimeout(resolve, 150));
          bus.removeEventListener("message", reply);
        }
        if (
          current.current.account !== account ||
          elsewhere ||
          visible(notice.project) ||
          !current.current.enabled
        )
          return;
        await showSystemNotification(
          {
            id: notice.id,
            account: account!,
            title: notice.title,
            body: notice.body,
            path: notice.path,
          },
          () => {
            if (current.current.account === account) navigate(notice.path);
          },
          () => current.current.account === account && current.current.enabled,
        );
      };
      try {
        if (navigator.locks) await navigator.locks.request(`tenso-notifications-${account}`, claim);
        else await claim();
      } catch {
        /* Notification delivery never interrupts project work. */
      }
    }
    // Serialize within this tab as well as across tabs.
    void pending.reduce(
      (promise, notice) => promise.then(() => process(notice)),
      Promise.resolve(),
    );
  }, [account, notices.data, state.invitations.data, state.profile.data, t]);
}
