import { useCallback, useEffect, useRef, useState } from "react";
import {
  connectLocalConsoleBrowser,
  registerLocalConsoleAccountHandoff,
  type LocalConsoleBrowserConnection,
  LOCAL_CONSOLE_IDLE_CHECK_MS,
  TuttiApiError,
  type TuttiApiFetch,
} from "@tutti/api-client";
import type { RelayAccountRef } from "@tutti/shared/ids";
import { apiOptions } from "./shared.js";

export function useStudioConnection(
  account: { account_ref: RelayAccountRef; display_name: string } | null,
  fetch?: TuttiApiFetch,
  recoverAccessUrl?: () => Promise<string>,
) {
  const active = useRef<LocalConsoleBrowserConnection | null>(null);
  const pending = useRef<AbortController | null>(null);
  const [bound, setBound] = useState<{
    accountRef: RelayAccountRef;
    connection: LocalConsoleBrowserConnection;
  } | null>(null);
  // Mask old-account machine data during render, before effect cleanup runs.
  const connection =
    bound?.accountRef === account?.account_ref ? (bound?.connection ?? null) : null;
  const [state, setState] = useState<"disconnected" | "lost">("disconnected");
  const [diagnostic, setDiagnostic] = useState<string | null>(null);
  const [recovering, setRecovering] = useState(false);
  const disconnect = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    active.current?.dispose();
    active.current = null;
    setBound(null);
    setState("disconnected");
    setDiagnostic(null);
    setRecovering(false);
  }, []);
  useEffect(() => {
    disconnect();
    return disconnect;
  }, [account?.account_ref, disconnect]);
  const connect = useCallback(
    async (accessUrl: string, signal: AbortSignal) => {
      if (!account) return;
      disconnect();
      const controller = new AbortController();
      pending.current = controller;
      const ownerSignal = AbortSignal.any([signal, controller.signal]);
      try {
        const next = await connectLocalConsoleBrowser({
          accessUrl,
          accountDisplayName: account.display_name,
          signal: ownerSignal,
          registerAccount: (token) => registerLocalConsoleAccountHandoff(apiOptions, token, true),
          onLost: () => {
            if (ownerSignal.aborted) return;
            if (!recoverAccessUrl) disconnect();
            setState("lost");
          },
          ...(recoverAccessUrl ? { recoverAccessUrl } : {}),
          onStateChange: (next, error) => {
            if (ownerSignal.aborted) return;
            setRecovering(next === "recovering");
            setState(next === "lost" ? "lost" : "disconnected");
            setDiagnostic(error instanceof TuttiApiError ? (error.requestId ?? null) : null);
          },
          ...(fetch ? { fetch } : {}),
        });
        if (ownerSignal.aborted) {
          next.dispose();
          return;
        }
        active.current = next;
        setBound({ accountRef: account.account_ref, connection: next });
      } catch (error) {
        if (!ownerSignal.aborted) {
          setState("lost");
          if (error instanceof TuttiApiError)
            setDiagnostic(
              [
                /^[a-z0-9_]{1,80}$/u.test(error.code) ? error.code : "bridge_connection_failed",
                error.requestId,
              ]
                .filter(Boolean)
                .join(" · "),
            );
        }
        throw error;
      }
    },
    [account?.account_ref, account?.display_name, disconnect, fetch, recoverAccessUrl],
  );
  useEffect(() => {
    if (!connection) return;
    let pending = false;
    const check = () => {
      if (pending || document.visibilityState === "hidden") return;
      pending = true;
      void connection
        .check()
        .catch(() => {})
        .finally(() => {
          pending = false;
        });
    };
    const timer = window.setInterval(check, LOCAL_CONSOLE_IDLE_CHECK_MS);
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [connection]);
  return { connection, state, diagnostic, recovering, disconnect, connect };
}
