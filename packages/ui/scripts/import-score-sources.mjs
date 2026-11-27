import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const outputDirectory = fileURLToPath(new URL("../src/data/scores/", import.meta.url));
const minimumRuntimeScoreUnits = 40;
const maximumRuntimeScoreUnits = 110;

const sources = [
  {
    id: "beethoven-ode-to-joy",
    output: "beethoven-ode-to-joy.json",
    shortName: "Ode to Joy",
    composer: "Ludwig van Beethoven",
    work: "Symphony No. 9 in D minor, Op. 125",
    movement: "IV. Ode to Joy",
    tempo: 96,
    meter: [4, 4],
    clef: "treble",
    keySignatureFifths: 1,
    format: "midi",
    provider: "Mutopia Project",
    license: "Public Domain",
    landingPageUrl: "https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=528",
    url: "https://www.mutopiaproject.org/ftp/BeethovenLv/ode/ode.mid",
    downloadSha256: "fb1604c08c865b275b464d74e5a7c526ff1a8acccdf9853cb92f0778daaed14b",
    sourceFile: "ode.mid",
    trackIndex: 1,
    trackLabel: "soprano melody",
    startBeat: 0,
    endBeat: 128,
    accidentalPreference: "sharp",
    transposeSemitones: 0,
  },
  {
    id: "brahms-wiegenlied",
    output: "brahms-wiegenlied.json",
    shortName: "Brahms Wiegenlied",
    composer: "Johannes Brahms",
    work: "5 Lieder, Op. 49",
    movement: "No. 4. Wiegenlied",
    tempo: 76,
    meter: [3, 4],
    clef: "treble",
    keySignatureFifths: -3,
    format: "musicxml",
    provider: "OpenScore Lieder Corpus",
    license: "CC0 1.0",
    landingPageUrl: "https://musescore.com/openscore-lieder-corpus/scores/5701612",
    url: "https://raw.githubusercontent.com/OpenScore/Lieder/main/scores/Brahms,_Johannes/5_Lieder,_Op.49/4_Wiegenlied/lc5701612.mxl",
    downloadSha256: "5867b883ba1d159f234a3764a0f3f467afdd78cf6ee4698bca17d52d3a4f65db",
    archiveEntry: "score.xml",
    sourceFile: "lc5701612.mxl",
    partId: "P1",
    partLabel: "voice / P1",
    startMeasure: 1,
    endMeasure: 24,
    transposeSemitones: 0,
  },
  {
    id: "petzold-minuet-in-g",
    output: "petzold-minuet-in-g.json",
    shortName: "Minuet in G",
    composer: "Christian Petzold",
    work: "Minuet in G major, BWV Anh. 114",
    movement: "Menuet",
    tempo: 100,
    meter: [3, 4],
    clef: "treble",
    keySignatureFifths: -1,
    format: "midi",
    provider: "Mutopia Project",
    license: "Public Domain",
    landingPageUrl: "https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=258",
    url: "https://www.mutopiaproject.org/ftp/BachJS/BWVAnh114/Minuet-xpose/Minuet-xpose.mid",
    downloadSha256: "4199c2f47ca19389f89902385acfea4237f4e58d850b2ee698af2dc8e86e8557",
    sourceFile: "Minuet-xpose.mid",
    trackIndex: 1,
    trackLabel: "upper trumpet melody",
    startBeat: 0,
    endBeat: 128,
    accidentalPreference: "flat",
    transposeSemitones: -2,
  },
  {
    id: "schubert-standchen",
    output: "schubert-standchen.json",
    shortName: "Schubert Ständchen",
    composer: "Franz Schubert",
    work: "Schwanengesang, D. 957",
    movement: "No. 4. Ständchen",
    tempo: 72,
    meter: [3, 4],
    clef: "treble",
    keySignatureFifths: -1,
    format: "musicxml",
    provider: "OpenScore Lieder Corpus",
    license: "CC0 1.0",
    landingPageUrl: "https://musescore.com/openscore-lieder-corpus/scores/5004835",
    url: "https://raw.githubusercontent.com/OpenScore/Lieder/main/scores/Schubert,_Franz/Schwanengesang,_D.957/4_St%C3%A4ndchen/lc5004835.mxl",
    downloadSha256: "11f8bd4edfd11dc303d4b46d480cf110cb7015af303abf0d3848c40984c202a1",
    archiveEntry: "score.xml",
    sourceFile: "lc5004835.mxl",
    partId: "P1",
    partLabel: "voice / P1",
    startMeasure: 1,
    endMeasure: 38,
    transposeSemitones: 0,
  },
  {
    id: "schubert-an-die-musik",
    output: "schubert-an-die-musik.json",
    shortName: "An die Musik",
    composer: "Franz Schubert",
    work: "An die Musik, D. 547",
    movement: "An die Musik",
    tempo: 76,
    meter: [2, 2],
    clef: "treble",
    keySignatureFifths: 2,
    format: "musicxml",
    provider: "OpenScore Lieder Corpus",
    license: "CC0 1.0",
    landingPageUrl: "https://musescore.com/openscore-lieder-corpus/scores/6180725",
    url: "https://raw.githubusercontent.com/OpenScore/Lieder/main/scores/Schubert,_Franz/_/An_die_Musik,_D.547/lc6180725.mxl",
    downloadSha256: "4c7b0331cb2785ccbd0779be5396bb2faafef2e8a47f8e0aec96e0cb8ccd4984",
    archiveEntry: "score.xml",
    sourceFile: "lc6180725.mxl",
    partId: "P1",
    partLabel: "voice / P1",
    startMeasure: 1,
    endMeasure: 19,
    transposeSemitones: 0,
  },
  {
    id: "schubert-der-lindenbaum",
    output: "schubert-der-lindenbaum.json",
    shortName: "Der Lindenbaum",
    composer: "Franz Schubert",
    work: "Winterreise, D. 911",
    movement: "No. 5. Der Lindenbaum",
    tempo: 80,
    meter: [3, 4],
    clef: "treble",
    keySignatureFifths: 4,
    format: "musicxml",
    provider: "OpenScore Lieder Corpus",
    license: "CC0 1.0",
    landingPageUrl: "https://musescore.com/openscore-lieder-corpus/scores/5016466",
    url: "https://raw.githubusercontent.com/OpenScore/Lieder/main/scores/Schubert,_Franz/Winterreise,_D.911/5_Der_Lindenbaum/lc5016466.mxl",
    downloadSha256: "f4312876fee5664a805aeace05621015c4be0143055bd3b58f348d039420452e",
    archiveEntry: "score.xml",
    sourceFile: "lc5016466.mxl",
    partId: "P1",
    partLabel: "voice / P1",
    startMeasure: 1,
    endMeasure: 38,
    transposeSemitones: 0,
  },
  {
    id: "schubert-du-bist-die-ruh",
    output: "schubert-du-bist-die-ruh.json",
    shortName: "Du bist die Ruh",
    composer: "Franz Schubert",
    work: "Du bist die Ruh, D. 776",
    movement: "Du bist die Ruh",
    tempo: 60,
    meter: [3, 8],
    clef: "treble",
    keySignatureFifths: -3,
    format: "musicxml",
    provider: "OpenScore Lieder Corpus",
    license: "CC0 1.0",
    landingPageUrl: "https://musescore.com/openscore-lieder-corpus/scores/4919879",
    url: "https://raw.githubusercontent.com/OpenScore/Lieder/main/scores/Schubert,_Franz/Op.59/3_Du_bist_die_Ruh/lc4919879.mxl",
    downloadSha256: "65ee78acb0a26b246e4f81d6d192b83dabc9440dbe6f08512fab521d84855150",
    archiveEntry: "score.xml",
    sourceFile: "lc4919879.mxl",
    partId: "P1",
    partLabel: "voice / P1",
    startMeasure: 1,
    endMeasure: 50,
    transposeSemitones: 0,
  },
  {
    id: "schumann-mondnacht",
    output: "schumann-mondnacht.json",
    shortName: "Schumann Mondnacht",
    composer: "Robert Schumann",
    work: "Liederkreis, Op. 39",
    movement: "No. 5. Mondnacht",
    tempo: 60,
    meter: [3, 8],
    clef: "treble",
    keySignatureFifths: 4,
    format: "musicxml",
    provider: "OpenScore Lieder Corpus",
    license: "CC0 1.0",
    landingPageUrl: "https://musescore.com/openscore-lieder-corpus/scores/4987640",
    url: "https://raw.githubusercontent.com/OpenScore/Lieder/main/scores/Schumann,_Robert/Liederkreis,_Op.39/5_Mondnacht/lc4987640.mxl",
    downloadSha256: "05454fafdddaa39171e96fac68b27dcaab49e8221a2ab25f0163245b60fc83ba",
    archiveEntry: "score.xml",
    sourceFile: "lc4987640.mxl",
    partId: "P1",
    partLabel: "voice / P1",
    startMeasure: 1,
    endMeasure: 45,
    transposeSemitones: 0,
  },
  {
    id: "beethoven-7-allegretto",
    output: "beethoven-7-allegretto.json",
    shortName: "Beethoven No. 7",
    composer: "Ludwig van Beethoven",
    work: "Symphony No. 7 in A major, Op. 92",
    movement: "II. Allegretto",
    tempo: 76,
    meter: [2, 4],
    clef: "treble",
    keySignatureFifths: -1,
    format: "midi",
    provider: "Mutopia Project",
    license: "Public Domain",
    landingPageUrl: "https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=595",
    url: "https://www.mutopiaproject.org/ftp/BeethovenLv/O92/Symphony7_2/Symphony7_2.mid",
    downloadSha256: "7cf810b4625b9a272d3a0a9153d8beb5750fa3ee64122dc9f27b7661e997b903",
    sourceFile: "Symphony7_2.mid",
    trackIndex: 6,
    trackLabel: "upper wind / track six",
    startBeat: 128,
    endBeat: 384,
    accidentalPreference: "flat",
    transposeSemitones: -7,
  },
  {
    id: "greensleeves",
    output: "greensleeves.json",
    shortName: "Greensleeves",
    composer: "Traditional",
    work: "Greensleeves",
    movement: "Traditional melody",
    tempo: 84,
    meter: [6, 8],
    clef: "treble",
    keySignatureFifths: -4,
    format: "midi",
    provider: "Mutopia Project",
    license: "Public Domain",
    landingPageUrl: "https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=1247",
    url: "https://www.mutopiaproject.org/ftp/Traditional/greensleeves/greensleeves.mid",
    downloadSha256: "04a6e03dd6128aa291aa75e4df757bbba40567ef885eca18d14d51d9365cb8e8",
    sourceFile: "greensleeves.mid",
    trackIndex: 1,
    trackLabel: "soprano melody",
    startBeat: 0,
    endBeat: 128,
    accidentalPreference: "flat",
    transposeSemitones: 1,
  },
  {
    id: "auld-lang-syne",
    output: "auld-lang-syne.json",
    shortName: "Auld Lang Syne",
    composer: "Traditional",
    work: "Auld Lang Syne",
    movement: "Traditional melody",
    tempo: 88,
    meter: [2, 4],
    clef: "treble",
    keySignatureFifths: 3,
    format: "midi",
    provider: "Mutopia Project",
    license: "Public Domain",
    landingPageUrl: "https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=1121",
    url: "https://www.mutopiaproject.org/ftp/HoretzkyF/horetzky31/horetzky31.mid",
    downloadSha256: "7451d7be42ee52f15ba8b8c9651bcb8fdd2a759531c6297b875e9a65581afb19",
    sourceFile: "horetzky31.mid",
    trackIndex: 1,
    trackLabel: "upper guitar melody",
    startBeat: 0,
    endBeat: 128,
    accidentalPreference: "sharp",
    transposeSemitones: -5,
  },
  {
    id: "bach-air",
    output: "bach-air-bwv-1068.json",
    shortName: "Bach Air",
    composer: "Johann Sebastian Bach",
    work: "Orchestral Suite No. 3 in D major, BWV 1068",
    movement: "II. Air",
    tempo: 56,
    meter: [4, 4],
    clef: "treble",
    keySignatureFifths: 3,
    format: "midi",
    provider: "Mutopia Project",
    license: "Public Domain",
    landingPageUrl: "https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=1534",
    url: "https://www.mutopiaproject.org/ftp/BachJS/BWV1068/bach_air_bmv_1068/bach_air_bmv_1068.mid",
    downloadSha256: "5f7763dd4d29f309cac6d670c22aa029aca23c8c97743a0511d4b9c6d3435f1c",
    sourceFile: "bach_air_bmv_1068.mid",
    trackIndex: 1,
    trackLabel: "flute melody",
    startBeat: 0,
    endBeat: 128,
    accidentalPreference: "sharp",
    transposeSemitones: -5,
  },
];

