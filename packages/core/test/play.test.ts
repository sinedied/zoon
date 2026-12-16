import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Preset } from "../src/engine/manifest.ts";
import { stepComponents } from "../src/play/components.ts";
import {
  arcPath,
  BYTE_RANGE,
  crossPath,
  detentAngles,
  dragKnob,
  isDetented,
  keyKnob,
  knobAngle,
  knobRange,
  optionRange,
  snapKnob,
  wheelSteps,
} from "../src/play/dial.ts";
import {
  BLACK_KEYS,
  blackAfter,
  clampOctave,
  KEYBOARD,
  KEYS,
  keyboardLegend,
  keyCaps,
  keyNote,
  learnKey,
  noteKey,
  noteName,
  OCTAVE_KEYS,
  readLayoutMap,
  WHITE_KEYS,
} from "../src/play/keys.ts";
import { ENCODER_SHARE, encoderX, WHITE_COL } from "../src/play/layout.ts";
import {
  ARP_DEFAULTS,
  ARP_STYLES,
  arpParam,
  ccToByte,
  DEFAULT_FX_TIMINGS,
  DRUM_PLAY_MODE,
  defaultBytes,
  defaultFxTiming,
  defaultTrack,
  drumPlayMode,
  enumParam,
  FX_TIMING,
  formatArpRange,
  formatFdnDecay,
  formatFdnTone,
  formatFilter,
  formatFxTiming,
  formatLfoShape,
  formatLfoSpeed,
  formatPan,
  formatPreDelay,
  fxModel,
  fxModelBytes,
  LEGACY_FX2_BYTES,
  LFO_SHAPES,
  lfoDepth,
  lfoShape,
  lfoSpeedHz,
  lfoTarget,
  MODEL_BYTES,
  migrateArpBytes,
  modelBytes,
  noteStyle,
  P,
  paramView,
  paramWord,
  TAPE_PLAY_MODE,
  TRACK,
  tracksFor,
} from "../src/play/params.ts";
import {
  nextPresetIndex,
  PRESET_NAME_MAX,
  presetBytes,
  presetName,
  presetSlot,
  presetSlotFor,
  presetsFileJson,
  presetsFor,
  startBytes,
  writePreset,
} from "../src/play/presets.ts";
import { PUNCH_IN_EFFECTS, punchIn, punchInShows } from "../src/play/punchin.ts";
import { patternSteps, sameSteps, stepsPattern, tapeNotes } from "../src/play/tape.ts";

const values = (n: number) => new Array(18).fill(n);
const presets: Preset[] = [
  { slot: 0, index: 0, name: "bass", values: values(1) },
  { slot: 1, index: 1, name: "lead 2", values: values(3) },
  { slot: 1, index: 0, name: "lead", values: values(2) },
];

