import type {
  LocalConsoleCreateDraft,
  LocalConsoleCreateStep,
} from "../pages/LocalConsolePageView.js";

/** One step sequence for both navigation and the visible progress indicator. */
export function localConsoleCreateSteps(
  form: LocalConsoleCreateDraft,
  desktop = false,
): LocalConsoleCreateStep[] {
  if (form.existingProjectId !== undefined) return ["provider"];
  if (desktop) return ["project"];
  return [
    "project",
    "surface",
    "provider",
    ...(form.accessMode === "byok" ? ["model" as const] : []),
  ];
}

export function canContinueLocalConsoleStep(
  step: LocalConsoleCreateStep,
  form: LocalConsoleCreateDraft,
  desktop = false,
): boolean {
  switch (step) {
    case "provider":
      return (
        !desktop ||
        form.accessMode !== "byok" ||
        !!(form.baseUrl.trim() && form.apiKey.trim() && form.model.trim())
      );
    case "project":
      return (
        form.displayName.trim() !== "" &&
        (form.folderMode !== "existing" || form.workspacePath.trim() !== "") &&
        (!desktop ||
          form.accessMode !== "byok" ||
          !!(form.baseUrl.trim() && form.apiKey.trim() && form.model.trim()))
      );
    case "model":
      return !!(form.baseUrl.trim() && form.apiKey.trim() && form.model.trim());
    default:
      return true;
  }
}
