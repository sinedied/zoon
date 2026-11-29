import { describe, expect, it } from "vitest";
import { decodeAiff, isAiff } from "../src/audio/audiofile.ts";
import { effectiveLoop, sortLoops } from "../src/model/loops.ts";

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
