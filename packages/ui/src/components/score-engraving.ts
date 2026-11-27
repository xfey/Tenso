import type {
  Element as VexElement,
  GraceNote,
  Note,
  Stave,
  StaveNote,
  Tickable,
} from "vexflow/bravura";
import type * as VexFlowBravura from "vexflow/bravura";

import type {
  ScoreAccidental,
  ScoreArticulation,
  ScoreBarline,
  ScoreClef,
  ScoreEnding,
  ScoreNoteSymbol,
  ScorePitch,
  ScoreStemDirection,
  ScoreSymbol,
  ScoreUnit,
} from "./score-notation.js";
import {
  SCORE_DEFAULT_EDGE_PADDING,
  SCORE_DEFAULT_UNIT_SPACING,
  SCORE_STAFF_HEIGHT,
} from "./score-notation.js";

type ScoreWidthOptions = {
  units: readonly ScoreUnit[];
  edgePadding?: number;
  horizontalSpacingScale?: number;
  unitSpacing?: number;
  openingClef?: ScoreClef | undefined;
  openingBarline?: "single" | "double" | undefined;
  keySignatureFifths?: number | undefined;
  timeSignature?: readonly [number, number] | undefined;
};

type EngraveScoreOptions = {
  units: readonly ScoreUnit[];
  ending: ScoreEnding;
  edgePadding: number;
  intrinsicWidth: number;
  width: number;
  trimTrailingSpace: boolean;
  openingClef?: ScoreClef | undefined;
  openingBarline?: "single" | "double" | undefined;
  keySignatureFifths?: number | undefined;
  timeSignature?: readonly [number, number] | undefined;
  interactive: boolean;
  unitAriaLabel?: ((unit: ScoreUnit, index: number) => string) | undefined;
  signal?: AbortSignal | undefined;
};

type UnitElements = {
  unit: ScoreUnit;
  index: number;
  tickables: Tickable[];
  contentTickables: Tickable[];
  notes: StaveNote[];
  elements: VexElement[];
};

type DeferredElement = VexElement & { draw(): unknown };
type VexFlowModule = typeof VexFlowBravura;

let loadedVexFlow: VexFlowModule | undefined;
let vexFlowLoadPromise: Promise<VexFlowModule> | undefined;

function vexFlow(): VexFlowModule {
  if (loadedVexFlow === undefined) throw new Error("VexFlow has not been loaded");
  return loadedVexFlow;
}

function loadVexFlow(): Promise<VexFlowModule> {
  if (loadedVexFlow !== undefined) {
    return Promise.resolve(loadedVexFlow);
  }

  vexFlowLoadPromise ??= import("vexflow/bravura")
    .then(async (module) => {
      if (typeof document !== "undefined" && document.fonts !== undefined) {
        await Promise.allSettled([
          document.fonts.load("30pt Bravura"),
          document.fonts.load("30pt Academico"),
          document.fonts.load("bold 30pt Academico"),
        ]);
      }

      module.VexFlow.setFonts("Bravura", "Academico");
      loadedVexFlow = module;
      return module;
    })
    .catch((error: unknown) => {
      vexFlowLoadPromise = undefined;
      throw error;
    });
  return vexFlowLoadPromise;
}

const LEADING_BARLINE_WIDTH = 12;
const LEADING_CLEF_WIDTH = 42;
const LEADING_KEY_BASE_WIDTH = 10;
const LEADING_KEY_ACCIDENTAL_WIDTH = 8;
const LEADING_TIME_WIDTH = 30;
const TRAILING_CONTENT_PADDING = 18;
const LETTERS = ["c", "d", "e", "f", "g", "a", "b"] as const;
const E4_DIATONIC_INDEX = 4 * 7 + 2;

const DURATION_CODES = {
  whole: "w",
  half: "h",
  quarter: "q",
  eighth: "8",
  sixteenth: "16",
  "thirty-second": "32",
} as const;

const ACCIDENTAL_CODES: Record<ScoreAccidental, string> = {
  "double-flat": "bb",
  flat: "b",
  natural: "n",
  sharp: "#",
  "double-sharp": "##",
};

const ALTERATION_CODES = {
  [-2]: "bb",
  [-1]: "b",
  [0]: "",
  [1]: "#",
  [2]: "##",
} as const;

