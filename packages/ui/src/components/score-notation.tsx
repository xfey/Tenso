import {
  useEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import { cn } from "../utils/index.js";
import { applyScoreUnitState, engraveScore, scoreEngravingWidth } from "./score-engraving.js";

export type ScoreAccidental = "double-flat" | "flat" | "natural" | "sharp" | "double-sharp";
export type ScoreAlteration = -2 | -1 | 0 | 1 | 2;
export type ScoreDuration = "whole" | "half" | "quarter" | "eighth" | "sixteenth" | "thirty-second";
export type ScoreStemDirection = "auto" | "up" | "down";
export type ScoreArticulation = "staccato" | "tenuto" | "accent" | "marcato" | "fermata";
export type ScoreClef = "treble" | "bass" | "alto";
export type ScoreDynamic = "pp" | "p" | "mp" | "mf" | "f" | "ff" | "sfz";
export type ScoreBarline = "single" | "double" | "final" | "repeat-start" | "repeat-end";
export type ScoreOpeningBarline = Extract<ScoreBarline, "single" | "double">;

export type ScorePitch = {
  staffStep: number;
  alteration?: ScoreAlteration;
  displayAccidental?: ScoreAccidental;
};

export type ScoreNoteSymbol = {
  kind: "note";
  pitches: readonly ScorePitch[];
  duration: ScoreDuration;
  dots?: 1 | 2;
  stemDirection?: ScoreStemDirection;
  articulations?: readonly ScoreArticulation[];
  grace?: boolean;
  tieToNext?: boolean;
};

export type ScoreRestSymbol = {
  kind: "rest";
  duration: ScoreDuration;
  dots?: 1 | 2;
};

export type ScoreClefSymbol = {
  kind: "clef";
  clef: ScoreClef;
};

export type ScoreKeySignatureSymbol = {
  kind: "key-signature";
  fifths: number;
  clef?: ScoreClef;
};

export type ScoreTimeSignatureSymbol = {
  kind: "time-signature";
  beats?: number;
  beatType?: number;
  symbol?: "common" | "cut";
};

export type ScoreDynamicSymbol = {
  kind: "dynamic";
  value: ScoreDynamic;
};

export type ScoreHairpinSymbol = {
  kind: "hairpin";
  direction: "crescendo" | "diminuendo";
};

export type ScoreTextSymbol = {
  kind: "text";
  text: string;
  placement?: "above" | "below";
};

export type ScoreSymbol =
  | ScoreNoteSymbol
  | ScoreRestSymbol
  | ScoreClefSymbol
  | ScoreKeySignatureSymbol
  | ScoreTimeSignatureSymbol
  | ScoreDynamicSymbol
  | ScoreHairpinSymbol
  | ScoreTextSymbol;

export type ScoreUnit = {
  id: string;
  symbols: readonly ScoreSymbol[];
  beam?: boolean;
  tuplet?: number;
  slur?: boolean;
  barAfter?: ScoreBarline;
  width?: number;
  label?: string;
};

export type ScoreEnding = "none" | "bar" | "final";

export type ScoreStaffProps = Omit<ComponentPropsWithoutRef<"div">, "children"> & {
  units: readonly ScoreUnit[];
  activeUnitId?: string;
  ending?: ScoreEnding;
  edgePadding?: number;
  horizontalSpacingScale?: number;
  keySignatureFifths?: number | undefined;
  minimumWidth?: number;
  openingBarline?: ScoreOpeningBarline | undefined;
  openingClef?: ScoreClef | undefined;
  reveal?: boolean;
  scale?: number;
  trimTrailingSpace?: boolean;
  timeSignature?: readonly [number, number] | undefined;
  unitSpacing?: number;
  onLayoutWidthChange?: (width: number) => void;
  onUnitSelect?: (unitId: string) => void;
  unitAriaLabel?: ((unit: ScoreUnit, index: number) => string) | undefined;
};

export const SCORE_STAFF_HEIGHT = 112;
export const SCORE_DEFAULT_EDGE_PADDING = 20;
export const SCORE_DEFAULT_UNIT_SPACING = 52;

export function scoreStaffWidth(
  units: readonly ScoreUnit[],
  edgePadding = SCORE_DEFAULT_EDGE_PADDING,
  unitSpacing = SCORE_DEFAULT_UNIT_SPACING,
  openingClef?: ScoreClef,
  openingBarline?: ScoreOpeningBarline,
  keySignatureFifths?: number,
  timeSignature?: readonly [number, number],
  horizontalSpacingScale = 1,
): number {
  return scoreEngravingWidth({
    units,
    edgePadding,
    horizontalSpacingScale,
    unitSpacing,
    openingClef,
    openingBarline,
    keySignatureFifths,
    timeSignature,
  });
}

function selectedUnitId(target: EventTarget | null): string | undefined {
  if (!(target instanceof Element)) return undefined;
  return target.closest<SVGElement>("[data-score-unit-hitbox]")?.dataset.scoreUnitId;
}

export function ScoreStaff({
  units,
  activeUnitId,
  ending = "none",
  edgePadding = SCORE_DEFAULT_EDGE_PADDING,
  horizontalSpacingScale = 1,
  keySignatureFifths,
  minimumWidth = 0,
  openingBarline,
  openingClef,
  reveal = false,
  scale = 1,
  trimTrailingSpace = false,
  timeSignature,
  unitSpacing = SCORE_DEFAULT_UNIT_SPACING,
  onLayoutWidthChange,
  onUnitSelect,
  unitAriaLabel,
  className,
  style,
  onClick,
  onKeyDown,
  ...props
}: ScoreStaffProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const activeUnitIdRef = useRef(activeUnitId);
  const onLayoutWidthChangeRef = useRef(onLayoutWidthChange);
  activeUnitIdRef.current = activeUnitId;
  onLayoutWidthChangeRef.current = onLayoutWidthChange;
  const presentationScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const presentationSpacingScale =
    Number.isFinite(horizontalSpacingScale) && horizontalSpacingScale > 0
      ? horizontalSpacingScale
      : 1;
  const intrinsicWidth = scoreStaffWidth(
    units,
    edgePadding,
    unitSpacing,
    openingClef,
    openingBarline,
    keySignatureFifths,
    timeSignature,
    presentationSpacingScale,
  );
  const width = Math.max(intrinsicWidth, minimumWidth / presentationScale);
  const [layoutWidth, setLayoutWidth] = useState(width);
  const presentationWidth = layoutWidth * presentationScale;
  const presentationHeight = SCORE_STAFF_HEIGHT * presentationScale;
  const interactive = onUnitSelect !== undefined;

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    const controller = new AbortController();
    setLayoutWidth(width);

    void engraveScore(host, {
      units,
      ending,
      edgePadding,
      intrinsicWidth,
      width,
      trimTrailingSpace,
      openingBarline,
      openingClef,
      keySignatureFifths,
      timeSignature,
      interactive,
      unitAriaLabel,
      signal: controller.signal,
    }).then((renderedWidth) => {
      if (!controller.signal.aborted) {
        setLayoutWidth(renderedWidth);
        onLayoutWidthChangeRef.current?.(renderedWidth);
        applyScoreUnitState(host, activeUnitIdRef.current);
      }
    });

    return () => {
      controller.abort();
      host.replaceChildren();
    };
  }, [
    edgePadding,
    ending,
    interactive,
    intrinsicWidth,
    keySignatureFifths,
    openingBarline,
    openingClef,
    timeSignature,
    trimTrailingSpace,
    unitAriaLabel,
    units,
    width,
  ]);

  useEffect(() => {
    const host = hostRef.current;
    if (host !== null) applyScoreUnitState(host, activeUnitId);
  }, [activeUnitId, units]);

  const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || onUnitSelect === undefined) return;
    const unitId = selectedUnitId(event.target);
    if (unitId !== undefined) onUnitSelect(unitId);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (
      event.defaultPrevented ||
      onUnitSelect === undefined ||
      (event.key !== "Enter" && event.key !== " ")
    ) {
      return;
    }
    const unitId = selectedUnitId(event.target);
    if (unitId === undefined) return;
    event.preventDefault();
    onUnitSelect(unitId);
  };

  return (
    <div
      className={cn("score-staff", reveal && "is-revealing", className)}
      data-score-width={layoutWidth}
      data-score-scale={presentationScale}
      data-score-horizontal-spacing-scale={presentationSpacingScale}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      style={{ width: presentationWidth, height: presentationHeight, ...style }}
      {...props}
    >
      <div className="score-staff-engraving" ref={hostRef} />
    </div>
  );
}
