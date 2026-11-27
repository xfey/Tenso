import { useUiText } from "@tutti/ui";
import { useEffect, useRef, useState } from "react";
import { createFeishuConnectionClient, feishuProjectPath, TuttiApiError } from "@tutti/api-client";
import { parseFeishuConnectionInput } from "@tutti/shared/schemas/api";
import { DocumentTitle } from "../document-title.js";
import { FeishuConnectionPageView } from "../ui/pages/FeishuConnectionPageView.js";
import { authorizeFeishuH5 } from "./feishu-h5-auth.js";
import {
  createFeishuRequestDiagnostics,
  feishuProjectDiagnosticView,
  FeishuProjectOpenError,
  withFeishuActionDiagnostics,
  type FeishuProjectDiagnosticView,
} from "./feishu-diagnostics.js";
import { navigate } from "./shared.js";
import { feishuApiOptions as apiOptions } from "./feishu-api.js";

const client = createFeishuConnectionClient(apiOptions);
export function FeishuConnectionPage({ entryRef }: { entryRef: string | null }) {
  const t = useUiText();

  const [value, setValue] = useState("");
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [unbound, setUnbound] = useState(false);
  const [error, setError] = useState<FeishuProjectDiagnosticView>();
  const [refresh, setRefresh] = useState(0);
  const submitting = useRef(false);
  const lifetime = useRef<AbortController | undefined>(undefined);
  useEffect(() => setValue(""), [entryRef]);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    submitting.current = false;
    setPending(false);
    setLoading(true);
    setError(undefined);
    setUnbound(false);
    void withFeishuActionDiagnostics("connection_resolve", async (diagnostics) => {
      if (entryRef === null || window.location.hash !== "")
        throw new TuttiApiError({
          message: t("Invalid group entry"),
          code: "bad_request",
          statusCode: 0,
          retryable: false,
          details: { reason_code: "connection_entry_unavailable" },
        });
      return client.resolve(entryRef, { signal: controller.signal, diagnostics });
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.kind === "bound")
          navigate(feishuProjectPath(result.relay_project_ref), { replace: true });
        else setUnbound(true);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted)
          setError(feishuProjectDiagnosticView(failure, createFeishuRequestDiagnostics(), t));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [entryRef, refresh]);
  async function connect(): Promise<void> {
    if (submitting.current || entryRef === null || parseFeishuConnectionInput(value) === null)
      return;
    submitting.current = true;
    setPending(true);
    setError(undefined);
    const signal = lifetime.current!.signal;
    try {
      const current = await withFeishuActionDiagnostics("connection_resolve", (diagnostics) =>
        client.resolve(entryRef, { signal, diagnostics }),
      );
      if (signal.aborted) return;
      if (current.kind === "bound") {
        setValue("");
        navigate(feishuProjectPath(current.relay_project_ref), { replace: true });
        return;
      }
      const bootstrap = await withFeishuActionDiagnostics("connection_bootstrap", (diagnostics) =>
        client.bootstrap(entryRef, { signal, diagnostics }),
      );
      if (signal.aborted) return;
      const diagnostics = createFeishuRequestDiagnostics();
      let code: string;
      try {
        code = await authorizeFeishuH5({ appId: bootstrap.app_id, state: bootstrap.state });
      } catch (failure) {
        throw new FeishuProjectOpenError("h5_request_access", failure, diagnostics);
      }
      if (signal.aborted) return;
      const result = await withFeishuActionDiagnostics("connection_connect", (diagnostics) =>
        client.connect(
          { entry_ref: entryRef, state: bootstrap.state, authorization_code: code, input: value },
          { signal, diagnostics },
        ),
      );
      if (signal.aborted) return;
      if (result.kind !== "bound")
        throw new FeishuProjectOpenError(
          "connection_connect",
          new Error("connection_not_established"),
        );
      setValue("");
      navigate(feishuProjectPath(result.relay_project_ref), { replace: true });
    } catch (failure) {
      if (!signal.aborted)
        setError(feishuProjectDiagnosticView(failure, createFeishuRequestDiagnostics(), t));
    } finally {
      if (lifetime.current?.signal === signal) {
        submitting.current = false;
        if (!signal.aborted) setPending(false);
      }
    }
  }
  return (
    <>
      <DocumentTitle route={{ kind: "feishu_connection", entryRef }} />
      <FeishuConnectionPageView
        loading={loading}
        pending={pending}
        unbound={unbound}
        value={value}
        canSubmit={parseFeishuConnectionInput(value) !== null}
        {...(error === undefined ? {} : { error })}
        onChange={setValue}
        onConnect={() => void connect()}
        onRefresh={() => {
          if (!submitting.current) setRefresh((current) => current + 1);
        }}
      />
    </>
  );
}
