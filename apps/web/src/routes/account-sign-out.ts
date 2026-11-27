import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { logout } from "@tutti/api-client";
import { useUiText } from "@tutti/ui";
import { clearDiagnostics } from "../diagnostics.js";
import { actionFailureDetails } from "../action-errors.js";
import { useNotify } from "../notifications.js";
import { accountManagementKeys } from "./account-management.js";
import { apiOptions, navigate, queryKeys } from "./shared.js";

const mutationKey = ["account-sign-out"];

/** Shared by the avatar menu and account page, including native connection cleanup. */
export function useAccountSignOut(options: { disconnect: () => void; onSignedOut?: () => void }) {
  const client = useQueryClient();
  const notifications = useNotify();
  const t = useUiText();
  const pending = useIsMutating({ mutationKey }) > 0;
  const mutation = useMutation({
    mutationKey,
    mutationFn: () => {
      options.disconnect();
      clearDiagnostics();
      return logout(apiOptions);
    },
    onSuccess: async () => {
      options.onSignedOut?.();
      await client.cancelQueries({ queryKey: queryKeys.relayRoot });
      for (const key of [
        ["account-credit-history"],
        ["account-payments"],
        accountManagementKeys.overview,
        accountManagementKeys.usage,
        queryKeys.accountProjects,
      ])
        client.removeQueries({ queryKey: key });
      navigate("/projects");
      // Retain active observers while replacing the previous signed-in snapshot.
      await client.resetQueries({ queryKey: queryKeys.relayRoot });
    },
    onError: (error) =>
      notifications.notify({
        tone: "error",
        title: t("Sign out failed"),
        titleCopy: { source: "Sign out failed" },
        failure: actionFailureDetails(error),
      }),
  });
  return { ...mutation, isPending: pending || mutation.isPending };
}