const durationCandidates = [
  { duration: "whole", beats: 4 },
  { duration: "half", beats: 3, dots: 1 },
  { duration: "half", beats: 2 },
  { duration: "quarter", beats: 1.5, dots: 1 },
  { duration: "quarter", beats: 1 },
  { duration: "eighth", beats: 0.75, dots: 1 },
  { duration: "eighth", beats: 0.5 },
  { duration: "sixteenth", beats: 0.375, dots: 1 },
  { duration: "sixteenth", beats: 0.25 },
];

const sharpPitchNames = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const flatPitchNames = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

function readUint32(buffer, offset) {
  return buffer.readUInt32BE(offset);
}

function readVariableLength(buffer, initialOffset) {
  let offset = initialOffset;
  let value = 0;
  while (offset < buffer.length) {
    const byte = buffer[offset];
    offset += 1;
    value = (value << 7) | (byte & 0x7f);
    if ((byte & 0x80) === 0) return { value, offset };
  }
  throw new Error("Unexpected end of MIDI variable-length value");
}

function parseTrack(track) {
  let offset = 0;
  let tick = 0;
  let runningStatus;
  let name = "";
  const activeNotes = new Map();
  const notes = [];

  while (offset < track.length) {
    const delta = readVariableLength(track, offset);
    tick += delta.value;
    offset = delta.offset;

    let status = track[offset];
    if (status < 0x80) {
      if (runningStatus === undefined) throw new Error("Missing MIDI running status");
      status = runningStatus;
    } else {
      offset += 1;
      if (status < 0xf0) runningStatus = status;
    }

    if (status === 0xff) {
      const metaType = track[offset];
      offset += 1;
      const length = readVariableLength(track, offset);
      offset = length.offset;
      const payload = track.subarray(offset, offset + length.value);
      offset += length.value;
      if (metaType === 0x03) name = payload.toString("utf8");
      continue;
    }

    if (status === 0xf0 || status === 0xf7) {
      const length = readVariableLength(track, offset);
      offset = length.offset + length.value;
      continue;
    }

    const eventType = status & 0xf0;
    const channel = status & 0x0f;
    const dataLength = eventType === 0xc0 || eventType === 0xd0 ? 1 : 2;
    const first = track[offset];
    const second = dataLength === 2 ? track[offset + 1] : 0;
    offset += dataLength;

    if (eventType !== 0x80 && eventType !== 0x90) continue;
    const key = `${channel}:${first}`;
    const noteOn = eventType === 0x90 && second > 0;
    if (noteOn) {
      const stack = activeNotes.get(key) ?? [];
      stack.push({ startTick: tick, velocity: second });
      activeNotes.set(key, stack);
      continue;
    }

    const stack = activeNotes.get(key);
    const active = stack?.shift();
    if (active === undefined) continue;
    if (stack.length === 0) activeNotes.delete(key);
    notes.push({
      startTick: active.startTick,
      endTick: tick,
      midiPitch: first,
      velocity: active.velocity,
    });
  }

  return { name, notes };
}

