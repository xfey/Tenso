import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActionButton,
  ProductEntryDialog,
  FormMessage,
  FeishuSetupNote,
  useUiText,
} from "@tutti/ui";
import { LoaderCircle } from "lucide-react";
import { createFeishuGroupSetupClient } from "@tutti/api-client";
import type { FeishuGroupSetup } from "@tutti/shared/schemas/api";
import { normalizeFeishuGroupChatUrl } from "@tutti/shared/utils";
import { relayBaseUrl } from "./shared.js";
import { nativeDesktop, openDesktopBrowser } from "../desktop.js";
import { TENSO_FEISHU_SETUP_GUIDE_URL } from "../ui/support-center.js";

export function FeishuAutoGroupDialog({
  projectName,
  relayProjectRef,
  onClose,
}: {
  projectName: string;
  relayProjectRef?: string;
  onClose: () => void;
}) {
  const t = useUiText(),
    client = useMemo(
      () => createFeishuGroupSetupClient({ baseUrl: relayBaseUrl, credentials: "include" }),
      [],
    );
  const [setup, setSetup] = useState<FeishuGroupSetup>(),
    [opening, setOpening] = useState(false),
    [waiting, setWaiting] = useState(false),
    [failed, setFailed] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    if (!relayProjectRef) {
      setFailed(true);
      return;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      let keepPolling = waiting;
      try {
        const next = await client.status(relayProjectRef!, controller.signal);
        if (!controller.signal.aborted) {
          setSetup(next);
          keepPolling ||= next.status === "creating" || next.status === "connecting";
          setFailed(false);
          if (next.status === "connected") return;
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
      if (!controller.signal.aborted && keepPolling) timer = setTimeout(() => void read(), 3000);
    }
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [client, relayProjectRef, waiting]);
  async function open() {
    if (!relayProjectRef || opening) return;
    const popup = nativeDesktop() ? null : window.open("about:blank", "_blank");
    if (popup) popup.opener = null;
    setOpening(true);
    setFailed(false);
    try {
      const result = await client.start(relayProjectRef);
      if (!active.current) {
        popup?.close();
        return;
      }
      setSetup(result.setup);
      if (nativeDesktop()) await openDesktopBrowser(result.launch_url);
      else if (popup) popup.location.replace(result.launch_url);
      else throw new Error("Popup blocked");
      setWaiting(true);
    } catch {
      popup?.close();
      if (active.current) setFailed(true);
    } finally {
      if (active.current) setOpening(false);
    }
  }
  const busy = setup?.status === "creating" || setup?.status === "connecting";
  const groupUrl = normalizeFeishuGroupChatUrl(setup?.group_url);
  const awaitingAuthorization = waiting && setup?.status === "authorization_required";
  const message =
    setup?.status === "connected"
      ? "Your Feishu project group is ready."
      : setup?.status === "creating"
        ? "Creating the Feishu group…"
        : setup?.status === "connecting"
          ? "Connecting the project…"
          : waiting
            ? "Complete the confirmation in Feishu."
            : "Confirm your Feishu account to create and connect a project group automatically.";
  return (
    <ProductEntryDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("Connect Feishu")}
      description={projectName}
      className="feishu-setup-dialog"
    >
      <div className="project-local-handoff-dialog-body">
        <p aria-live="polite">{t(message)}</p>
        {awaitingAuthorization ? (
          <FormMessage tone="note">
            {t(
              "Only seeing the Feishu home screen? Switch to Tenso内测, then choose Continue in Feishu here.",
            )}
          </FormMessage>
        ) : null}
        {failed || setup?.status === "failed" ? (
          <FormMessage tone="note">
            {t("Connection was interrupted. Continue to resume the same setup.")}
          </FormMessage>
        ) : null}

        {setup?.status !== "connected" ? (
          <FeishuSetupNote guideHref={TENSO_FEISHU_SETUP_GUIDE_URL} />
        ) : null}
        <div className="feishu-setup-actions">
          {setup?.status === "connected" && groupUrl ? (
            <ActionButton asChild>
              <a href={groupUrl} target="_blank" rel="noopener noreferrer">
                {t("Open in Feishu")}
              </a>
            </ActionButton>
          ) : (
            <ActionButton
              disabled={opening || busy || !relayProjectRef}
              onClick={() => void open()}
            >
              {busy || opening ? <LoaderCircle className="is-spinning" aria-hidden="true" /> : null}
              {t(waiting ? "Continue in Feishu" : "Connect Feishu")}
            </ActionButton>
          )}
        </div>
      </div>
    </ProductEntryDialog>
  );
}
