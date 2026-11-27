import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { isUnauthorized, renewAccountSession } from "@tutti/api-client";
import { accountTransport } from "./account-profile.js";
import { queryKeys } from "./shared.js";

/** No keepalive timer: foreground interaction renews at most once per day.
 * Network errors preserve the identity and retry on a later interaction. */
export function useSessionRenewal(account: string | null) {
  const client = useQueryClient();
  useEffect(() => {
    if (!account) return;
    let closed = false,
      busy = false,
      lastAttempt = 0;
    const key = `tenso.session-renewed.${account}`;
    async function renew() {
      if (
        closed ||
        busy ||
        document.visibilityState !== "visible" ||
        Date.now() - lastAttempt < 60_000
      )
        return;
      let last = 0;
      try {
        last = Number(localStorage.getItem(key) ?? 0);
      } catch {
        /* Private browsing still renews in memory. */
      }
      if (last > 0 && last <= Date.now() && Date.now() - last < 86400_000) return;
      busy = true;
      lastAttempt = Date.now();
      try {
        const response = await renewAccountSession(accountTransport);
        if (closed) return;
        if (response.account.account_ref !== account) {
          void client.invalidateQueries({ queryKey: queryKeys.me });
          return;
        }
        client.setQueryData(queryKeys.me, response);
        try {
          localStorage.setItem(key, String(Date.now()));
        } catch {
          /* Storage is optional. */
        }
      } catch (error) {
        if (!closed && isUnauthorized(error))
          void client.invalidateQueries({ queryKey: queryKeys.me });
      } finally {
        busy = false;
      }
    }
    const active = () => {
      void renew();
    };
    active();
    window.addEventListener("focus", active);
    window.addEventListener("pointerdown", active, { passive: true });
    window.addEventListener("keydown", active);
    document.addEventListener("visibilitychange", active);
    return () => {
      closed = true;
      window.removeEventListener("focus", active);
      window.removeEventListener("pointerdown", active);
      window.removeEventListener("keydown", active);
      document.removeEventListener("visibilitychange", active);
    };
  }, [account, client]);
}
