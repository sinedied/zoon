import { describe, expect, it } from "vitest";
import { FileLoop, GrooveLoop, grooveGain } from "../src/audio/loop.ts";

const BEAT_120 = 22050;

function render(loop: { fill(out: Int32Array): void }, frames: number): Int32Array {
  const all = new Int32Array(2 * frames);
  const block = new Int32Array(128);
  for (let at = 0; at < frames; at += 64) {
    loop.fill(block);
    all.set(block.subarray(0, Math.min(128, 2 * (frames - at))), 2 * at);
  }
  return all;
}

describe("the loop", () => {
  it("is zoon's groove: the same bits every time, repeating every two bars at 120 BPM", () => {
    const frames = 8 * BEAT_120 + 4096;
    const a = render(new GrooveLoop(120), frames);
    const b = render(new GrooveLoop(120), frames);
    expect(a).toEqual(b);
    // two bars later, the same frames
    expect(a.subarray(2 * 8 * BEAT_120, 2 * (8 * BEAT_120 + 2048))).toEqual(a.subarray(0, 2 * 2048));
    // loud enough to hear, never clipping
    let peak = 0;
    let sum = 0;
    for (const v of a) {
      const x = Math.abs(v) / 2 ** 31;
      peak = Math.max(peak, x);
      sum += x * x;
    }
    expect(20 * Math.log10(peak)).toBeLessThan(-3);
    expect(10 * Math.log10(sum / a.length)).toBeGreaterThan(-35);
    // rewind starts it over
    const g = new GrooveLoop(120);
    const first = render(g, 512);
    render(g, 3000);
    g.rewind();
    expect(render(g, 512)).toEqual(first);
  });

  it("keeps its place in the bar when the tempo changes", () => {
    const g = new GrooveLoop(120);
    render(g, 1000);
    g.tempo = 90;
    const after = render(g, 64);
    expect(after.some((v) => v !== 0)).toBe(true);
  });

  it("trims its level, clipping at full scale", () => {
    const f = new FileLoop(new Float32Array([0.5, -0.8]));
    const out = new Int32Array(4);
    f.fill(out, 0.5);
    expect([...out].map((v) => Math.round((v / 2 ** 31) * 100) / 100)).toEqual([0.25, 0.25, -0.4, -0.4]);
    f.fill(out, 2);
    expect([...out].map((v) => Math.round((v / 2 ** 31) * 100) / 100)).toEqual([1, 1, -1, -1]);
    const a = new Int32Array(128);
    const b = new Int32Array(128);
    new GrooveLoop(120).fill(a);
    new GrooveLoop(120).fill(b, 10 ** (-24 / 20));
    for (let i = 0; i < 128; i++) expect(Math.abs(b[i]! - a[i]! * 10 ** (-24 / 20))).toBeLessThanOrEqual(1);
  });

  it("plays a sound file round and round", () => {
    const left = new Float32Array([0, 0.5, -0.5]);
    const f = new FileLoop(left);
    const out = new Int32Array(8);
    f.fill(out);
    expect([...out].map((v) => Math.round((v / 2 ** 31) * 10) / 10)).toEqual([0, 0, 0.5, 0.5, -0.5, -0.5, 0, 0]);
  });

  it("peaks at the level asked for: -6 dBFS as a source on the OP-Z", () => {
    const loop = new GrooveLoop(120);
    const block = new Int32Array(128);
    let peak = 0;
    for (let at = 0; at < 8 * BEAT_120; at += 64) {
      loop.fill(block, grooveGain(-6));
      for (const v of block) peak = Math.max(peak, Math.abs(v));
    }
    expect(20 * Math.log10(peak / 2 ** 31)).toBeCloseTo(-6, 1);
  });
});
