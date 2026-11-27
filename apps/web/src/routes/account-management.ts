import { useUiText } from "@tutti/ui";
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createIdempotencyKey } from "@tutti/shared/ids";
import {
  readManagedAccount,
  readManagedAccountUsage,
  revokeAccountBrowserSession,
  revokeManagedProject,
} from "@tutti/api-client";
import { useNotify } from "../notifications.js";
import { apiOptions } from "./shared.js";
import { actionFailureDetails } from "../action-errors.js";
import type { AccountRevocationTarget } from "../ui/mappers/managed-account.js";
import { commandWasRejected } from "./command-failure.js";

export const accountManagementKeys = {
  overview: ["account-managed-access"] as const,
  usage: ["account-managed-usage"] as const,
};
const transport = { baseUrl: apiOptions.relayBaseUrl, credentials: "include" as const };

export function useManagedAccountOverview(accountRef: string | null, showAccess = true) {
  return useQuery({
    queryKey: [...accountManagementKeys.overview, accountRef],
    enabled: accountRef !== null && showAccess,
    queryFn: ({ signal }) => readManagedAccount(transport, signal),
    refetchOnWindowFocus: true,
    refetchInterval: (query) =>
      query.state.data?.delegations.some((row) => row.downstream_keys === "pending") ? 5000 : false,
  });
}

export function useAccountManagement(accountRef: string | null, showAccess: boolean) {
  const t = useUiText();

  const client = useQueryClient(),
    notify = useNotify();
  const overview = useManagedAccountOverview(accountRef, showAccess);
  const usage = useQuery({
    queryKey: [...accountManagementKeys.usage, accountRef],
    enabled: accountRef !== null,
    queryFn: ({ signal }) => readManagedAccountUsage(transport, signal),
    refetchOnWindowFocus: true,
    staleTime: 30_000,
  });
  // Include the account in drafts as well as query keys; an account switch must
  // never reuse a previous account's confirmation or idempotency key.
  const [selection, setSelection] = useState<{
    account: string | null;
    target: AccountRevocationTarget;
  } | null>(null);
  const confirmation = selection?.account === accountRef ? selection.target : null;
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const command = useRef({ target: "", id: createIdempotencyKey() });
  async function revoke() {
    if (busy.current || !confirmation || !accountRef) return;
    busy.current = true;
    setPending(true);
    const target = `${accountRef}/${confirmation.kind}/${confirmation.ref}`;
    if (command.current.target !== target) command.current = { target, id: createIdempotencyKey() };
    try {
      if (confirmation.kind === "session")
        await revokeAccountBrowserSession(transport, confirmation.ref);
      else
        await revokeManagedProject(transport, {
          command_id: command.current.id,
          target: { kind: confirmation.kind, ref: confirmation.ref },
        });
      setSelection(null);
      await client.invalidateQueries({ queryKey: [...accountManagementKeys.overview, accountRef] });
      notify.notify({
        tone: "success",
        title:
          confirmation.kind === "session" ? t("Browser signed out") : t("Disabling Tenso credit"),
        titleCopy:
          confirmation.kind === "session"
            ? { source: "Browser signed out" }
            : { source: "Disabling Tenso credit" },
      });
    } catch (error) {
      const title = commandWasRejected(error)
        ? confirmation.kind === "session"
          ? "Could not sign out this browser"
          : "Could not revoke access"
        : "Change not confirmed";
      // A lost response can follow a successful commit. Refresh metadata, never replay here.
      void client.invalidateQueries({ queryKey: [...accountManagementKeys.overview, accountRef] });
      notify.notify({
        tone: "error",
        title: t(title),
        titleCopy: { source: title },
        failure: actionFailureDetails(error, "settings"),
      });
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return {
    overview: overview.error === null ? overview.data : undefined,
    usage: usage.error === null ? usage.data : undefined,
    overviewError:
      overview.error === null ? null : actionFailureDetails(overview.error, "account_read"),
    usageError: usage.error === null ? null : actionFailureDetails(usage.error, "credit_read"),
    loading: overview.isFetching || usage.isFetching,
    pending,
    confirmation,
    selectRevoke: (target: AccountRevocationTarget | null) =>
      setSelection(target ? { account: accountRef, target } : null),
    confirmRevoke: () => void revoke(),
    refresh: () => {
      void usage.refetch();
      if (showAccess) void overview.refetch();
    },
  };
}