const ARTICULATION_CODES: Record<ScoreArticulation, string> = {
  staccato: "a.",
  tenuto: "a-",
  accent: "a>",
  marcato: "a^",
  fermata: "a@a",
};

const KEY_SIGNATURES = [
  "Cb",
  "Gb",
  "Db",
  "Ab",
  "Eb",
  "Bb",
  "F",
  "C",
  "G",
  "D",
  "A",
  "E",
  "B",
  "F#",
  "C#",
] as const;

function boundedFifths(fifths: number | undefined): number {
  return Math.max(-7, Math.min(7, Math.trunc(fifths ?? 0)));
}

export function keySignatureName(fifths: number | undefined): string {
  return KEY_SIGNATURES[boundedFifths(fifths) + 7] ?? "C";
}

function leadingWidth(
  options: Omit<ScoreWidthOptions, "units" | "edgePadding" | "unitSpacing">,
): number {
  return (
    (options.openingBarline === undefined ? 0 : LEADING_BARLINE_WIDTH) +
    (options.openingClef === undefined ? 0 : LEADING_CLEF_WIDTH) +
    (options.keySignatureFifths === undefined
      ? 0
      : LEADING_KEY_BASE_WIDTH +
        Math.abs(boundedFifths(options.keySignatureFifths)) * LEADING_KEY_ACCIDENTAL_WIDTH) +
    (options.timeSignature === undefined ? 0 : LEADING_TIME_WIDTH)
  );
}

export function scoreEngravingWidth({
  units,
  edgePadding = SCORE_DEFAULT_EDGE_PADDING,
  horizontalSpacingScale = 1,
  unitSpacing = SCORE_DEFAULT_UNIT_SPACING,
  openingClef,
  openingBarline,
  keySignatureFifths,
  timeSignature,
}: ScoreWidthOptions): number {
  const spacingScale =
    Number.isFinite(horizontalSpacingScale) && horizontalSpacingScale > 0
      ? horizontalSpacingScale
      : 1;
  const notationWidth = units.reduce(
    (total, unit) => total + (unit.width ?? unitSpacing) * spacingScale,
    0,
  );
  const prefixWidth = leadingWidth({
    openingClef,
    openingBarline,
    keySignatureFifths,
    timeSignature,
  });
  return Math.max(
    edgePadding * 2 + prefixWidth + unitSpacing * spacingScale,
    edgePadding * 2 + prefixWidth + notationWidth,
  );
}

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

function pitchKey(pitch: ScorePitch): string {
  const diatonicIndex = E4_DIATONIC_INDEX + Math.trunc(pitch.staffStep);
  const letter = LETTERS[positiveModulo(diatonicIndex, LETTERS.length)] ?? "c";
  const octave = Math.floor(diatonicIndex / LETTERS.length);
  return `${letter}${ALTERATION_CODES[pitch.alteration ?? 0]}/${octave}`;
}

function stemDirection(direction: ScoreStemDirection | undefined): number | undefined {
  if (direction === "up") return vexFlow().Stem.UP;
  if (direction === "down") return vexFlow().Stem.DOWN;
  return undefined;
}

function addDots(note: Note, dots: 1 | 2 | undefined): void {
  for (let index = 0; index < (dots ?? 0); index += 1) {
    vexFlow().Dot.buildAndAttach([note], { all: true });
  }
}

function styleElement(element: VexElement, unitId: string): void {
  element.addClass("score-unit-mark");
  element.setGroupStyle({ fillStyle: "currentColor", strokeStyle: "currentColor" });
  element.setAttribute(
    "id",
    `score-${unitId.replace(/[^a-zA-Z0-9_-]/gu, "-")}-${element.getAttribute("id")}`,
  );
}

