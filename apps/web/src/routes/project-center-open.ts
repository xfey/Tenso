import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import { actionFailureDetails } from "../action-errors.js";
import { isApiError } from "@tutti/api-client";

import type { NotifyInput } from "../notifications.js";

export type ProjectOpenErrorNotice = NotifyInput;

export function projectOpenErrorNotice(
  error: unknown,
  t: UiTranslator = englishText,
): ProjectOpenErrorNotice {
  if (isApiError(error, "project_membership_required")) {
    return {
      tone: "warning",
      title: t("Join this project first"),
      titleCopy: { source: "Join this project first" },
      message: t(
        "Use the project invitation to join with this account.",
      ),
      messageCopy: {
        source:
          "Use the project invitation to join with this account.",
      },
    };
  }

  return {
    tone: "error",
    title: t("Project open failed"),
    titleCopy: { source: "Project open failed" },
    failure: actionFailureDetails(error),
  };
}
