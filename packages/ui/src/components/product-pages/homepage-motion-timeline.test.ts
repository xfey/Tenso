import { describe, expect, it } from "vitest";

import {
  artifactScrollAt,
  cameraAt,
  executionStageAt,
  FILM_DURATION_SECONDS,
  FILM_TIMINGS,
  filmOpacityAt,
} from "./homepage-motion-timeline.js";

describe("homepage motion timeline", () => {
  it("moves from the chat close-up to the full workspace without overshooting", () => {
    expect(cameraAt(0)).toEqual({ centerX: 0.325, centerY: 0.25, scale: 1.62 });
    expect(cameraAt(FILM_TIMINGS.fullWorkspace)).toEqual({
      centerX: 0.5,
      centerY: 0.5,
      scale: 1,
    });
    expect(cameraAt(FILM_DURATION_SECONDS)).toEqual({
      centerX: 0.5,
      centerY: 0.5,
      scale: 1,
    });
  });

  it("keeps execution stages aligned with their named timeline boundaries", () => {
    expect(executionStageAt(FILM_TIMINGS.runEnd).id).toBe("prepare");
    expect(executionStageAt(FILM_TIMINGS.executionPrepareEnd).id).toBe("implement");
    expect(executionStageAt(FILM_TIMINGS.executionImplementEnd).id).toBe("validate");
    expect(executionStageAt(FILM_TIMINGS.executionValidateEnd).id).toBe("update");
    expect(executionStageAt(FILM_TIMINGS.executionComplete)).toEqual({
      id: "complete",
      label: "Task completed",
    });
  });

  it("finishes artifact scrolling before the final hold and then fades out", () => {
    expect(artifactScrollAt(FILM_TIMINGS.artifactScroll - 0.1)).toBe(0);
    expect(artifactScrollAt(FILM_TIMINGS.artifactScrollEnd)).toBe(1);
    expect(filmOpacityAt(FILM_TIMINGS.finalHoldEnd - 0.1)).toBe(1);
    expect(filmOpacityAt(FILM_DURATION_SECONDS)).toBe(0);
  });
});