describe("parameters", () => {
  it("delivers the OS's parameter words", () => {
    expect(paramWord(0)).toBe(0);
    expect(paramWord(128)).toBe(0x40404040);
    expect(paramWord(255)).toBe(0x7fffffff);
    expect(paramWord(300)).toBe(0x7fffffff);
  });

  it("reads note style, LFO depth, filter and pan in the OP-Z's terms", () => {
    expect([0, 85, 86, 170, 171, 255].map(noteStyle)).toEqual(["poly", "poly", "mono", "mono", "legato", "legato"]);
    const depth = paramView(P.lfoDepth);
    expect([123, 124, 128, 130, 131].map((b) => lfoDepth(b) === 0)).toEqual([false, true, true, true, false]);
    expect([depth.format(128), depth.format(0), depth.format(255)]).toEqual(["off", "−97%", "+98%"]);
    expect([0, 64, 112, 116, 120, 127, 128, 135, 140, 192, 255].map(formatFilter)).toEqual([
      "lp 25 Hz",
      "lp 1 kHz",
      "lp 16 kHz",
      "lp 20 kHz",
      "flat",
      "flat",
      "flat",
      "flat",
      "hp 25 Hz",
      "hp 500 Hz",
      "hp 20 kHz",
    ]);
    expect([formatPan(128), formatPan(100), formatPan(200)]).toEqual(["centre", "L 28", "R 72"]);
    expect(paramView(P.pan, { fx: true }).label).toBe("dry/wet");
    expect(paramView(P.portamento, { fx: true }).label).toBe("dry level");
    expect(paramView(P.portamento, { tape: true }).label).toBe("dry level");
    expect(paramView(P.p1, { p1Bipolar: true }).format(128)).toBe("0");
    expect(() => paramView(18)).toThrow(RangeError);
  });

  it("reads the LFO's target, shape and speed bytes as the OS does", () => {
    expect([0, 31, 32, 64, 96, 128, 160, 192, 224, 255].map(lfoTarget)).toEqual([
      "p1",
      "p1",
      "p2",
      "filter",
      "resonance",
      "attack",
      "pitch",
      "pan",
      "level",
      "level",
    ]);
    // TE's names; the note-restarted ones marked ↻
    expect([0, 21, 22, 43, 64, 86, 107, 127].map(formatLfoShape)).toEqual([
      "sine",
      "sine",
      "triangle",
      "square",
      "saw",
      "random",
      "gyro",
      "gyro",
    ]);
    expect([128, 148, 149, 171, 192, 213, 233, 234, 255].map(formatLfoShape)).toEqual([
      "bell ↻",
      "bell ↻",
      "triangle ↻",
      "square ↻",
      "saw ↻",
      "random ↻",
      "random ↻",
      "saw (single)",
      "saw (single)",
    ]);
    // the zones are the host's shape index ((word >> 16)·6) >> 14, for every byte
    for (let b = 0; b < 256; b++) {
      expect(LFO_SHAPES.indexOf(lfoShape(b)), String(b)).toBe(((paramWord(b) >>> 16) * 6) >>> 14);
    }
    expect([0, 16, 112, 127].map(formatLfoSpeed)).toEqual(["1/64", "1/32", "2 bars", "2 bars"]);
    expect(Math.round(1 / lfoSpeedHz(128)!)).toBe(62);
    expect(lfoSpeedHz(192)!).toBeCloseTo(5.4, 1);
    expect(lfoSpeedHz(254)!).toBeCloseTo(80.9, 1);
    expect(lfoSpeedHz(255)!).toBeCloseTo(86.1, 1);
    expect(formatLfoSpeed(255)).toBe("86 Hz");
  });

  it("starts tracks with TE's no-LFO bytes", () => {
    const b = defaultBytes();
    expect(b).toHaveLength(18);
    expect([b[P.lfoDepth], b[P.lfoSpeed], b[P.lfoTarget], b[P.lfoShape]]).toEqual([128, 100, 255, 0]);
    expect(b[P.sustain]).toBe(255);
    expect(b[P.filter]).toBe(128);
  });

  it("offers each kind its tracks", () => {
    expect(tracksFor("synth")).toEqual([4, 5, 6, 7]);
    expect(tracksFor("drum")).toEqual([0, 1, 2, 3]);
    expect(tracksFor("fx")).toEqual([TRACK.fx1, TRACK.fx2]);
    // an effect's from its trackmask: a tape effect plays on the tape track only
    expect(tracksFor("fx", 0x300)).toEqual([TRACK.fx1, TRACK.fx2]);
    expect(tracksFor("fx", 0x400)).toEqual([TRACK.tape]);
    expect(tracksFor("fx", 0x700)).toEqual([TRACK.fx1, TRACK.fx2, TRACK.tape]);
    expect(tracksFor("fx", 0x800)).toEqual([TRACK.master]);
    expect(defaultTrack("fx", 0x400)).toBe(TRACK.tape);
    expect(defaultTrack("synth")).toBe(TRACK.lead);
    expect(defaultTrack("drum")).toBe(0);
  });

  it("turns LFO target, LFO shape and note style through their named zones", () => {
    const target = enumParam(P.lfoTarget)!;
    expect(target.options).toHaveLength(8);
    expect([0, 31, 32, 255].map(target.index)).toEqual([0, 0, 1, 7]);
    expect(target.options[target.index(255)]).toBe("level");
    expect(target.byte(2)).toBe(80);
    expect(lfoTarget(target.byte(6))).toBe("pan");
    const shape = enumParam(P.lfoShape)!;
    expect(shape.options).toHaveLength(12);
    expect(shape.options[shape.index(0)]).toBe("sine");
    expect(shape.options[shape.index(150)]).toBe("triangle ↻");
    expect(shape.options[shape.index(255)]).toBe("saw (single)");
    for (let i = 0; i < shape.options.length; i++) expect(shape.index(shape.byte(i))).toBe(i);
    const style = enumParam(P.noteStyle)!;
    expect(style.options).toEqual(["poly", "mono", "legato"]);
    expect(style.byte(1)).toBe(128);
    expect(style.index(200)).toBe(2);
    expect(style.byte(9)).toBe(255);
    expect(enumParam(P.p1)).toBeNull();
  });

  it("reads byte 17 on drum tracks as the play mode, in four zones", () => {
    expect([0, 63, 64, 127, 128, 191, 192, 255].map(drumPlayMode)).toEqual([
      "retrig",
      "retrig",
      "mono",
      "mono",
      "gate",
      "gate",
      "loop",
      "loop",
    ]);
    expect([0, 1, 2, 3].map(DRUM_PLAY_MODE.byte)).toEqual([0, 64, 128, 192]);
    for (let i = 0; i < 4; i++) expect(DRUM_PLAY_MODE.index(DRUM_PLAY_MODE.byte(i))).toBe(i);
    expect(paramView(P.noteStyle, { drum: true }).label).toBe("play mode");
  });

  it("reads byte 17 on the tape as its dial's three modes, in thirds", () => {
    expect(TAPE_PLAY_MODE.options).toEqual(["retrig", "mono", "gate"]);
    expect([0, 85, 86, 150, 170, 171, 255].map(TAPE_PLAY_MODE.index)).toEqual([0, 0, 1, 1, 1, 2, 2]);
    expect([0, 1, 2, 3].map(TAPE_PLAY_MODE.byte)).toEqual([0, 128, 255, 255]);
    const view = paramView(P.noteStyle, { drum: true, tape: true });
    expect([view.label, ...[64, 128, 200].map(view.format)]).toEqual(["play mode", "retrig", "mono", "gate"]);
  });

  it("reads the arp track's page as the arpeggiator (host.md § Arpeggiator)", () => {
    const speed = arpParam(P.lfoDepth)!;
    const name = (e: typeof speed, b: number) => e.options[e.index(b)];
    expect([0, 3, 4, 31, 32, 63, 64, 96, 127, 128, 160, 192, 224, 255].map((b) => name(speed, b))).toEqual([
      "off",
      "off",
      "1/4",
      "1/4",
      "1/8",
      "1/8",
      "1/8T",
      "1/16",
      "1/16",
      "1/16T",
      "1/32",
      "1/32T",
      "1/64",
      "1/64",
    ]);
    // choosing a speed sets its zone's top byte: 1/16 is TE's 127
    expect(speed.options.map((_, i) => speed.byte(i))).toEqual([0, 31, 63, 95, 127, 159, 191, 223, 255]);
    const pattern = arpParam(P.lfoSpeed)!;
    expect([0, 42, 43, 85, 86, 127, 128, 170, 171, 213, 214, 255].map((b) => name(pattern, b))).toEqual([
      "manual",
      "manual",
      "up",
      "up",
      "down",
      "down",
      "up/down",
      "up/down",
      "down/up",
      "down/up",
      "random",
      "random",
    ]);
    expect(pattern.options.map((_, i) => pattern.byte(i))).toEqual([0, 43, 86, 128, 171, 214]);
    const style = arpParam(P.lfoTarget)!;
    expect(style.options).toEqual(ARP_STYLES);
    expect([0, 42, 43, 128, 214, 255].map((b) => style.index(b))).toEqual([0, 0, 1, 3, 5, 5]);
    for (const e of [speed, pattern, style])
      for (let i = 0; i < e.options.length; i++) expect(e.index(e.byte(i))).toBe(i);
    // range is continuous: 1 + floor(3 · byte / 256) octaves for one held note
    expect(arpParam(P.lfoShape)).toBeNull();
    expect([0, 85, 86, 170, 171, 255].map(formatArpRange)).toEqual([
      "1 oct",
      "1 oct",
      "2 oct",
      "2 oct",
      "3 oct",
      "3 oct",
    ]);
  });

  it("starts the arp track at TE's arp bytes, and moves an old page off the LFO defaults", () => {
    expect(ARP_DEFAULTS).toEqual([127, 0, 0, 0]);
    expect(defaultBytes(TRACK.arp).slice(13, 17)).toEqual([127, 0, 0, 0]);
    expect(defaultBytes(TRACK.arp)[P.noteStyle]).toBe(defaultBytes()[P.noteStyle]);
    expect(defaultBytes(TRACK.lead).slice(13, 17)).toEqual([128, 100, 255, 0]);
    const old = defaultBytes(TRACK.lead);
    expect(migrateArpBytes(old).slice(13, 17)).toEqual([127, 0, 0, 0]);
    expect(migrateArpBytes(old).slice(0, 13)).toEqual(old.slice(0, 13));
    const set = [...old.slice(0, 13), 200, 43, 86, 255, old[17]!];
    expect(migrateArpBytes(set)).toEqual(set);
  });

  it("maps 7-bit CCs onto bytes with the centre at 128", () => {
    expect([0, 1, 64, 126, 127].map(ccToByte)).toEqual([0, 2, 128, 252, 255]);
  });
});

