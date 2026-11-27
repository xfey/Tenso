import { useUiText } from "@tutti/ui";
import { useFailureLocale } from "@tutti/ui";
import { commandFailureNotice } from "./command-failure.js";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { createFeishuProjectClient } from "@tutti/api-client";
import type { RelayProjectRef } from "@tutti/shared/ids";
import { createIdempotencyKey } from "@tutti/shared/ids";
import type { FeishuRequestDiagnostics } from "@tutti/shared/utils";

import { useNotify } from "../notifications.js";
import {
  withFeishuActionDiagnostics,
  feishuProjectFailureDetails,
  FeishuProjectOpenError,
} from "./feishu-diagnostics.js";
import { feishuProjectQueryKeys, invalidateFeishuProjectQueries } from "./feishu-project-events.js";
import { scratchpadSubmitState } from "./scratchpad-submit-state.js";
import type { ProcedureActionTracker } from "./shared.js";
import {
  useSubmissionObservation,
  submissionTracker,
  unconfirmedSubmission,
} from "./submission-observation.js";

const SUBMIT_REFETCH_MS = 1_500;
const UNCONFIRMED_SUBMIT_MS = 60_000;

type Projections = Omit<Parameters<typeof scratchpadSubmitState>[0], "tracker">;

/** Owns only tab-local command tracking, never a second copy of project execution state. */
export function useFeishuScratchpadSubmit(
  input: Projections & {
    client: ReturnType<typeof createFeishuProjectClient>;
    relayProjectRef: RelayProjectRef;
    diagnostics: FeishuRequestDiagnostics;
    requestStatusSupported: boolean;
  },
) {
  const t = useUiText();

  const { client, relayProjectRef } = input;
  const queryClient = useQueryClient();
  const notifications = useNotify();
  const failureLocale = useFailureLocale();
  const [tracker, setTracker] = useState<ProcedureActionTracker>(null);
  // Covers two activations before React commits the disabled button.
  const requestLocked = useRef(false);
  const commandRef = useRef(createIdempotencyKey());
  const observation = useSubmissionObservation({
    enabled: input.requestStatusSupported,
    key: feishuProjectQueryKeys.worklist(relayProjectRef),
    tracker,
    read: (query, signal) =>
      client.getWorklistSubmission(query, { signal, diagnostics: input.diagnostics }),
  });
  const mutation = useMutation({
    mutationFn: () =>
      withFeishuActionDiagnostics("worklist_submit", async (diagnostics) => ({
        response: await client.submitWorklist(
          input.scratchpad.updated_at === undefined
            ? {}
            : { expected_scratchpad_updated_at: input.scratchpad.updated_at },
          { commandId: commandRef.current },
          { diagnostics },
        ),
        diagnostics,
      })),
    onMutate: () => {
      setTracker({ kind: "request" });
      return notifications.notify({
        tone: "loading",
        title: t("Running Scratchpad"),
        titleCopy: { source: "Running Scratchpad" },
      });
    },
    onSuccess: ({ response }, _input, noticeId) => {
      const accepted = response.disposition.kind === "accepted";
      setTracker(submissionTracker(response, commandRef.current));
      invalidateFeishuProjectQueries(queryClient, relayProjectRef, response.invalidates);
      notifications.update(noticeId, {
        tone: accepted ? "success" : "warning",
        title: accepted ? t("Scratchpad run started") : t("Scratchpad run not started"),
        titleCopy: accepted
          ? { source: "Scratchpad run started" }
          : { source: "Scratchpad run not started" },
        message:
          response.disposition.kind === "already_running"
            ? t("Tenso is already processing work.")
            : accepted
              ? t("Tenso is preparing Worklist tasks.")
              : t("Refresh the project and review its current status."),
        messageCopy:
          response.disposition.kind === "already_running"
            ? { source: "Tenso is already processing work." }
            : accepted
              ? { source: "Tenso is preparing Worklist tasks." }
              : { source: "Refresh the project and review its current status." },
      });
    },
    onError: (error, _input, noticeId) => {
      const cause = error instanceof FeishuProjectOpenError ? error.cause : error;
      setTracker(unconfirmedSubmission(cause, input.requestStatusSupported, commandRef.current));
      const copy = commandFailureNotice(cause, failureLocale, t);
      notifications.update(noticeId, {
        tone: "warning",
        ...copy,
        failure: {
          ...feishuProjectFailureDetails(error, input.diagnostics),
          copy: copy.messageCopy,
        },
      });
    },
    onSettled: () => {
      requestLocked.current = false;
    },
  });
  const state = scratchpadSubmitState({
    ...input,
    tracker,
    ...(observation.request === undefined ? {} : { submission: observation.request }),
  });
  const diagnostics = mutation.data?.diagnostics ?? input.diagnostics;

  useEffect(() => {
    if (tracker === null || !state.settled) {
      return;
    }
    setTracker(null);
    invalidateFeishuProjectQueries(queryClient, relayProjectRef, [{ kind: "worklist" }]);
    if (state.failure !== undefined) {
      const failureCode =
        "code" in state.failure ? state.failure.code : state.failure.failure?.code;
      notifications.notify({
        tone: "error",
        title: t("Tasks could not be prepared"),
        titleCopy: { source: "Tasks could not be prepared" },
        // Original POST correlation survives both the structured and old-Host fallback.
        failure: {
          facts: {
            code: failureCode ?? "submit_chain_failed",
            diagnosticId: diagnostics.diagnosticId,
            stage: "worklist_submit",
            release: diagnostics.webRelease,
          },
          ...(failureCode
            ? {}
            : {
                copy: { source: "Tasks could not be prepared. Check the latest request status." },
              }),
        },
      });
    }
  }, [
    tracker,
    state.settled,
    state.failure,
    observation.note,
    diagnostics,
    notifications,
    queryClient,
    relayProjectRef,
  ]);

  // Only the submission chain gets this fallback. Refetch existing queries without canceling
  // a slow in-flight read; never retry the command or poll unrelated panels.
  const tracking = state.submitPending;
  useEffect(() => {
    if (!tracking) {
      return;
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") {
        return;
      }
      for (const queryKey of [
        feishuProjectQueryKeys.scratchpad(relayProjectRef),
        feishuProjectQueryKeys.executionStatus(relayProjectRef),
        feishuProjectQueryKeys.activeClarification(relayProjectRef),
      ]) {
        void queryClient.refetchQueries(
          { queryKey, exact: true, type: "active" },
          { cancelRefetch: false },
        );
      }
    }, SUBMIT_REFETCH_MS);
    return () => window.clearInterval(timer);
  }, [tracking, queryClient, relayProjectRef]);

  // Lost/missed terminal projections must not leave a tab-local spinner forever. This is an
  // observation timeout, NOT a task timeout or proof of failure. Canonical blockers still win.
  useEffect(() => {
    if (
      input.requestStatusSupported ||
      tracker?.kind !== "activity" ||
      state.activeSubmit ||
      state.settled
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      setTracker(null);
      notifications.notify({
        tone: "warning",
        title: t("Scratchpad status could not be confirmed"),
        titleCopy: { source: "Scratchpad status could not be confirmed" },
        message: t(
          "The request was accepted, but its latest status is unavailable. Refresh the project before retrying. Diagnostic ID: {0} · {1} · worklist_submit · submit_status_unconfirmed",
          { "0": diagnostics.diagnosticId, "1": diagnostics.webRelease },
        ),
        messageCopy: {
          source:
            "The request was accepted, but its latest status is unavailable. Refresh the project before retrying. Diagnostic ID: {0} · {1} · worklist_submit · submit_status_unconfirmed",
          values: { "0": diagnostics.diagnosticId, "1": diagnostics.webRelease },
        },
      });
    }, UNCONFIRMED_SUBMIT_MS);
    return () => window.clearTimeout(timer);
  }, [
    input.requestStatusSupported,
    tracker,
    state.activeSubmit,
    state.settled,
    diagnostics,
    notifications,
  ]);

  return {
    note: observation.note,
    failure: observation.request?.status === "failed" ? observation.request.failure : undefined,
    submitPending: mutation.isPending || state.submitPending,
    syncPending: state.syncPending,
    actionsDisabled: state.actionsDisabled,
    submit: () => {
      if (
        requestLocked.current ||
        state.submitPending ||
        state.syncPending ||
        state.actionsDisabled
      ) {
        return;
      }
      requestLocked.current = true;
      commandRef.current = createIdempotencyKey();
      mutation.mutate();
    },
  };
}
