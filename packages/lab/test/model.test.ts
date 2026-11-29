import { P, TRACK } from "@zoon/core/play/params.ts";
import { describe, expect, it } from "vitest";
import { ARCHIVO, brandPlacement, LETTERS } from "../src/model/brand.ts";
import { contractMessages } from "../src/model/contract.ts";
import { parseMidi, routeMidi } from "../src/model/midi.ts";
import { followPeak, formatScopeGain, SCOPE_MAX_GAIN, scopeGain } from "../src/model/scope.ts";

describe("engine contract", () => {
  it("words the engine contract like opzsim", () => {
    expect(contractMessages(0, 0)).toEqual([]);
    const m = contractMessages(1 | 16 | 32, 1 << 11);
    expect(m).toHaveLength(4);
    expect(m[0]).toMatch(/updateParametersADSR/);
    expect(m[1]).toMatch(/^level/);
    expect(m[2]).toMatch(/^pan/);
    expect(m[3]).toMatch(/params\[11\] \(level\)/);
    expect(contractMessages(0, 1 << 17)).toHaveLength(1);
    expect(contractMessages(0, 1 << 17, true)).toEqual([]);
  });
});

describe("the scope's automatic gain", () => {
  it("follows the peak up at once and down over a second, filling the scope between 0 and +40 dB", () => {
    expect(followPeak(0.1, 0.5, 16)).toBe(0.5);
    expect(followPeak(0.5, 0.1, 1000)).toBeCloseTo(0.5 / Math.E);
    expect(followPeak(0.5, 0, 0)).toBe(0.5);
    expect(scopeGain(0.09)).toBeCloseTo(10);
    expect(formatScopeGain(scopeGain(0.09))).toBe("+20 dB");
    // never smaller than the signal, never louder than +40 dB, nothing for silence
    expect(scopeGain(1)).toBe(1);
    expect(formatScopeGain(scopeGain(1))).toBe("0 dB");
    expect(scopeGain(0.0001)).toBe(SCOPE_MAX_GAIN);
    expect(formatScopeGain(SCOPE_MAX_GAIN)).toBe("+40 dB");
    expect(scopeGain(0)).toBe(1);
  });
});

describe("the nav bar's brand", () => {
  it(`centres the wordmark's letters and "lab" on the picker text's x-height middle`, () => {
    const b = brandPlacement(ARCHIVO);
    // the picker's 14 px text: line box 15 centred in 36 → baseline 22.5; x-height 7.364 → the line at 18.818
    expect(b.centre).toBeCloseTo(18.818, 3);
    // the letters are 100 of the logo's 133-unit em: 18.05 of its 24 px, centred on the line
    expect(b.logoTop + (24 * LETTERS) / 2).toBeCloseTo(b.centre, 6);
    // "lab" (18 px, line-height 1: its baseline 15 px into its box) has its ascender-to-baseline span centred too
    const baseline = b.wordTop + 15;
    expect(baseline - ARCHIVO.word.inkAscent / 2).toBeCloseTo(b.centre, 6);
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
