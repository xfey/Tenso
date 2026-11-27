import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  DotPager,
  ExecutionScoreCard,
  RUNNING_SCORE_MINIMUM_LOOP_SECONDS,
  RunningScore,
  ScoreStaff,
  scoreStaffWidth,
  scoreNotationStudies,
  scoreThemes,
  type ScoreUnit,
} from "./index.js";

const sampleUnits: readonly ScoreUnit[] = [
  {
    id: "phrase-1",
    symbols: [
      { kind: "note", pitches: [{ staffStep: 2 }], duration: "eighth" },
      { kind: "note", pitches: [{ staffStep: 3 }], duration: "eighth" },
      { kind: "note", pitches: [{ staffStep: 4 }], duration: "eighth" },
    ],
    beam: true,
    label: "Accepted context",
  },
  {
    id: "phrase-2",
    symbols: [
      {
        kind: "note",
        pitches: [{ staffStep: 6, alteration: 1, displayAccidental: "sharp" }],
        duration: "quarter",
      },
    ],
    barAfter: "single",
    label: "Implementation",
  },
];

describe("score language components", () => {
  it("keeps a bounded DotPager viewport while the controlled page moves", () => {
    const middleMarkup = renderToStaticMarkup(
      <DotPager pageCount={18} currentPage={9} maxVisible={7} onPageChange={() => undefined} />,
    );
    const finalMarkup = renderToStaticMarkup(
      <DotPager pageCount={18} currentPage={17} maxVisible={7} onPageChange={() => undefined} />,
    );

    expect(middleMarkup).toContain("--dot-pager-visible-count:7");
    expect(middleMarkup).toContain("--dot-pager-window-start:6");
    expect(middleMarkup.match(/dot-pager-page/g)).toHaveLength(18);
    expect(middleMarkup).toContain('aria-current="page"');
    expect(middleMarkup.match(/aria-hidden="true" tabindex="-1"/g)).toHaveLength(11);
    expect(finalMarkup).toContain("--dot-pager-window-start:11");
    expect(finalMarkup).toContain('aria-label="Next page" disabled=""');
  });

  it("declares one engraving host with stable interaction metadata", () => {
    const markup = renderToStaticMarkup(
      <ScoreStaff
        units={sampleUnits}
        ending="final"
        activeUnitId="phrase-2"
        openingBarline="double"
        openingClef="treble"
        onUnitSelect={() => undefined}
      />,
    );

    expect(markup).toContain("score-staff");
    expect(markup).toContain("score-staff-engraving");
    expect(markup).toContain("data-score-width=");
  });

  it("can extend staff lines to a wider viewport without stretching note spacing", () => {
    const markup = renderToStaticMarkup(
      <ScoreStaff units={sampleUnits.slice(0, 1)} edgePadding={0} minimumWidth={720} />,
    );

    expect(markup).toContain('data-score-width="720"');
    expect(markup).toContain("width:720px");
    expect(scoreStaffWidth(sampleUnits.slice(0, 1), 0)).toBeLessThan(720);
  });

  it("separates engraving coordinates from compact presentation dimensions", () => {
    const markup = renderToStaticMarkup(
      <ScoreStaff units={sampleUnits.slice(0, 1)} edgePadding={0} minimumWidth={720} scale={0.5} />,
    );

    expect(markup).toContain('data-score-width="1440"');
    expect(markup).toContain('data-score-scale="0.5"');
    expect(markup).toContain("width:720px");
    expect(markup).toContain("height:56px");
  });

  it("can preserve horizontal rhythm while using compact glyph dimensions", () => {
    const markup = renderToStaticMarkup(
      <ScoreStaff
        units={sampleUnits.slice(0, 1)}
        edgePadding={0}
        horizontalSpacingScale={2}
        scale={0.5}
      />,
    );

    expect(markup).toContain('data-score-width="104"');
    expect(markup).toContain('data-score-horizontal-spacing-scale="2"');
    expect(markup).toContain("width:52px");
    expect(markup).toContain("height:56px");
  });

  it("keeps structured studies for the standard engraving coverage", () => {
    const units = scoreNotationStudies.flatMap((study) => study.units);
    const symbolKinds = new Set(units.flatMap((unit) => unit.symbols.map((symbol) => symbol.kind)));

    expect(symbolKinds).toEqual(
      new Set([
        "note",
        "rest",
        "clef",
        "key-signature",
        "time-signature",
        "dynamic",
        "hairpin",
        "text",
      ]),
    );
    expect(units.some((unit) => unit.beam)).toBe(true);
    expect(units.some((unit) => unit.tuplet)).toBe(true);
    expect(units.some((unit) => unit.slur)).toBe(true);
  });

  it("loads attributed, checked-in public-domain melodies as bounded score input", () => {
    expect(scoreThemes.map((theme) => theme.id)).toEqual([
      "beethoven-ode-to-joy",
      "brahms-wiegenlied",
      "petzold-minuet-in-g",
      "schubert-standchen",
      "schubert-an-die-musik",
      "schubert-der-lindenbaum",
      "schubert-du-bist-die-ruh",
      "schumann-mondnacht",
      "beethoven-7-allegretto",
      "greensleeves",
      "auld-lang-syne",
      "bach-air",
    ]);

    for (const theme of scoreThemes) {
      expect(["Mutopia Project", "OpenScore Lieder Corpus"]).toContain(theme.source.provider);
      expect(["Public Domain", "CC0 1.0"]).toContain(theme.source.license);
      expect(theme.source.landingPageUrl).toMatch(/^https:\/\//u);
      expect(theme.source.url).toMatch(/^https:\/\//u);
      expect(["MIDI", "MusicXML"]).toContain(theme.source.format);
      expect(theme.source.downloadSha256).toMatch(/^[a-f0-9]{64}$/u);
      expect(theme.source.retrievedOn).toBe("2026-07-31");
      expect(theme.source.part.length).toBeGreaterThan(0);
      expect(theme.source.selection).toMatch(/^(beats|measures) /u);
      expect(theme.units.length).toBeGreaterThanOrEqual(40);
      expect(theme.units.length).toBeLessThanOrEqual(110);
      expect(theme.units.every((unit) => unit.symbols.length <= 3)).toBe(true);
      expect(
        theme.units.every((unit) =>
          unit.symbols.every(
            (symbol) =>
              ((symbol.kind !== "note" && symbol.kind !== "rest") ||
                symbol.duration !== "thirty-second") &&
              (symbol.kind !== "note" || symbol.pitches.length === 1),
          ),
        ),
      ).toBe(true);
      expect(theme.clef).toBe("treble");
    }

    expect(new Set(scoreThemes.map((theme) => theme.source.provider))).toEqual(
      new Set(["Mutopia Project", "OpenScore Lieder Corpus"]),
    );
  });

  it("expands every checked-in running theme well beyond its source excerpt", () => {
    for (const theme of scoreThemes) {
      const markup = renderToStaticMarkup(
        <RunningScore
          units={theme.units}
          playbackBpm={theme.tempo}
          openingClef={theme.clef}
          keySignatureFifths={theme.keySignatureFifths}
          timeSignature={theme.meter}
          label={`${theme.shortName} running score`}
        />,
      );
      const loopDuration = Number(
        /--score-loop-duration:([\d.]+)s/u.exec(markup)?.[1] ?? Number.NaN,
      );
      const loopUnits = Number(/data-score-loop-units="([\d]+)"/u.exec(markup)?.[1] ?? Number.NaN);

      expect(loopDuration).toBeGreaterThanOrEqual(RUNNING_SCORE_MINIMUM_LOOP_SECONDS);
      expect(loopUnits).toBeGreaterThan(theme.units.length);
    }
  });

  it("reveals two real score copies before scrolling and keeps them mounted while paused", () => {
    const runningMarkup = renderToStaticMarkup(
      <RunningScore units={sampleUnits} label="Running score" />,
    );
    const pausedMarkup = renderToStaticMarkup(
      <RunningScore units={sampleUnits} state="paused" label="Paused score" />,
    );
    const completeMarkup = renderToStaticMarkup(
      <RunningScore units={sampleUnits} state="complete" label="Completed score" />,
    );

    expect(runningMarkup.match(/class="score-staff(?: |")/g)).toHaveLength(2);
    expect(runningMarkup.match(/score-staff is-revealing/g)).toHaveLength(2);
    expect(runningMarkup).toContain("height:82px");
    expect(runningMarkup).toContain("data-score-scale=");
    expect(runningMarkup).toContain("running-score-track");
    expect(runningMarkup).toContain("--score-scroll-delay:");
    expect(runningMarkup).toContain("data-score-loop-repetitions=");
    expect(runningMarkup).toContain("data-score-loop-units=");
    const loopDuration = Number(
      /--score-loop-duration:([\d.]+)s/u.exec(runningMarkup)?.[1] ?? Number.NaN,
    );
    const loopUnits = Number(
      /data-score-loop-units="([\d]+)"/u.exec(runningMarkup)?.[1] ?? Number.NaN,
    );
    expect(loopDuration).toBeGreaterThanOrEqual(RUNNING_SCORE_MINIMUM_LOOP_SECONDS);
    expect(loopUnits).toBeGreaterThan(sampleUnits.length);
    expect(pausedMarkup).toContain("running-score is-paused");
    expect(pausedMarkup).toContain("running-score-track");
    expect(pausedMarkup.match(/class="score-staff(?: |")/g)).toHaveLength(2);
    expect(completeMarkup.match(/class="score-staff(?: |")/g)).toHaveLength(1);
    expect(completeMarkup).toContain("running-score-coda");
    expect(completeMarkup).toContain("score-staff-engraving");
  });

  it("uses score BPM to pace a minimum-length movement after the shared phrase reveal", () => {
    const longUnits = Array.from(
      { length: 20 },
      (_, index): ScoreUnit => ({
        ...(sampleUnits[index % sampleUnits.length] as ScoreUnit),
        id: `paced-phrase-${index}`,
      }),
    );
    const largoMarkup = renderToStaticMarkup(
      <RunningScore units={longUnits} playbackBpm={52} label="Largo score" />,
    );
    const allegroMarkup = renderToStaticMarkup(
      <RunningScore units={longUnits} playbackBpm={132} label="Allegro score" />,
    );
    const largoDuration = Number(
      /--score-loop-duration:([\d.]+)s/u.exec(largoMarkup)?.[1] ?? Number.NaN,
    );
    const allegroDuration = Number(
      /--score-loop-duration:([\d.]+)s/u.exec(allegroMarkup)?.[1] ?? Number.NaN,
    );
    const largoRepetitions = Number(
      /data-score-loop-repetitions="([\d]+)"/u.exec(largoMarkup)?.[1] ?? Number.NaN,
    );
    const allegroRepetitions = Number(
      /data-score-loop-repetitions="([\d]+)"/u.exec(allegroMarkup)?.[1] ?? Number.NaN,
    );

    expect(largoMarkup).toContain("--score-note-reveal-delay:420ms");
    expect(allegroMarkup).toContain("--score-note-reveal-delay:420ms");
    expect(largoMarkup).not.toContain("--score-note-reveal-step");
    expect(allegroMarkup).not.toContain("--score-note-reveal-step");
    expect(largoDuration).toBeGreaterThanOrEqual(RUNNING_SCORE_MINIMUM_LOOP_SECONDS);
    expect(allegroDuration).toBeGreaterThanOrEqual(RUNNING_SCORE_MINIMUM_LOOP_SECONDS);
    expect(allegroRepetitions).toBeGreaterThan(largoRepetitions);
  });

  it("composes a title-only execution card around the current stage and score", () => {
    const runningMarkup = renderToStaticMarkup(
      <ExecutionScoreCard
        stageLabel="Implementing with Codex"
        stageDetail="Editing project files"
        stageDetailPrefix="166k tokens"
        stageActivity="Thinking for 12s"
        detailMode="live"
        elapsedLabel="12m18s"
        scoreLabel="Running score"
        units={sampleUnits}
      />,
    );
    const completeMarkup = renderToStaticMarkup(
      <ExecutionScoreCard
        stageLabel="Task completed"
        scoreLabel="Completed score"
        state="complete"
        units={sampleUnits}
      />,
    );
    const handoffMarkup = renderToStaticMarkup(
      <ExecutionScoreCard
        stageLabel="Loading the next movement…"
        scoreLabel="Loading the next movement score"
        state="handoff"
        units={sampleUnits}
      />,
    );
    const pausedMarkup = renderToStaticMarkup(
      <ExecutionScoreCard
        stageLabel="Needs input"
        stageDetail="Answer the active clarification to continue."
        scoreLabel="Paused score"
        state="paused"
        units={sampleUnits}
      />,
    );

    expect(runningMarkup).toContain("Tenso is working on");
    expect(runningMarkup).toContain("Implementing with Codex");
    expect(runningMarkup).toContain("Editing project files");
    expect(runningMarkup).toContain("execution-progress-step-detail-prefix");
    expect(runningMarkup).toContain(" · ");
    expect(runningMarkup).toContain("execution-score-live-detail");
    expect(runningMarkup).toContain('aria-live="polite"');
    expect(runningMarkup).toContain("execution-progress-step-elapsed");
    expect(runningMarkup).toContain("(12m18s)");
    expect(runningMarkup).toContain("166k tokens");
    expect(runningMarkup).toContain("execution-progress-step-activity");
    expect(runningMarkup).toContain("Thinking for 12s");
    expect(runningMarkup).not.toContain("Next:");
    expect(runningMarkup).toContain("lucide-loader-circle");
    expect(completeMarkup).toContain("Task completed");
    expect(completeMarkup).not.toContain("lucide-loader-circle");
    expect(completeMarkup).not.toContain("lucide-check");
    expect(handoffMarkup).toContain("is-score-handoff");
    expect(handoffMarkup).toContain("Loading the next movement…");
    expect(handoffMarkup).toContain("running-score is-handoff");
    expect(pausedMarkup).toContain("is-score-paused");
    expect(pausedMarkup).toContain("running-score is-paused");
    expect(pausedMarkup).toContain("lucide-triangle-alert");
    expect(pausedMarkup).not.toContain("lucide-loader-circle");
  });
});
