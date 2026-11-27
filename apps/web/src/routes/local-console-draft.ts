import type { LocalConsoleCreateDraft } from "../ui/pages/index.js";

export function defaultProjectName(workspacePath: string): string {
  const normalized = workspacePath.trim().replace(/[\\/]+$/u, "");
  if (normalized === "") {
    return "";
  }
  return normalized
    .slice(Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\")) + 1)
    .slice(0, 80);
}

/** Both collaboration surfaces use the name entered by the project owner. */
export function localConsoleProjectMetadata(form: LocalConsoleCreateDraft) {
  return {
    display_name: form.displayName.trim(),
    ...(form.description.trim() ? { description: form.description.trim() } : {}),
  };
}

export function createLocalConsoleDraft(workspacePath = ""): LocalConsoleCreateDraft {
  return {
    workspacePath,
    folderMode: workspacePath ? "existing" : "new",
    parentDirectory: "",
    displayName: defaultProjectName(workspacePath),
    description: "",
    baseUrl: "",
    apiKey: "",
    model: "",
    surface: "standalone",
    accessMode: "managed",
  };
}

export function updateLocalConsoleDraftWorkspace(
  current: LocalConsoleCreateDraft,
  workspacePath: string,
  projectNameEdited: boolean,
): LocalConsoleCreateDraft {
  return {
    ...current,
    workspacePath,
    ...(projectNameEdited ? {} : { displayName: defaultProjectName(workspacePath) }),
  };
}
