import { useUiText } from "@tutti/ui";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  authorizeManagedProject,
  getMe,
  logout,
  readManagedProjectAuthorization,
  TuttiApiError,
} from "@tutti/api-client";
import { LoginPageView } from "../ui/pages/index.js";
import { ManagedProjectConsentPageView } from "../ui/pages/ManagedProjectConsentPageView.js";
import {
  apiOptions,
  queryKeys,
  useLoginController,
  useProfileCompletionController,
} from "./shared.js";
import {
  managedProjectError,
  parseManagedProjectEntry,
  type ManagedProjectEntry,
} from "./managed-project-entry.js";

function Consent({ entry }: { entry: ManagedProjectEntry }) {
  const t = useUiText();

  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: queryKeys.me, queryFn: () => getMe(apiOptions) });
  const login = useLoginController(),
    profile = useProfileCompletionController();
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false),
    [authorized, setAuthorized] = useState(false);
  const [failure, setError] = useState<unknown>(null);
  const error = failure === null ? null : managedProjectError(failure);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => {
      window.clearInterval(timer);
      active.current?.abort();
    };
  }, []);
  const expired = clock >= Date.parse(entry.preparation.expires_before!);
  async function authorize() {
    if (active.current || expired || authorized) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setError(null);
    const transport = { baseUrl: apiOptions.relayBaseUrl, credentials: "include" as const };
    try {
      // An interrupted POST is recovered by readback, never by creating a different grant.
      let receipt;
      try {
        receipt = await authorizeManagedProject(transport, entry.preparation, controller.signal);
      } catch (failure) {
        if (
          !(failure instanceof TuttiApiError) ||
          (failure.statusCode !== 0 && failure.statusCode < 500)
        )
          throw failure;
        try {
          receipt = await readManagedProjectAuthorization(
            transport,
            entry.preparation.request_ref,
            controller.signal,
          );
        } catch {
          throw failure;
        }
      }
      if (
        receipt.project_id !== entry.preparation.project_id ||
        receipt.installation_ref !== entry.preparation.installation_ref ||
        receipt.surface !== entry.preparation.surface ||
        (receipt.state !== "prepared" && receipt.state !== "activated")
      )
        throw new Error("Authority readback mismatch");
      if (!controller.signal.aborted) setAuthorized(true);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      if (active.current === controller) {
        active.current = null;
        setPending(false);
      }
    }
  }
  async function signInAgain() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    try {
      await logout(apiOptions);
      queryClient.removeQueries({ queryKey: queryKeys.me });
      await me.refetch();
      setError(null);
    } catch (failure) {
      setError(failure);
    } finally {
      active.current = null;
      setPending(false);
    }
  }
  if (me.isLoading) return null;
  if (!me.data?.account.profile_complete)
    return (
      <LoginPageView
        {...(me.data?.account ? profile : login)}
        onBrandClick={() => {
          window.location.assign("/projects");
        }}
      />
    );
  return (
    <ManagedProjectConsentPageView
      projectName={entry.display_name}
      surface={entry.preparation.surface === "feishu" ? t("Feishu") : t("Tenso Workspace")}
      accountEmail={me.data.account.email}
      pending={pending}
      authorized={authorized}
      expired={expired}
      error={error}
      onAuthorize={() => void authorize()}
      onSignInAgain={() => void signInAgain()}
      onBrandClick={() => {
        window.location.assign("/projects");
      }}
    />
  );
}

export function ManagedProjectConsentPage() {
  const t = useUiText();

  const [entry] = useState(() => parseManagedProjectEntry(window.location.hash));
  useEffect(() => {
    window.history.replaceState(null, "", window.location.pathname);
  }, []);
  return entry === null ? (
    <ManagedProjectConsentPageView
      projectName={t("Invalid trial request")}
      surface=""
      accountEmail=""
      pending={false}
      authorized={false}
      expired
      error={t("Reopen trial authorization from Local Console.")}
      onAuthorize={() => {}}
      onSignInAgain={() => {}}
      onBrandClick={() => {
        window.location.assign("/projects");
      }}
    />
  ) : (
    <Consent entry={entry} />
  );
}
