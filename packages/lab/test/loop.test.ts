import { describe, expect, it } from "vitest";
import { decodeAiff, isAiff } from "../src/audio/audiofile.ts";
import { FileLoop, GrooveLoop } from "../src/audio/loop.ts";
import { effectiveLoop, sortLoops } from "../src/model/loops.ts";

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
});

/** A 16-bit (or AIFC sowt) stereo AIFF of `frames` frames at `rate`. */
function aiff(rate: number, samples: number[][], opts: { sowt?: boolean; bits?: number } = {}): Uint8Array {
  const bits = opts.bits ?? 16;
  const width = bits / 8;
  const ch = samples.length;
  const n = samples[0]!.length;
  const comm = opts.sowt ? 18 + 4 + 2 : 18;
  const data = n * ch * width;
  const size = 4 + 8 + comm + 8 + 8 + data;
  const b = new Uint8Array(8 + size);
  const v = new DataView(b.buffer);
  const tag = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) b[at + i] = s.charCodeAt(i);
  };
  tag(0, "FORM");
  v.setUint32(4, size);
  tag(8, opts.sowt ? "AIFC" : "AIFF");
  tag(12, "COMM");
  v.setUint32(16, comm);
  v.setUint16(20, ch);
  v.setUint32(22, n);
  v.setUint16(26, bits);
  // 80-bit extended sample rate
  const e = Math.floor(Math.log2(rate));
  v.setUint16(28, 16383 + e);
  v.setUint32(30, Math.round(rate * 2 ** (31 - e)));
  v.setUint32(34, 0);
  if (opts.sowt) tag(38, "sowt");
  let at = 20 + comm;
  tag(at, "SSND");
  v.setUint32(at + 4, data + 8);
  at += 16;
  for (let f = 0; f < n; f++) {
    for (let c = 0; c < ch; c++) {
      const x = samples[c]![f]!;
      if (width === 2) v.setInt16(at, Math.round(x * 32767), !!opts.sowt);
      else {
        const s = Math.round(x * 8388607);
        b[at] = (s >> 16) & 255;
        b[at + 1] = (s >> 8) & 255;
        b[at + 2] = s & 255;
      }
      at += width;
    }
  }
  return b;
}

describe("a dropped AIFF", () => {
  it("is decoded here: AIFF, AIFC sowt, 16 and 24 bits", () => {
    const l = [0, 0.5, -0.5, 1];
    const r = [0.25, -0.25, 0, -1];
    for (const opts of [{}, { sowt: true }, { bits: 24 }]) {
      const bytes = aiff(48000, [l, r], opts);
      expect(isAiff(bytes)).toBe(true);
      const d = decodeAiff(bytes);
      expect(d.sampleRate).toBe(48000);
      expect(d.channels).toHaveLength(2);
      expect([...d.channels[0]!].map((x) => Math.round(x * 100) / 100)).toEqual(l);
      expect([...d.channels[1]!].map((x) => Math.round(x * 100) / 100)).toEqual(r);
    }
    expect(isAiff(new TextEncoder().encode("RIFF....WAVEfmt "))).toBe(false);
    expect(() => decodeAiff(new TextEncoder().encode("RIFF....WAVEfmt "))).toThrow();
  });
});

describe("the loops folder", () => {
  it("plays the pick while the folder has it, else its first file, else the groove", () => {
    const loops = sortLoops(["b.wav", "notes.txt", "a 10.aiff", "a 9.wav"]);
    expect(loops).toEqual(["a 9.wav", "a 10.aiff", "b.wav"]);
    expect(effectiveLoop(null, loops)).toBe("a 9.wav");
    expect(effectiveLoop("b.wav", loops)).toBe("b.wav");
    expect(effectiveLoop("gone.wav", loops)).toBe("a 9.wav");
    expect(effectiveLoop("groove", loops)).toBeNull();
    expect(effectiveLoop(null, [])).toBeNull();
    expect(effectiveLoop("b.wav", [])).toBeNull();
  });
});