function parseMidi(buffer) {
  if (buffer.toString("ascii", 0, 4) !== "MThd") throw new Error("Invalid MIDI header");
  const headerLength = readUint32(buffer, 4);
  const trackCount = buffer.readUInt16BE(10);
  const division = buffer.readUInt16BE(12);
  if ((division & 0x8000) !== 0) throw new Error("SMPTE MIDI division is not supported");

  let offset = 8 + headerLength;
  const tracks = [];
  for (let index = 0; index < trackCount; index += 1) {
    if (buffer.toString("ascii", offset, offset + 4) !== "MTrk") {
      throw new Error(`Missing MIDI track ${index}`);
    }
    const length = readUint32(buffer, offset + 4);
    const start = offset + 8;
    tracks.push(parseTrack(buffer.subarray(start, start + length)));
    offset = start + length;
  }
  return { division, tracks };
}

function pitchName(midiPitch, preference) {
  const names = preference === "flat" ? flatPitchNames : sharpPitchNames;
  return `${names[midiPitch % 12]}${Math.floor(midiPitch / 12) - 1}`;
}

function pitchParts(name) {
  const match = /^([A-G])(bb|##|#|b)?(\d)$/u.exec(name);
  if (match === null) throw new Error(`Unsupported generated pitch: ${name}`);
  const accidental = match[2] ?? "";
  return {
    letter: match[1],
    octave: Number(match[3]),
    alteration:
      accidental === "bb"
        ? -2
        : accidental === "b"
          ? -1
          : accidental === "#"
            ? 1
            : accidental === "##"
              ? 2
              : 0,
  };
}

function midiPitchFromName(name) {
  const parts = pitchParts(name);
  const pitchClass = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[parts.letter];
  return (parts.octave + 1) * 12 + pitchClass + parts.alteration;
}

function transposePitchName(name, semitones, preference) {
  if (semitones === 0) return name;
  return pitchName(midiPitchFromName(name) + semitones, preference);
}

function xmlTagValue(block, tagName) {
  const match = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, "u").exec(block);
  return match?.[1].trim();
}

