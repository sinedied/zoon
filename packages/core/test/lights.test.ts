import { describe, expect, it } from "vitest";
import { hueToRgb, LightsEngine, LightsPlayer, lightAnimationOf, lightPatternOf } from "../src/live/lights.ts";
import type { LiveModel } from "../src/live/model.ts";

/** The lights track's bytes: main colour, alternate colour, speed (128 stands still), intensity. */
function bytes(main: number, alt = 0, speed = 128, intensity = 255): number[] {
  const b = new Array(18).fill(0);
  b[0] = main;
  b[1] = alt;
  b[8] = speed;
  b[9] = intensity;
  return b;
}

const none = new Array<boolean>(14).fill(false);
const holding = (...types: number[]) => none.map((_, i) => types.includes(i));
/** The units not black. */
const lit = (leds: Uint8Array) =>
  Array.from({ length: 16 }, (_, i) => i).filter((i) => leds[3 * i]! + leds[3 * i + 1]! + leds[3 * i + 2]! > 0);
const unit = (leds: Uint8Array, i: number) => Array.from(leds.subarray(3 * i, 3 * i + 3));

describe("the lights engine", () => {
  it("maps keys to animations and patterns, hues to colours", () => {
    expect(lightAnimationOf(53)).toBe(0);
    expect(lightAnimationOf(64)).toBe(6);
    expect(lightAnimationOf(40)).toBe(13);
    expect(lightAnimationOf(54)).toBeNull();
    expect(lightPatternOf(75)).toBe(9);
    expect([0, 16, 119, 138, 167, 208, 224].map(hueToRgb)).toEqual([
      [255, 0, 0],
      [255, 128, 0],
      [0, 71, 255],
      [80, 0, 255],
      [255, 0, 199],
      [255, 128, 128],
      [255, 255, 255],
    ]);
  });

  it("lights the pattern in the main colour, at full intensity 254", () => {
    const e = new LightsEngine();
    const leds = e.tick({ bytes: bytes(0), pattern: 0, held: none });
    expect(lit(leds)).toHaveLength(16);
    expect(unit(leds, 3)).toEqual([254, 0, 0]);
  });

  it("scrolls TE's default sound right a place every 48 ticks", () => {
    const e = new LightsEngine();
    const at: number[][] = [];
    for (let t = 0; t < 192; t++) at.push(lit(e.tick({ bytes: bytes(167, 0, 187), pattern: 5, held: none })));
    expect(at[0]).toEqual([0, 4, 8, 12]);
    expect(unit(e.tick({ bytes: bytes(167, 0, 187), pattern: 5, held: none }), 0)).toEqual([254, 0, 198]);
    expect(at[46]).toEqual([0, 4, 8, 12]);
    expect(at[47]).toEqual([1, 5, 9, 13]);
    expect(at[95]).toEqual([2, 6, 10, 14]);
  });

  it("scrolls left fast toward unit 0", () => {
    const e = new LightsEngine();
    const at = Array.from({ length: 9 }, () => lit(e.tick({ bytes: bytes(32, 0, 0), pattern: 7, held: none })));
    expect([at[0], at[2], at[5], at[8]]).toEqual([
      [7, 8],
      [6, 7],
      [5, 6],
      [4, 5],
    ]);
  });

  it("flashes from the tick after the key, then fades as TE's engine does", () => {
    const e = new LightsEngine();
    const red: number[] = [];
    for (let t = 0; t < 40; t++) {
      red.push(e.tick({ bytes: bytes(0), pattern: 9, held: t < 10 ? holding(4) : none })[0]!);
    }
    expect(red[0]).toBe(0);
    expect(red.slice(1, 11)).toEqual(new Array(10).fill(254));
    expect(red.slice(11, 16)).toEqual([242, 230, 218, 207, 197]);
  });

  it("mirrors, inverts and takes the alternate colour", () => {
    const e = new LightsEngine();
    expect(lit(e.tick({ bytes: bytes(64), pattern: 1, held: holding(0) }))).toEqual([8, 9, 10, 11, 12, 13, 14, 15]);
    expect(lit(e.tick({ bytes: bytes(64), pattern: 1, held: holding(0, 1) }))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(unit(e.tick({ bytes: bytes(0, 160, 128, 200), pattern: 0, held: holding(2) }), 0)).toEqual([199, 0, 199]);
    expect(unit(e.tick({ bytes: bytes(0, 160, 128, 200), pattern: 0, held: none }), 0)).toEqual([199, 0, 0]);
  });

  it("sweeps, strobes and cycles on its 50 Hz clock", () => {
    const e = new LightsEngine();
    const sweep: number[][] = [];
    for (let f = 0; f < 34; f++) {
      sweep.push(lit(e.tick({ bytes: bytes(0), pattern: 9, held: f < 2 ? holding(8) : none })));
      e.update();
    }
    expect([sweep[0], sweep[2], sweep[31], sweep[32]]).toEqual([[15], [14], [0], []]);

    const s = new LightsEngine();
    const strobe: number[] = [];
    for (let f = 0; f < 9; f++) {
      strobe.push(lit(s.tick({ bytes: bytes(255), pattern: 0, held: holding(10) })).length);
      s.update();
    }
    expect(strobe).toEqual([0, 0, 0, 0, 16, 16, 16, 16, 0]);

    const c = new LightsEngine();
    const cycle: number[][] = [];
    for (let f = 0; f < 33; f++) {
      cycle.push(unit(c.tick({ bytes: bytes(0), pattern: 0, held: holding(3) }), 0));
      c.update();
    }
    expect(cycle[11]).toEqual([254, 175, 0]);
    expect(cycle[32]).toEqual([0, 254, 0]);
  });

  it("draws the random mask from TE's generator", () => {
    const e = new LightsEngine();
    expect(lit(e.tick({ bytes: bytes(0), pattern: 9, held: holding(5) }))).toEqual([
      0, 1, 2, 4, 5, 6, 8, 9, 10, 11, 13, 14, 15,
    ]);
  });
});

describe("the lights player", () => {
  /** A model playing a kick (note 53) on step 1 and the note follow (E4) held on the lights track all pattern. */
  function model(): LiveModel {
    const track = (t: number) => ({
      plugId: t === 0 || t === 14 ? 1 : 0,
      stepCount: 16,
      timing: 5,
      stepLength: 1,
      quantize: 0,
      reserved8: 0,
      noteLength: 64,
    });
    const notes = (t: number, s: number) =>
      s !== 0
        ? []
        : t === 0
          ? [{ note: 53, velocity: 100, duration: 2560, micro: 0 }]
          : t === 14
            ? [{ note: 64, velocity: 100, duration: 98303, micro: 0 }]
            : [];
    return {
      global: { block: { tempo: 120 } },
      play: { playing: true },
      position: { steps: new Array(16).fill(0), step: 0, at: 0 },
      ui: null,
      sound: (t: number) => (t === 14 ? { bytes: bytes(138, 119, 128), locked: [] } : null),
      track,
      notes,
      step: () => ({ components: 0, settings: [], locks: new Array(18).fill(0), locked: new Array(18).fill(false) }),
      mutes: () => new Array(16).fill(0),
    } as unknown as LiveModel;
  }

  it("plays the pattern: the kick lights unit 5 in the main colour, the note follow hides the pattern", () => {
    const p = new LightsPlayer();
    const m = model();
    p.advance(m, 0);
    const leds = p.advance(m, 0.003);
    expect(lit(leds)).toEqual([5]);
    expect(unit(leds, 5)).toEqual([79, 0, 254]);
    // the lights note ends a tick before the loop: the plain pattern shows on that tick
    const tick = 60 / (120 * 96);
    for (let t = 0.1; t < 383 * tick; t += 0.1) p.advance(m, t);
    expect(lit(p.advance(m, 383 * tick + tick / 2))).toEqual([0, 4, 8, 12]);
    expect(lit(p.advance(m, 384 * tick + tick / 2))).toEqual([5]);
  });
});