describe("OS chain", () => {
  it("starts FX1, FX2 and master at the host model's bytes", () => {
    for (const t of [TRACK.fx1, TRACK.fx2, TRACK.master]) {
      expect(modelBytes(t)).toEqual(MODEL_BYTES[t]);
      expect(modelBytes(t)).toHaveLength(18);
    }
    expect(modelBytes(TRACK.lead)).toEqual(defaultBytes());
    const b = modelBytes(TRACK.fx1);
    b[0] = 1;
    expect(MODEL_BYTES[TRACK.fx1]?.[0]).toBe(180);
  });

  it("starts FX1's delay and FX2's fdn reverb at zoon's defaults, other effects at TE's bytes", () => {
    expect([formatFdnDecay(221), formatFdnTone(176), formatFilter(127)]).toEqual(["8.5 s", "12.0 kHz", "flat"]);
    expect(fxModelBytes(TRACK.fx1, 34)).toEqual(MODEL_BYTES[TRACK.fx1]);
    expect(fxModelBytes(TRACK.fx2, 43)).toEqual(MODEL_BYTES[TRACK.fx2]);
    expect(fxModelBytes(TRACK.fx1, 43)).toEqual(fxModel(43)!.bytes);
    expect(fxModelBytes(TRACK.fx2, 99)).toEqual(fxModel(99)!.bytes);
    expect([formatFxTiming(defaultFxTiming(TRACK.fx1)), formatPreDelay(defaultFxTiming(TRACK.fx2))]).toEqual([
      "3/16",
      "23 ms",
    ]);
  });

  it("FX2 is the fdn reverb, and only that", () => {
    expect(modelBytes(TRACK.fx2)).toEqual([221, 176, 0, 0, 0, 0, 0, 0, 127, 0, 127, 255, 255, 128, 100, 255, 0, 0]);
    expect(modelBytes(TRACK.fx2)).not.toEqual(LEGACY_FX2_BYTES);
  });

  it("reads out the fdn reverb's knobs as host.md has them", () => {
    expect([0, 128, 255].map(formatFdnDecay)).toEqual(["1.4 s", "2.9 s", "23 s"]);
    expect([0, 128, 192, 224, 255].map(formatFdnTone)).toEqual(["1.6 kHz", "7.0 kHz", "15.8 kHz", "open", "open"]);
    expect([0, 5, 23, 40].map(formatPreDelay)).toEqual(["0 ms", "33 ms", "451 ms", "451 ms"]);
  });

  it("names the FX timings", () => {
    expect(FX_TIMING).toHaveLength(24);
    expect(DEFAULT_FX_TIMINGS).toEqual([5, 4]);
    expect(formatFxTiming(0)).toBe("1/128");
    expect(formatFxTiming(-5)).toBe("1/128");
    expect(formatFxTiming(99)).toBe(formatFxTiming(23));
  });
});

