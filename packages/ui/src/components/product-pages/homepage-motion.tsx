import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type CSSProperties,
} from "react";

import { cn } from "../../utils/index.js";
import type { HomepageMotionAssets } from "./homepage-motion-scene-elements.js";
import { FILM_DURATION_SECONDS } from "./homepage-motion-timeline.js";

const MASTER_WIDTH = 1500;
const MASTER_HEIGHT = 1000;
const DEFAULT_IDLE_SECONDS = 2.5;
export const HOMEPAGE_MOTION_MEDIA_QUERY =
  "(min-width: 980px) and (prefers-reduced-motion: no-preference)";
const LazyHomepageMotionScene = lazy(async () => {
  const scene = await import("./homepage-motion-scene.js");
  return { default: scene.HomepageMotionScene };
});

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window === "undefined" || typeof window.matchMedia !== "function"
      ? true
      : window.matchMedia(query).matches,
  );

  useEffect(() => {
    if (typeof window.matchMedia !== "function") {
      return undefined;
    }
    const mediaQuery = window.matchMedia(query);
    const update = () => setMatches(mediaQuery.matches);
    update();
    mediaQuery.addEventListener("change", update);
    return () => mediaQuery.removeEventListener("change", update);
  }, [query]);

  return matches;
}

export function useHomepageMotionAvailable(): boolean {
  return useMediaQuery(HOMEPAGE_MOTION_MEDIA_QUERY);
}

function useLoopingPlayhead(enabled: boolean, idleSeconds: number) {
  const [playhead, setPlayhead] = useState({ elapsed: 0, cycle: 0 });
  const lastFrameRef = useRef<number | null>(null);
  const cycleDuration = FILM_DURATION_SECONDS + idleSeconds;

  useEffect(() => {
    if (!enabled) {
      lastFrameRef.current = null;
      return undefined;
    }

    let frameId = 0;
    const tick = (now: number) => {
      const previous = lastFrameRef.current ?? now;
      lastFrameRef.current = now;
      const delta = Math.min(0.1, (now - previous) / 1000);
      setPlayhead((current) => {
        const nextElapsed = current.elapsed + delta;
        if (nextElapsed < cycleDuration) {
          return { ...current, elapsed: nextElapsed };
        }
        return {
          elapsed: nextElapsed % cycleDuration,
          cycle: current.cycle + 1,
        };
      });
      frameId = window.requestAnimationFrame(tick);
    };

    frameId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frameId);
  }, [cycleDuration, enabled]);

  return {
    cycle: playhead.cycle,
    time: Math.min(playhead.elapsed, FILM_DURATION_SECONDS),
  };
}

function useSinglePlayhead(enabled: boolean, onComplete: () => void): number {
  const [time, setTime] = useState(0);
  const onCompleteRef = useRef(onComplete);
  const completedRef = useRef(false);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    setTime(0);
    completedRef.current = false;
    if (!enabled) {
      return undefined;
    }

    let frameId = 0;
    let startedAt: number | null = null;
    const tick = (now: number) => {
      startedAt ??= now;
      const nextTime = Math.min((now - startedAt) / 1000, FILM_DURATION_SECONDS);
      setTime(nextTime);
      if (nextTime >= FILM_DURATION_SECONDS) {
        if (!completedRef.current) {
          completedRef.current = true;
          onCompleteRef.current();
        }
        return;
      }
      frameId = window.requestAnimationFrame(tick);
    };

    frameId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frameId);
  }, [enabled]);

  return time;
}

function useHomepageMotionFrame(enabled: boolean) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [masterScale, setMasterScale] = useState(0);

  useLayoutEffect(() => {
    if (!enabled) return undefined;
    const frame = frameRef.current;
    if (frame === null) return undefined;

    const measure = () => {
      const bounds = frame.getBoundingClientRect();
      const scale = Math.min(bounds.width / MASTER_WIDTH, bounds.height / MASTER_HEIGHT);
      setMasterScale(Number.isFinite(scale) ? scale : 0);
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      return undefined;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [enabled]);

  return { frameRef, masterScale };
}

type HomepageMotionFrameProps = Omit<ComponentPropsWithoutRef<"div">, "children"> & {
  assets: HomepageMotionAssets;
  enabled: boolean;
  sceneKey?: number;
  time: number;
};

function HomepageMotionFrame({
  assets,
  enabled,
  sceneKey,
  time,
  className,
  ...props
}: HomepageMotionFrameProps) {
  const { frameRef, masterScale } = useHomepageMotionFrame(enabled);

  if (!enabled) return null;

  return (
    <div ref={frameRef} className={cn("homepage-motion-frame", className)} {...props}>
      <div
        className="homepage-motion-master"
        style={{ "--homepage-motion-scale": masterScale } as CSSProperties}
      >
        <Suspense fallback={null}>
          <LazyHomepageMotionScene key={sceneKey} time={time} assets={assets} />
        </Suspense>
      </div>
    </div>
  );
}

export type HomepageMotionProps = Omit<ComponentPropsWithoutRef<"div">, "children"> & {
  assets: HomepageMotionAssets;
  idleSeconds?: number;
};

export function HomepageMotion({
  assets,
  idleSeconds = DEFAULT_IDLE_SECONDS,
  className,
  ...props
}: HomepageMotionProps) {
  const enabled = useHomepageMotionAvailable();
  const playhead = useLoopingPlayhead(enabled, Math.max(0, idleSeconds));

  return (
    <HomepageMotionFrame
      {...props}
      assets={assets}
      enabled={enabled}
      sceneKey={playhead.cycle}
      time={playhead.time}
      className={className}
    />
  );
}

export type HomepageMotionPlayerProps = Omit<ComponentPropsWithoutRef<"div">, "children"> & {
  assets: HomepageMotionAssets;
  onComplete: () => void;
};

export function HomepageMotionPlayer({
  assets,
  onComplete,
  className,
  ...props
}: HomepageMotionPlayerProps) {
  const enabled = useHomepageMotionAvailable();
  const stableOnComplete = useCallback(() => onComplete(), [onComplete]);
  const time = useSinglePlayhead(enabled, stableOnComplete);

  return (
    <HomepageMotionFrame
      {...props}
      assets={assets}
      enabled={enabled}
      time={time}
      className={className}
    />
  );
}

export type { HomepageMotionAssets } from "./homepage-motion-scene-elements.js";
