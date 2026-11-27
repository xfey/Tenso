import { useUiText } from "../failure-notice.js";
import { useId, type ReactNode } from "react";
import { ActionButton } from "../button.js";
import { FormField, InputShell } from "../primitives/index.js";

/** Controlled short-lived input only; parsing and authorization belong to the app. */
export function EmbeddedConnectionForm({
  value,
  pending,
  canSubmit,
  onChange,
  onSubmit,
  feedback,
}: {
  value: string;
  pending: boolean;
  canSubmit: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
  feedback?: ReactNode;
}) {
  const t = useUiText();

  const id = useId();
  return (
    <form
      className="embedded-connection-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSubmit && !pending) onSubmit();
      }}
    >
      <h2>{t("Connect Tenso")}</h2>
      <FormField label={t("Connection code or command")} htmlFor={id}>
        <InputShell
          id={id}
          name="connection"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={t("Paste from Local Console")}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={256}
          disabled={pending}
          required
        />
      </FormField>
      <ActionButton type="submit" disabled={pending || !canSubmit}>
        {pending ? t("Connecting…") : t("Connect")}
      </ActionButton>
      {feedback}
    </form>
  );
}