describe("keys", () => {
  it("has 24 keys from F to E, 10 of them black", () => {
    expect(KEYS).toHaveLength(24);
    expect(KEYS.filter((k) => k.black)).toHaveLength(10);
    expect(KEYS[0]!.name).toBe("F");
    expect(KEYS[23]!.name).toBe("E");
  });

  it("plays F3 = 53 at octave 0; synths move 12 per octave, drums 24", () => {
    expect(keyNote(0, 0)).toBe(53);
    expect(keyNote(23, 0)).toBe(76);
    expect(keyNote(0, 1)).toBe(65);
    expect(keyNote(0, 1, true)).toBe(77);
    expect(keyNote(0, -4)).toBe(5);
    expect(noteKey(65, 1)).toBe(0);
    expect(noteKey(52, 0)).toBe(-1);
    expect(noteName(53)).toBe("F3");
    expect(noteName(60)).toBe("C4");
    expect(clampOctave(9)).toBe(4);
  });

  it("plays white keys on A S D F G H J K L ; ' from F, black keys above in their gaps", () => {
    const whites = ["KeyA", "KeyS", "KeyD", "KeyF", "KeyG", "KeyH", "KeyJ", "KeyK", "KeyL", "Semicolon", "Quote"];
    expect(whites.map((c) => KEYS[KEYBOARD[c]!]!.name)).toEqual([
      "F",
      "G",
      "A",
      "B",
      "C",
      "D",
      "E",
      "F",
      "G",
      "A",
      "B",
    ]);
    expect(whites.every((c) => !KEYS[KEYBOARD[c]!]!.black)).toBe(true);
    expect(keyNote(KEYBOARD.KeyA!, 0)).toBe(53);
    const blacks = ["KeyW", "KeyE", "KeyR", "KeyY", "KeyU", "KeyO", "KeyP", "BracketLeft"];
    expect(blacks.map((c) => KEYS[KEYBOARD[c]!]!.name)).toEqual(["F#", "G#", "A#", "C#", "D#", "F#", "G#", "A#"]);
    expect(blacks.every((c) => KEYS[KEYBOARD[c]!]!.black)).toBe(true);
    // T and I sit over the B–C and E–F gaps; Z and X are the octave keys, not notes
    for (const code of ["KeyT", "KeyI", "KeyZ", "KeyX", "Digit2", "KeyQ"]) expect(KEYBOARD[code], code).toBeUndefined();
    expect(OCTAVE_KEYS).toEqual({ KeyZ: -1, KeyX: 1 });
    expect(new Set(Object.values(KEYBOARD)).size).toBe(Object.keys(KEYBOARD).length);
    expect([keyboardLegend(0), keyboardLegend(16), keyboardLegend(17), keyboardLegend(18)]).toEqual([
      "a",
      ";",
      "[",
      "'",
    ]);
    expect(keyboardLegend(23)).toBe("");
  });

  it("names the keys on the user's layout from the ones seen", () => {
    const pick = (caps: Record<string, string>) => ["KeyA", "Quote", "KeyZ", "KeyX"].map((c) => caps[c]);
    expect(pick(keyCaps())).toEqual(["a", "'", "z", "x"]);
    expect(pick(keyCaps({ KeyA: "q" }))).toEqual(["q", "ù", "w", "x"]);
    expect(pick(keyCaps({ KeyY: "z" }))).toEqual(["a", "ä", "y", "x"]);
    // a layout none of the table knows: the keys seen, QWERTY for the rest
    expect(pick(keyCaps({ KeyA: "é" }))).toEqual(["é", "'", "z", "x"]);
    expect(keyboardLegend(0, keyCaps({ KeyA: "q" }))).toBe("q");
  });

  it("learns a key from an unshifted press, and starts over on another layout", () => {
    expect(learnKey({}, "KeyA", "Q")).toEqual({ KeyA: "q" });
    expect(learnKey({ KeyA: "q" }, "KeyA", "q")).toBeNull();
    expect(learnKey({ KeyA: "q", KeyW: "z" }, "KeyA", "a")).toEqual({ KeyA: "a" });
    for (const [code, key] of [
      ["BracketLeft", "Dead"],
      ["Space", " "],
      ["Digit1", "&"],
    ])
      expect(learnKey({}, code!, key!), code).toBeNull();
  });

  it("reads the layout map where the browser has one", async () => {
    const map = new Map([
      ["KeyA", "q"],
      ["Quote", "ù"],
      ["KeyT", "t"],
    ]);
    expect(await readLayoutMap({ getLayoutMap: async () => map })).toEqual({ KeyA: "q", Quote: "ù" });
    expect(await readLayoutMap(undefined)).toBeNull();
    expect(
      await readLayoutMap({
        getLayoutMap: async () => {
          throw new Error("not allowed in a frame");
        },
      }),
    ).toBeNull();
  });

  it("puts 14 white keys on the bottom row and the 10 numbered black keys on the seams between them", () => {
    expect(WHITE_KEYS).toHaveLength(14);
    expect(BLACK_KEYS).toHaveLength(10);
    // 1 2 3 after F G A, 4 5 after C D, 6 7 8 after F G A, 9 0 after C D
    expect(BLACK_KEYS.map(blackAfter)).toEqual([0, 1, 2, 4, 5, 7, 8, 9, 11, 12]);
    expect(WHITE_COL).toBe(3);
  });
});

