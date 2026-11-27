import { useId, type ReactNode } from "react";
import { cn } from "../../utils/cn.js";

/** Shared native-radio anatomy for mutually exclusive Product Entry choices. */
export function ProductChoiceCards<T extends string>(props: {
  legend: string;
  value: T;
  onValueChange: (value: T) => void;
  disabled?: boolean | undefined;
  compact?: boolean | undefined;
  presentation?: "cards" | "icons" | "segments" | undefined;
  options: readonly {
    value: T;
    title: string;
    description: string;
    icon?: ReactNode;
    note?: ReactNode;
    disabled?: boolean | undefined;
  }[];
}) {
  const name = useId();
  return (
    <fieldset
      className={cn("product-choice-cards", props.presentation && `is-${props.presentation}`)}
      disabled={props.disabled}
      aria-label={props.legend}
    >
      <legend hidden={props.compact && props.presentation !== "icons"}>{props.legend}</legend>
      <div>
        {props.options.map((option) => (
          <label
            className={cn("product-choice-card", option.value === props.value && "is-selected")}
            key={option.value}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={option.value === props.value}
              disabled={option.disabled}
              onChange={() => props.onValueChange(option.value)}
            />
            <span className="product-choice-icon" aria-hidden="true">
              {option.icon}
            </span>
            <strong>{option.title}</strong>
            {props.compact ? null : <small>{option.description}</small>}
            {option.note === undefined ? null : (
              <small className="product-choice-note" aria-live="polite">
                {option.note}
              </small>
            )}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
