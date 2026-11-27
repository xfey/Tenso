import { useUiText } from "../failure-notice.js";
import {
  cloneElement,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type CSSProperties,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from "react";

import { Avatar, AvatarStack } from "../avatar.js";
import {
  ActionButton,
  Button,
  IconButton,
  PillAction,
  QuietButton,
  TextButton,
} from "../button.js";
import { IconTile } from "../panel.js";
import { StatusTag, TaskTag } from "../status.js";
import { cn, isImeEvent } from "../../utils/index.js";

export {
  ActionButton,
  Avatar,
  AvatarStack,
  Button,
  IconButton,
  IconTile,
  PillAction,
  QuietButton,
  TextButton,
};
export { StatusTag, TaskTag };
export type { StatusTone } from "../status.js";

type TooltipTriggerElement = ReactElement<{ "aria-describedby"?: string }>;

export type TooltipProps = Omit<ComponentPropsWithoutRef<"span">, "children" | "content"> & {
  children: TooltipTriggerElement;
  content: ReactNode;
  contentId?: string;
  disabledTrigger?: boolean;
  side?: "top" | "right" | "bottom" | "left";
};

export function Tooltip({
  children,
  content,
  contentId,
  disabledTrigger = false,
  side = "top",
  className,
  tabIndex,
  ...props
}: TooltipProps) {
  const generatedId = useId();
  const tooltipId = contentId ?? generatedId;
  const childDescription = children.props["aria-describedby"];
  const describedBy =
    childDescription === undefined ? tooltipId : `${childDescription} ${tooltipId}`;

  return (
    <span
      className={cn("tooltip-trigger", `is-${side}`, className)}
      tabIndex={disabledTrigger ? (tabIndex ?? 0) : tabIndex}
      {...(disabledTrigger ? { "aria-describedby": tooltipId } : {})}
      {...props}
    >
      {cloneElement(children, { "aria-describedby": describedBy })}
      <span className="tooltip-content" id={tooltipId} role="tooltip">
        {content}
      </span>
    </span>
  );
}

export type BrandLogoProps = ComponentPropsWithoutRef<"span"> & {
  src: string;
  label?: string;
};

export function BrandLogo({ src, label = "Tenso", className, style, ...props }: BrandLogoProps) {
  return (
    <span
      aria-label={label}
      className={cn("brand-logo", className)}
      role={props.role ?? "img"}
      {...props}
      style={{ ...style, maskImage: `url(${JSON.stringify(src)})` }}
    >
      <img src={src} alt="" aria-hidden="true" />
    </span>
  );
}

/** Compact brand slot: render the original alpha mask once, without a shifted shadow. */
export function BrandIcon({
  src,
  label = "Tenso",
  className,
  style,
  ...props
}: Omit<BrandLogoProps, "children">) {
  return (
    <span
      aria-label={label}
      role="img"
      {...props}
      className={cn("brand-icon", className)}
      style={{ ...style, maskImage: `url(${JSON.stringify(src)})` }}
    />
  );
}

export type BrandLinkProps = ComponentPropsWithoutRef<"button"> & {
  logo: ReactNode;
  label?: string;
};

export function BrandButton({ logo, label, className, ...props }: BrandLinkProps) {
  const t = useUiText();
  label ??= t("Tenso Project Center");

  return (
    <button
      {...props}
      aria-label={label}
      className={cn("tutti-brand", className)}
      type={props.type ?? "button"}
    >
      {logo}
    </button>
  );
}

export type InputShellProps = ComponentPropsWithoutRef<"input">;

export function InputShell({ className, ...props }: InputShellProps) {
  return <input className={cn("input-shell", className)} {...props} />;
}

export type TextareaShellProps = ComponentPropsWithoutRef<"textarea">;

export function TextareaShell({ className, ...props }: TextareaShellProps) {
  return <textarea className={cn("input-shell", "textarea-shell", className)} {...props} />;
}

export type ComboboxShellProps = Omit<
  ComponentPropsWithoutRef<"input">,
  "onChange" | "role" | "value"
> & {
  value: string;
  options: readonly string[];
  onValueChange: (value: string) => void;
  maxVisibleOptions?: number;
  defaultOpen?: boolean;
};

export function ComboboxShell({
  value,
  options,
  onValueChange,
  maxVisibleOptions = 8,
  defaultOpen = false,
  className,
  onBlur,
  onClick,
  onFocus,
  onKeyDown,
  ...props
}: ComboboxShellProps) {
  const listboxId = useId();
  const rootRef = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(defaultOpen);
  const [activeIndex, setActiveIndex] = useState(-1);
  const normalizedValue = value.trim().toLocaleLowerCase();
  const filteredOptions = useMemo(() => {
    if (
      normalizedValue === "" ||
      options.some((option) => option.toLocaleLowerCase() === normalizedValue)
    ) {
      return [...options];
    }
    return options.filter((option) => option.toLocaleLowerCase().includes(normalizedValue));
  }, [normalizedValue, options]);
  const listboxOpen = open && filteredOptions.length > 0;
  const visibleOptions = Math.min(10, Math.max(1, Math.floor(maxVisibleOptions)));
  const activeOption = activeIndex < 0 ? undefined : filteredOptions[activeIndex];

  useEffect(() => {
    if (filteredOptions.length === 0) {
      setActiveIndex(-1);
      return;
    }
    setActiveIndex((current) => Math.min(Math.max(current, 0), filteredOptions.length - 1));
  }, [filteredOptions.length]);

  useEffect(() => {
    if (!listboxOpen || activeIndex < 0) {
      return;
    }
    document.getElementById(`${listboxId}-${activeIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, listboxId, listboxOpen]);

  function selectOption(option: string): void {
    onValueChange(option);
    setOpen(false);
    setActiveIndex(-1);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (isImeEvent(event.nativeEvent)) return;
    onKeyDown?.(event);
    if (event.defaultPrevented) {
      return;
    }

    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setOpen(true);
        setActiveIndex((current) =>
          filteredOptions.length === 0 ? -1 : Math.min(current + 1, filteredOptions.length - 1),
        );
        break;
      case "ArrowUp":
        event.preventDefault();
        setOpen(true);
        setActiveIndex((current) =>
          filteredOptions.length === 0
            ? -1
            : current <= 0
              ? filteredOptions.length - 1
              : current - 1,
        );
        break;
      case "Enter":
        if (listboxOpen && activeOption !== undefined) {
          event.preventDefault();
          selectOption(activeOption);
        }
        break;
      case "Escape":
        if (listboxOpen) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          setActiveIndex(-1);
        }
        break;
      case "Tab":
        setOpen(false);
        setActiveIndex(-1);
        break;
    }
  }

  return (
    <span
      className="combobox-shell"
      ref={rootRef}
      style={{ "--combobox-visible-options": visibleOptions } as CSSProperties}
    >
      <InputShell
        {...props}
        aria-activedescendant={
          listboxOpen && activeIndex >= 0 ? `${listboxId}-${activeIndex}` : undefined
        }
        aria-autocomplete="list"
        aria-controls={listboxId}
        aria-expanded={listboxOpen}
        className={cn("combobox-input", className)}
        role="combobox"
        value={value}
        onBlur={(event) => {
          onBlur?.(event);
          if (!rootRef.current?.contains(event.relatedTarget)) {
            setOpen(false);
            setActiveIndex(-1);
          }
        }}
        onChange={(event) => {
          onValueChange(event.target.value);
          setOpen(true);
          setActiveIndex(0);
        }}
        onClick={(event) => {
          onClick?.(event);
          setOpen(true);
          setActiveIndex(0);
        }}
        onFocus={(event) => {
          onFocus?.(event);
          setOpen(true);
          setActiveIndex(0);
        }}
        onKeyDown={handleKeyDown}
      />
      {listboxOpen ? (
        <span className="combobox-listbox" id={listboxId} role="listbox">
          {filteredOptions.map((option, index) => (
            <span
              aria-selected={option === value}
              className={cn("combobox-option", index === activeIndex ? "is-active" : undefined)}
              id={`${listboxId}-${index}`}
              key={option}
              role="option"
              onClick={(event) => {
                event.preventDefault();
                selectOption(option);
              }}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActiveIndex(index)}
            >
              {option}
            </span>
          ))}
        </span>
      ) : null}
    </span>
  );
}

export type SelectShellProps = ComponentPropsWithoutRef<"select">;

export function SelectShell({ className, ...props }: SelectShellProps) {
  return <select className={cn("input-shell", "select-shell", className)} {...props} />;
}

export type FieldLabelProps = ComponentPropsWithoutRef<"span"> & {
  children: ReactNode;
};

export function FieldLabel({ children, className, ...props }: FieldLabelProps) {
  return (
    <span className={cn("field-label", className)} {...props}>
      {children}
    </span>
  );
}

export type FormFieldProps = ComponentPropsWithoutRef<"label"> & {
  label: ReactNode;
  children: ReactNode;
};

export function FormField({ label, children, className, ...props }: FormFieldProps) {
  return (
    <label className={cn("form-field", className)} {...props}>
      <FieldLabel>{label}</FieldLabel>
      {children}
    </label>
  );
}

export type FormMessageTone = "error" | "note";

export type FormMessageProps = ComponentPropsWithoutRef<"p"> & {
  tone?: FormMessageTone;
};

export function FormMessage({ tone = "error", className, role, ...props }: FormMessageProps) {
  return (
    <p
      className={cn(tone === "error" ? "form-error" : "form-note", className)}
      role={role ?? (tone === "error" ? "alert" : undefined)}
      {...props}
    />
  );
}

export type InlineHelpLinkProps = ComponentPropsWithoutRef<"a"> & {
  icon: ReactNode;
};

export function InlineHelpLink({
  icon,
  className,
  children,
  rel = "noopener noreferrer",
  target = "_blank",
  ...props
}: InlineHelpLinkProps) {
  return (
    <a className={cn("inline-help-link", className)} rel={rel} target={target} {...props}>
      <span>{children}</span>
      {icon}
    </a>
  );
}