describe("knobs", () => {
  it("turn a byte with drags, the wheel and keys, clamped", () => {
    const b = BYTE_RANGE;
    expect(dragKnob(b, 100, 0, -20, false)).toBe(120);
    expect(dragKnob(b, 100, 20, 0, true)).toBe(105);
    expect(dragKnob(b, 250, 0, -100, false)).toBe(255);
    expect(wheelSteps(b, 0, -100, false)).toEqual({ steps: 4, acc: 0 });
    expect(wheelSteps(b, 0, 100, true)).toEqual({ steps: -1, acc: 0 });
    // a trackpad's small deltas add up
    expect(wheelSteps(b, 0, -10, false)).toEqual({ steps: 0, acc: 10 });
    expect(wheelSteps(b, 20, -10, false).steps).toBe(1);
    expect(keyKnob(b, 10, "ArrowUp", false)).toBe(11);
    expect(keyKnob(b, 10, "ArrowDown", true)).toBe(0);
    expect(keyKnob(b, 10, "PageUp", false)).toBe(42);
    expect(keyKnob(b, 10, "End", false)).toBe(255);
  });

  it("never take letters: they play notes", () => {
    for (const key of ["a", "A", "s", "z", "x", " ", "Enter"])
      expect(keyKnob(BYTE_RANGE, 10, key, false), key).toBeNull();
  });

  it("step named options in detents: one per arrow, page or wheel notch, a long throw per detent", () => {
    const shapes = optionRange(12);
    expect(isDetented(shapes)).toBe(true);
    expect(isDetented(BYTE_RANGE)).toBe(false);
    expect(keyKnob(shapes, 3, "ArrowUp", true)).toBe(4);
    expect(keyKnob(shapes, 3, "PageDown", false)).toBe(2);
    expect(keyKnob(shapes, 11, "ArrowUp", false)).toBe(11);
    expect(keyKnob(shapes, 5, "Home", false)).toBe(0);
    expect(keyKnob(shapes, 5, "End", false)).toBe(11);
    expect(wheelSteps(shapes, 0, -100, false)).toEqual({ steps: 1, acc: 40 });
    expect(dragKnob(shapes, 0, 0, -10, false)).toBe(0);
    expect(dragKnob(shapes, 0, 0, -50, false)).toBe(2);
    expect(dragKnob(optionRange(2), 0, 0, -40, false)).toBe(1);
    expect(detentAngles(optionRange(3))).toEqual([-135, 0, 135]);
  });

  it("cover any integer range: velocity, bend, octave, tempo, tweaks with a step", () => {
    const bend = knobRange(-200, 200);
    expect(knobAngle(bend, 0)).toBe(0);
    expect(keyKnob(bend, 0, "ArrowUp", true)).toBe(16);
    expect(snapKnob(knobRange(10, 600, 10), 444)).toBe(440);
    expect(snapKnob(knobRange(1, 127), 0)).toBe(1);
    expect(snapKnob(knobRange(1, 127), Number.NaN)).toBe(1);
    expect(isDetented(knobRange(-4, 4))).toBe(true);
    expect(keyKnob(knobRange(-4, 4), 0, "ArrowDown", false)).toBe(-1);
  });

  it("draw a 270° arc and the hub's cross-axle socket", () => {
    expect(knobAngle(BYTE_RANGE, 0)).toBe(-135);
    expect(knobAngle(BYTE_RANGE, 255)).toBe(135);
    expect(arcPath(0, 0, 10, 0, 90)).toBe("M 0.00 -10.00 A 10 10 0 0 1 10.00 0.00");
    expect(crossPath(0, 0, 5, 2, 0).split(" L ")).toHaveLength(12);
    expect(crossPath(0, 0, 5, 2, 0).startsWith("M -1.00 -5.00")).toBe(true);
  });

  it("line the knob columns up with the encoders: two of the device's 17 columns each", () => {
    expect(ENCODER_SHARE).toBeCloseTo(2 / 17, 10);
    expect([0, 1, 2, 3].map(encoderX)).toEqual([600, 720, 840, 960]);
  });
});

