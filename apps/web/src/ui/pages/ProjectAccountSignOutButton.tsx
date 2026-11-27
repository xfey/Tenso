import { useUiText } from "@tutti/ui";
import { LogOut } from "lucide-react";
import { QuietButton } from "@tutti/ui";

export type ProjectAccountSignOutButtonProps = {
  pending: boolean;
  onSignOut: () => void;
};

export function ProjectAccountSignOutButton({
  pending,
  onSignOut,
}: ProjectAccountSignOutButtonProps) {
  const t = useUiText();

  return (
    <QuietButton type="button" onClick={onSignOut} disabled={pending}>
      <LogOut aria-hidden="true" />
      {t("Sign out")}
    </QuietButton>
  );
}
