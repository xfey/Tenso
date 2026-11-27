import type { ActionFailureNoticeProps } from "@tutti/ui";
import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import { TuttiApiError } from "@tutti/api-client";
import {
  isFeishuDiagnosticId,
  isFeishuWebRelease,
  type FeishuRequestDiagnostics,
} from "@tutti/shared/utils";

import { FeishuH5AuthorizationError } from "./feishu-h5-auth.js";

export const FEISHU_WEB_RELEASE = "scratchpad-submit-1";

export type FeishuProjectDiagnosticStage =
  | "connection_resolve"
  | "connection_bootstrap"
  | "connection_connect"
  | "session_current"
  | "authorization_bootstrap"
  | "h5_sdk"
  | "h5_request_access"
  | "h5_request_auth_code"
  | "authorization_exchange"
  | "document_authorization_bootstrap"
  | "document_authorization_request_access"
  | "document_authorization_exchange"
  | "document_list"
  | "external_reference_list"
  | "external_reference_register"
  | "reference_authorization_status"
  | "document_connect"
  | "document_input_validation"
  | "document_refresh"
  | "reference_summary_refresh"
  | "browser_handoff_create"
  | "browser_handoff_consume"
  | "browser_session_restore"
  | "host_bootstrap"
  | "scratchpad"
  | "worklist"
  | "worklist_submit"
  | "execution_status"
  | "references"
  | "skills_list"
  | "skill_detail"
  | "project_timeline"
  | "viewer_file"
  | "viewer_asset"
  | "artifacts"
  | "artifact_lease"
  | "artifact_preview_session"
  | "clarification_active"
  | "clarification_messages"
  | "clarification_message_send"
  | "clarification_submit"
  | "approval_active"
  | "approval_decide"
  | "task_detail"
  | "task_run_results"
  | "task_retry"
  | "browser_runtime";

export type FeishuProjectDiagnosticView = FeishuRequestDiagnostics & {
  message: string;
  messageSource?: string;
  stage: FeishuProjectDiagnosticStage;
  errorKind: string;
  httpStatus?: number;
  reasonCode?: string;
  platformStage?: string;
  platformCode?: number;
};

export class FeishuProjectOpenError extends Error {
  constructor(
    readonly stage: FeishuProjectDiagnosticStage,
    readonly cause: unknown,
    readonly diagnostics?: FeishuRequestDiagnostics,
  ) {
    super(stage.replaceAll("_", " "));
    this.name = "FeishuProjectOpenError";
  }
}

