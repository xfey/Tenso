import { useCallback, useEffect, useRef, useState } from "react";

import { createDesktopEntryContinuation, getDesktopEntryContinuation } from "@tutti/api-client";
import type { RelayAccountRef } from "@tutti/shared/ids";

import {
  DESKTOP_ENTRY_REFRESH_LEAD_MS,
  DesktopEntryContinuationError,
  LEGACY_DESKTOP_PROJECTS_HREF,
  prepareDesktopEntryContinuation,
  resolveDesktopEntryContinuation,
  type PreparedDesktopEntryContinuation,
} from "./project-center-desktop-continuation.js";
import { apiOptions } from "./shared.js";

export type ProjectCenterDesktopContinuationController = {
  localScopeHref: string;
  localHandoffOpen: boolean;
  localHandoffStatus: "opening" | "failed";
  localHandoffRetryHref: string;
  onLocalHandoffOpenChange: (open: boolean) => void;
  onLocalScopeSelect: () => void;
};

type AccountPreparedContinuation = PreparedDesktopEntryContinuation & {
  accountRef: RelayAccountRef;
};

export function useProjectCenterDesktopContinuation(
  accountRef: RelayAccountRef | null,
  onConnected?: (url: string, signal: AbortSignal) => Promise<void>,
  prepare = true,
): ProjectCenterDesktopContinuationController {
  const [preparationEpoch, setPreparationEpoch] = useState(0);
  const [prepared, setPreparedState] = useState<AccountPreparedContinuation | null>(null);
  const [localHandoffOpen, setLocalHandoffOpen] = useState(false);
  const [localHandoffStatus, setLocalHandoffStatus] = useState<"opening" | "failed">("opening");
  const preparedRef = useRef<AccountPreparedContinuation | null>(null);
  const pollAbortRef = useRef<AbortController | null>(null);
  const launchGenerationRef = useRef(0);
  const navigationStartedRef = useRef(false);

  const setPrepared = useCallback((value: AccountPreparedContinuation | null) => {
    preparedRef.current = value;
    setPreparedState(value);
  }, []);

  useEffect(() => {
    pollAbortRef.current?.abort();
    pollAbortRef.current = null;
    launchGenerationRef.current += 1;
    navigationStartedRef.current = false;
    setPrepared(null);
    setLocalHandoffOpen(false);
    setLocalHandoffStatus("opening");
  }, [accountRef, setPrepared]);

  useEffect(() => {
    if (accountRef === null || !prepare) {
      return;
    }

    const previousContinuationRef = preparedRef.current?.continuationRef ?? null;
    let requestAbort: AbortController | null = null;
    let cancelled = false;
    const startTimer = window.setTimeout(() => {
      requestAbort = new AbortController();
      void createDesktopEntryContinuation(apiOptions, { signal: requestAbort.signal })
        .then((response) => {
          if (cancelled) {
            return;
          }
          setPrepared({
            accountRef,
            ...prepareDesktopEntryContinuation(response),
          });
        })
        .catch(() => {
          if (
            !cancelled &&
            previousContinuationRef !== null &&
            preparedRef.current?.continuationRef === previousContinuationRef
          ) {
            setPrepared(null);
          }
          // The fixed legacy desktop intent remains available when preparation fails.
        });
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(startTimer);
      requestAbort?.abort();
    };
  }, [accountRef, preparationEpoch, setPrepared, prepare]);

  useEffect(() => {
    if (!prepare || prepared === null || prepared.accountRef !== accountRef) {
      return;
    }
    const remainingMs = prepared.expiresAtMs - Date.now();
    const refreshAfterMs =
      remainingMs > DESKTOP_ENTRY_REFRESH_LEAD_MS
        ? remainingMs - DESKTOP_ENTRY_REFRESH_LEAD_MS
        : Math.max(1_000, Math.floor(remainingMs / 2));
    const timer = window.setTimeout(
      () => {
        if (preparedRef.current?.continuationRef === prepared.continuationRef) {
          setPrepared(null);
          setPreparationEpoch((value) => value + 1);
        }
      },
      Math.max(0, refreshAfterMs),
    );
    return () => window.clearTimeout(timer);
  }, [accountRef, prepared, setPrepared, prepare]);

  useEffect(
    () => () => {
      pollAbortRef.current?.abort();
    },
    [],
  );

  const onLocalScopeSelect = useCallback(() => {
    setLocalHandoffOpen(true);
    setLocalHandoffStatus("opening");
    pollAbortRef.current?.abort();

    const launched = preparedRef.current;
    if (
      launched === null ||
      launched.accountRef !== accountRef ||
      launched.expiresAtMs <= Date.now()
    ) {
      setPreparationEpoch((value) => value + 1);
      return;
    }

    // Keep the launched href rendered through the anchor's native click dispatch. Clearing it
    // here or at the start of the preparation effect lets React replace the strict intent with
    // the legacy href before the browser performs the custom-scheme navigation. A successful
    // preparation replaces it with the next capability; a failed preparation clears it later.
    setPreparationEpoch((value) => value + 1);
    const requestAbort = new AbortController();
    pollAbortRef.current = requestAbort;
    const launchGeneration = launchGenerationRef.current + 1;
    launchGenerationRef.current = launchGeneration;

    void resolveDesktopEntryContinuation({
      prepared: launched,
      read: (continuationRef, signal) =>
        getDesktopEntryContinuation(apiOptions, continuationRef, { signal }),
      signal: requestAbort.signal,
    })
      .then(async (url) => {
        if (
          launchGenerationRef.current !== launchGeneration ||
          requestAbort.signal.aborted ||
          navigationStartedRef.current
        ) {
          return;
        }
        navigationStartedRef.current = true;
        try {
          if (onConnected) {
            await onConnected(url, requestAbort.signal);
            if (!requestAbort.signal.aborted) setLocalHandoffOpen(false);
            navigationStartedRef.current = false;
          } else window.location.replace(url);
        } catch (error) {
          navigationStartedRef.current = false;
          throw error;
        }
      })
      .catch((error: unknown) => {
        if (
          launchGenerationRef.current !== launchGeneration ||
          requestAbort.signal.aborted ||
          (error instanceof DesktopEntryContinuationError && error.reason === "aborted")
        ) {
          return;
        }
        setLocalHandoffStatus("failed");
      })
      .finally(() => {
        if (pollAbortRef.current === requestAbort) {
          pollAbortRef.current = null;
        }
      });
  }, [accountRef, setPrepared, onConnected]);

  const onLocalHandoffOpenChange = useCallback((open: boolean) => {
    setLocalHandoffOpen(open);
    if (!open) {
      pollAbortRef.current?.abort();
      pollAbortRef.current = null;
      launchGenerationRef.current += 1;
      setLocalHandoffStatus("opening");
    }
  }, []);

  const currentPrepared = prepared !== null && prepared.accountRef === accountRef ? prepared : null;
  const localScopeHref = currentPrepared?.href ?? LEGACY_DESKTOP_PROJECTS_HREF;
  return {
    localScopeHref,
    localHandoffOpen,
    localHandoffStatus,
    localHandoffRetryHref: localScopeHref,
    onLocalHandoffOpenChange,
    onLocalScopeSelect,
  };
}
