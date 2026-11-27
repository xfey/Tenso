import { useUiText } from "../failure-notice.js";
import { useEffect, useState, type FormEvent } from "react";

import { ActionButton, QuietButton } from "../button.js";
import { ComboboxShell } from "../primitives/index.js";

export type SettingsModelEditorProps = {
  value: string;
  options: readonly string[];
  maxLength: number;
  canEdit?: boolean;
  discovering?: boolean;
  saving?: boolean;
  onDiscover?: () => Promise<void> | void;
  onUpdate?: (
    value: string,
    expectedValue: string,
  ) => Promise<SettingsModelUpdateResult> | SettingsModelUpdateResult;
};

export type SettingsModelUpdateResult =
  | { kind: "saved" }
  | { kind: "stale"; currentValue: string }
  | { kind: "failed" };

export function SettingsModelEditor({
  value,
  options,
  maxLength,
  canEdit = false,
  discovering = false,
  saving = false,
  onDiscover,
  onUpdate,
}: SettingsModelEditorProps) {
  const t = useUiText();

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [expectedValue, setExpectedValue] = useState(value);
  const normalizedDraft = draft.trim();
  const busy = discovering || saving;

  useEffect(() => {
    if (!editing) {
      setDraft(value);
      setExpectedValue(value);
    }
  }, [editing, value]);

  const cancel = () => {
    setDraft(value);
    setExpectedValue(value);
    setEditing(false);
  };

  const begin = () => {
    setDraft(value);
    setExpectedValue(value);
    setEditing(true);
    void Promise.resolve(onDiscover?.()).catch(() => undefined);
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      normalizedDraft.length === 0 ||
      normalizedDraft === expectedValue ||
      onUpdate === undefined
    ) {
      return;
    }

    void Promise.resolve(onUpdate(normalizedDraft, expectedValue))
      .then((result) => {
        if (result.kind === "saved") {
          setEditing(false);
        } else if (result.kind === "stale") {
          setExpectedValue(result.currentValue);
        }
      })
      .catch(() => undefined);
  };

  if (!canEdit || onUpdate === undefined) {
    return <span className="settings-model-readonly">{value}</span>;
  }

  if (!editing) {
    return (
      <button
        aria-label={t("Change model from {0}", { "0": value })}
        className="settings-value-button settings-model-change-button"
        type="button"
        onClick={begin}
      >
        {value}
      </button>
    );
  }

  return (
    <form className="settings-model-editor" aria-label={t("Change model")} onSubmit={submit}>
      <ComboboxShell
        autoComplete="off"
        aria-label={t("Model")}
        value={draft}
        options={options}
        maxLength={maxLength}
        maxVisibleOptions={8}
        disabled={saving}
        onValueChange={setDraft}
        placeholder={t("Choose or enter a model")}
        autoFocus
      />
      <div className="settings-model-editor-footer">
        <span className="settings-model-editor-status" aria-live="polite">
          {discovering ? t("Loading models…") : t("Choose a model or enter its name.")}
        </span>
        <div className="settings-model-editor-actions">
          <QuietButton
            className="settings-model-editor-action"
            type="button"
            disabled={saving}
            onClick={cancel}
          >
            {t("Cancel")}
          </QuietButton>
          <ActionButton
            className="settings-model-editor-action"
            type="submit"
            disabled={busy || normalizedDraft.length === 0 || normalizedDraft === expectedValue}
          >
            {saving ? t("Saving…") : t("Save")}
          </ActionButton>
        </div>
      </div>
    </form>
  );
}
