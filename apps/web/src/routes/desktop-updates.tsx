import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AppUpdateDialog, useUiText, type AppUpdateState } from "@tutti/ui";
import {
  checkDesktopUpdates,
  dismissDesktopUpdate,
  performDesktopUpdate,
  readDesktopUpdateState,
  supportsDesktopCapability,
} from "../desktop.js";
import { useNotify } from "../notifications.js";

const updateKey = ["desktop-app-update"] as const;
const Updates = createContext<{
  state: AppUpdateState;
  pending: boolean;
  perform: () => void;
} | null>(null);

/** Native snapshots and invalidations only: no network or periodic checks from Web. */
export function DesktopUpdates({ children }: { children: ReactNode }) {
  const supported = supportsDesktopCapability("app_updates");
  const custom = supportsDesktopCapability("app_update_ui");
  const client = useQueryClient();
  const t = useUiText();
  const notify = useNotify();
  const [pending, setPending] = useState(false);
  const update = useQuery({
    queryKey: updateKey,
    queryFn: readDesktopUpdateState,
    enabled: supported,
    retry: false,
  });
  useEffect(() => {
    if (!supported) return;
    const refresh = () => {
      // A native change can arrive while the initial snapshot is still in flight.
      void client
        .cancelQueries({ queryKey: updateKey })
        .then(() => client.invalidateQueries({ queryKey: updateKey }));
    };
    window.addEventListener("tenso-update-status-changed", refresh);
    return () => window.removeEventListener("tenso-update-status-changed", refresh);
  }, [client, supported]);
  const state =
    supported && !update.error
      ? (update.data ?? { stage: "none" as const })
      : { stage: "none" as const };
  const act = (operation: () => Promise<void>) => {
    if (pending) return;
    setPending(true);
    void operation()
      .catch(() =>
        notify.notify({
          tone: "error",
          title: t("Could not check for updates"),
          titleCopy: { source: "Could not check for updates" },
        }),
      )
      .finally(() => {
        setPending(false);
        void client.invalidateQueries({ queryKey: updateKey });
      });
  };
  const perform = () => act(performDesktopUpdate);
  return (
    <Updates.Provider value={{ state, pending, perform }}>
      {children}
      {custom ? (
        <AppUpdateDialog
          state={state}
          pending={pending}
          onClose={() => act(() => dismissDesktopUpdate())}
          onCancel={() => act(() => dismissDesktopUpdate(true))}
          onContinue={() =>
            ["available", "ready"].includes(state.stage) ? perform() : act(checkDesktopUpdates)
          }
        />
      ) : null}
    </Updates.Provider>
  );
}

export function useDesktopUpdateAction() {
  const updates = useContext(Updates);
  const t = useUiText();
  if (!updates) return null;
  const { state, pending, perform } = updates;
  const label = {
    available: "Restart and update",
    downloading: "Downloading update…",
    extracting: "Preparing update…",
    ready: "Restart and update",
    waiting: "Waiting for projects to finish…",
    installing: "Updating Tenso…",
  }[state.stage as "available" | "downloading" | "extracting" | "ready" | "waiting" | "installing"];
  if (!label) return null;
  return {
    label: t(label),
    disabled: pending || !["available", "ready"].includes(state.stage),
    onClick: perform,
  };
}
