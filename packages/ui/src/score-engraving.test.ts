// @vitest-environment happy-dom

import { beforeAll, describe, expect, it } from "vitest";
import { Element as VexElement } from "vexflow/bravura";

import { engraveScore, scoreEngravingWidth } from "./components/score-engraving.js";
import type { ScoreUnit } from "./components/score-notation.js";
import { scoreNotationStudies, scoreThemes } from "./components/score-themes.js";

function textMetrics(text: string): TextMetrics {
  const width = text.length * 8;
  return {
    width,
    actualBoundingBoxAscent: 10,
    actualBoundingBoxDescent: 3,
    actualBoundingBoxLeft: 0,
    actualBoundingBoxRight: width,
    fontBoundingBoxAscent: 10,
    fontBoundingBoxDescent: 3,
    alphabeticBaseline: 0,
    emHeightAscent: 10,
    emHeightDescent: 3,
    hangingBaseline: 0,
    ideographicBaseline: 0,
  };
}

beforeAll(() => {
  VexElement.setTextMeasurementCanvas({
    getContext: () => ({
      font: "",
      measureText: textMetrics,
    }),
  } as unknown as HTMLCanvasElement);
});

describe("VexFlow score engraving", () => {
  it("renders Bravura notation and addressable Tenso units", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const units = scoreNotationStudies.flatMap((study) => study.units);

    await engraveScore(host, {
      units,
      ending: "final",
      edgePadding: 20,
      intrinsicWidth: 1_900,
      width: 1_900,
      trimTrailingSpace: false,
      openingBarline: "double",
      openingClef: "treble",
      keySignatureFifths: -1,
      timeSignature: [4, 4],
      interactive: true,
    });

    expect(host.querySelector(".score-staff-svg")).not.toBeNull();
    expect(host.querySelector<SVGSVGElement>(".score-staff-svg")?.style.width).toBe("100%");
    expect(host.querySelector<SVGSVGElement>(".score-staff-svg")?.style.height).toBe("100%");
    expect(host.querySelectorAll(".vf-stavenote").length).toBeGreaterThan(20);
    expect(host.querySelectorAll(".vf-beam").length).toBeGreaterThan(0);
    expect(host.querySelector("[data-score-unit-id='rhythm:clef']")).not.toBeNull();
    expect(host.querySelector("[data-score-unit-id='pitch:key']")).not.toBeNull();
    expect(host.querySelector("[data-score-unit-id='rhythm:time']")).not.toBeNull();
    expect(host.querySelectorAll("[data-score-unit-hitbox]")).toHaveLength(units.length);
    expect(host.querySelector("[data-score-unit-id='pitch:accidentals'] path")).not.toBeNull();

    host.remove();
  });

  it("engraves the longest checked-in theme without truncating its units", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const theme = scoreThemes.reduce((longest, candidate) =>
      candidate.units.length > longest.units.length ? candidate : longest,
    );
    const intrinsicWidth = scoreEngravingWidth({
      units: theme.units,
      openingBarline: "double",
      openingClef: theme.clef,
      keySignatureFifths: theme.keySignatureFifths,
      timeSignature: theme.meter,
    });

    await engraveScore(host, {
      units: theme.units,
      ending: "none",
      edgePadding: 20,
      intrinsicWidth,
      width: intrinsicWidth,
      trimTrailingSpace: false,
      openingBarline: "double",
      openingClef: theme.clef,
      keySignatureFifths: theme.keySignatureFifths,
      timeSignature: theme.meter,
      interactive: false,
    });

    expect(theme.units.length).toBeGreaterThanOrEqual(80);
    expect(host.querySelectorAll("[data-score-unit-hitbox]")).toHaveLength(theme.units.length);
    expect(host.querySelector(`[data-score-unit-id='${theme.units.at(-1)?.id}']`)).not.toBeNull();

    host.remove();
  });

  it("inherits the score color for ledger lines above and below the stave", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const units: ScoreUnit[] = [
      {
        id: "ledger:high",
        symbols: [{ kind: "note", duration: "quarter", pitches: [{ staffStep: 12 }] }],
      },
      {
        id: "ledger:low",
        symbols: [{ kind: "note", duration: "quarter", pitches: [{ staffStep: -10 }] }],
      },
    ];

    await engraveScore(host, {
      units,
      ending: "none",
      edgePadding: 20,
      intrinsicWidth: 180,
      width: 180,
      trimTrailingSpace: false,
      openingClef: "treble",
      interactive: false,
    });

    const ledgerLines = host.querySelectorAll<SVGPathElement>(
      ".vf-stavenote[stroke='currentColor'] > path[stroke-width='2']",
    );
    expect(ledgerLines.length).toBeGreaterThanOrEqual(2);
    expect(host.querySelector(".vf-stavenote path[stroke='#444']")).toBeNull();

    host.remove();
  });

  it("fits a repeating score to its intended content width without clipping notation", async () => {
    const units: ScoreUnit[] = [
      {
        id: "repeat:first",
        symbols: [{ kind: "note", duration: "whole", pitches: [{ staffStep: 0 }] }],
      },
      {
        id: "repeat:last",
        symbols: [{ kind: "note", duration: "whole", pitches: [{ staffStep: 2 }] }],
      },
    ];
    const fullHost = document.createElement("div");
    const trimmedHost = document.createElement("div");
    document.body.append(fullHost, trimmedHost);

    const fullWidth = await engraveScore(fullHost, {
      units,
      ending: "none",
      edgePadding: 0,
      intrinsicWidth: 1_000,
      width: 1_000,
      trimTrailingSpace: false,
      openingClef: "treble",
      interactive: false,
    });
    const trimmedWidth = await engraveScore(trimmedHost, {
      units,
      ending: "none",
      edgePadding: 0,
      intrinsicWidth: 1_000,
      width: 1_000,
      trimTrailingSpace: true,
      openingClef: "treble",
      interactive: false,
    });

    expect(fullWidth).toBe(1_000);
    expect(trimmedWidth).toBeLessThanOrEqual(1_020);
    expect(trimmedHost.querySelector("[data-score-unit-id='repeat:last']")).not.toBeNull();
    expect(trimmedHost.querySelector("svg")?.getAttribute("viewBox")).toBe(
      `0 0 ${trimmedWidth} 112`,
    );

    fullHost.remove();
    trimmedHost.remove();
  });

  it("keeps a stave final bar inside a trimmed repeating staff", async () => {
    const plainHost = document.createElement("div");
    const finalHost = document.createElement("div");
    document.body.append(plainHost, finalHost);
    const plainUnits: ScoreUnit[] = [
      {
        id: "loop:first",
        symbols: [{ kind: "note", duration: "quarter", pitches: [{ staffStep: 0 }] }],
      },
      {
        id: "loop:last",
        symbols: [{ kind: "note", duration: "quarter", pitches: [{ staffStep: 2 }] }],
      },
    ];
    const intrinsicWidth = scoreEngravingWidth({
      units: plainUnits,
      edgePadding: 0,
      openingClef: "treble",
    });

    const plainWidth = await engraveScore(plainHost, {
      units: plainUnits,
      ending: "none",
      edgePadding: 0,
      intrinsicWidth,
      width: intrinsicWidth,
      trimTrailingSpace: true,
      openingClef: "treble",
      interactive: false,
    });
    const finalWidth = await engraveScore(finalHost, {
      units: plainUnits,
      ending: "final",
      edgePadding: 0,
      intrinsicWidth,
      width: intrinsicWidth,
      trimTrailingSpace: true,
      openingClef: "treble",
      interactive: false,
    });

    expect(finalHost.querySelector('.vf-stavebarline rect[width="3"]')).not.toBeNull();
    expect(plainHost.querySelector('.vf-stavebarline rect[width="3"]')).toBeNull();
    expect(finalWidth).toBeGreaterThanOrEqual(plainWidth);
    expect(finalWidth).toBe(intrinsicWidth);
    expect(finalHost.querySelector("svg")?.getAttribute("viewBox")).toBe(`0 0 ${finalWidth} 112`);

    plainHost.remove();
    finalHost.remove();
  });
});