function xmlAttribute(attributes, attributeName) {
  return new RegExp(`${attributeName}="([^"]+)"`, "u").exec(attributes)?.[1];
}

function decodeXmlText(value) {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'");
}

function musicXmlPitchName(noteBlock) {
  const step = xmlTagValue(noteBlock, "step");
  const octave = xmlTagValue(noteBlock, "octave");
  if (step === undefined || octave === undefined) return undefined;
  const alter = Number(xmlTagValue(noteBlock, "alter") ?? "0");
  const accidental =
    alter === -2 ? "bb" : alter === -1 ? "b" : alter === 1 ? "#" : alter === 2 ? "##" : "";
  return `${step}${accidental}${octave}`;
}

function musicXmlDuration(noteBlock, divisions) {
  if (/<grace(?:\s[^>]*)?\/>/u.test(noteBlock)) {
    return { duration: "sixteenth", grace: true };
  }
  const type = xmlTagValue(noteBlock, "type");
  const mapped = {
    whole: "whole",
    half: "half",
    quarter: "quarter",
    eighth: "eighth",
    "16th": "sixteenth",
    "32nd": "sixteenth",
  }[type ?? ""];
  const dots = Math.min(2, [...noteBlock.matchAll(/<dot\s*\/>/gu)].length);
  if (mapped !== undefined) {
    return { duration: mapped, ...(dots === 0 ? {} : { dots }) };
  }
  const rawDuration = Number(xmlTagValue(noteBlock, "duration") ?? "0");
  return quantizeDuration(rawDuration / divisions);
}

function musicXmlPartDefinitions(xml) {
  return [...xml.matchAll(/<score-part\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/score-part>/gu)].map(
    (match) => ({
      id: match[1],
      name: decodeXmlText(xmlTagValue(match[2], "part-name") ?? "(unnamed)"),
    }),
  );
}

