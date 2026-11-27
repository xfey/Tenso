import { useSyncExternalStore } from "react";

const subscribe = (notify: () => void) => {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
};
export function useVisiblePage() {
  return useSyncExternalStore(
    subscribe,
    () => document.visibilityState !== "hidden",
    () => false,
  );
}

/** Read-only observation; never a command retry or a cloud keepalive. */
export function observationInterval(options: {
  active?: boolean;
  visible: boolean;
  running?: boolean;
  failures?: number;
  idleMs?: number;
}): number | false {
  if (!options.visible || options.active) return false;
  if (options.failures) return Math.min(300_000, 30_000 * 2 ** Math.min(options.failures, 4));
  return options.running ? 15_000 : (options.idleMs ?? 60_000);
}

/** Preserve consecutive failed reads across refetches; TanStack resets fetchFailureCount per fetch. */
export function createObservationSchedule() {
  let lastError = 0;
  let lastSuccess = 0;
  let failures = 0;
  return (
    state: { errorUpdatedAt: number; dataUpdatedAt: number },
    options: Omit<Parameters<typeof observationInterval>[0], "failures">,
  ) => {
    if (state.dataUpdatedAt > lastSuccess) {
      lastSuccess = state.dataUpdatedAt;
      failures = 0;
    }
    if (state.errorUpdatedAt > lastError) {
      lastError = state.errorUpdatedAt;
      if (lastError > lastSuccess) failures += 1;
    }
    return observationInterval({ ...options, failures });
  };
}
