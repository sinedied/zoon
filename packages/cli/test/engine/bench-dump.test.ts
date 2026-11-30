import { describe, expect, it } from "vitest";
import { readWav } from "../../src/ab/wav.ts";
import { dumpName, dumpWav } from "../../src/commands/cycles.ts";
import { parseAudioLine, parseLines } from "../../src/engine/bench.ts";

describe("opz cycles --dump", () => {
  it("reads an A line's hex words as signed Q31", () => {
    expect(Array.from(parseAudioLine("A 7fffffff 80000000 00000001 ffffffff"))).toEqual([
      0x7fffffff, -0x80000000, 1, -1,
    ]);
  });

  it("collects A lines under the case started before them, none before the first", () => {
    const p = parseLines(
      ["A 00000001", "C case=0", "A 00000002", "A 00000003", "R case=0 max=1", "C case=1", "A 00000004"].join("\n"),
    );
    expect([...p.audio.keys()]).toEqual([0, 1]);
    expect(p.audio.get(0)!.map((b) => b[0])).toEqual([2, 3]);
    expect(p.audio.get(1)!.map((b) => b[0])).toEqual([4]);
    expect(p.results).toHaveLength(1);
  });

  it("writes the interleaved output as a stereo WAV that reads back the same", () => {
    const audio = Int32Array.from([0x40000000, -0x40000000, 0, 0x7fffffff]);
    const wav = readWav(dumpWav(audio));
    expect(wav.rate).toBe(44100);
    expect(wav.channels).toHaveLength(2);
    expect(Array.from(wav.channels[0]!)).toEqual([0.5, 0]);
    expect(wav.channels[1]![0]).toBe(-0.5);
    expect(wav.channels[1]![1]).toBeCloseTo(1, 6);
  });

  it("names each file by case index and a slug of its name", () => {
    expect(dumpName(3, "P1/P2 corners: 0, 255")).toBe("03-p1-p2-corners-0-255.wav");
  });
});
