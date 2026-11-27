import { englishText, type UiTranslator } from "@tutti/shared/i18n";
export const STORY_DURATION_SECONDS = 40.1;
export const EXIT_FADE_SECONDS = 0.6;
export const FILM_DURATION_SECONDS = STORY_DURATION_SECONDS + EXIT_FADE_SECONDS;

export const FILM_TIMINGS = {
  openingFadeEnd: 1.05,
  chatEnd: 7.45,
  scratchpadPanEnd: 8.8,
  scratchpadEnd: 17.8,
  runCursorStart: 17.95,
  runCursorArrive: 18.65,
  runClickStart: 18.67,
  runEnd: 18.9,
  executionPrepareEnd: 20.35,
  executionImplementEnd: 24.55,
  executionValidateEnd: 26.35,
  executionComplete: 28.15,
  executionEnd: 28.95,
  fullWorkspace: 30.95,
  artifactLive: 30.55,
  artifactClick: 32.65,
  artifactScroll: 36.1,
  artifactScrollEnd: 39.55,
  finalHoldEnd: STORY_DURATION_SECONDS,
  fadeEnd: FILM_DURATION_SECONDS,
} as const;

export type CameraFrame = {
  centerX: number;
  centerY: number;
  scale: number;
};

type CameraSegment = {
  start: number;
  end: number;
  from: CameraFrame;
  to: CameraFrame;
  linearPosition?: boolean;
};

const CHAT_OPEN: CameraFrame = { centerX: 0.325, centerY: 0.25, scale: 1.62 };
const CHAT_SETTLE: CameraFrame = { centerX: 0.325, centerY: 0.47, scale: 1.64 };
const SCRATCHPAD_TOP: CameraFrame = { centerX: 0.855, centerY: 0.23, scale: 1.72 };
const SCRATCHPAD_CONTENT: CameraFrame = { centerX: 0.855, centerY: 0.35, scale: 1.72 };
const EXECUTION_FOCUS: CameraFrame = { centerX: 0.855, centerY: 0.79, scale: 1.72 };
const FULL_WORKSPACE: CameraFrame = { centerX: 0.5, centerY: 0.5, scale: 1 };

const cameraSegments: readonly CameraSegment[] = [
  {
    start: 1.35,
    end: 5.95,
    from: CHAT_OPEN,
    to: CHAT_SETTLE,
    linearPosition: true,
  },
  {
    start: 7.45,
    end: 8.8,
    from: CHAT_SETTLE,
    to: SCRATCHPAD_TOP,
  },
  {
    start: 8.8,
    end: 14.3,
    from: SCRATCHPAD_TOP,
    to: SCRATCHPAD_CONTENT,
    linearPosition: true,
  },
  {
    start: 14.6,
    end: 17.8,
    from: SCRATCHPAD_CONTENT,
    to: EXECUTION_FOCUS,
  },
  {
    start: FILM_TIMINGS.executionEnd,
    end: FILM_TIMINGS.fullWorkspace,
    from: EXECUTION_FOCUS,
    to: FULL_WORKSPACE,
  },
];

export function clamp(value: number, minimum = 0, maximum = 1): number {
  return Math.min(maximum, Math.max(minimum, value));
}

export function easeOutCubic(value: number): number {
  return 1 - Math.pow(1 - clamp(value), 3);
}

export function easeInOutCubic(value: number): number {
  const bounded = clamp(value);
  return bounded < 0.5 ? 4 * bounded * bounded * bounded : 1 - Math.pow(-2 * bounded + 2, 3) / 2;
}

export function easeInOutQuint(value: number): number {
  const bounded = clamp(value);
  return bounded < 0.5 ? 16 * Math.pow(bounded, 5) : 1 - Math.pow(-2 * bounded + 2, 5) / 2;
}

export function progressBetween(
  time: number,
  start: number,
  end: number,
  easing: (value: number) => number = easeOutCubic,
): number {
  const span = Math.max(0.001, end - start);
  return easing(clamp((time - start) / span));
}

function interpolate(from: number, to: number, progress: number): number {
  return from + (to - from) * progress;
}

function cameraOnSegment(segment: CameraSegment, time: number): CameraFrame {
  const raw = clamp((time - segment.start) / Math.max(0.001, segment.end - segment.start));
  const travel = segment.linearPosition ? raw : easeInOutQuint(raw);
  return {
    centerX: interpolate(segment.from.centerX, segment.to.centerX, travel),
    centerY: interpolate(segment.from.centerY, segment.to.centerY, travel),
    scale: interpolate(
      segment.from.scale,
      segment.to.scale,
      segment.linearPosition ? raw : easeInOutCubic(raw),
    ),
  };
}

export function cameraAt(time: number): CameraFrame {
  if (time < cameraSegments[0]!.start) return CHAT_OPEN;

  for (const segment of cameraSegments) {
    if (time <= segment.end) {
      if (time < segment.start) return segment.from;
      return cameraOnSegment(segment, time);
    }
  }

  return FULL_WORKSPACE;
}

export type ExecutionStage = {
  id: "prepare" | "implement" | "validate" | "update" | "complete";
  label: string;
};

export function executionStageAt(time: number, t: UiTranslator = englishText): ExecutionStage {
  if (time >= FILM_TIMINGS.executionComplete) return { id: "complete", label: t("Task completed") };
  if (time >= FILM_TIMINGS.executionValidateEnd)
    return { id: "update", label: t("Synchronizing project") };
  if (time >= FILM_TIMINGS.executionImplementEnd)
    return { id: "validate", label: t("Validating result") };
  if (time >= FILM_TIMINGS.executionPrepareEnd)
    return { id: "implement", label: t("Implementing with Codex") };
  return { id: "prepare", label: t("Preparing workspace") };
}

export function artifactScrollAt(time: number): number {
  return progressBetween(
    time,
    FILM_TIMINGS.artifactScroll,
    FILM_TIMINGS.artifactScrollEnd,
    easeInOutCubic,
  );
}

export function filmOpacityAt(time: number): number {
  return 1 - progressBetween(time, STORY_DURATION_SECONDS, FILM_DURATION_SECONDS, easeInOutCubic);
}
