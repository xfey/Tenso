import { useUiText } from "@tutti/ui";
import { useEffect, useRef, useState } from "react";
import { createFeishuExternalReferencesClient } from "@tutti/api-client";
import type { RelayProjectRef } from "@tutti/shared/ids";
import type { ReferenceAuthorization } from "@tutti/shared/schemas/api";
import type { FeishuRequestDiagnostics } from "@tutti/shared/utils";
import { FeishuMaterialAccessPageView } from "../ui/pages/FeishuMaterialAccessPageView.js";
import {
  createFeishuRequestDiagnostics,
  FeishuProjectOpenError,
  feishuProjectDiagnosticView,
  type FeishuProjectDiagnosticView,
} from "./feishu-diagnostics.js";
import { ensureFeishuDocumentAuthorization } from "./feishu-document-authorization.js";
import { feishuApiOptions as apiOptions } from "./feishu-api.js";

export function readMaterialAccessRequest(search: string): string | undefined {
  const refs = new URLSearchParams(search).getAll("access_request");
  return refs.length === 1 && /^ref_auth_[a-f0-9]{32}$/u.test(refs[0]!) ? refs[0] : undefined;
}

/** Confirm access before handing back to the project; never submits a workflow. */
export function FeishuMaterialAccessEntry({
  project,
  authorizationRef,
  prepareSession,
  onAuthorized,
  onProject,
}: {
  project: RelayProjectRef;
  authorizationRef: string;
  onAuthorized: () => void;
  onProject: () => void;
  prepareSession: (
    project: RelayProjectRef,
    signal: AbortSignal,
    diagnostics: FeishuRequestDiagnostics,
  ) => Promise<void>;
}) {
  const t = useUiText();

  const [attempt, setAttempt] = useState(0);
  const [access, setAccess] = useState<ReferenceAuthorization>();
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<FeishuProjectDiagnosticView>();
  const inFlight = useRef(false);
  const generation = useRef(0);
  useEffect(() => {
    if (access?.status === "authorized" && !loading && !pending && !error) onAuthorized();
  }, [access, loading, pending, error, onAuthorized]);
  useEffect(() => {
    const controller = new AbortController();
    generation.current += 1;
    const diagnostics = createFeishuRequestDiagnostics();
    setLoading(true);
    setError(undefined);
    setAccess(undefined);
    void prepareSession(project, controller.signal, diagnostics)
      .then(() =>
        createFeishuExternalReferencesClient(apiOptions, project).authorization(authorizationRef, {
          diagnostics,
          signal: controller.signal,
        }),
      )
      .then((result) => {
        if (!controller.signal.aborted) setAccess(result);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted)
          setError(
            feishuProjectDiagnosticView(
              new FeishuProjectOpenError("reference_authorization_status", failure, diagnostics),
              diagnostics,
              t,
            ),
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
      generation.current += 1;
    };
  }, [project, authorizationRef, prepareSession, attempt]);

  const authorize = async () => {
    if (inFlight.current || access?.status !== "pending") return;
    inFlight.current = true;
    setPending(true);
    setError(undefined);
    const current = generation.current;
    const diagnostics = createFeishuRequestDiagnostics();
    try {
      await ensureFeishuDocumentAuthorization(project, diagnostics, access.profile);
      if (current !== generation.current) return;
      const result = await createFeishuExternalReferencesClient(apiOptions, project).authorization(
        authorizationRef,
        { diagnostics },
      );
      if (current === generation.current) setAccess(result);
    } catch (failure) {
      if (current === generation.current)
        setError(
          feishuProjectDiagnosticView(
            failure instanceof FeishuProjectOpenError
              ? failure
              : new FeishuProjectOpenError("reference_authorization_status", failure, diagnostics),
            diagnostics,
            t,
          ),
        );
    } finally {
      inFlight.current = false;
      if (current === generation.current) setPending(false);
    }
  };
  return (
    <FeishuMaterialAccessPageView
      loading={loading}
      pending={pending}
      {...(access === undefined ? {} : { access })}
      {...(error === undefined ? {} : { error })}
      onAuthorize={() => void authorize()}
      onProject={onProject}
      onRefresh={() => {
        if (!inFlight.current) setAttempt((value) => value + 1);
      }}
    />
  );
}
