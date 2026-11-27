import { createContext, useContext, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { getMe } from "@tutti/api-client";
import { CreditRecoveryContext, ActionFailureNotice, ProductEntryDialog } from "@tutti/ui";
import { AccountPanelsView } from "../ui/pages/AccountPanelsView.js";
import { actionFailureDetails } from "../action-errors.js";
import { apiOptions, queryKeys } from "./shared.js";
import { useAccountManagement } from "./account-management.js";
import { useAccountPayments } from "./account-payments.js";

const VisibilityContext = createContext({ open: false, close: () => {} });
const RefreshContext = createContext(0);
export const useCreditRecoveryRefresh = () => useContext(RefreshContext);

/** Opens an overlay without unmounting project/task/form drafts or submitting commands. */
export function CreditRecoveryProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  return (
    <CreditRecoveryContext.Provider value={() => setOpen(true)}>
      <VisibilityContext.Provider
        value={{
          open,
          close: () => {
            setOpen(false);
            setRevision((old) => old + 1);
          },
        }}
      >
        <RefreshContext.Provider value={revision}>{children}</RefreshContext.Provider>
      </VisibilityContext.Provider>
    </CreditRecoveryContext.Provider>
  );
}

export function CreditRecoveryDialog() {
  const { open, close } = useContext(VisibilityContext);
  return open ? <RecoveryPanel onClose={close} /> : null;
}

function RecoveryPanel({ onClose }: { onClose: () => void }) {
  const me = useQuery({ queryKey: queryKeys.me, queryFn: () => getMe(apiOptions) });
  const account = me.error === null && me.data?.account.profile_complete ? me.data.account : null;
  const management = useAccountManagement(account?.account_ref ?? null, false);
  const payments = useAccountPayments(account?.account_ref ?? null, true);
  if (me.error)
    return (
      <ProductEntryDialog
        open
        title="Credits"
        onOpenChange={(value) => {
          if (!value) onClose();
        }}
      >
        <ActionFailureNotice {...actionFailureDetails(me.error, "account_read")} />
      </ProductEntryDialog>
    );
  return (
    <AccountPanelsView
      {...management}
      panel="credits"
      payments={payments}
      project={undefined}
      accountName={account?.display_name ?? ""}
      email={account?.email ?? ""}
      logoutPending={false}
      onSelectRevoke={management.selectRevoke}
      onConfirmRevoke={management.confirmRevoke}
      onRefresh={() => {
        management.refresh();
        payments.refresh();
      }}
      onSignOut={() => {}}
      onClose={onClose}
    />
  );
}
