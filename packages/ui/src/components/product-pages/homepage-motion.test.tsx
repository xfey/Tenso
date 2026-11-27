// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HomepageMotionPlayer, type HomepageMotionAssets } from "./homepage-motion.js";

const assets: HomepageMotionAssets = {
  logoSrc: "/logo.png",
  tuttiAvatarSrc: "/tutti.png",
  scoreSrc: "/score.svg",
  humanAvatars: {
    fey: "/fey.svg",
    avery: "/avery.svg",
    jun: "/jun.svg",
  },
};

function setMotionAvailable(matches: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({
      matches,
      media: "",
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

describe("HomepageMotionPlayer", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
  });

  afterEach(() => {
    container.remove();
    vi.restoreAllMocks();
  });

  it("plays once and reports completion once at the end of the film", () => {
    setMotionAvailable(true);
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      const frameId = nextFrameId++;
      frames.set(frameId, callback);
      return frameId;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((frameId) => {
      frames.delete(frameId);
    });
    const onComplete = vi.fn();
    const root = createRoot(container);

    act(() => {
      root.render(<HomepageMotionPlayer assets={assets} onComplete={onComplete} />);
    });
    expect(container.querySelector(".homepage-motion-frame")).not.toBeNull();
    const firstFrame = frames.get(1);
    expect(firstFrame).toBeDefined();

    act(() => firstFrame?.(1_000));
    const finalFrame = frames.get(2);
    expect(finalFrame).toBeDefined();
    act(() => finalFrame?.(41_700));
    act(() => finalFrame?.(42_000));

    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(frames.has(3)).toBe(false);

    act(() => root.unmount());
  });

  it("does not mount the scene or schedule playback outside the media gate", () => {
    setMotionAvailable(false);
    const requestFrame = vi.spyOn(window, "requestAnimationFrame");
    const root = createRoot(container);

    act(() => {
      root.render(<HomepageMotionPlayer assets={assets} onComplete={() => undefined} />);
    });

    expect(container.querySelector(".homepage-motion-frame")).toBeNull();
    expect(requestFrame).not.toHaveBeenCalled();

    act(() => root.unmount());
  });

  it("cancels pending playback on unmount and restarts a new mount from zero", () => {
    setMotionAvailable(true);
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      const frameId = nextFrameId++;
      frames.set(frameId, callback);
      return frameId;
    });
    const cancelFrame = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((frameId) => {
      frames.delete(frameId);
    });
    const onComplete = vi.fn();
    const firstRoot = createRoot(container);

    act(() => {
      firstRoot.render(<HomepageMotionPlayer assets={assets} onComplete={onComplete} />);
    });
    expect(frames.get(1)).toBeDefined();
    act(() => firstRoot.unmount());
    expect(cancelFrame).toHaveBeenCalledWith(1);

    const secondContainer = document.createElement("div");
    document.body.append(secondContainer);
    const secondRoot = createRoot(secondContainer);
    act(() => {
      secondRoot.render(<HomepageMotionPlayer assets={assets} onComplete={onComplete} />);
    });
    const restartedFirstFrame = frames.get(2);
    expect(restartedFirstFrame).toBeDefined();
    act(() => restartedFirstFrame?.(5_000));
    expect(onComplete).not.toHaveBeenCalled();
    const restartedFinalFrame = frames.get(3);
    act(() => restartedFinalFrame?.(45_700));
    expect(onComplete).toHaveBeenCalledTimes(1);

    act(() => secondRoot.unmount());
    secondContainer.remove();
  });
});