describe("presets", () => {
  it("starts a track with its slot's index 0, else the defaults", () => {
    expect(presetSlot(TRACK.lead)).toBe(1);
    expect(presetSlot(TRACK.fx1)).toBe(0);
    expect(presetsFor(presets, "synth", TRACK.lead).map((p) => p.name)).toEqual(["lead", "lead 2"]);
    expect(startBytes(presets, "synth", TRACK.lead)).toEqual(values(2));
    expect(startBytes(presets, "synth", TRACK.chord)[P.lfoDepth]).toBe(128);
    expect(startBytes([], "fx", TRACK.fx1)).toEqual(modelBytes(TRACK.fx1));
  });

  it("gives the arp track's preset the arpeggiator's bytes when it holds the LFO page's defaults", () => {
    const lfo = [...values(5).slice(0, 13), 128, 100, 255, 0, 0];
    const arpPreset = [{ slot: 2, index: 0, name: "pluck", values: lfo }];
    expect(startBytes(arpPreset, "synth", TRACK.arp).slice(13, 17)).toEqual([127, 0, 0, 0]);
    expect(presetBytes(lfo, "synth", TRACK.lead)).toEqual(lfo);
    expect(presetBytes(lfo, "drum", TRACK.arp)).toEqual(lfo);
    expect(startBytes([], "synth", TRACK.arp).slice(13, 17)).toEqual([127, 0, 0, 0]);
  });

  it("overwrites a preset in place, keeping its name, place and other fields", () => {
    const list = [
      { slot: 1, index: 0, name: "lead", default_octave: 0, values: values(2) },
      { slot: 1, index: 1, name: "lead 2", values: values(3), extra: true } as Preset,
    ];
    const next = writePreset(list, { slot: 1, index: 1, name: "lead 2", default_octave: -1, values: values(9) });
    expect(next).toHaveLength(2);
    expect(next[1]).toEqual({ slot: 1, index: 1, name: "lead 2", default_octave: -1, values: values(9), extra: true });
    expect(list[1]!.values).toEqual(values(3));
  });

  it("adds a new preset at the slot's first free index, in slot and index order", () => {
    const list = [
      { slot: 0, index: 0, name: "bass", values: values(1) },
      { slot: 1, index: 0, name: "lead", values: values(2) },
      { slot: 1, index: 2, name: "lead 3", values: values(2) },
      { slot: 3, index: 0, name: "pad", values: values(4) },
    ];
    expect(nextPresetIndex(list, 1)).toBe(1);
    expect(nextPresetIndex(list, 2)).toBe(0);
    const next = writePreset(list, { slot: 1, index: 1, name: "new", default_octave: 0, values: values(7) });
    expect(next.map((p) => `${p.slot}/${p.index}`)).toEqual(["0/0", "1/0", "1/1", "1/2", "3/0"]);
    const arp = writePreset(list, { slot: 2, index: 0, name: "arp", default_octave: 0, values: values(7) });
    expect(arp.map((p) => `${p.slot}/${p.index}`)).toEqual(["0/0", "1/0", "1/2", "2/0", "3/0"]);
    const full = Array.from({ length: 14 }, (_, index) => ({ slot: 2, index, name: `p${index}`, values: values(0) }));
    expect(nextPresetIndex(full, 2)).toBeNull();
    expect(nextPresetIndex(full, 1)).toBe(0);
  });

  it("keeps 11 characters of a name, as the device", () => {
    expect(PRESET_NAME_MAX).toBe(11);
    expect(presetName("  super   saw  lead pad ")).toBe("super saw l");
    expect(presetName("abcdefghij ")).toBe("abcdefghij");
    expect(presetName("   ")).toBe("");
    expect(presetSlotFor("synth", TRACK.chord)).toBe(3);
    expect(presetSlotFor("drum", 2)).toBe(0);
  });

  it("writes presets.json exactly as the repository formats it", () => {
    for (const file of ["engines/supasaw/presets.json", "dev/sdk/templates/synth/presets.json"]) {
      const text = readFileSync(join(import.meta.dirname, "../../..", file), "utf8");
      expect(presetsFileJson(JSON.parse(text) as Preset[]), file).toBe(text);
    }
  });
});

