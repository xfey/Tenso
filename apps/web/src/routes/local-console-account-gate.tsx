import { useUiText } from "@tutti/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getMe,
  isUnauthorized,
  logout,
  registerLocalConsoleAccountHandoff,
} from "@tutti/api-client";

import { useNotify } from "../notifications.js";
import { LoginPageView } from "../ui/pages/index.js";
import {
  apiOptions,
  navigate,
  queryKeys,
  useLoginController,
  useProfileCompletionController,
} from "./shared.js";
import {
  createLocalConsoleAccountReturnUrl,
  parseLocalConsoleAccountContinuation,
  type LocalConsoleAccountContinuation,
} from "./local-console-account-continuation.js";

function InvalidLocalConsoleAccountGate() {
  useEffect(() => navigate("/projects", { replace: true }), []);
  return null;
}

function ValidLocalConsoleAccountGate({
  continuation,
}: {
  continuation: LocalConsoleAccountContinuation;
}) {
  const t = useUiText();

  const notifications = useNotify();
  const queryClient = useQueryClient();
  const returnStartedRef = useRef(false);
  const [signOutComplete, setSignOutComplete] = useState(continuation.intent !== "sign_out");
  const returnToConsole = useCallback(
    async (accountDisplayName: string) => {
      if (returnStartedRef.current) {
        return;
      }
      returnStartedRef.current = true;
      try {
        await registerLocalConsoleAccountHandoff(apiOptions, continuation.accessToken, true);
        window.location.replace(
          createLocalConsoleAccountReturnUrl(continuation, accountDisplayName),
        );
      } catch {
        notifications.notify({
          tone: "error",
          title: t("Local Console sign-in failed"),
          titleCopy: { source: "Local Console sign-in failed" },
          message: t("Tenso could not create the private account handoff. Please try again."),
          messageCopy: {
            source: "Tenso could not create the private account handoff. Please try again.",
          },
        });
        navigate("/projects", { replace: true });
      }
    },
    [continuation, notifications, t],
  );
  const meQuery = useQuery({
    queryKey: queryKeys.me,
    queryFn: () => getMe(apiOptions),
    enabled: signOutComplete,
  });
  const loginController = useLoginController();
  const profileController = useProfileCompletionController();

  useEffect(() => {
    if (continuation.intent !== "sign_out") {
      return;
    }
    let cancelled = false;
    void logout(apiOptions)
      .then(() => {
        if (cancelled) {
          return;
        }
        queryClient.removeQueries({ queryKey: queryKeys.me });
        setSignOutComplete(true);
      })
      .catch(() => {
        if (cancelled) {
          return;
        }
        notifications.notify({
          tone: "error",
          title: t("Sign out failed"),
          titleCopy: { source: "Sign out failed" },
        });
        navigate("/projects", { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [continuation.intent, notifications, queryClient]);

  useEffect(() => {
    const account = meQuery.data?.account;
    if (account?.profile_complete === true) {
      void returnToConsole(account.display_name);
    }
  }, [meQuery.data?.account, returnToConsole]);

  if (!signOutComplete || meQuery.isLoading || meQuery.data?.account.profile_complete === true) {
    return null;
  }

  const controller =
    meQuery.data?.account.profile_complete === false ? profileController : loginController;
  const sessionError =
    meQuery.error === null || isUnauthorized(meQuery.error)
      ? null
      : t("Tenso could not check your current session. You can still try signing in.");

  return (
    <LoginPageView
      {...controller}
      error={controller.error ?? sessionError}
      onBrandClick={() => navigate("/")}
    />
  );
}

export function LocalConsoleAccountGatePage() {
  const continuation = parseLocalConsoleAccountContinuation(window.location.hash);
  return continuation === null ? (
    <InvalidLocalConsoleAccountGate />
  ) : (
    <ValidLocalConsoleAccountGate continuation={continuation} />
  );
}
