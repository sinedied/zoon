import { describe, expect, it } from "vitest";
import { Levels } from "../src/audio/levels.ts";

const RATE = 44100;

/** A 997 Hz sine at `db` dBFS in both channels for `seconds`. */
function sine(levels: Levels, db: number, seconds: number, from = 0): number {
  const a = 10 ** (db / 20);
  const n = Math.round(seconds * RATE);
  for (let i = 0; i < n; i++) {
    const x = a * Math.sin((2 * Math.PI * 997 * (from + i)) / RATE);
    levels.add(x, x);
  }
  return from + n;
}

describe("the meters' levels", () => {
  it("reads a −23 dBFS sine as −23 LUFS, short-term and integrated (EBU Tech 3341 case 1)", () => {
    const levels = new Levels(RATE);
    sine(levels, -23, 20);
    const v = levels.view;
    expect(v.shortTerm).toBeCloseTo(-23, 1);
    expect(v.integrated).toBeCloseTo(-23, 1);
    // a sine's RMS is its peak − 3.01 dB
    expect(20 * Math.log10(v.rms)).toBeCloseTo(-26.01, 1);
    expect(20 * Math.log10(v.peakMax[0])).toBeCloseTo(-23, 2);
  });

  it("gates out quieter parts and silence from the integrated loudness (cases 3 and 4) and from the RMS", () => {
    const levels = new Levels(RATE);
    let at = 0;
    for (const [db, s] of [
      [-72, 10],
      [-36, 10],
      [-23, 60],
      [-36, 10],
      [-72, 10],
    ] as const) {
      at = sine(levels, db, s, at);
    }
    expect(levels.view.integrated).toBeCloseTo(-23, 1);

    levels.reset();
    expect(levels.view).toEqual({ peakMax: [0, 0], rms: 0, shortTerm: null, integrated: null });
    sine(levels, -20, 10);
    // past the short-term window's 3 s: silence, though the filter's tail never quite reaches 0
    for (let i = 0; i < 4 * RATE; i++) levels.add(0, 0);
    expect(20 * Math.log10(levels.view.rms)).toBeCloseTo(-23.01, 1);
    expect(levels.view.shortTerm).toBeNull();
    // EBU's tolerance: ±0.1 LU (its blocks overlapping the sine's ends count too)
    expect(Math.abs(levels.view.integrated! + 20)).toBeLessThan(0.1);
  });
});
