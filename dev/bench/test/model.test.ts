import { describe, expect, it } from "vitest";
import { contractMessages } from "../src/model/contract.ts";
import { arcPath, dialAngle, dragValue, keyValue, wheelValue } from "../src/model/dial.ts";
import { clampOctave, KEYBOARD, KEYS, keyboardLegend, keyNote, noteKey, noteName } from "../src/model/keys.ts";
import { parseMidi, routeMidi } from "../src/model/midi.ts";
import {
  ccToByte,
  DEFAULT_FX_TIMING,
  defaultBytes,
  FX_TIMING,
  formatFilter,
  formatFxTiming,
  formatLfoShape,
  formatLfoSpeed,
  formatPan,
  lfoDepth,
  lfoShape,
  lfoSpeedHz,
  lfoTarget,
  MODEL_BYTES,
  modelBytes,
  noteStyle,
  P,
  paramView,
  paramWord,
  TRACK,
  tracksFor,
} from "../src/model/params.ts";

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
    expect([0, 21, 22, 43, 64, 86, 107, 127].map(formatLfoShape)).toEqual([
      "sine",
      "sine",
      "triangle",
      "square",
      "ramp up",
      "random",
      "tilt",
      "tilt",
    ]);
    expect([128, 149, 171, 192, 213, 233, 234, 255].map(formatLfoShape)).toEqual([
      "sine · note",
      "triangle · note",
      "square · note",
      "ramp up · note",
      "random · note",
      "random · note",
      "one-shot",
      "one-shot",
    ]);
    for (let b = 0; b < 256; b++) expect(lfoShape(b)).toBeDefined();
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
    expect(MODEL_BYTES[TRACK.fx1]?.[0]).toBe(160);
  });

  it("names the FX timings", () => {
    expect(FX_TIMING).toHaveLength(24);
    expect(formatFxTiming(DEFAULT_FX_TIMING)).toBe("3/16");
    expect(formatFxTiming(0)).toBe("1/128");
    expect(formatFxTiming(-5)).toBe("1/128");
    expect(formatFxTiming(99)).toBe(formatFxTiming(23));
  });

  it("words the engine contract like opzsim", () => {
    expect(contractMessages(0, 0)).toEqual([]);
    const m = contractMessages(1 | 16 | 32, 1 << 11);
    expect(m).toHaveLength(4);
    expect(m[0]).toMatch(/updateParametersADSR/);
    expect(m[1]).toMatch(/^level/);
    expect(m[2]).toMatch(/^pan/);
    expect(m[3]).toMatch(/params\[11\] \(level\)/);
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

  it("lays the computer keyboard out like the OP-Z: white keys on letter rows, black keys above", () => {
    const indices = Object.values(KEYBOARD).sort((a, b) => a - b);
    expect(indices).toEqual(Array.from({ length: 24 }, (_, i) => i));
    for (const [code, i] of Object.entries(KEYBOARD)) {
      const black = KEYS[i]!.black;
      expect(black, code).toBe(/^(KeyS|KeyD|KeyF|KeyH|KeyJ|Digit\d)$/.test(code));
    }
    expect(keyboardLegend(0)).toBe("z");
    expect(keyboardLegend(13)).toBe("2");
  });
});

describe("dials", () => {
  it("turn with drags, the wheel and keys, clamped to a byte", () => {
    expect(dragValue(100, 0, -20, false)).toBe(120);
    expect(dragValue(100, 20, 0, true)).toBe(105);
    expect(dragValue(250, 0, -100, false)).toBe(255);
    expect(wheelValue(100, -1, false)).toBe(104);
    expect(wheelValue(100, 1, true)).toBe(99);
    expect(keyValue(10, "ArrowUp", false)).toBe(11);
    expect(keyValue(10, "ArrowDown", true)).toBe(0);
    expect(keyValue(10, "End", false)).toBe(255);
    expect(keyValue(10, "a", false)).toBeNull();
  });

  it("draw a 270° arc", () => {
    expect(dialAngle(0)).toBe(-135);
    expect(dialAngle(255)).toBe(135);
    expect(arcPath(0, 0, 10, 0, 90)).toBe("M 0.00 -10.00 A 10 10 0 0 1 10.00 0.00");
  });
});

describe("midi", () => {
  it("parses notes, CCs and bend", () => {
    expect(parseMidi([0x95, 60, 100])).toEqual({ type: "note", channel: 5, note: 60, velocity: 100 });
    expect(parseMidi([0x85, 60, 64])).toEqual({ type: "note", channel: 5, note: 60, velocity: 0 });
    expect(parseMidi([0xb8, 1, 127])).toEqual({ type: "cc", channel: 8, cc: 1, value: 127 });
    expect(parseMidi([0xe5, 0, 64])).toEqual({ type: "bend", channel: 5, value: 0 });
    expect(parseMidi([0xf8])).toBeNull();
  });

  it("routes by the OP-Z's channels: the engine's track, FX1 and FX2", () => {
    const lead = { track: TRACK.lead, omni: false };
    expect(routeMidi({ type: "note", channel: 5, note: 60, velocity: 90 }, lead)).toEqual({
      kind: "note",
      note: 60,
      velocity: 90,
    });
    expect(routeMidi({ type: "note", channel: 4, note: 60, velocity: 90 }, lead)).toBeNull();
    expect(routeMidi({ type: "note", channel: 4, note: 60, velocity: 90 }, { ...lead, omni: true })).not.toBeNull();
    expect(routeMidi({ type: "cc", channel: 5, cc: 1, value: 64 }, lead)).toEqual({
      kind: "param",
      track: 5,
      index: P.p1,
      value: 128,
    });
    expect(routeMidi({ type: "cc", channel: 8, cc: 16, value: 127 }, lead)).toEqual({
      kind: "param",
      track: TRACK.fx1,
      index: P.level,
      value: 255,
    });
    expect(routeMidi({ type: "cc", channel: 4, cc: 1, value: 1 }, lead)).toBeNull();
    expect(routeMidi({ type: "cc", channel: 5, cc: 74, value: 1 }, lead)).toBeNull();
    expect(routeMidi({ type: "bend", channel: 5, value: -8192 }, lead)).toEqual({ kind: "bend", cents: -200 });
  });
});
