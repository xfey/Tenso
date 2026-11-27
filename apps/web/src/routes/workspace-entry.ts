import { englishText, type UiCopy, type UiTranslator } from "@tutti/shared/i18n";
import { isApiError, isUnauthorized } from "@tutti/api-client";

export type WorkspaceEntryAuthFailure =
  | "account_session"
  | "client_session"
  | "project_member_left"
  | "project_member_removed";

export type WorkspaceEntryAuthNotice = {
  title: string;
  message: string;
  titleCopy: UiCopy;
  messageCopy: UiCopy;
};

export function classifyWorkspaceEntryAuthFailure(
  error: unknown,
): WorkspaceEntryAuthFailure | null {
  if (isApiError(error, "project_member_left")) return "project_member_left";
  if (isApiError(error, "project_member_removed")) return "project_member_removed";
  if (!isUnauthorized(error)) {
    return null;
  }

  return isApiError(error, "relay_session_invalid") ? "client_session" : "account_session";
}

export function workspaceEntryAuthNotice(
  failure: WorkspaceEntryAuthFailure,
  t: UiTranslator = englishText,
): WorkspaceEntryAuthNotice {
  if (failure === "project_member_left" || failure === "project_member_removed") {
    const title =
      failure === "project_member_left" ? "You left this project" : "Project access removed";
    const message =
      failure === "project_member_left"
        ? "You left this project. Accept a valid invitation to rejoin."
        : "You were removed from this project. Ask the owner to allow you to rejoin.";
    return {
      title: t(title),
      message: t(message),
      titleCopy: { source: title },
      messageCopy: { source: message },
    };
  }
  if (failure === "client_session") {
    return {
      title: t("Workspace session expired"),
      titleCopy: { source: "Workspace session expired" },
      messageCopy: { source: "Open the project again from Project Center." },
      message: t("Open the project again from Project Center."),
    };
  }

  return {
    title: t("Sign in required"),
    titleCopy: { source: "Sign in required" },
    messageCopy: { source: "Sign in to Tenso before opening this workspace." },
    message: t("Sign in to Tenso before opening this workspace."),
  };
}

export function workspaceEntryAuthPath(failure: WorkspaceEntryAuthFailure): string {
  return failure === "account_session" ? "/" : "/projects";
}
