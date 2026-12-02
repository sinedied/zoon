import { describe, expect, it } from "vitest";
import { parseLines, soakStats } from "../../src/engine/bench.ts";
import { soakCases } from "../../src/engine/cases.ts";

const presets = [{ slot: 0, index: 0, name: "p", values: new Array(18).fill(7) }];

describe("opz crashcheck --soak", () => {
  it("splits the blocks into cases on consecutive seeds, the last one shorter", () => {
    const cases = soakCases("synth", [4, 5, 6, 7], 45_000, 10, presets);
    expect(cases.map((c) => c.blocks)).toEqual([20_000, 20_000, 5_000]);
    expect(cases.map((c) => c.soak!.seed)).toEqual([10, 11, 12]);
  });

  it("derives a case from its seed alone, so --seed replays it", () => {
    const run = soakCases("synth", [4, 5, 6, 7], 60_000, 1, presets);
    const replay = soakCases("synth", [4, 5, 6, 7], 1_234, 3, presets)[0]!;
    expect(replay.soak).toEqual(run[2]!.soak);
    expect(replay.params).toEqual(run[2]!.params);
    expect(replay.blocks).toBe(1_234);
  });

  it("plays instruments on their tracks, alone or all at once; effects on one track", () => {
    const synth = soakCases("synth", [4, 5, 6, 7], 400_000, 1);
    for (const c of synth) {
      expect(c.soak!.tracks.every((t) => t >= 4 && t <= 7)).toBe(true);
      expect(c.notes).toHaveLength(c.soak!.tracks.length);
      expect(c.pitch).toHaveLength(c.notes.length);
      expect(c.notes.length).toBeLessThanOrEqual(24);
    }
    expect(synth.some((c) => new Set(c.soak!.tracks).size === 4)).toBe(true);
    expect(synth.some((c) => new Set(c.soak!.tracks).size === 1)).toBe(true);
    for (const c of soakCases("fx", [8, 9], 200_000, 1)) {
      expect(c.soak!.tracks).toEqual([c.track]);
      expect([8, 9]).toContain(c.track);
    }
  });

  it("reads the S line and the last progress line of the case running", () => {
    const words = Array.from({ length: 18 }, (_, i) => `w${String.fromCharCode(97 + i)}=${i}`).join(" ");
    const p = parseLines(
      [
        "C case=0",
        "P case=0 block=256",
        `S case=0 seed=5 blocks=300 notes=40 steals=9 torn=3 reinits=2 isr=4 rmax=12000 rblock=99 rvoice=1 rtrack=6 bmax=30000 bblock=98 bvoices=3 ${words}`,
        "C case=1",
        "P case=1 block=256",
        "P case=1 block=512",
      ].join("\n"),
    );
    expect(p.block).toBe(512);
    const s = soakStats(p.soaks.get(0)!);
    expect(s).toMatchObject({ seed: 5, notes: 40, steals: 9, torn: 3, reinits: 2, isrNotes: 4 });
    expect(s.render).toMatchObject({ cycles: 12000, block: 99, voice: 1, track: 6 });
    expect(s.render.params).toEqual(Array.from({ length: 18 }, (_, i) => i));
    expect(s.block).toEqual({ cycles: 30000, block: 98, voices: 3 });
  });
});