function noteFromSymbol(symbol: ScoreNoteSymbol, clef: ScoreClef): StaveNote {
  const direction = stemDirection(symbol.stemDirection);
  const note = new (vexFlow().StaveNote)({
    keys: symbol.pitches.map(pitchKey),
    duration: DURATION_CODES[symbol.duration],
    dots: symbol.dots ?? 0,
    autoStem: symbol.stemDirection === undefined || symbol.stemDirection === "auto",
    clef,
    ...(direction === undefined ? {} : { stemDirection: direction }),
  });
  addDots(note, symbol.dots);
  symbol.pitches.forEach((pitch, index) => {
    if (pitch.displayAccidental !== undefined) {
      note.addModifier(
        new (vexFlow().Accidental)(ACCIDENTAL_CODES[pitch.displayAccidental]),
        index,
      );
    }
  });
  symbol.articulations?.forEach((articulation) => {
    note.addModifier(
      new (vexFlow().Articulation)(ARTICULATION_CODES[articulation]).setPosition(
        vexFlow().Modifier.Position.ABOVE,
      ),
      0,
    );
  });
  return note;
}

function graceNoteFromSymbol(symbol: ScoreNoteSymbol, clef: ScoreClef): GraceNote {
  const note = new (vexFlow().GraceNote)({
    keys: symbol.pitches.map(pitchKey),
    duration: DURATION_CODES[symbol.duration],
    dots: symbol.dots ?? 0,
    clef,
    slash: true,
  });
  addDots(note, symbol.dots);
  symbol.pitches.forEach((pitch, index) => {
    if (pitch.displayAccidental !== undefined) {
      note.addModifier(
        new (vexFlow().Accidental)(ACCIDENTAL_CODES[pitch.displayAccidental]),
        index,
      );
    }
  });
  return note;
}

function barlineType(barline: ScoreBarline): number {
  if (barline === "double") return vexFlow().Barline.type.DOUBLE;
  if (barline === "final") return vexFlow().Barline.type.END;
  if (barline === "repeat-start") return vexFlow().Barline.type.REPEAT_BEGIN;
  if (barline === "repeat-end") return vexFlow().Barline.type.REPEAT_END;
  return vexFlow().Barline.type.SINGLE;
}

function symbolTickable(symbol: Exclude<ScoreSymbol, ScoreNoteSymbol>, clef: ScoreClef): Tickable {
  if (symbol.kind === "rest") {
    const rest = new (vexFlow().StaveNote)({
      keys: [clef === "bass" ? "d/3" : "b/4"],
      duration: DURATION_CODES[symbol.duration],
      dots: symbol.dots ?? 0,
      type: "r",
      clef,
    });
    addDots(rest, symbol.dots);
    return rest;
  }
  if (symbol.kind === "clef") return new (vexFlow().ClefNote)(symbol.clef, "small");
  if (symbol.kind === "key-signature") {
    return new (vexFlow().KeySigNote)(keySignatureName(symbol.fifths));
  }
  if (symbol.kind === "time-signature") {
    return new (vexFlow().TimeSigNote)(
      symbol.symbol === "common"
        ? "C"
        : symbol.symbol === "cut"
          ? "C|"
          : `${symbol.beats ?? 4}/${symbol.beatType ?? 4}`,
    );
  }
  if (symbol.kind === "dynamic") {
    return new (vexFlow().TextDynamics)({ duration: "q", text: symbol.value, line: 9 }).setLine(9);
  }
  if (symbol.kind === "text") {
    return new (vexFlow().TextNote)({ duration: "q", text: symbol.text }).setLine(
      symbol.placement === "below" ? 9 : -1,
    );
  }
  return new (vexFlow().GhostNote)("q");
}

function createUnits(units: readonly ScoreUnit[], initialClef: ScoreClef): UnitElements[] {
  let clef = initialClef;
  return units.map((unit, index) => {
    const tickables: Tickable[] = [];
    const notes: StaveNote[] = [];
    const elements: VexElement[] = [];
    const pendingGraceNotes: GraceNote[] = [];

    unit.symbols.forEach((symbol) => {
      if (symbol.kind === "note" && symbol.grace === true) {
        const graceNote = graceNoteFromSymbol(symbol, clef);
        pendingGraceNotes.push(graceNote);
        elements.push(graceNote);
        return;
      }

      const tickable =
        symbol.kind === "note" ? noteFromSymbol(symbol, clef) : symbolTickable(symbol, clef);
      if (pendingGraceNotes.length > 0 && tickable instanceof vexFlow().StaveNote) {
        tickable.addModifier(new (vexFlow().GraceNoteGroup)(pendingGraceNotes, false), 0);
        pendingGraceNotes.length = 0;
      }
      tickables.push(tickable);
      elements.push(tickable);
      if (tickable instanceof vexFlow().StaveNote && !tickable.isRest()) notes.push(tickable);
      if (symbol.kind === "clef") clef = symbol.clef;
    });

    if (tickables.length === 0) {
      const spacer = new (vexFlow().GhostNote)("q");
      tickables.push(spacer);
      elements.push(spacer);
    }
    const contentTickables = [...tickables];
    if (unit.barAfter !== undefined) {
      const bar = new (vexFlow().BarNote)(barlineType(unit.barAfter));
      tickables.push(bar);
      elements.push(bar);
    }
    elements.forEach((element) => styleElement(element, unit.id));
    return { unit, index, tickables, contentTickables, notes, elements };
  });
}

