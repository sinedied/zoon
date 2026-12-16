import { describe, expect, it } from "vitest";
import { NOTE_OFFSETS, PATTERN_LAYOUT, PATTERN_SIZE, SLOTS_PER_STEP } from "../src/formats/pattern.ts";
import { chordFields, chordKeyName, chordModeName, chordNoteName } from "../src/live/chord.ts";

type Notes = [step: number, note: number, steps?: number][];

/** A pattern with these tracks marked on master and these notes (1-based steps), each a step long unless said. */
function pattern(marked: number[], notes: Record<number, Notes>): Uint8Array {
  const p = new Uint8Array(PATTERN_SIZE);
  const view = new DataView(p.buffer);
  for (let slot = 0; slot < 16 * SLOTS_PER_STEP; slot++)
    p[PATTERN_LAYOUT.notes + slot * PATTERN_LAYOUT.noteRecord + 4] = 0xff;
  for (let t = 0; t < 16; t++) {
    const at = PATTERN_LAYOUT.tracks + t * PATTERN_LAYOUT.trackRecord;
    p[at + 4] = 16;
    p[at + 6] = 1;
    p[at + 9] = 64;
  }
  view.setUint16(
    PATTERN_LAYOUT.masterSend,
    marked.reduce((m, t) => m | (1 << t), 0),
    true,
  );
  for (const [track, list] of Object.entries(notes)) {
    const used = new Map<number, number>();
    for (const [step, note, steps = 1] of list) {
      const slot = used.get(step) ?? 0;
      used.set(step, slot + 1);
      const at = PATTERN_LAYOUT.notes + ((step - 1) * SLOTS_PER_STEP + NOTE_OFFSETS[+track]! + slot) * 8;
      view.setInt32(at, steps * 24 * 256, true);
      p[at + 4] = note;
      p[at + 5] = 100;
    }
  }
  return p;
}

const six = (p: Uint8Array, step: number | null, style = 0) => {
  const f = chordFields(p, { step, style });
  return [f.baseNote, f.baseKey, f.baseAlt, f.targetNote, f.targetKey, f.targetAlt, f.offset];
};

const BASS: Notes = [
  [1, 48],
  [9, 48],
  [5, 52],
  [13, 55],
];
const MASTER: Notes = [
  [1, 60],
  [5, 65],
  [9, 67],
];

describe("the master chord", () => {
  it("finds F major with root C in a plain C triad, and the chord on each master step (V1)", () => {
    const p = pattern([4], { 4: BASS, 11: MASTER });
    expect(six(p, 0)).toEqual([0, 5, 0, 0, 5, 0, 0]);
    expect(six(p, 6)).toEqual([0, 5, 0, 5, 5, 0, 5]);
    expect(six(p, 15)).toEqual([0, 5, 0, 7, 5, 0, 7]);
    expect([chordKeyName(5, 0), chordModeName(5, 0, 0), chordModeName(5, 0, 7)]).toEqual(["f", "mixo", "dorian"]);
  });

  it("finds C major once a B is counted (V2)", () => {
    const p = pattern([4, 5], {
      4: BASS,
      5: [
        [3, 71],
        [11, 71],
      ],
      11: MASTER,
    });
    expect(six(p, 0)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(six(p, 4)).toEqual([0, 0, 0, 5, 0, 0, 5]);
    expect(chordModeName(0, 0, 5)).toBe("lydian");
  });

  it("moves to another key, or to none (V4)", () => {
    const p = pattern([4, 5], {
      4: BASS,
      5: [
        [3, 71],
        [11, 71],
      ],
      11: [
        [1, 60],
        [5, 66],
        [9, 61],
        [9, 62],
        [9, 63],
      ],
    });
    expect(six(p, 4)).toEqual([0, 0, 0, 6, 7, 0, 6]);
    expect([chordKeyName(7, 0), chordNoteName(7, 0, 6), chordModeName(7, 0, 6)]).toEqual(["g", "f♯", "loco"]);
    expect(six(p, 9)).toEqual([0, 0, 0, 1, -1, 1, 1]);
  });

  it("finds a harmonic minor (V5)", () => {
    const p = pattern([4, 5], {
      4: [
        [1, 45],
        [9, 45],
        [5, 48],
        [13, 52],
      ],
      5: [[7, 56]],
      11: [
        [1, 57],
        [5, 64],
        [5, 68],
        [5, 71],
        [9, 53],
      ],
    });
    expect(six(p, 0)).toEqual([9, 0, 1, 9, 0, 0, -12]);
    expect(six(p, 5)).toEqual([9, 0, 1, 4, 0, 1, -5]);
    expect([chordKeyName(0, 1), chordModeName(0, 1, 9), chordModeName(0, 1, 4)]).toEqual(["a", "minor *", "phryg *"]);
  });

  it("has no key without a marked bass, lead, arp or chord track, and no chord stopped (V3, V9)", () => {
    expect(six(pattern([3], { 4: BASS, 11: MASTER }), 6)).toEqual([0, -1, 0, 5, -1, 0, 5]);
    expect(six(pattern([4], { 4: BASS, 11: MASTER }), null)).toEqual([0, 5, 0, 0, 5, 0, 0]);
  });

  it("follows the sounding master notes in free style (V8)", () => {
    const p = pattern([4, 5], {
      4: BASS,
      5: [
        [3, 71],
        [11, 71],
      ],
      11: [
        [1, 60, 2],
        [5, 67],
        [9, 65, 12],
      ],
    });
    // F4 (from step 9, 12 steps long) still sounds on the next loop's steps 1–4: with C4 the lowest, C, wins
    expect(six(p, 0, 255).slice(3)).toEqual([0, 0, 0, 0]);
    expect(six(p, 1, 255).slice(3)).toEqual([0, 0, 0, 0]);
    expect(six(p, 2, 255)[3]).toBe(5);
    expect(six(p, 4, 255)[3]).toBe(7);
    expect(six(p, 5, 255).slice(3)).toEqual([0, 0, 0, 0]);
  });
});
