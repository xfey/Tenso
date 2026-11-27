import type { ReactNode } from "react";
import { cn } from "../utils/index.js";

/** Controlled page navigation. The caller owns routing and the selected page. */
export function SegmentedNavigation<T extends string>({
  label,
  value,
  items,
  onSelect,
  className,
}: {
  label: string;
  value: T;
  items: readonly { value: T; label: ReactNode }[];
  onSelect?: ((value: T) => void) | undefined;
  className?: string;
}) {
  return (
    <nav className={cn("segmented-navigation", className)} aria-label={label}>
      {items.map((item) => (
        <button
          key={item.value}
          type="button"
          aria-current={item.value === value ? "page" : undefined}
          onClick={() => onSelect?.(item.value)}
        >
          {item.label}
        </button>
      ))}
    </nav>
  );
}
