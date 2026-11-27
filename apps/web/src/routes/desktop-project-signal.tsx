import { createObservationSchedule, useVisiblePage } from "./background-observation.js";
import { useUiText } from "@tutti/ui";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { createHostProjectApiClientFromRelay } from "@tutti/api-client";
import type { RelayProjectRef } from "@tutti/shared/ids";
import { LoaderCircle, TriangleAlert } from "lucide-react";
import { mapExecutionStatusShortcuts } from "../ui/mappers/index.js";
import { apiOptions, queryKeys, unreadFromReadState } from "./shared.js";

/** Read-only observation of joined Standalone projects. No Open/Join or mark-read mutation. */
export function DesktopProjectSignal({
  relayProjectRef,
  online,
  active = false,
}: {
  relayProjectRef: RelayProjectRef;
  online: boolean;
  active?: boolean;
}) {
  const t = useUiText();
  const visible = useVisiblePage();
  const schedules = useMemo(
    () => ({ execution: createObservationSchedule(), read: createObservationSchedule() }),
    [relayProjectRef],
  );

  const client = useMemo(
    () => createHostProjectApiClientFromRelay({ ...apiOptions, relayProjectRef }),
    [relayProjectRef],
  );
  const execution = useQuery({
    queryKey: queryKeys.executionStatus(relayProjectRef),
    queryFn: ({ signal }) => client.getExecutionStatus(signal),
    enabled: online && visible,
    refetchInterval: (query) =>
      online
        ? schedules.execution(query.state, {
            active,
            visible,
            running: query.state.data?.status === "running",
          })
        : false,
    refetchIntervalInBackground: false,
    refetchOnMount: !active,
    staleTime: active ? 5000 : 60_000,
    retry: false,
  });
  const readState = useQuery({
    queryKey: queryKeys.readState(relayProjectRef),
    queryFn: ({ signal }) => client.getReadState(signal),
    enabled: online && visible,
    refetchInterval: (query) => (online ? schedules.read(query.state, { active, visible }) : false),
    refetchIntervalInBackground: false,
    refetchOnMount: !active,
    staleTime: active ? 5000 : 60_000,
    retry: false,
  });
  if (!online) return null;
  const shortcuts =
    execution.data && !execution.error ? mapExecutionStatusShortcuts(execution.data, t) : [];
  const pending = shortcuts.find((item) => item.tone === "pending");
  const running = shortcuts.find((item) => item.tone === "running");
  if (pending)
    return (
      <TriangleAlert
        className="desktop-project-signal is-attention"
        role="img"
        aria-label={pending.label}
      />
    );
  if (running)
    return (
      <LoaderCircle
        className="desktop-project-signal is-running"
        role="img"
        aria-label={running.label}
      />
    );
  const failed = shortcuts.find((item) => item.tone === "failed");
  if (execution.data?.status === "failed" && failed)
    return (
      <TriangleAlert
        className="desktop-project-signal is-attention"
        role="img"
        aria-label={failed.label}
      />
    );
  const unread =
    !readState.error && Object.values(unreadFromReadState(readState.data)).some(Boolean);
  return unread ? (
    <span className="desktop-status-dot" role="img" aria-label={t("New updates")} />
  ) : null;
}