function parseMusicXmlEvents(xml, source, { ignoreSelection = false } = {}) {
  const escapedPartId = source.partId.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const partMatch = new RegExp(`<part\\s+id="${escapedPartId}"[^>]*>([\\s\\S]*?)</part>`, "u").exec(
    xml,
  );
  if (partMatch === null) throw new Error(`Missing MusicXML part ${source.partId}`);

  let divisions = 1;
  let measureSequence = 0;
  const events = [];
  for (const measureMatch of partMatch[1].matchAll(/<measure\b([^>]*)>([\s\S]*?)<\/measure>/gu)) {
    measureSequence += 1;
    const measureNumber = Number(xmlAttribute(measureMatch[1], "number") ?? measureSequence);
    const measure = Number.isFinite(measureNumber) ? measureNumber : measureSequence;
    const divisionValue = Number(xmlTagValue(measureMatch[2], "divisions") ?? divisions);
    if (Number.isFinite(divisionValue) && divisionValue > 0) divisions = divisionValue;
    if (!ignoreSelection && (measure < source.startMeasure || measure > source.endMeasure)) {
      continue;
    }

    for (const noteMatch of measureMatch[2].matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gu)) {
      const noteBlock = noteMatch[1];
      const voice = xmlTagValue(noteBlock, "voice");
      if (voice !== undefined && voice !== (source.voice ?? "1")) continue;
      if (/<cue\s*\/>/u.test(noteBlock)) continue;

      const duration = musicXmlDuration(noteBlock, divisions);
      const isRest = /<rest(?:\s[^>]*)?\/>/u.test(noteBlock);
      const isChord = /<chord\s*\/>/u.test(noteBlock);
      const symbol = isRest
        ? { kind: "rest", ...duration }
        : {
            kind: "note",
            pitches: [
              transposePitchName(
                musicXmlPitchName(noteBlock) ?? "C4",
                source.transposeSemitones,
                source.accidentalPreference ?? "flat",
              ),
            ],
            ...duration,
          };

      if (isChord && symbol.kind === "note") {
        const previous = events.at(-1);
        if (previous?.measure === measure && previous.symbol.kind === "note") {
          previous.symbol.pitches.push(...symbol.pitches);
          continue;
        }
      }
      events.push({ measure, symbol });
    }
  }

  while (events[0]?.symbol.kind === "rest") events.shift();
  while (events.at(-1)?.symbol.kind === "rest") events.pop();
  return events;
}

function musicXmlUnits(events, source) {
  const keyDefaults = keySignatureDefaults(source.keySignatureFifths);
  let currentMeasure;
  let accidentalState = new Map();
  const preparedEvents = events.map((event) => {
    if (event.measure !== currentMeasure) {
      currentMeasure = event.measure;
      accidentalState = new Map();
    }
    if (event.symbol.kind === "rest") return event;
    const melodyPitch = event.symbol.pitches.reduce((highest, pitch) =>
      midiPitchFromName(pitch) > midiPitchFromName(highest) ? pitch : highest,
    );
    return {
      ...event,
      symbol: {
        ...event.symbol,
        pitches: [displayedPitch(melodyPitch, accidentalState, keyDefaults)],
      },
    };
  });

  const units = [];
  for (let index = 0; index < preparedEvents.length; ) {
    const first = preparedEvents[index];
    const phrase = [first];
    let nextIndex = index + 1;
    if (isFlagged(first.symbol)) {
      while (nextIndex < preparedEvents.length && phrase.length < 3) {
        const next = preparedEvents[nextIndex];
        if (!isFlagged(next.symbol) || next.measure !== first.measure) break;
        phrase.push(next);
        nextIndex += 1;
      }
    }
    const next = preparedEvents[nextIndex];
    units.push({
      measure: first.measure,
      symbols: phrase.map((event) => event.symbol),
      ...(phrase.length > 1 ? { beam: true } : {}),
      ...(next !== undefined && next.measure !== first.measure ? { barAfter: "single" } : {}),
    });
    index = nextIndex;
  }
  return units;
}

function keySignatureDefaults(fifths) {
  const defaults = new Map(["A", "B", "C", "D", "E", "F", "G"].map((letter) => [letter, 0]));
  const order =
    fifths >= 0 ? ["F", "C", "G", "D", "A", "E", "B"] : ["B", "E", "A", "D", "G", "C", "F"];
  order.slice(0, Math.abs(fifths)).forEach((letter) => defaults.set(letter, fifths >= 0 ? 1 : -1));
  return defaults;
}

function displayedPitch(name, accidentalState, keyDefaults) {
  const parts = pitchParts(name);
  const stateKey = `${parts.letter}${parts.octave}`;
  const current = accidentalState.get(stateKey) ?? keyDefaults.get(parts.letter) ?? 0;
  accidentalState.set(stateKey, parts.alteration);
  if (current === parts.alteration) return { name };
  return {
    name,
    displayAccidental:
      parts.alteration === -2
        ? "double-flat"
        : parts.alteration === -1
          ? "flat"
          : parts.alteration === 1
            ? "sharp"
            : parts.alteration === 2
              ? "double-sharp"
              : "natural",
  };
}