function openingBarlineType(openingBarline: "single" | "double" | undefined): number {
  if (openingBarline === "double") return vexFlow().Barline.type.DOUBLE;
  if (openingBarline === "single") return vexFlow().Barline.type.SINGLE;
  return vexFlow().Barline.type.NONE;
}

function endingBarlineType(ending: ScoreEnding): number {
  if (ending === "final") return vexFlow().Barline.type.END;
  if (ending === "bar") return vexFlow().Barline.type.SINGLE;
  return vexFlow().Barline.type.NONE;
}

function firstDrawableNote(unit: UnitElements): StaveNote | undefined {
  return unit.notes[0];
}

function deferredElements(units: UnitElements[]): DeferredElement[] {
  const deferred: DeferredElement[] = [];
  const allNotes = units.flatMap((unit) => unit.notes);

  units.forEach((unit) => {
    if (unit.unit.beam === true && unit.notes.length > 1) {
      const beam = new (vexFlow().Beam)(unit.notes, true);
      styleElement(beam, unit.unit.id);
      unit.elements.push(beam);
      deferred.push(beam);
    }
    if (unit.unit.tuplet !== undefined && unit.notes.length > 1) {
      const tuplet = new (vexFlow().Tuplet)(unit.notes, {
        numNotes: unit.unit.tuplet,
        notesOccupied: 2,
      });
      styleElement(tuplet, unit.unit.id);
      unit.elements.push(tuplet);
      deferred.push(tuplet);
    }
    if (unit.unit.slur === true && unit.notes.length > 1) {
      const curve = new (vexFlow().Curve)(unit.notes[0], unit.notes.at(-1), {
        position: vexFlow().Curve.Position.NEAR_TOP,
        positionEnd: vexFlow().Curve.Position.NEAR_TOP,
        openingDirection: "up",
      });
      styleElement(curve, unit.unit.id);
      unit.elements.push(curve);
      deferred.push(curve);
    }

    unit.unit.symbols.forEach((symbol, symbolIndex) => {
      if (symbol.kind !== "note" || symbol.tieToNext !== true) return;
      const noteIndexBefore = unit.unit.symbols
        .slice(0, symbolIndex)
        .filter((candidate) => candidate.kind === "note" && candidate.grace !== true).length;
      const note = unit.notes[noteIndexBefore];
      const globalIndex = note === undefined ? -1 : allNotes.indexOf(note);
      const next = globalIndex < 0 ? undefined : allNotes[globalIndex + 1];
      if (note === undefined) return;
      const indexes = symbol.pitches.map((_, pitchIndex) => pitchIndex);
      const tie = new (vexFlow().StaveTie)({
        firstNote: note,
        lastNote: next ?? null,
        firstIndexes: indexes,
        lastIndexes: indexes,
      });
      styleElement(tie, unit.unit.id);
      unit.elements.push(tie);
      deferred.push(tie);
    });

    unit.unit.symbols.forEach((symbol) => {
      if (symbol.kind !== "hairpin") return;
      const unitPosition = units.indexOf(unit);
      const firstNote = firstDrawableNote(units[Math.max(0, unitPosition - 1)] ?? unit);
      const lastNote = firstDrawableNote(
        units[Math.min(units.length - 1, unitPosition + 1)] ?? unit,
      );
      if (firstNote === undefined || lastNote === undefined) return;
      const hairpin = new (vexFlow().StaveHairpin)(
        { firstNote, lastNote },
        symbol.direction === "crescendo"
          ? vexFlow().StaveHairpin.type.CRESC
          : vexFlow().StaveHairpin.type.DECRESC,
      )
        .setPosition(vexFlow().Modifier.Position.BELOW)
        .setRenderOptions({
          leftShiftPx: 2,
          rightShiftPx: 2,
          height: 8,
          yShift: 2,
        });
      styleElement(hairpin, unit.unit.id);
      unit.elements.push(hairpin);
      deferred.push(hairpin);
    });
  });

  return deferred;
}

