import type { ProcedureFailureDiagnostics } from "@tutti/shared/schemas/api";
import { createEventRef } from "@tutti/shared/ids";
import type { ProviderInvocationProgress } from "../providers/invocation-progress.js";
import type { languageDiagnosticFields } from "../communication-language/index.js";
import type { ChatFailureCode } from "./failures.js";
import type { WorkflowKind } from "@tutti/shared/domain";

export type ChatInspectionBlocker = {
  activity_ref: string;
  activity_kind: "run" | "procedure";
  workflow_kind?: WorkflowKind;
};

export type ChatAssistantLogger = {
  info: (fields: Record<string, unknown>, message: string) => void;
  warn: (fields: Record<string, unknown>, message: string) => void;
};

type ChatAssistantProgress =
  | ProviderInvocationProgress
  | ({ stage: "language_context" } & ReturnType<typeof languageDiagnosticFields>)
  | ({ stage: "inspection_blocked" } & ChatInspectionBlocker)
  | {
      stage:
        | "queued"
        | "inspection_wait"
        | "model_requested"
        | "reply_persisted"
        | "notification_failed"
        | "failed"
        | "skipped";
      reason_code?:
        | "queue_full"
        | "stopping"
        | "context_unavailable"
        | "answer_failed"
        | "reply_failed"
        | "request_changed";
      error_code?: ChatFailureCode;
      error_name?: string;
      error_details?: ProcedureFailureDiagnostics["error_details"];
      diagnostic_id?: string;
      reference_source_count?: number;
      queue_wait_ms?: number;
    };

export function createChatAssistantDiagnostics(options: {
  logger?: ChatAssistantLogger;
  projectId: string;
  triggerMessageId: string;
  scope: string;
  requestRef?: string;
  attemptRef?: string;
}) {
  const requestRef = options.requestRef ?? createEventRef();
  const started = performance.now();
  return (event: ChatAssistantProgress): void => {
    try {
      const fields = {
        project_id: options.projectId,
        chat_request_ref: requestRef,
        ...(options.attemptRef === undefined ? {} : { attempt_ref: options.attemptRef }),
        trigger_message_ref: options.triggerMessageId,
        scope: options.scope,
        elapsed_ms: Math.round(performance.now() - started),
        ...event,
      };
      if (
        event.stage === "failed" ||
        event.stage === "provider_failed" ||
        event.stage === "notification_failed"
      ) {
        options.logger?.warn(fields, "Chat assistant progress");
      } else {
        options.logger?.info(fields, "Chat assistant progress");
      }
    } catch {
      /* Logging must not replace the answer or interrupt queue draining. */
    }
  };
}
