import { useUiText } from "./failure-notice.js";
import type { ComponentPropsWithoutRef, CSSProperties } from "react";

import { cn } from "../utils/index.js";

export type DotPagerProps = Omit<ComponentPropsWithoutRef<"nav">, "children"> & {
  pageCount: number;
  currentPage: number;
  maxVisible?: number;
  showArrows?: boolean;
  onPageChange?: (pageIndex: number) => void;
  pageAriaLabel?: (pageIndex: number) => string;
};

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

export function DotPager({
  pageCount,
  currentPage,
  maxVisible = 7,
  showArrows = true,
  onPageChange,
  pageAriaLabel,
  className,
  style,
  ...props
}: DotPagerProps) {
  const t = useUiText();

  const safePageCount = Number.isFinite(pageCount) ? Math.max(0, Math.floor(pageCount)) : 0;
  if (safePageCount === 0) {
    return null;
  }

  const safeMaxVisible = Number.isFinite(maxVisible) ? Math.max(1, Math.floor(maxVisible)) : 1;
  const visibleCount = Math.min(safePageCount, safeMaxVisible);
  const safeCurrentPage = Number.isFinite(currentPage)
    ? clamp(Math.floor(currentPage), 0, safePageCount - 1)
    : 0;
  const centeredStart = safeCurrentPage - Math.floor(visibleCount / 2);
  const windowStart = clamp(centeredStart, 0, safePageCount - visibleCount);
  const canGoPrevious = safeCurrentPage > 0 && onPageChange !== undefined;
  const canGoNext = safeCurrentPage < safePageCount - 1 && onPageChange !== undefined;
  const pagerStyle = {
    ...style,
    "--dot-pager-visible-count": visibleCount,
    "--dot-pager-window-start": windowStart,
  } as CSSProperties;

  return (
    <nav className={cn("dot-pager", className)} style={pagerStyle} {...props}>
      {showArrows ? (
        <button
          className="dot-pager-arrow"
          type="button"
          aria-label={t("Previous page")}
          disabled={!canGoPrevious}
          onClick={() => onPageChange?.(safeCurrentPage - 1)}
        >
          <span aria-hidden="true">&lt;</span>
        </button>
      ) : null}
      <div className="dot-pager-viewport">
        <div className="dot-pager-track">
          {Array.from({ length: safePageCount }, (_, pageIndex) => {
            const isCurrent = pageIndex === safeCurrentPage;
            const isVisible = pageIndex >= windowStart && pageIndex < windowStart + visibleCount;
            const label = pageAriaLabel?.(pageIndex) ?? t("Page {0}", { "0": pageIndex + 1 });
            return (
              <button
                className={cn("dot-pager-page", isCurrent && "is-current")}
                type="button"
                key={pageIndex}
                aria-label={label}
                aria-current={isCurrent ? "page" : undefined}
                aria-hidden={isVisible ? undefined : true}
                disabled={onPageChange === undefined}
                tabIndex={isVisible ? 0 : -1}
                onClick={() => onPageChange?.(pageIndex)}
              >
                <span aria-hidden="true"></span>
              </button>
            );
          })}
        </div>
      </div>
      {showArrows ? (
        <button
          className="dot-pager-arrow"
          type="button"
          aria-label={t("Next page")}
          disabled={!canGoNext}
          onClick={() => onPageChange?.(safeCurrentPage + 1)}
        >
          <span aria-hidden="true">&gt;</span>
        </button>
      ) : null}
    </nav>
  );
}
