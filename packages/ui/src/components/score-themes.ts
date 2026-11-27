import type {
  ScoreAccidental,
  ScoreBarline,
  ScoreClef,
  ScoreDuration,
  ScorePitch,
  ScoreSymbol,
  ScoreUnit,
} from "./score.js";

import auldLangSyneInput from "../data/scores/auld-lang-syne.json" with { type: "json" };
import bachAirInput from "../data/scores/bach-air-bwv-1068.json" with { type: "json" };
import beethoven7AllegrettoInput from "../data/scores/beethoven-7-allegretto.json" with { type: "json" };
import beethovenOdeToJoyInput from "../data/scores/beethoven-ode-to-joy.json" with { type: "json" };
import brahmsWiegenliedInput from "../data/scores/brahms-wiegenlied.json" with { type: "json" };
import greensleevesInput from "../data/scores/greensleeves.json" with { type: "json" };
import petzoldMinuetInput from "../data/scores/petzold-minuet-in-g.json" with { type: "json" };
import schubertAnDieMusikInput from "../data/scores/schubert-an-die-musik.json" with { type: "json" };
import schubertDerLindenbaumInput from "../data/scores/schubert-der-lindenbaum.json" with { type: "json" };
import schubertDuBistDieRuhInput from "../data/scores/schubert-du-bist-die-ruh.json" with { type: "json" };
import schubertStandchenInput from "../data/scores/schubert-standchen.json" with { type: "json" };
import schumannMondnachtInput from "../data/scores/schumann-mondnacht.json" with { type: "json" };

export type ScoreThemeId =
  | "auld-lang-syne"
  | "bach-air"
  | "beethoven-7-allegretto"
  | "beethoven-ode-to-joy"
  | "brahms-wiegenlied"
  | "greensleeves"
  | "petzold-minuet-in-g"
  | "schubert-an-die-musik"
  | "schubert-der-lindenbaum"
  | "schubert-du-bist-die-ruh"
  | "schubert-standchen"
  | "schumann-mondnacht";

export type ScoreThemeSource = {
  provider: "Mutopia Project" | "OpenScore Lieder Corpus";
  license: "Public Domain" | "CC0 1.0";
  landingPageUrl: string;
  url: string;
  format: "MIDI" | "MusicXML";
  downloadSha256: string;
  retrievedOn: string;
  sourceFile: string;
  part: string;
  selection: string;
  transposeSemitones: number;
};

export type ScoreTheme = {
  id: ScoreThemeId;
  shortName: string;
  composer: string;
  work: string;
  movement: string;
  tempo: number;
  meter: readonly [number, number];
  clef: ScoreClef;
  keySignatureFifths: number;
  source: ScoreThemeSource;
  units: readonly ScoreUnit[];
};

export type ScoreNotationStudy = {
  id: "rhythm" | "pitch-expression" | "structure";
  title: string;
  description: string;
  units: readonly ScoreUnit[];
};

type ScoreThemeInputSymbol =
  | {
      kind: "note";
      pitches: Array<{
        name: string;
        displayAccidental?: ScoreAccidental;
      }>;
      duration: ScoreDuration;
      dots?: 1 | 2;
      grace?: boolean;
    }
  | {
      kind: "rest";
      duration: ScoreDuration;
      dots?: 1 | 2;
    };

type ScoreThemeInput = {
  schemaVersion: 3;
  id: ScoreThemeId;
  shortName: string;
  composer: string;
  work: string;
  movement: string;
  tempo: number;
  meter: [number, number];
  clef: ScoreClef;
  keySignatureFifths: number;
  source: ScoreThemeSource;
  units: Array<{
    measure: number;
    symbols: ScoreThemeInputSymbol[];
    beam?: boolean;
    barAfter?: ScoreBarline;
  }>;
};

const LETTER_STEP: Record<string, number> = {
  C: 0,
  D: 1,
  E: 2,
  F: 3,
  G: 4,
  A: 5,
  B: 6,
};

const E4_DIATONIC_INDEX = 4 * 7 + 2;

