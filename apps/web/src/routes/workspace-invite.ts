import { englishText, type UiTranslator } from "@tutti/shared/i18n";
export type WorkspaceInviteTextInput = {
  inviterName: string;
  projectName: string;
  joinUrl: string;
};

function normalizeInlineText(value: string, fallback: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length === 0 ? fallback : normalized;
}

export function buildWorkspaceInviteText(
  { inviterName, projectName, joinUrl }: WorkspaceInviteTextInput,
  t: UiTranslator = englishText,
): string {
  const inviter = normalizeInlineText(inviterName, t("A teammate"));
  const project = normalizeInlineText(projectName, t("Untitled project"));

  return t("{0} invited you to join the Tenso project “{1}”.\n\nOpen the invitation link:\n{2}", {
    "0": inviter,
    "1": project,
    "2": joinUrl.trim(),
  });
}
