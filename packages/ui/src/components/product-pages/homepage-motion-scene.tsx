import { useUiText } from "../failure-notice.js";
import { MousePointer2 } from "lucide-react";
import type { CSSProperties } from "react";

import {
  cameraAt,
  easeInOutCubic,
  FILM_TIMINGS,
  filmOpacityAt,
  progressBetween,
} from "./homepage-motion-timeline.js";
import {
  ArtifactScene,
  ChatScene,
  ExecutionScene,
  SceneSidebar,
  ScratchpadScene,
  type HomepageMotionAssets,
} from "./homepage-motion-scene-elements.js";

export type MotionSceneProps = {
  time: number;
  assets: HomepageMotionAssets;
};

type CursorFrame = {
  visible: boolean;
  x: number;
  y: number;
  clickPulse: number;
};

function interpolate(from: number, to: number, progress: number): number {
  return from + (to - from) * progress;
}

function cursorTravel(
  time: number,
  start: number,
  end: number,
  from: { x: number; y: number },
  to: { x: number; y: number },
): { x: number; y: number } {
  const travel = progressBetween(time, start, end, easeInOutCubic);
  return {
    x: interpolate(from.x, to.x, travel),
    y: interpolate(from.y, to.y, travel),
  };
}

function clickPulse(time: number, start: number, end: number): number {
  if (time < start || time > end) return 0;
  return Math.sin(Math.PI * ((time - start) / (end - start)));
}

function cursorAt(time: number): CursorFrame {
  if (time >= FILM_TIMINGS.runCursorStart && time < 18.92) {
    const point = cursorTravel(
      time,
      FILM_TIMINGS.runCursorStart,
      FILM_TIMINGS.runCursorArrive,
      { x: 86, y: 76 },
      { x: 94.25, y: 94.2 },
    );
    return {
      visible: true,
      x: point.x,
      y: point.y,
      clickPulse: clickPulse(time, FILM_TIMINGS.runClickStart, FILM_TIMINGS.runEnd),
    };
  }

  if (time >= 31 && time < 33.45) {
    const point = cursorTravel(time, 31, 32.22, { x: 50, y: 58 }, { x: 4, y: 22.85 });
    return {
      visible: true,
      x: point.x,
      y: point.y,
      clickPulse: clickPulse(time, 32.28, 32.6),
    };
  }

  return { visible: false, x: 50, y: 50, clickPulse: 0 };
}

export function HomepageMotionScene({ time, assets }: MotionSceneProps) {
  const t = useUiText();

  const camera = cameraAt(time);
  const cursor = cursorAt(time);
  const filmOpacity = filmOpacityAt(time);
  const openingFade = progressBetween(time, 0.08, 1.05, easeInOutCubic);
  const sceneStyle = {
    opacity: filmOpacity,
    visibility: filmOpacity <= 0.001 ? "hidden" : "visible",
  } as CSSProperties;
  const stageStyle = {
    opacity: openingFade,
    transform: `translate(50%, 50%) scale(${camera.scale}) translate(${
      -camera.centerX * 100
    }%, ${-camera.centerY * 100}%)`,
  } as CSSProperties;

  return (
    <div
      className="motion-scene"
      role="img"
      aria-label={t(
        "Tenso workflow animation from team discussion to a generated ceramics storefront",
      )}
      style={sceneStyle}
    >
      <div className="motion-stage" style={stageStyle}>
        <SceneSidebar time={time} assets={assets} />
        <div className="scene-workspace-layer">
          <ChatScene time={time} assets={assets} />
          <ScratchpadScene time={time} />
          <ExecutionScene time={time} scoreSrc={assets.scoreSrc} />
        </div>
        <ArtifactScene time={time} />
        <span
          className={`scene-cursor ${cursor.visible ? "is-visible" : ""}`}
          style={
            {
              left: `${cursor.x}%`,
              top: `${cursor.y}%`,
              "--click-pulse": cursor.clickPulse,
            } as CSSProperties
          }
          aria-hidden="true"
        >
          <MousePointer2 />
          <i />
        </span>
      </div>
    </div>
  );
}