function quantizeDuration(beats, grace = false) {
  if (grace) return { duration: "sixteenth", grace: true };
  const candidate = durationCandidates.reduce((best, current) =>
    Math.abs(current.beats - beats) < Math.abs(best.beats - beats) ? current : best,
  );
  return {
    duration: candidate.duration,
    ...(candidate.dots === undefined ? {} : { dots: candidate.dots }),
  };
}

function groupNotes(notes, selection, division) {
  const startTick = Math.round(selection.startBeat * division);
  const endTick = Math.round(selection.endBeat * division);
  const selected = notes
    .filter((note) => note.startTick >= startTick && note.startTick < endTick)
    .sort((left, right) => left.startTick - right.startTick || left.midiPitch - right.midiPitch);
  const groups = [];
  for (const note of selected) {
    const current = groups.at(-1);
    if (current !== undefined && current.startTick === note.startTick) {
      current.notes.push(note);
      current.endTick = Math.max(current.endTick, note.endTick);
    } else {
      groups.push({ startTick: note.startTick, endTick: note.endTick, notes: [note] });
    }
  }
  return groups;
}

function normalizedEvents(groups, source, division) {
  const events = [];
  let previousEndTick = Math.round(source.startBeat * division);
  for (const group of groups) {
    const gapBeats = (group.startTick - previousEndTick) / division;
    if (gapBeats >= 0.12) {
      events.push({
        atBeat: previousEndTick / division,
        endBeat: group.startTick / division,
        symbol: { kind: "rest", ...quantizeDuration(Math.min(4, gapBeats)) },
      });
    }

    const durationBeats = Math.max(0, (group.endTick - group.startTick) / division);
    const grace = durationBeats < 0.1;
    const melodyNote = group.notes.reduce((highest, note) =>
      note.midiPitch > highest.midiPitch ? note : highest,
    );
    events.push({
      atBeat: group.startTick / division,
      endBeat: group.endTick / division,
      symbol: {
        kind: "note",
        pitches: [
          pitchName(melodyNote.midiPitch + source.transposeSemitones, source.accidentalPreference),
        ],
        ...quantizeDuration(durationBeats, grace),
      },
    });
    previousEndTick = Math.max(previousEndTick, group.endTick);
  }
  return events;
}

function isFlagged(symbol) {
  return (
    symbol.kind === "note" &&
    (symbol.duration === "eighth" ||
      symbol.duration === "sixteenth" ||
      symbol.duration === "thirty-second")
  );
}

function toUnits(events, source) {
  const meter = source.meter;
  const measureBeats = meter[0] * (4 / meter[1]);
  const keyDefaults = keySignatureDefaults(source.keySignatureFifths);
  let currentMeasure;
  let accidentalState = new Map();
  const preparedEvents = events.map((event) => {
    const measure = Math.floor((event.atBeat + 0.001) / measureBeats);
    if (measure !== currentMeasure) {
      currentMeasure = measure;
      accidentalState = new Map();
    }
    return {
      ...event,
      measure,
      symbol:
        event.symbol.kind === "note"
          ? {
              ...event.symbol,
              pitches: event.symbol.pitches.map((pitch) =>
                displayedPitch(pitch, accidentalState, keyDefaults),
              ),
            }
          : event.symbol,
    };
  });
  const units = [];
  for (let index = 0; index < preparedEvents.length; ) {
    const first = preparedEvents[index];
    const phrase = [first];
    let nextIndex = index + 1;
    if (isFlagged(first.symbol)) {
      while (nextIndex < preparedEvents.length && phrase.length < 3) {
        const previous = phrase.at(-1);
        const next = preparedEvents[nextIndex];
        const contiguous = Math.abs(previous.endBeat - next.atBeat) < 0.02;
        const sameGraceKind = Boolean(previous.symbol.grace) === Boolean(next.symbol.grace);
        if (
          !contiguous ||
          !isFlagged(next.symbol) ||
          !sameGraceKind ||
          next.measure !== first.measure
        ) {
          break;
        }
        phrase.push(next);
        nextIndex += 1;
      }
    }

    const next = preparedEvents[nextIndex];
    const endsMeasure = next !== undefined && next.measure !== first.measure;
    units.push({
      measure: first.measure + 1,
      symbols: phrase.map((event) => event.symbol),
      ...(phrase.length > 1 ? { beam: true } : {}),
      ...(endsMeasure ? { barAfter: "single" } : {}),
    });
    index = nextIndex;
  }
  return units;
}

function longestRun(values) {
  let longest = 0;
  let current = 0;
  let previous;
  for (const value of values) {
    if (value === null) {
      previous = undefined;
      current = 0;
      continue;
    }
    current = value === previous ? current + 1 : 1;
    previous = value;
    longest = Math.max(longest, current);
  }
  return longest;
}

