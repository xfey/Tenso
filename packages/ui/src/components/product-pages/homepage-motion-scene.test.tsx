import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { HomepageMotionScene } from "./homepage-motion-scene.js";

const assets = {
  humanAvatars: {
    avery: "/avery.svg",
    fey: "/fey.svg",
    jun: "/jun.svg",
  },
  logoSrc: "/logo.png",
  scoreSrc: "/score.svg",
  tuttiAvatarSrc: "/tutti.png",
};

describe("HomepageMotionScene", () => {
  it.each([
    { activeGlaze: "clay", color: "#c56f4f", time: 34.52 },
    { activeGlaze: "sage", color: "#6f9275", time: 35.15 },
    { activeGlaze: "ink", color: "#243a46", time: 35.82 },
  ])("automatically switches to the $activeGlaze glaze without a cursor", ({ time, color }) => {
    const markup = renderToStaticMarkup(<HomepageMotionScene time={time} assets={assets} />);

    expect(markup).toContain(`--ceramic-color:${color}`);
    expect(markup).not.toContain('class="scene-cursor is-visible"');
  });
});
