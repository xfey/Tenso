import { useUiText } from "./failure-notice.js";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ComponentPropsWithoutRef,
  type CSSProperties,
} from "react";
import { LoaderCircle, TriangleAlert, Workflow } from "lucide-react";

import { cn } from "../utils/index.js";
import { Panel } from "./panel.js";
import {
  SCORE_STAFF_HEIGHT,
  ScoreStaff,
  scoreStaffWidth,
  type ScoreClef,
  type ScoreOpeningBarline,
  type ScoreUnit,
} from "./score-notation.js";

export {
  SCORE_STAFF_HEIGHT,
  ScoreStaff,
  scoreStaffWidth,
  type ScoreAccidental,
  type ScoreAlteration,
  type ScoreArticulation,
  type ScoreBarline,
  type ScoreClef,
  type ScoreClefSymbol,
  type ScoreDuration,
  type ScoreDynamic,
  type ScoreDynamicSymbol,
  type ScoreEnding,
  type ScoreHairpinSymbol,
  type ScoreKeySignatureSymbol,
  type ScoreNoteSymbol,
  type ScoreOpeningBarline,
  type ScorePitch,
  type ScoreRestSymbol,
  type ScoreStaffProps,
  type ScoreStemDirection,
  type ScoreSymbol,
  type ScoreTextSymbol,
  type ScoreTimeSignatureSymbol,
  type ScoreUnit,
} from "./score-notation.js";

export type RunningScoreState = "running" | "handoff" | "paused" | "complete";
export type RunningScoreTempo = "andante" | "moderato" | "allegro";
export type ExecutionScoreCardDetailMode = "static" | "live";

export type RunningScoreProps = Omit<ComponentPropsWithoutRef<"div">, "children"> & {
  units: readonly ScoreUnit[];
  state?: RunningScoreState;
  tempo?: RunningScoreTempo;
  playbackBpm?: number;
  openingBarline?: ScoreOpeningBarline;
  openingClef?: ScoreClef;
  keySignatureFifths?: number;
  timeSignature?: readonly [number, number];
  label: string;
};

export type ExecutionScoreCardProps = Omit<
  ComponentPropsWithoutRef<"article">,
  "children" | "title"
> & {
  title?: string;
  stageLabel: string;
  stageDetail?: string;
  stageDetailPrefix?: string;
  stageActivity?: string;
  detailMode?: ExecutionScoreCardDetailMode;
  elapsedLabel?: string;
  metrics?: readonly string[];
  scoreLabel: string;
  units: readonly ScoreUnit[];
  state?: RunningScoreState;
  tempo?: RunningScoreTempo;
  playbackBpm?: number;
  openingBarline?: ScoreOpeningBarline;
  openingClef?: ScoreClef;
  keySignatureFifths?: number;
  timeSignature?: readonly [number, number];
  showLoader?: boolean;
};

const TEMPO_PIXELS_PER_SECOND: Record<RunningScoreTempo, number> = {
  andante: 34,
  moderato: 40,
  allegro: 46,
};

export const RUNNING_SCORE_ENGRAVING_SCALE = 82 / SCORE_STAFF_HEIGHT;
export const TIMELINE_SCORE_ENGRAVING_SCALE = 68 / SCORE_STAFF_HEIGHT;
export const RUNNING_SCORE_HORIZONTAL_SPACING_SCALE = 1 / RUNNING_SCORE_ENGRAVING_SCALE;
export const TIMELINE_SCORE_HORIZONTAL_SPACING_SCALE = 1 / TIMELINE_SCORE_ENGRAVING_SCALE;
export const RUNNING_SCORE_MINIMUM_LOOP_SECONDS = 240;
const RUNNING_SCORE_STAFF_REVEAL_MS = 320;
const RUNNING_SCORE_NOTATION_DELAY_MS = 420;
const RUNNING_SCORE_UNIT_REVEAL_MS = 240;
const RUNNING_SCORE_PHRASE_HOLD_MS = 640;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function scorePixelsPerSecond(playbackBpm: number | undefined, tempo: RunningScoreTempo): number {
  if (playbackBpm === undefined || !Number.isFinite(playbackBpm) || playbackBpm <= 0) {
    return TEMPO_PIXELS_PER_SECOND[tempo];
  }

  return clamp(18 + playbackBpm * 0.3, 30, 60);
}

