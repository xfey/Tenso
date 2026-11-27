import { useQuery } from "@tanstack/react-query";
import { createHostProjectApiClientFromRelay } from "@tutti/api-client";
import type { RelayAccountRef, RelayProjectRef } from "@tutti/shared/ids";
import { ProductTourDialog, ProductTourPill, useHomepageMotionAvailable } from "@tutti/ui";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";

import { tuttiHomepageMotionAssets } from "../ui/brand-assets.js";
import { apiOptions, HOST_PROJECTION_STALE_TIME_MS, queryKeys } from "./shared.js";
import { consumeProductTourOnboarding, readWorkspaceOnboarding } from "./workspace-onboarding.js";

type ProductTourPendingState = {
  identity: string | null;
  pending: boolean;
};

export function WorkspaceOnboardingTour({ relayProjectRef }: { relayProjectRef: RelayProjectRef }) {
  const hostClient = useMemo(
    () => createHostProjectApiClientFromRelay({ ...apiOptions, relayProjectRef }),
    [relayProjectRef],
  );
  const bootstrapQuery = useQuery({
    queryKey: queryKeys.bootstrap(relayProjectRef),
    queryFn: () => hostClient.getBootstrap(),
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
  });
  const accountRef = bootstrapQuery.data?.session.account.account_ref;
  const identity = accountRef === undefined ? null : `${accountRef}:${relayProjectRef}`;
  const [pendingState, setPendingState] = useState<ProductTourPendingState>({
    identity: null,
    pending: false,
  });
  const [dialogOpen, setDialogOpen] = useState(false);
  const motionAvailable = useHomepageMotionAvailable();

  useEffect(() => {
    if (accountRef === undefined || identity === null || pendingState.identity === identity) {
      return;
    }

    setPendingState({
      identity,
      pending: readWorkspaceOnboarding(accountRef, relayProjectRef).tour_pending,
    });
  }, [accountRef, identity, pendingState.identity, relayProjectRef]);

  const consumePendingTour = (resolvedAccountRef: RelayAccountRef) => {
    consumeProductTourOnboarding(resolvedAccountRef, relayProjectRef);
    setPendingState({ identity, pending: false });
  };

  const pillVisible =
    motionAvailable &&
    identity !== null &&
    pendingState.identity === identity &&
    pendingState.pending;

  return (
    <>
      {pillVisible && accountRef !== undefined && typeof document !== "undefined"
        ? createPortal(
            <ProductTourPill
              onOpen={() => {
                consumePendingTour(accountRef);
                setDialogOpen(true);
              }}
              onDismiss={() => consumePendingTour(accountRef)}
            />,
            document.body,
          )
        : null}
      <ProductTourDialog
        assets={tuttiHomepageMotionAssets}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
      />
    </>
  );
}