function elementSvg(element: VexElement): SVGElement | undefined {
  return element.getSVGElement();
}

function markRenderedElements(units: UnitElements[]): void {
  units.forEach((unit) => {
    unit.elements.forEach((element) => {
      const svg = elementSvg(element);
      if (svg === undefined) return;
      svg.classList.add("score-unit-mark");
      svg.dataset.scoreUnitId = unit.unit.id;
      svg.dataset.scoreUnitIndex = String(unit.index);
      svg.style.setProperty("--score-unit-index", String(unit.index));
    });
  });
}

function unitBounds(units: UnitElements[], stave: Stave, width: number, edgePadding: number) {
  const staveStart = Math.max(edgePadding, stave.getNoteStartX() - 8);
  const staveEnd = width - edgePadding;
  const anchors = units.map((unit) => {
    const first = unit.tickables[0];
    return first === undefined ? staveStart : first.getAbsoluteX();
  });
  return units.map((unit, index) => {
    const previous = anchors[index - 1];
    const current = anchors[index] ?? staveStart;
    const next = anchors[index + 1];
    const start = index === 0 ? staveStart : ((previous ?? current) + current) / 2;
    const end = next === undefined ? staveEnd : (current + next) / 2;
    return { unit, start, end: Math.max(start + 12, end) };
  });
}

function appendHitboxes(
  svg: SVGSVGElement,
  units: UnitElements[],
  stave: Stave,
  width: number,
  edgePadding: number,
  interactive: boolean,
  unitAriaLabel: EngraveScoreOptions["unitAriaLabel"],
): void {
  const layer = document.createElementNS("http://www.w3.org/2000/svg", "g");
  layer.classList.add("score-unit-hitboxes");
  unitBounds(units, stave, width, edgePadding).forEach(({ unit, start, end }) => {
    const hitbox = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    hitbox.classList.add("score-unit-hitbox");
    hitbox.dataset.scoreUnitHitbox = "";
    hitbox.dataset.scoreUnitId = unit.unit.id;
    hitbox.setAttribute("x", String(start));
    hitbox.setAttribute("y", "4");
    hitbox.setAttribute("width", String(end - start));
    hitbox.setAttribute("height", String(SCORE_STAFF_HEIGHT - 8));
    hitbox.setAttribute("rx", "4");
    if (interactive) {
      hitbox.setAttribute("role", "button");
      hitbox.setAttribute("tabindex", "0");
      hitbox.setAttribute(
        "aria-label",
        unitAriaLabel?.(unit.unit, unit.index) ?? unit.unit.label ?? `Score item ${unit.index + 1}`,
      );
    } else {
      hitbox.setAttribute("aria-hidden", "true");
    }
    layer.append(hitbox);
  });
  svg.append(layer);
}

export function applyScoreUnitState(host: HTMLElement, activeUnitId: string | undefined): void {
  host.querySelectorAll<SVGElement>("[data-score-unit-id]").forEach((element) => {
    const current = activeUnitId !== undefined && element.dataset.scoreUnitId === activeUnitId;
    element.classList.toggle("is-current", current);
    element.classList.toggle("is-muted", activeUnitId !== undefined && !current);
    if (element.matches("[data-score-unit-hitbox]")) {
      if (current) element.setAttribute("aria-current", "true");
      else element.removeAttribute("aria-current");
    }
  });
}