function runningScoreLoopRepetitions(
  units: readonly ScoreUnit[],
  pixelsPerSecond: number,
  openingClef: ScoreClef,
  openingBarline: ScoreOpeningBarline,
  keySignatureFifths: number | undefined,
  timeSignature: readonly [number, number] | undefined,
): number {
  if (units.length === 0) return 1;

  const scoreWidth = (scoreUnits: readonly ScoreUnit[]) =>
    scoreStaffWidth(
      scoreUnits,
      0,
      undefined,
      openingClef,
      openingBarline,
      keySignatureFifths,
      timeSignature,
      RUNNING_SCORE_HORIZONTAL_SPACING_SCALE,
    );
  const firstPhraseWidth = scoreWidth(units);
  const repeatedPhraseWidth = scoreWidth([...units, ...units]) - firstPhraseWidth;
  if (repeatedPhraseWidth <= 0) return 1;

  const targetLogicalWidth =
    (RUNNING_SCORE_MINIMUM_LOOP_SECONDS * pixelsPerSecond) / RUNNING_SCORE_ENGRAVING_SCALE;
  return Math.max(1, 1 + Math.ceil((targetLogicalWidth - firstPhraseWidth) / repeatedPhraseWidth));
}

function repeatRunningScoreUnits(
  units: readonly ScoreUnit[],
  repetitions: number,
): readonly ScoreUnit[] {
  return Array.from({ length: repetitions }, (_, repetitionIndex) =>
    units.map((unit, unitIndex): ScoreUnit => {
      const { barAfter: originalBarAfter, ...unitWithoutBarline } = unit;
      const isSourceEnding = unitIndex === units.length - 1;
      const barAfter =
        isSourceEnding && (originalBarAfter === "final" || originalBarAfter === "repeat-end")
          ? "single"
          : originalBarAfter;

      return {
        ...unitWithoutBarline,
        id: `${unit.id}:running-${repetitionIndex + 1}`,
        ...(barAfter === undefined ? {} : { barAfter }),
      };
    }),
  ).flat();
}

export function RunningScore({
  units,
  state = "running",
  tempo = "moderato",
  playbackBpm,
  openingBarline = "double",
  openingClef = "treble",
  keySignatureFifths,
  timeSignature,
  label,
  className,
  style,
  ...props
}: RunningScoreProps) {
  const pixelsPerSecond = scorePixelsPerSecond(playbackBpm, tempo);
  const loopRepetitions = useMemo(
    () =>
      runningScoreLoopRepetitions(
        units,
        pixelsPerSecond,
        openingClef,
        openingBarline,
        keySignatureFifths,
        timeSignature,
      ),
    [keySignatureFifths, openingBarline, openingClef, pixelsPerSecond, timeSignature, units],
  );
  const loopUnits = useMemo(
    () => repeatRunningScoreUnits(units, loopRepetitions),
    [loopRepetitions, units],
  );
  const estimatedLoopWidth =
    scoreStaffWidth(
      loopUnits,
      0,
      undefined,
      openingClef,
      openingBarline,
      keySignatureFifths,
      timeSignature,
      RUNNING_SCORE_HORIZONTAL_SPACING_SCALE,
    ) * RUNNING_SCORE_ENGRAVING_SCALE;
  const [loopWidth, setLoopWidth] = useState(estimatedLoopWidth);
  const loopDuration = Math.max(RUNNING_SCORE_MINIMUM_LOOP_SECONDS, loopWidth / pixelsPerSecond);
  const handleLayoutWidthChange = useCallback(
    (layoutWidth: number) => setLoopWidth(layoutWidth * RUNNING_SCORE_ENGRAVING_SCALE),
    [],
  );
  useEffect(() => setLoopWidth(estimatedLoopWidth), [estimatedLoopWidth]);
  const codaUnits = units.slice(-Math.min(8, units.length));
  const scrollDelay =
    units.length === 0
      ? RUNNING_SCORE_STAFF_REVEAL_MS
      : RUNNING_SCORE_NOTATION_DELAY_MS +
        RUNNING_SCORE_UNIT_REVEAL_MS +
        RUNNING_SCORE_PHRASE_HOLD_MS;
  const scoreStyle = {
    ...style,
    "--score-loop-duration": `${loopDuration}s`,
    "--score-scroll-delay": `${scrollDelay}ms`,
    "--score-note-reveal-delay": `${RUNNING_SCORE_NOTATION_DELAY_MS}ms`,
  } as CSSProperties;

  return (
    <div
      className={cn("running-score", `is-${state}`, `is-${tempo}`, className)}
      role="img"
      aria-label={label}
      data-score-loop-repetitions={loopRepetitions}
      data-score-loop-units={loopUnits.length}
      style={scoreStyle}
      {...props}
    >
      {state === "complete" ? (
        <div className="running-score-coda">
          <ScoreStaff
            units={codaUnits}
            edgePadding={0}
            ending="final"
            openingBarline={openingBarline}
            openingClef={openingClef}
            horizontalSpacingScale={RUNNING_SCORE_HORIZONTAL_SPACING_SCALE}
            {...(keySignatureFifths === undefined ? {} : { keySignatureFifths })}
            {...(timeSignature === undefined ? {} : { timeSignature })}
            scale={RUNNING_SCORE_ENGRAVING_SCALE}
            trimTrailingSpace
            aria-hidden="true"
          />
        </div>
      ) : (
        <div className="running-score-track" aria-hidden="true">
          <ScoreStaff
            units={loopUnits}
            edgePadding={0}
            ending="final"
            openingBarline={openingBarline}
            openingClef={openingClef}
            horizontalSpacingScale={RUNNING_SCORE_HORIZONTAL_SPACING_SCALE}
            {...(keySignatureFifths === undefined ? {} : { keySignatureFifths })}
            {...(timeSignature === undefined ? {} : { timeSignature })}
            scale={RUNNING_SCORE_ENGRAVING_SCALE}
            trimTrailingSpace
            onLayoutWidthChange={handleLayoutWidthChange}
            reveal
          />
          <ScoreStaff
            units={loopUnits}
            edgePadding={0}
            ending="final"
            openingBarline={openingBarline}
            openingClef={openingClef}
            horizontalSpacingScale={RUNNING_SCORE_HORIZONTAL_SPACING_SCALE}
            {...(keySignatureFifths === undefined ? {} : { keySignatureFifths })}
            {...(timeSignature === undefined ? {} : { timeSignature })}
            scale={RUNNING_SCORE_ENGRAVING_SCALE}
            trimTrailingSpace
            onLayoutWidthChange={handleLayoutWidthChange}
            reveal
          />
        </div>
      )}
    </div>
  );
}

