import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActionButton,
  EmbeddedProjectSurface,
  EmptyState,
  FormMessage,
  FeishuSetupNote,
  useUiText,
} from "@tutti/ui";
import { createFeishuGroupSetupClient, TuttiApiError } from "@tutti/api-client";
import type { FeishuGroupSetup } from "@tutti/shared/schemas/api";
import { normalizeFeishuGroupChatUrl } from "@tutti/shared/utils";
import { authorizeFeishuH5 } from "./feishu-h5-auth.js";
import { feishuApiOptions } from "./feishu-api.js";
import { TuttiProductBrand } from "../ui/brand.js";
import { TENSO_FEISHU_SETUP_GUIDE_URL } from "../ui/support-center.js";
import { UserLanguageSelect } from "../ui/user-language-select.js";
function readToken(): string {
  const key = "tenso.feishu-group-setup";
  const parts = new URLSearchParams(window.location.hash.slice(1));
  const supplied = parts.get("setup_token");
  if (
    supplied !== null &&
    (parts.getAll("setup_token").length !== 1 || !/^[A-Za-z0-9_-]{43}$/u.test(supplied))
  )
    return "";
  try {
    if (supplied && /^[A-Za-z0-9_-]{43}$/u.test(supplied)) {
      sessionStorage.setItem(key, supplied);
      history.replaceState(null, "", window.location.pathname + window.location.search);
      return supplied;
    }
    const stored = sessionStorage.getItem(key) ?? "";
    return /^[A-Za-z0-9_-]{43}$/u.test(stored) ? stored : "";
  } catch {
    return supplied && /^[A-Za-z0-9_-]{43}$/u.test(supplied) ? supplied : "";
  }
}
export function FeishuGroupSetupPage() {
  const t = useUiText(),
    [token] = useState(readToken),
    [setup, setSetup] = useState<FeishuGroupSetup>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string>();
  const lock = useRef(false),
    alive = useRef(true);
  const client = useMemo(
    () =>
      createFeishuGroupSetupClient({ baseUrl: feishuApiOptions.relayBaseUrl, credentials: "omit" }),
    [],
  );
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!token) {
      setError("This connection has expired. Continue from the Tenso app.");
      return;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      let keepPolling = busy;
      try {
        const result = await client.action("read", { token }, controller.signal);
        if (!controller.signal.aborted) {
          setSetup(result);
          keepPolling ||= result.status === "creating" || result.status === "connecting";
          if (result.status === "connected") return;
        }
      } catch {
        if (!controller.signal.aborted)
          setError("Could not read the connection. Continue from the Tenso app.");
      }
      if (!controller.signal.aborted && keepPolling) timer = setTimeout(() => void read(), 3000);
    }
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [client, token, busy]);
  async function proceed() {
    if (lock.current || !token) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (!setup?.display_name) {
        const bootstrap = await client.bootstrap(token);
        const code = await authorizeFeishuH5({
          appId: bootstrap.app_id,
          state: bootstrap.state,
          scopes: [],
        });
        const result = await client.action("authorize", {
          token,
          state: bootstrap.state,
          authorization_code: code,
        });
        if (alive.current) setSetup(result);
      } else {
        const result = await client.action("confirm", { token });
        if (alive.current) setSetup(result);
      }
    } catch (error) {
      const details = error instanceof TuttiApiError ? error.details : undefined;
      const reason =
        typeof details === "object" && details !== null && "reason_code" in details
          ? details.reason_code
          : undefined;
      const message =
        reason === "group_creation_result_unknown"
          ? "The group creation result needs checking. Contact support before creating another project."
          : reason === "external_identity_link_conflict"
            ? "This Feishu account is linked to another Tenso account. Use the matching account."
            : reason === "feishu_permission_missing" ||
                reason === "feishu_request_invalid" ||
                reason === "feishu_target_unavailable"
              ? "Switch to Tenso内测 in Feishu, then try again."
              : reason === "group_setup_expired"
                ? "This connection has expired. Continue from the Tenso app."
                : "Could not finish connecting. Try again to continue the same setup.";
      if (alive.current) setError(message);
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const complete = setup?.status === "connected";
  const groupUrl = normalizeFeishuGroupChatUrl(setup?.group_url);
  const title = complete
    ? "Your Feishu project group is ready."
    : setup?.status === "creating"
      ? "Creating the Feishu group…"
      : setup?.status === "connecting"
        ? "Connecting the project…"
        : "Create a Feishu project group";
  return (
    <EmbeddedProjectSurface
      options={<UserLanguageSelect />}
      brand={<TuttiProductBrand label="Tenso" />}
      projectName={setup?.project_name ?? t("Connect Feishu")}
      showProjectName
      refreshing={busy}
      onRefresh={() => {
        void client
          .action("read", { token })
          .then(setSetup)
          .catch(() => setError("Could not read the connection. Continue from the Tenso app."));
      }}
    >
      <EmptyState
        details={
          <div className="project-local-handoff-dialog-body feishu-setup-confirmation">
            {setup?.display_name && !complete ? (
              <p>{t("Create the group as {0}.", { 0: setup.display_name })}</p>
            ) : null}
            {error ? <FormMessage tone="note">{t(error)}</FormMessage> : null}
            {!complete ? <FeishuSetupNote guideHref={TENSO_FEISHU_SETUP_GUIDE_URL} /> : null}
            <div className="feishu-setup-actions">
              {complete && groupUrl ? (
                <ActionButton asChild>
                  <a href={groupUrl}>{t("Open in Feishu")}</a>
                </ActionButton>
              ) : (
                <ActionButton disabled={busy || !token || !setup} onClick={() => void proceed()}>
                  {t(
                    busy
                      ? "Connecting…"
                      : setup?.display_name
                        ? "Create and connect"
                        : "Confirm Feishu account",
                  )}
                </ActionButton>
              )}
            </div>
          </div>
        }
      >
        {t(title)}
      </EmptyState>
    </EmbeddedProjectSurface>
  );
}