function pitchFromName(input: { name: string; displayAccidental?: ScoreAccidental }): ScorePitch {
  const match = /^([A-G])(bb|##|#|b|n)?(\d)$/u.exec(input.name);
  if (match === null) throw new Error(`Unsupported score pitch: ${input.name}`);
  const letter = match[1] ?? "C";
  const accidentalValue = match[2] ?? "";
  const octave = Number(match[3] ?? "4");
  const accidental: ScoreAccidental | undefined =
    accidentalValue === "bb"
      ? "double-flat"
      : accidentalValue === "b"
        ? "flat"
        : accidentalValue === "n"
          ? "natural"
          : accidentalValue === "#"
            ? "sharp"
            : accidentalValue === "##"
              ? "double-sharp"
              : undefined;
  return {
    staffStep: octave * 7 + (LETTER_STEP[letter] ?? 0) - E4_DIATONIC_INDEX,
    alteration:
      accidental === "double-flat"
        ? -2
        : accidental === "flat"
          ? -1
          : accidental === "sharp"
            ? 1
            : accidental === "double-sharp"
              ? 2
              : 0,
    ...(input.displayAccidental === undefined
      ? {}
      : { displayAccidental: input.displayAccidental }),
  };
}

function scoreSymbolFromInput(symbol: ScoreThemeInputSymbol): ScoreSymbol {
  if (symbol.kind === "rest") {
    return {
      kind: "rest",
      duration: symbol.duration,
      ...(symbol.dots === undefined ? {} : { dots: symbol.dots }),
    };
  }
  return {
    kind: "note",
    pitches: symbol.pitches.map(pitchFromName),
    duration: symbol.duration,
    ...(symbol.dots === undefined ? {} : { dots: symbol.dots }),
    ...(symbol.grace === undefined ? {} : { grace: symbol.grace }),
  };
}

function scoreThemeFromInput(input: ScoreThemeInput): ScoreTheme {
  if (input.schemaVersion !== 3) {
    throw new Error(`Unsupported score source schema: ${String(input.schemaVersion)}`);
  }
  return {
    id: input.id,
    shortName: input.shortName,
    composer: input.composer,
    work: input.work,
    movement: input.movement,
    tempo: input.tempo,
    meter: input.meter,
    clef: input.clef,
    keySignatureFifths: input.keySignatureFifths,
    source: input.source,
    units: input.units.map((unit, index) => ({
      id: `${input.id}:${index + 1}`,
      symbols: unit.symbols.map(scoreSymbolFromInput),
      width: Math.max(40, 18 + unit.symbols.length * 14),
      label: `Measure ${unit.measure}, phrase ${index + 1}`,
      ...(unit.beam === undefined ? {} : { beam: unit.beam }),
      ...(unit.barAfter === undefined ? {} : { barAfter: unit.barAfter }),
    })),
  };
}

const scoreThemeInputs = [
  beethovenOdeToJoyInput,
  brahmsWiegenliedInput,
  petzoldMinuetInput,
  schubertStandchenInput,
  schubertAnDieMusikInput,
  schubertDerLindenbaumInput,
  schubertDuBistDieRuhInput,
  schumannMondnachtInput,
  beethoven7AllegrettoInput,
  greensleevesInput,
  auldLangSyneInput,
  bachAirInput,
] as unknown as readonly ScoreThemeInput[];

/**
 * Bounded presentation inputs generated from public-domain or CC0 melody sources.
 * Browser code consumes the checked-in JSON and never downloads or parses source notation.
 */
export const scoreThemes: readonly ScoreTheme[] = scoreThemeInputs.map(scoreThemeFromInput);

export function scoreThemeById(themeId: ScoreTheme["id"]): ScoreTheme {
  const theme = scoreThemes.find((candidate) => candidate.id === themeId);
  if (theme === undefined) throw new Error(`Unknown score theme: ${themeId}`);
  return theme;
}

export const scoreNotationStudies: readonly ScoreNotationStudy[] = [
  {
    id: "rhythm",
    title: "Notes and rests",
    description: "Whole through thirty-second values, dots, mixed beams, and matching rests.",
    units: [
      { id: "rhythm:clef", width: 42, symbols: [{ kind: "clef", clef: "treble" }] },
      {
        id: "rhythm:time",
        width: 36,
        symbols: [{ kind: "time-signature", beats: 4, beatType: 4 }],
      },
      {
        id: "rhythm:whole",
        symbols: [{ kind: "note", pitches: [{ staffStep: 0 }], duration: "whole" }],
      },
      {
        id: "rhythm:half",
        symbols: [{ kind: "note", pitches: [{ staffStep: 1 }], duration: "half", dots: 1 }],
      },
      {
        id: "rhythm:quarter",
        symbols: [{ kind: "note", pitches: [{ staffStep: 2 }], duration: "quarter" }],
      },
      {
        id: "rhythm:flag",
        symbols: [
          { kind: "note", pitches: [{ staffStep: 3 }], duration: "thirty-second", dots: 1 },
        ],
      },
      {
        id: "rhythm:beam",
        width: 86,
        beam: true,
        symbols: [
          { kind: "note", pitches: [{ staffStep: 3 }], duration: "eighth" },
          { kind: "note", pitches: [{ staffStep: 4 }], duration: "sixteenth" },
          { kind: "note", pitches: [{ staffStep: 5 }], duration: "thirty-second" },
          { kind: "note", pitches: [{ staffStep: 4 }], duration: "eighth", dots: 1 },
        ],
        barAfter: "double",
      },
      ...(["whole", "half", "quarter", "eighth", "sixteenth", "thirty-second"] as const).map(
        (duration, index): ScoreUnit => ({
          id: `rhythm:rest:${duration}`,
          symbols: [{ kind: "rest", duration, ...(index === 3 ? { dots: 1 } : {}) }],
          ...(duration === "thirty-second" ? { barAfter: "final" } : {}),
        }),
      ),
    ],
  },
  {
    id: "pitch-expression",
    title: "Pitch and expression",
    description: "Key signatures, chords, accidentals, ties, slurs, and common articulations.",
    units: [
      { id: "pitch:clef", width: 42, symbols: [{ kind: "clef", clef: "treble" }] },
      {
        id: "pitch:key",
        width: 52,
        symbols: [{ kind: "key-signature", fifths: -3, clef: "treble" }],
      },
      {
        id: "pitch:chord",
        width: 58,
        symbols: [
          {
            kind: "note",
            pitches: [{ staffStep: 0 }, { staffStep: 2 }, { staffStep: 4 }],
            duration: "half",
            dots: 1,
          },
        ],
      },
      {
        id: "pitch:accidentals",
        width: 104,
        symbols: [
          {
            kind: "note",
            pitches: [{ staffStep: 1, alteration: -2, displayAccidental: "double-flat" }],
            duration: "quarter",
          },
          {
            kind: "note",
            pitches: [{ staffStep: 3, alteration: -1, displayAccidental: "flat" }],
            duration: "quarter",
          },
          {
            kind: "note",
            pitches: [{ staffStep: 5, alteration: 0, displayAccidental: "natural" }],
            duration: "quarter",
          },
          {
            kind: "note",
            pitches: [{ staffStep: 7, alteration: 1, displayAccidental: "sharp" }],
            duration: "quarter",
          },
          {
            kind: "note",
            pitches: [{ staffStep: 9, alteration: 2, displayAccidental: "double-sharp" }],
            duration: "quarter",
          },
        ],
      },
      {
        id: "pitch:tie",
        width: 64,
        symbols: [
          { kind: "note", pitches: [{ staffStep: 4 }], duration: "quarter", tieToNext: true },
          { kind: "note", pitches: [{ staffStep: 4 }], duration: "quarter" },
        ],
      },
      {
        id: "pitch:slur",
        width: 76,
        slur: true,
        symbols: [
          { kind: "note", pitches: [{ staffStep: 2 }], duration: "eighth" },
          { kind: "note", pitches: [{ staffStep: 4 }], duration: "eighth" },
          { kind: "note", pitches: [{ staffStep: 6 }], duration: "eighth" },
        ],
      },
      {
        id: "pitch:articulation",
        width: 104,
        symbols: (["staccato", "tenuto", "accent", "marcato", "fermata"] as const).map(
          (articulation, index) => ({
            kind: "note" as const,
            pitches: [{ staffStep: 2 + (index % 3) * 2 }],
            duration: "quarter" as const,
            articulations: [articulation],
          }),
        ),
        barAfter: "final",
      },
    ],
  },
  {
    id: "structure",
    title: "Structure and direction",
    description: "Clefs, meter, grace notes, tuplets, dynamics, hairpins, and repeat barlines.",
    units: [
      { id: "structure:bass", width: 42, symbols: [{ kind: "clef", clef: "bass" }] },
      { id: "structure:alto", width: 42, symbols: [{ kind: "clef", clef: "alto" }] },
      { id: "structure:treble", width: 42, symbols: [{ kind: "clef", clef: "treble" }] },
      {
        id: "structure:key",
        width: 44,
        symbols: [{ kind: "key-signature", fifths: 2, clef: "treble" }],
      },
      {
        id: "structure:cut",
        width: 38,
        symbols: [{ kind: "time-signature", symbol: "cut" }],
        barAfter: "repeat-start",
      },
      {
        id: "structure:tempo",
        width: 74,
        symbols: [{ kind: "text", text: "Allegretto", placement: "above" }],
      },
      {
        id: "structure:grace",
        width: 64,
        beam: true,
        symbols: [
          { kind: "note", pitches: [{ staffStep: 3 }], duration: "sixteenth", grace: true },
          { kind: "note", pitches: [{ staffStep: 4 }], duration: "sixteenth", grace: true },
          { kind: "note", pitches: [{ staffStep: 5 }], duration: "quarter" },
        ],
      },
      {
        id: "structure:triplet",
        width: 72,
        beam: true,
        tuplet: 3,
        symbols: [
          { kind: "note", pitches: [{ staffStep: 5 }], duration: "eighth" },
          { kind: "note", pitches: [{ staffStep: 6 }], duration: "eighth" },
          { kind: "note", pitches: [{ staffStep: 7 }], duration: "eighth" },
        ],
      },
      { id: "structure:p", width: 38, symbols: [{ kind: "dynamic", value: "p" }] },
      {
        id: "structure:crescendo",
        width: 54,
        symbols: [{ kind: "hairpin", direction: "crescendo" }],
      },
      { id: "structure:f", width: 38, symbols: [{ kind: "dynamic", value: "f" }] },
      {
        id: "structure:repeat",
        symbols: [
          {
            kind: "note",
            pitches: [{ staffStep: 4 }],
            duration: "half",
            articulations: ["fermata"],
          },
        ],
        barAfter: "repeat-end",
      },
    ],
  },
] as const;