export function ExecutionScoreCard({
  title,
  stageLabel,
  stageDetail,
  stageDetailPrefix,
  stageActivity,
  detailMode = "static",
  elapsedLabel,
  metrics,
  scoreLabel,
  units,
  state = "running",
  tempo = "moderato",
  playbackBpm,
  openingBarline = "double",
  openingClef = "treble",
  keySignatureFifths,
  timeSignature,
  showLoader = state === "running" || state === "handoff",
  className,
  ...props
}: ExecutionScoreCardProps) {
  const t = useUiText();
  title ??= t("Tenso is working on");

  const showPausedMarker = state === "paused";
  const showStageMarker = showLoader || showPausedMarker;

  return (
    <Panel
      title={title}
      icon={<Workflow aria-hidden="true" />}
      className={cn(
        "execution-progress-panel",
        "execution-score-card",
        `is-score-${state}`,
        className,
      )}
      {...props}
    >
      <div className="execution-progress-body">
        <div
          className={cn(
            "execution-progress-step",
            "execution-score-stage",
            `is-${state}`,
            showLoader && "has-loader",
            showStageMarker && "has-marker",
          )}
        >
          {showStageMarker ? (
            <span
              className={cn(
                "execution-progress-marker",
                showPausedMarker ? "is-pending" : "is-running",
              )}
              aria-hidden="true"
            >
              {showPausedMarker ? <TriangleAlert /> : <LoaderCircle />}
            </span>
          ) : null}
          <span className="execution-progress-step-content">
            <span className="execution-progress-step-title">
              <span className="execution-progress-step-label">{stageLabel}</span>
              {elapsedLabel === undefined ? null : (
                <span className="execution-progress-step-elapsed"> ({elapsedLabel})</span>
              )}
            </span>
            {stageDetail === undefined && stageDetailPrefix === undefined ? null : (
              <span className="execution-progress-step-detail">
                {stageDetailPrefix === undefined ? null : (
                  <span className="execution-progress-step-detail-prefix">{stageDetailPrefix}</span>
                )}
                {stageDetailPrefix === undefined || stageDetail === undefined ? null : (
                  <span className="execution-progress-step-detail-separator" aria-hidden="true">
                    {" · "}
                  </span>
                )}
                {stageDetail === undefined ? null : (
                  <span
                    className={cn(detailMode === "live" && "execution-score-live-detail")}
                    key={detailMode === "live" ? stageDetail : undefined}
                    {...(detailMode === "live"
                      ? { "aria-atomic": true, "aria-live": "polite" as const }
                      : {})}
                  >
                    {stageDetail}
                  </span>
                )}
              </span>
            )}
            {stageActivity === undefined ? null : (
              <span className="execution-progress-step-activity">{stageActivity}</span>
            )}
            {metrics === undefined || metrics.length === 0 ? null : (
              <span className="execution-progress-step-metrics">
                {metrics.map((metric) => (
                  <span className="execution-progress-step-metric" key={metric}>
                    {metric}
                  </span>
                ))}
              </span>
            )}
          </span>
        </div>
        <RunningScore
          units={units}
          state={state}
          tempo={tempo}
          {...(playbackBpm === undefined ? {} : { playbackBpm })}
          openingBarline={openingBarline}
          openingClef={openingClef}
          {...(keySignatureFifths === undefined ? {} : { keySignatureFifths })}
          {...(timeSignature === undefined ? {} : { timeSignature })}
          label={scoreLabel}
          className="execution-score-staff"
        />
      </div>
    </Panel>
  );
}