function scoreQuality(units) {
  const notePitches = [];
  const unitSignatures = [];
  let maximumSymbolsPerUnit = 0;
  let hasChord = false;
  let hasThirtySecond = false;
  let displayedAccidentalCount = 0;
  for (const unit of units) {
    maximumSymbolsPerUnit = Math.max(maximumSymbolsPerUnit, unit.symbols.length);
    const signature = [];
    let hasNote = false;
    for (const symbol of unit.symbols) {
      if (symbol.duration === "thirty-second") hasThirtySecond = true;
      if (symbol.kind === "rest") {
        notePitches.push(null);
        signature.push(`rest:${symbol.duration}:${symbol.dots ?? 0}`);
        continue;
      }
      hasNote = true;
      if (symbol.pitches.length !== 1) hasChord = true;
      displayedAccidentalCount += symbol.pitches.filter(
        (pitch) => pitch.displayAccidental !== undefined,
      ).length;
      const pitches = symbol.pitches.map((pitch) => midiPitchFromName(pitch.name));
      notePitches.push(Math.max(...pitches));
      signature.push(`note:${pitches.join(",")}:${symbol.duration}:${symbol.dots ?? 0}`);
    }
    unitSignatures.push(hasNote ? signature.join("|") : null);
  }
  const pitched = notePitches.filter((pitch) => pitch !== null);
  const minimumPitch = Math.min(...pitched);
  const maximumPitch = Math.max(...pitched);
  return {
    unitCount: units.length,
    minimumPitch,
    maximumPitch,
    rangeSemitones: maximumPitch - minimumPitch,
    longestRepeatedPitch: longestRun(notePitches),
    longestRepeatedUnit: longestRun(unitSignatures),
    maximumSymbolsPerUnit,
    hasChord,
    hasThirtySecond,
    noteCount: pitched.length,
    displayedAccidentalCount,
  };
}

function assertScoreQuality(units, source) {
  const quality = scoreQuality(units);
  const failures = [];
  if (quality.unitCount < minimumRuntimeScoreUnits) {
    failures.push(`only ${quality.unitCount} units (minimum ${minimumRuntimeScoreUnits})`);
  }
  if (quality.unitCount > maximumRuntimeScoreUnits) {
    failures.push(`has ${quality.unitCount} units (maximum ${maximumRuntimeScoreUnits})`);
  }
  if (quality.minimumPitch < 60 || quality.maximumPitch > 81) {
    failures.push(`pitch range ${quality.minimumPitch}–${quality.maximumPitch} is outside C4–A5`);
  }
  if (quality.rangeSemitones > 21) {
    failures.push(`range spans ${quality.rangeSemitones} semitones (maximum 21)`);
  }
  if (quality.longestRepeatedPitch > 6) {
    failures.push(`repeats one pitch ${quality.longestRepeatedPitch} times (maximum 6)`);
  }
  if (quality.longestRepeatedUnit > 4) {
    failures.push(`repeats one unit ${quality.longestRepeatedUnit} times (maximum 4)`);
  }
  if (quality.maximumSymbolsPerUnit > 3) {
    failures.push(`contains ${quality.maximumSymbolsPerUnit} symbols in one unit (maximum 3)`);
  }
  if (quality.displayedAccidentalCount > quality.noteCount * 0.2) {
    failures.push(
      `displays ${quality.displayedAccidentalCount} accidentals across ${quality.noteCount} notes (maximum 20%)`,
    );
  }
  if (quality.hasChord) failures.push("contains a chord instead of a single melody line");
  if (quality.hasThirtySecond) failures.push("contains a thirty-second note");
  if (failures.length > 0) {
    throw new Error(`${source.id} failed score quality: ${failures.join("; ")}`);
  }
  return quality;
}

async function downloadSource(source, workingDirectory) {
  const response = await fetch(source.url);
  if (!response.ok) throw new Error(`Download failed (${response.status}) for ${source.url}`);
  const download = Buffer.from(await response.arrayBuffer());
  const downloadSha256 = createHash("sha256").update(download).digest("hex");
  if (downloadSha256 !== source.downloadSha256) {
    throw new Error(
      `Source checksum changed for ${source.id}: expected ${source.downloadSha256}, received ${downloadSha256}`,
    );
  }
  if (source.archiveEntry === undefined) return { content: download, downloadSha256 };

  const archivePath = join(workingDirectory, `${source.id}.zip`);
  await writeFile(archivePath, download);
  const { stdout } = await execFileAsync("unzip", ["-p", archivePath, source.archiveEntry], {
    encoding: "buffer",
    maxBuffer: 8 * 1024 * 1024,
  });
  return { content: stdout, downloadSha256 };
}