function randomDiagnosticSuffix(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID().replaceAll("-", "");
  }
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`.padEnd(16, "0");
}

export function createFeishuRequestDiagnostics(): FeishuRequestDiagnostics {
  const diagnostics = {
    diagnosticId: `fdiag_${randomDiagnosticSuffix()}`,
    webRelease: FEISHU_WEB_RELEASE,
  };
  if (
    !isFeishuDiagnosticId(diagnostics.diagnosticId) ||
    !isFeishuWebRelease(diagnostics.webRelease)
  ) {
    throw new Error("Feishu diagnostics could not be initialized");
  }
  return diagnostics;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeReasonCode(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,95}$/u.test(value) ? value : undefined;
}

function rootCause(error: unknown): unknown {
  let current = error;
  const seen = new Set<unknown>();
  while (current instanceof FeishuProjectOpenError && !seen.has(current)) {
    seen.add(current);
    current = current.cause;
  }
  return current;
}

function errorStage(error: unknown): FeishuProjectDiagnosticStage {
  if (error instanceof FeishuProjectOpenError) {
    if (error.cause instanceof FeishuH5AuthorizationError) {
      if (error.stage === "document_authorization_request_access") {
        return error.stage;
      }
      if (error.cause.stage === "sdk") {
        return "h5_sdk";
      }
      if (error.cause.stage === "request_auth_code") {
        return "h5_request_auth_code";
      }
      if (error.cause.stage === "request_access") {
        return "h5_request_access";
      }
    }
    return error.stage;
  }
  if (error instanceof FeishuH5AuthorizationError) {
    return error.stage === "sdk"
      ? "h5_sdk"
      : error.stage === "request_auth_code"
        ? "h5_request_auth_code"
        : "h5_request_access";
  }
  return "browser_runtime";
}

function errorDiagnostics(
  error: unknown,
  fallback: FeishuRequestDiagnostics,
): FeishuRequestDiagnostics {
  return error instanceof FeishuProjectOpenError && error.diagnostics !== undefined
    ? error.diagnostics
    : fallback;
}

function apiReasonCode(error: TuttiApiError): string {
  if (isRecord(error.details)) {
    return safeReasonCode(error.details.reason_code) ?? error.code;
  }
  return error.code;
}

export function feishuProjectErrorMessage(error: unknown, t: UiTranslator = englishText): string {
  const cause = rootCause(error);
  const lifecycleReason = cause instanceof TuttiApiError ? apiReasonCode(cause) : undefined;
  if (lifecycleReason === "feishu_connection_disconnected")
    return t("This project's Feishu connection has ended. Files and history are kept.");
  if (lifecycleReason === "feishu_membership_unavailable")
    return t("Access could not be verified. Try again shortly.");
  if (lifecycleReason === "feishu_conversation_membership_required")
    return t("Join the Feishu group again to access this project.");
  if (lifecycleReason === "collaboration_paused")
    return t("New work is paused while the Feishu connection is unavailable.");
  if (error instanceof FeishuProjectOpenError && error.stage.startsWith("connection_")) {
    const reason = cause instanceof TuttiApiError ? apiReasonCode(cause) : undefined;
    if (reason === "connection_input_invalid")
      return t("Paste a connection code or the full /tenso connect command.");
    if (reason === "pairing_code_invalid_or_expired" || reason === "pairing_code_already_consumed")
      return t("Get a current connection code from the Tenso app and try again.");
    if (reason === "connection_state_invalid_or_expired")
      return t("This authorization attempt expired. Click Connect to try again.");
    if (reason === "connection_entry_unavailable")
      return t(
        "This group entry is unavailable. Send /tenso connect in the group to request the current entry.",
      );
    if (reason?.includes("bound") || reason?.includes("binding"))
      return t(
        "This group or project already has a connection, or its connection is unavailable. Refresh to check. Existing connections will not be replaced.",
      );
    return t(
      "Tenso could not verify or connect this group. Refresh to check its current connection; share the diagnostics if it persists.",
    );
  }
  if (error instanceof FeishuProjectOpenError && error.stage === "reference_authorization_status") {
    const reason = cause instanceof TuttiApiError ? apiReasonCode(cause) : undefined;
    if (reason === "reference_owner_required")
      return t("Ask the project owner to open this access request.");
    if (reason === "reference_authorization_not_found")
      return t("This access request is no longer available. Ask Tenso to try reading again.");
    return t(
      "Document access could not be checked. Refresh this entry and share the diagnostics if it persists.",
    );
  }
  if (cause instanceof TuttiApiError && cause.code === "response_parse_error") {
    return t(
      "Tenso received an unexpected server response. Refresh to try again; if it persists, share the diagnostics.",
    );
  }
  if (error instanceof FeishuProjectOpenError) {
    if (["skills_list", "skill_detail", "project_timeline"].includes(error.stage)) {
      const cause = rootCause(error);
      const reason = cause instanceof TuttiApiError ? apiReasonCode(cause) : undefined;
      if (reason === "host_read_surfaces_unsupported")
        return t("Update the project's local Tenso runtime to view this section.");
      if (reason === "skill_read_limit_exceeded")
        return t("These skills exceed the sidebar read limit. No partial instructions are shown.");
      if (cause instanceof TuttiApiError && cause.statusCode === 503)
        return t("The project’s local Tenso runtime is offline or temporarily unavailable.");
      if (cause instanceof TuttiApiError && (cause.statusCode === 401 || cause.statusCode === 403))
        return t("Project access could not be verified. Reopen the project from Feishu.");
      if (
        cause instanceof TuttiApiError &&
        cause.statusCode === 404 &&
        cause.code !== "response_parse_error"
      )
        return t("This content is no longer available. Refresh this section to check again.");
      return t("This section could not be loaded. Refresh to try again.");
    }
    if (
      error.stage === "external_reference_register" ||
      error.stage === "external_reference_list"
    ) {
      const reason = error.cause instanceof TuttiApiError ? apiReasonCode(error.cause) : undefined;
      if (
        error.stage === "external_reference_list" &&
        error.cause instanceof TuttiApiError &&
        [401, 403].includes(error.cause.statusCode)
      )
        return t("Project access could not be verified. Reopen the project from Feishu.");
      if (reason?.startsWith("reference_submission_"))
        return t(
          "This Reference request is no longer available. Reload References; submit the link again if the request expired.",
        );
      if (reason === "reference_source_limit_reached")
        return t(
          "The project has reached its Reference source limit. Existing sources are unchanged.",
        );
      if (reason === "reference_owner_required")
        return t("Only the project Owner can add References.");
      if (reason === "reference_link_invalid")
        return t("Use a standard Feishu Docx, Wiki or cloud file link.");
      if (reason === "feishu_user_drive_scope_missing")
        return t("Authorize cloud file downloads and try again.");
      if (reason === "feishu_user_authorization_required")
        return t("The Owner needs to authorize access, then retry this request.");
      if (reason === "document_wiki_type_unsupported")
        return t(
          "This Wiki node is not a Docx document. Use a direct cloud file link for ordinary files.",
        );
      return t(
        "The Reference request could not be completed. Reload the list and try again; existing sources are unchanged.",
      );
    }
    if (error.stage === "reference_summary_refresh") {
      return t(
        "The summary retry could not be requested. Your document connection and local snapshot are unchanged. Try again.",
      );
    }
    if (["document_list", "document_connect", "document_refresh"].includes(error.stage)) {
      const reason = error.cause instanceof TuttiApiError ? apiReasonCode(error.cause) : undefined;
      if (reason === "document_link_invalid")
        return t("Use a Feishu Docx or Wiki link, or the actual Docx document ID.");
      if (reason === "document_wiki_authorization_required")
        return t("Authorize Wiki node access and Feishu Docs, then try connecting again.");
      if (reason === "document_wiki_type_unsupported")
        return t(
          "This Wiki node is not a Docx document. Sheets and other resource types are not supported yet.",
        );
      if (reason === "document_wiki_not_found")
        return t("The Wiki node could not be found. Check the copied link.");
      if (reason === "document_wiki_access_denied")
        return t("Your Feishu account cannot read this Wiki node. Check its sharing settings.");
      if (reason === "document_wiki_busy")
        return t("Another Wiki connection is being checked. Try again shortly.");
      if (reason === "document_owner_required")
        return t("Only the project Owner can connect or refresh documents.");
      if (reason === "document_authorization_required")
        return t("Authorize Feishu Docs and try again.");
      if (reason === "document_source_limit_reached")
        return t("This project has reached its document connection limit.");
      if (reason === "document_source_not_found")
        return t("This document connection is no longer available. Reload the list.");
      return t(
        "The document request could not be completed. Your existing reference snapshots are unchanged. Try again.",
      );
    }
    if (
      (error.stage === "document_authorization_bootstrap" ||
        error.stage === "document_authorization_exchange") &&
      error.cause instanceof TuttiApiError
    ) {
      return t("Feishu could not authorize document access. Reopen this entry and try again.");
    }
    if (
      error.stage === "authorization_exchange" &&
      error.cause instanceof TuttiApiError &&
      (error.cause.statusCode === 401 ||
        error.cause.statusCode === 403 ||
        error.cause.statusCode === 503)
    ) {
      return t(
        "Feishu could not verify your identity or project group access. Try again after the app permissions are available.",
      );
    }
    if (
      error.stage === "host_bootstrap" &&
      error.cause instanceof TuttiApiError &&
      error.cause.statusCode === 503
    ) {
      return t("The project’s local Tenso runtime is offline or temporarily unavailable.");
    }
    if (error.stage === "browser_session_restore") {
      return t(
        "This browser session expired. Reopen the project from Feishu and start the browser fallback again.",
      );
    }
    if (error.stage === "browser_handoff_consume") {
      return t(
        "This browser handoff expired or was already used. Reopen the project from Feishu and try again.",
      );
    }
    return feishuProjectErrorMessage(error.cause, t);
  }
  if (error instanceof FeishuH5AuthorizationError) {
    if (error.code === "client_unavailable") {
      return t("Open this project through the Feishu app entry, not a regular browser link.");
    }
    if (error.code === "state_mismatch") {
      return t("This Feishu authorization request expired. Try again.");
    }
    return t("Feishu could not authorize this app. Reopen it from Feishu and try again.");
  }
  if (error instanceof TuttiApiError && error.statusCode === 403) {
    return t("Your Feishu account must belong to the project group.");
  }
  if (error instanceof TuttiApiError && error.statusCode === 401) {
    return t("Your project session expired. Reopen the project from Feishu.");
  }
  if (error instanceof TuttiApiError && error.statusCode === 429) {
    return t("Too many requests. Wait a moment, then try again.");
  }
  if (error instanceof TuttiApiError && error.statusCode === 503) {
    return t("The project’s local Tenso runtime is offline or temporarily unavailable.");
  }
  if (error instanceof TuttiApiError && error.statusCode === 404) {
    return t("This project is no longer connected to the current Feishu group.");
  }
  if (error instanceof TuttiApiError && error.statusCode >= 500) {
    return t(
      "Tenso could not complete this request. Try again; if it persists, share the diagnostics.",
    );
  }
  return t("Check your Feishu connection and try again.");
}

/** Notifications carry the same bounded fields as the expandable diagnostic panel. */
export function feishuProjectFailureText(
  error: unknown,
  fallback: FeishuRequestDiagnostics,
  t: UiTranslator = englishText,
): string {
  const view = feishuProjectDiagnosticView(error, fallback, t);
  return t("{0} Diagnostic ID: {1}", { "0": view.message, "1": view.diagnosticId });
}

/** One command attempt, one correlation ID; this does not retry or change idempotency. */
export async function withFeishuActionDiagnostics<T>(
  stage: FeishuProjectDiagnosticStage,
  action: (diagnostics: FeishuRequestDiagnostics) => Promise<T>,
): Promise<T> {
  const diagnostics = createFeishuRequestDiagnostics();
  try {
    return await action(diagnostics);
  } catch (error) {
    throw new FeishuProjectOpenError(stage, error, diagnostics);
  }
}

export function feishuProjectDiagnosticView(
  error: unknown,
  fallback: FeishuRequestDiagnostics,
  t: UiTranslator = englishText,
): FeishuProjectDiagnosticView {
  const cause = rootCause(error);
  const diagnostics = errorDiagnostics(error, fallback);
  const base = {
    ...diagnostics,
    message: feishuProjectErrorMessage(error, t),
    messageSource: feishuProjectErrorMessage(error),
    stage: errorStage(error),
  };
  if (cause instanceof TuttiApiError) {
    const details = isRecord(cause.details) ? cause.details : undefined;
    const platformStage = safeReasonCode(details?.authorization_stage);
    const platformCode = details?.platform_code;
    return {
      ...base,
      errorKind: cause.code,
      ...(cause.statusCode <= 0 ? {} : { httpStatus: cause.statusCode }),
      reasonCode: apiReasonCode(cause),
      ...(platformStage === undefined ? {} : { platformStage }),
      ...(typeof platformCode === "number" && Number.isSafeInteger(platformCode)
        ? { platformCode }
        : {}),
    };
  }
  if (cause instanceof FeishuH5AuthorizationError) {
    return {
      ...base,
      errorKind: cause.code,
      reasonCode: cause.code,
      ...(cause.errno === undefined ? {} : { platformCode: cause.errno }),
    };
  }
  if (cause instanceof TypeError) {
    return { ...base, errorKind: "unexpected_type_error", reasonCode: "unexpected_type_error" };
  }
  return { ...base, errorKind: "unexpected_error", reasonCode: "unexpected_error" };
}

/** Re-render controlled copy in the current locale; retain technical facts separately. */
export function feishuProjectFailureDetails(
  error: unknown,
  fallback: FeishuRequestDiagnostics,
): ActionFailureNoticeProps {
  const view = feishuProjectDiagnosticView(error, fallback);
  return {
    facts: {
      code: view.reasonCode ?? view.errorKind,
      diagnosticId: view.diagnosticId,
      stage: view.stage,
      release: view.webRelease,
      ...(view.httpStatus === undefined ? {} : { status: view.httpStatus }),
    },
    copy: { source: view.messageSource ?? view.message },
  };
}
