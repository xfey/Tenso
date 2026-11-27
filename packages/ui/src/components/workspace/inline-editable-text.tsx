import {
  useEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
} from "react";

import { cn, isImeEvent } from "../../utils/index.js";

export type InlineEditableTextProps = Omit<
  ComponentPropsWithoutRef<"span">,
  "children" | "onChange"
> & {
  value: string;
  placeholder: string;
  ariaLabel: string;
  maxLength: number;
  saving?: boolean;
  disabled?: boolean;
  allowEmpty?: boolean;
  onUpdate?: (value: string) => Promise<void> | void;
};

export function InlineEditableText({
  value,
  placeholder,
  ariaLabel,
  maxLength,
  saving = false,
  disabled = false,
  allowEmpty = false,
  onUpdate,
  className,
  ...props
}: InlineEditableTextProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [submitting, setSubmitting] = useState(false);
  const busy = saving || submitting;
  const canEdit = !disabled && !busy && onUpdate !== undefined;
  const displayValue = value.trim();
  const empty = displayValue.length === 0;

  useEffect(() => {
    if (!editing) {
      setDraft(value);
    }
  }, [editing, value]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const cancel = () => {
    setDraft(value);
    setEditing(false);
  };

  const commit = () => {
    const nextValue = draft.trim();
    if (!allowEmpty && nextValue.length === 0) {
      cancel();
      return;
    }
    if (nextValue === displayValue) {
      setEditing(false);
      return;
    }
    if (onUpdate === undefined || busy) {
      return;
    }

    setSubmitting(true);
    void Promise.resolve(onUpdate(nextValue))
      .then(() => {
        setEditing(false);
      })
      .catch(() => undefined)
      .finally(() => {
        setSubmitting(false);
      });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeEvent(event.nativeEvent)) return;
    if (event.key === "Enter") {
      event.preventDefault();
      commit();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      cancel();
    }
  };

  return (
    <span
      className={cn(
        "inline-editable-text",
        empty ? "is-empty" : undefined,
        editing ? "is-editing" : undefined,
        !canEdit ? "is-disabled" : undefined,
        className,
      )}
      {...props}
    >
      {editing ? (
        <input
          ref={inputRef}
          className="inline-editable-text-input"
          aria-label={ariaLabel}
          value={draft}
          maxLength={maxLength}
          disabled={busy}
          onBlur={commit}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={onKeyDown}
        />
      ) : (
        <button
          className="inline-editable-text-button"
          type="button"
          aria-label={ariaLabel}
          disabled={!canEdit}
          onClick={() => setEditing(true)}
        >
          {empty ? placeholder : displayValue}
        </button>
      )}
    </span>
  );
}