async function importSource(source, workingDirectory) {
  const { content, downloadSha256 } = await downloadSource(source, workingDirectory);
  let units;
  let part;
  if (source.format === "musicxml") {
    const xml = content.toString("utf8");
    const definition = musicXmlPartDefinitions(xml).find(({ id }) => id === source.partId);
    const events = parseMusicXmlEvents(xml, source);
    units = musicXmlUnits(events, source);
    part = `${source.partLabel} (${definition?.name ?? source.partId})`;
  } else {
    const parsed = parseMidi(content);
    const track = parsed.tracks[source.trackIndex];
    if (track === undefined)
      throw new Error(`Missing track ${source.trackIndex} in ${source.sourceFile}`);
    const groups = groupNotes(track.notes, source, parsed.division);
    const events = normalizedEvents(groups, source, parsed.division);
    units = toUnits(events, source);
    part = `${source.trackLabel} (${track.name || `track ${source.trackIndex}`})`;
  }
  const quality = assertScoreQuality(units, source);
  const document = {
    schemaVersion: 3,
    id: source.id,
    shortName: source.shortName,
    composer: source.composer,
    work: source.work,
    movement: source.movement,
    tempo: source.tempo,
    meter: source.meter,
    clef: source.clef,
    keySignatureFifths: source.keySignatureFifths,
    source: {
      provider: source.provider,
      license: source.license,
      landingPageUrl: source.landingPageUrl,
      url: source.url,
      format: source.format === "musicxml" ? "MusicXML" : "MIDI",
      downloadSha256,
      retrievedOn: "2026-07-31",
      sourceFile: source.sourceFile,
      part,
      selection:
        source.format === "musicxml"
          ? `measures ${source.startMeasure}–${source.endMeasure}`
          : `beats ${source.startBeat}–${source.endBeat}`,
      transposeSemitones: source.transposeSemitones,
    },
    units,
  };
  const outputPath = join(outputDirectory, source.output);
  await writeFile(outputPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  return { outputPath, unitCount: document.units.length, document, quality };
}

async function inspectSource(source, workingDirectory) {
  const { content } = await downloadSource(source, workingDirectory);
  if (source.format === "musicxml") {
    const xml = content.toString("utf8");
    process.stdout.write(`\n${source.id} · ${source.sourceFile} · MusicXML\n`);
    for (const definition of musicXmlPartDefinitions(xml)) {
      const partSource = { ...source, partId: definition.id };
      const events = parseMusicXmlEvents(xml, partSource, { ignoreSelection: true });
      const pitches = events
        .filter((event) => event.symbol.kind === "note")
        .flatMap((event) => event.symbol.pitches.map(midiPitchFromName));
      process.stdout.write(
        `${definition.id}\t${definition.name}\t${pitches.length} notes\t${Math.min(...pitches)}–${Math.max(...pitches)} MIDI\t${events.at(-1)?.measure ?? 0} measures\n`,
      );
    }
    const selectedUnits = musicXmlUnits(parseMusicXmlEvents(xml, source), source);
    const selectedQuality = scoreQuality(selectedUnits);
    process.stdout.write(
      `selected\tmeasures ${source.startMeasure}–${source.endMeasure}\t${selectedQuality.unitCount} units\t${selectedQuality.minimumPitch}–${selectedQuality.maximumPitch} MIDI\trange ${selectedQuality.rangeSemitones}\trepeat ${selectedQuality.longestRepeatedPitch}/${selectedQuality.longestRepeatedUnit}\n`,
    );
    return;
  }

  const parsed = parseMidi(content);
  process.stdout.write(`\n${source.id} · ${source.sourceFile} · ${parsed.division} ticks/beat\n`);
  parsed.tracks.forEach((track, index) => {
    const maxTick = track.notes.reduce((maximum, note) => Math.max(maximum, note.endTick), 0);
    const pitches = track.notes.map((note) => note.midiPitch);
    process.stdout.write(
      `${index}\t${track.name || "(unnamed)"}\t${track.notes.length} notes\t${(maxTick / parsed.division).toFixed(1)} beats\t${pitches.length === 0 ? "empty" : `${Math.min(...pitches)}–${Math.max(...pitches)} MIDI`}\n`,
    );
  });
  const selectedTrack = parsed.tracks[source.trackIndex];
  if (selectedTrack !== undefined) {
    const groups = groupNotes(selectedTrack.notes, source, parsed.division);
    const selectedUnits = toUnits(normalizedEvents(groups, source, parsed.division), source);
    const selectedQuality = scoreQuality(selectedUnits);
    process.stdout.write(
      `selected\ttrack ${source.trackIndex}, beats ${source.startBeat}–${source.endBeat}\t${selectedQuality.unitCount} units\t${selectedQuality.minimumPitch}–${selectedQuality.maximumPitch} MIDI\trange ${selectedQuality.rangeSemitones}\trepeat ${selectedQuality.longestRepeatedPitch}/${selectedQuality.longestRepeatedUnit}\n`,
    );
  }
}

await mkdir(outputDirectory, { recursive: true });
const workingDirectory = await mkdtemp(join(tmpdir(), "tutti-score-import-"));
try {
  if (process.argv.includes("--inspect")) {
    for (const source of sources) await inspectSource(source, workingDirectory);
  } else {
    for (const source of sources) {
      const result = await importSource(source, workingDirectory);
      process.stdout.write(
        `${result.unitCount} units · MIDI ${result.quality.minimumPitch}–${result.quality.maximumPitch} · repeat ${result.quality.longestRepeatedPitch} -> ${result.outputPath}\n`,
      );
    }
  }
} finally {
  await rm(workingDirectory, { recursive: true, force: true });
}
