import { useUiText } from "@tutti/ui";
import { useState } from "react";
import { ProjectJoinDialog } from "@tutti/ui";
import { parseJoinInvitation } from "./project-center-join.js";
import { navigate } from "./shared.js";

export function ProjectInvitationDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useUiText();

  const [value, setValue] = useState("");
  const [error, setError] = useState<string>();
  return (
    <ProjectJoinDialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          setValue("");
          setError(undefined);
        }
      }}
      inputLabel={t("Invitation")}
      placeholder={t("Paste a Tenso invitation")}
      value={value}
      onValueChange={(next) => {
        setValue(next);
        setError(undefined);
      }}
      error={error === undefined ? undefined : t(error)}
      onSubmit={(event) => {
        event.preventDefault();
        const result = parseJoinInvitation(value);
        if (result.kind !== "matched") {
          setError("Paste a valid Tenso invitation.");
          return;
        }
        onOpenChange(false);
        setValue("");
        setError(undefined);
        navigate(result.route);
      }}
    />
  );
}