describe("tape", () => {
  it("starts the grid from plug.json's pattern, else empty, and writes it back without the trailing empty steps", () => {
    expect(patternSteps()).toEqual(Array(16).fill(-1));
    expect(patternSteps([12, null, 0])).toEqual([12, -1, 0, ...Array(13).fill(-1)]);
    expect(patternSteps([24, -1, 1.5, 3])).toEqual([-1, -1, -1, 3, ...Array(12).fill(-1)]);
    expect(stepsPattern([12, -1, 0, ...Array(13).fill(-1)])).toEqual([12, null, 0]);
    expect(stepsPattern(Array(16).fill(-1))).toEqual([]);
    expect(sameSteps([12, -1, 0], [12, -1, 0, -1])).toBe(true);
    expect(sameSteps([12], [11])).toBe(false);
  });

  it("sends the grid's keys as the tape's notes, an empty step as -1", () => {
    expect(tapeNotes([0, -1, 23])).toEqual([53, -1, 76]);
  });
});

describe("punch-in", () => {
  it("reads TE's note map: octave picks the track or group, key the effect", () => {
    expect(punchIn(5)).toEqual({ target: 0, effect: 0 });
    expect(punchIn(5 + 12 * 5 + 3)).toEqual({ target: 5, effect: 3 });
    // the groups' 7th, 8th and 10th keys play echo, fill A, fill B
    expect([6, 7, 9, 5].map((k) => PUNCH_IN_EFFECTS[punchIn(5 + 12 * 8 + k).effect])).toEqual([
      "echo",
      "fill A",
      "fill B",
      "pitch",
    ]);
    expect([punchInShows(2, 8), punchInShows(5, 8), punchInShows(5, 9), punchInShows(12, 3)]).toEqual([
      true,
      false,
      true,
      true,
    ]);
  });
});

describe("step components", () => {
  it("lists them in TE's order with their bits and settings", () => {
    const settings = new Array<number>(16).fill(0);
    settings[0] = 3;
    settings[12] = 7;
    const list = stepComponents({ components: (1 << 0) | (1 << 12), settings });
    expect(list.filter((c) => c.on).map((c) => [c.name, c.value])).toEqual([
      ["pulse", 3],
      ["t-spark", 7],
    ]);
    expect(list.map((c) => c.group).join(" ")).toBe(
      "trig trig trig trig trig trig variation variation variation variation variation special special special",
    );
  });
});