export async function engraveScore(
  host: HTMLDivElement,
  options: EngraveScoreOptions,
): Promise<number> {
  await loadVexFlow();
  if (options.signal?.aborted === true) return options.width;
  host.replaceChildren();
  const renderer = new (vexFlow().Renderer)(host, vexFlow().Renderer.Backends.SVG);
  renderer.resize(options.width, SCORE_STAFF_HEIGHT);
  const context = renderer.getContext();
  const svg = host.querySelector("svg");
  if (svg === null) return options.width;
  svg.classList.add("score-staff-svg");

  const stave = new (vexFlow().Stave)(
    options.edgePadding,
    0,
    options.width - options.edgePadding * 2,
  )
    .setBegBarType(openingBarlineType(options.openingBarline))
    .setEndBarType(endingBarlineType(options.ending));
  if (options.openingClef !== undefined) stave.addClef(options.openingClef);
  if (options.keySignatureFifths !== undefined) {
    stave.addKeySignature(keySignatureName(options.keySignatureFifths));
  }
  if (options.timeSignature !== undefined) {
    stave.addTimeSignature(`${options.timeSignature[0]}/${options.timeSignature[1]}`);
  }
  stave.setStyle({ strokeStyle: "var(--color-score-line)", fillStyle: "currentColor" });
  stave.setDefaultLedgerLineStyle({ strokeStyle: "currentColor", lineWidth: 2 });

  const units = createUnits(options.units, options.openingClef ?? "treble");
  const tickables = units.flatMap((unit) => unit.tickables);
  const voice = new (vexFlow().Voice)({ numBeats: 4, beatValue: 4 })
    .setMode(vexFlow().Voice.Mode.SOFT)
    .addTickables(tickables)
    .setStave(stave);
  voice.preFormat();
  const deferred = deferredElements(units);
  const contentTickables = units.flatMap((unit) => unit.contentTickables);
  const firstContentTickable = contentTickables[0];
  const lastContentTickable = contentTickables.at(-1);
  const formatter = new (vexFlow().Formatter)().joinVoices([voice]);
  const requestedNotationWidth = Math.max(
    24,
    options.intrinsicWidth - stave.getNoteStartX() - options.edgePadding,
  );
  const notationWidth = Math.max(
    requestedNotationWidth,
    formatter.preCalculateMinTotalWidth([voice]),
  );
  const layoutWidth = Math.max(
    options.width,
    Math.ceil(stave.getNoteStartX() + notationWidth + options.edgePadding),
  );
  if (layoutWidth !== options.width) {
    renderer.resize(layoutWidth, SCORE_STAFF_HEIGHT);
    stave.setWidth(layoutWidth - options.edgePadding * 2);
  }
  formatter.format([voice], notationWidth, { context, stave });

  const contentBounds = lastContentTickable?.getBoundingBox();
  let contentRight =
    contentBounds === undefined
      ? stave.getNoteStartX()
      : contentBounds.getX() + contentBounds.getW();
  const targetContentRight = options.intrinsicWidth - options.edgePadding;
  const firstContentBounds = firstContentTickable?.getBoundingBox();
  if (
    options.trimTrailingSpace &&
    firstContentBounds !== undefined &&
    contentRight > firstContentBounds.getX() &&
    contentRight + 1 < targetContentRight
  ) {
    const contentStart = firstContentBounds.getX();
    const stretch = (targetContentRight - contentStart) / (contentRight - contentStart);
    tickables.forEach((tickable) => {
      const currentX = tickable.getAbsoluteX();
      tickable.setXShift(tickable.getXShift() + (currentX - contentStart) * (stretch - 1));
    });
    contentRight = targetContentRight;
  }

  stave.setContext(context).drawWithStyle();
  voice.draw(context, stave);
  deferred.forEach((element) => element.setContext(context).draw());

  const trimmedWidth = Math.ceil(
    Math.max(stave.getNoteStartX() + 24, contentRight) +
      TRAILING_CONTENT_PADDING +
      options.edgePadding,
  );
  const renderedWidth = options.trimTrailingSpace
    ? options.ending !== "none"
      ? layoutWidth
      : Math.min(layoutWidth, trimmedWidth)
    : layoutWidth;
  renderer.resize(renderedWidth, SCORE_STAFF_HEIGHT);
  svg.style.width = "100%";
  svg.style.height = "100%";
  svg.setAttribute("viewBox", `0 0 ${renderedWidth} ${SCORE_STAFF_HEIGHT}`);
  svg.setAttribute("preserveAspectRatio", "xMinYMid meet");

  markRenderedElements(units);
  appendHitboxes(
    svg,
    units,
    stave,
    renderedWidth,
    options.edgePadding,
    options.interactive,
    options.unitAriaLabel,
  );
  return renderedWidth;
}
