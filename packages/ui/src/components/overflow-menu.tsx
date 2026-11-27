import { useEffect, useRef, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";

/** A small disclosure for secondary actions and form controls, with native Tab order. */
export function OverflowMenu({
  label,
  children,
  trigger,
  placement = "bottom-end",
  className,
}: {
  label: string;
  children: (close: () => void) => ReactNode;
  trigger?: ReactNode;
  placement?: "bottom-end" | "top-start";
  className?: string;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  const [expanded, setExpanded] = useState(false);
  const close = (returnFocus = false) => {
    if (!ref.current) return;
    ref.current.open = false;
    if (returnFocus) ref.current.querySelector("summary")?.focus();
  };
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !ref.current?.contains(event.target)) close();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);
  return (
    <details
      ref={ref}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
      className={`overflow-menu${placement === "top-start" ? " is-top-start" : ""}${className ? ` ${className}` : ""}`}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !ref.current?.open) return;
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }}
      onBlur={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          close();
      }}
    >
      <summary role="button" aria-expanded={expanded} aria-label={label} title={label}>
        {trigger ?? <MoreHorizontal aria-hidden="true" />}
      </summary>
      <div className="overflow-menu-content" role="group" aria-label={label}>
        {children(() => close(true))}
      </div>
    </details>
  );
}
