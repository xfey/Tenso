import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { RelayProjectRef } from "@tutti/shared/ids";
import { queryKeys } from "./shared.js";
import { Plug, Sparkles } from "lucide-react";
import type { LocalConsoleApiClient, LocalConsoleProject } from "@tutti/api-client";
import {
  ActionButton,
  LocalConsoleDialogForm,
  LocalConsoleProviderSelector,
  ProductEntryDialog,
  QuietButton,
  useUiText,
} from "@tutti/ui";
import { LocalConsoleModelFields } from "../ui/pages/LocalConsoleModelFields.js";
import { useNotify } from "../notifications.js";
import { actionFailureDetails, readableActionError, UserActionError } from "../action-errors.js";

/** Local-only secret draft. Never enters a query, browser storage, or Relay request. */
export function ProjectProviderSwitch(props: {
  project: LocalConsoleProject;
  client: LocalConsoleApiClient;
  onClose: () => void;
  onRefresh: () => Promise<void>;
}) {
  const t = useUiText();
  const notify = useNotify();
  const queries = useQueryClient();
  const [form, setForm] = useState({ baseUrl: "", apiKey: "", model: "" });
  const [mode, setMode] = useState<"managed" | "byok">("byok");
  const [models, setModels] = useState<string[]>([]);
  const [pending, setPending] = useState<"discover" | "save" | null>(null);
  const busy = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  async function act(kind: "discover" | "save") {
    if (busy.current || mode !== "byok") return;
    busy.current = true;
    setPending(kind);
    try {
      const input = { base_url: form.baseUrl.trim(), api_key: form.apiKey.trim() };
      if (kind === "discover") {
        const result = await props.client.discoverModels(input);
        if (result.kind !== "ok") throw new UserActionError("provider_model_discovery_failed");
        if (alive.current) setModels(result.models);
      } else {
        const result = await props.client.switchToCustomEndpoint(props.project.project_id, {
          ...input,
          model: form.model.trim(),
        });
        if (!alive.current) return;
        setForm({ baseUrl: "", apiKey: "", model: "" });
        if (props.project.relay_project_ref)
          void queries.invalidateQueries({
            queryKey: queryKeys.hostRoot(props.project.relay_project_ref as RelayProjectRef),
          });
        await props.onRefresh();
        if (!alive.current) return;
        notify.notify({
          tone: result.restart === "failed" ? "error" : "success",
          title:
            result.restart === "failed"
              ? t("Model access saved. Start the project to continue.")
              : t("Model access updated"),
          titleCopy: {
            source:
              result.restart === "failed"
                ? "Model access saved. Start the project to continue."
                : "Model access updated",
          },
        });
        props.onClose();
      }
    } catch (error) {
      if (!alive.current) return;
      if (kind === "save") {
        setForm((old) => ({ ...old, apiKey: "" }));
        await props.onRefresh();
        // A response can be lost after the native commit. Read mode before offering a retry.
        try {
          const latest = await props.client.getProjects();
          const project = latest.projects.find((p) => p.project_id === props.project.project_id);
          if (!alive.current) return;
          if (project?.provider_status === "configured") {
            if (props.project.relay_project_ref)
              void queries.invalidateQueries({
                queryKey: queryKeys.hostRoot(props.project.relay_project_ref as RelayProjectRef),
              });
            const source = ["online", "reconnecting"].includes(project.status)
              ? "Model access updated"
              : "Model access saved. Start the project to continue.";
            notify.notify({ tone: "success", title: t(source), titleCopy: { source } });
            props.onClose();
            return;
          }
        } catch {
          /* Keep the safe error and empty key draft until reconnection. */
        }
      }
      if (!alive.current) return;
      const source =
        kind === "discover" ? "Provider check failed" : "Could not update model access";
      notify.notify({
        tone: "error",
        title: t(source),
        titleCopy: { source },
        message: readableActionError(error),
        failure: actionFailureDetails(error),
      });
    } finally {
      busy.current = false;
      if (alive.current) setPending(null);
    }
  }
  return (
    <ProductEntryDialog
      open
      title={t("Model access")}
      description={props.project.display_name}
      className="local-console-create-card desktop-create-card"
      closeDisabled={!!pending}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <LocalConsoleDialogForm
        onSubmit={(event) => {
          event.preventDefault();
          void act("save");
        }}
        backAction={
          <QuietButton type="button" disabled={!!pending} onClick={props.onClose}>
            {t("Cancel")}
          </QuietButton>
        }
        action={
          <ActionButton
            type="submit"
            disabled={
              mode !== "byok" ||
              !!pending ||
              !form.baseUrl.trim() ||
              !form.apiKey.trim() ||
              !form.model.trim()
            }
          >
            {pending === "save"
              ? t("Checking connection…")
              : ["online", "reconnecting"].includes(props.project.status)
                ? t("Save and restart")
                : t("Save")}
          </ActionButton>
        }
      >
        <LocalConsoleProviderSelector
          compact
          value={mode}
          disabled={!!pending}
          onValueChange={(value) => {
            setMode(value);
            if (value === "managed") setForm((old) => ({ ...old, apiKey: "" }));
          }}
          tuttiLogo={<Sparkles aria-hidden="true" />}
          customIcon={<Plug aria-hidden="true" />}
        />
        {mode === "byok" ? (
          <LocalConsoleModelFields
            compact
            form={form}
            models={models}
            pending={!!pending}
            onChange={(patch) => {
              const connectionChanged = patch.baseUrl !== undefined || patch.apiKey !== undefined;
              if (connectionChanged) setModels([]);
              setForm((old) => ({ ...old, ...patch, ...(connectionChanged ? { model: "" } : {}) }));
            }}
            onDiscover={() => void act("discover")}
          />
        ) : null}
      </LocalConsoleDialogForm>
    </ProductEntryDialog>
  );
}
