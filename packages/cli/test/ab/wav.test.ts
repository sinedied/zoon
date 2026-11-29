import { describe, expect, it } from "vitest";
import { type Audio, readWav, resample, writeWav } from "../../src/ab/wav.ts";

/** A WAV file from raw chunks (id + body), padded to even sizes. */
function riff(chunks: [string, Uint8Array, number?][], tag = "RIFF"): Uint8Array {
  const parts: number[] = [];
  const u32 = (v: number) => parts.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  const text = (s: string) => parts.push(...[...s].map((c) => c.charCodeAt(0)));
  text(tag);
  u32(0xffffffff);
  text("WAVE");
  for (const [id, body, size] of chunks) {
    text(id);
    u32(size ?? body.length);
    parts.push(...body);
    if (body.length & 1) parts.push(0);
  }
  return Uint8Array.from(parts);
}

function fmt(format: number, channels: number, rate: number, bits: number, extensible?: number): Uint8Array {
  const b = new Uint8Array(extensible === undefined ? 16 : 40);
  const v = new DataView(b.buffer);
  v.setUint16(0, extensible === undefined ? format : 0xfffe, true);
  v.setUint16(2, channels, true);
  v.setUint32(4, rate, true);
  v.setUint32(8, (rate * channels * bits) / 8, true);
  v.setUint16(12, (channels * bits) / 8, true);
  v.setUint16(14, bits, true);
  if (extensible !== undefined) {
    v.setUint16(16, 22, true);
    v.setUint16(18, bits, true);
    v.setUint32(20, channels === 2 ? 3 : 4, true);
    v.setUint16(24, extensible, true);
    b.set([0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71], 26);
  }
  return b;
}

function floats(values: number[][]): Uint8Array {
  const frames = values[0].length;
  const b = new Uint8Array(frames * values.length * 4);
  const v = new DataView(b.buffer);
  for (let i = 0; i < frames; i++) {
    for (const [k, c] of values.entries()) v.setFloat32((i * values.length + k) * 4, c[i], true);
  }
  return b;
}

/** Values exactly representable at `bits`, including both extremes. */
function exact(bits: number, n: number, seed: number): Float64Array {
  const scale = 2 ** (bits - 1);
  const x = new Float64Array(n);
  x[0] = -1;
  x[1] = (scale - 1) / scale;
  let s = seed;
  for (let i = 2; i < n; i++) {
    s = (s * 48271) % 2147483647;
    x[i] = (Math.floor((s / 2147483647) * 2 * scale) - scale) / scale;
  }
  return x;
}

const sine = (hz: number, rate: number, n: number, amp = 1) =>
  Float64Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate));

const rmsOf = (x: Float64Array, from: number, to: number) => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += x[i] * x[i];
  return Math.sqrt(sum / (to - from));
};

describe("readWav / writeWav", () => {
  it.each([16, 24, 32] as const)("round-trips %i-bit PCM stereo exactly", (bits) => {
    const audio: Audio = { rate: 44100, channels: [exact(bits, 1000, 7), exact(bits, 1000, 11)] };
    const bytes = writeWav(audio, bits);
    expect(bytes.length).toBe(44 + 1000 * 2 * (bits / 8));
    const back = readWav(bytes);
    expect(back.rate).toBe(44100);
    expect(back.channels).toHaveLength(2);
    expect(back.channels[0]).toEqual(audio.channels[0]);
    expect(back.channels[1]).toEqual(audio.channels[1]);
  });

  it("clamps and rounds when writing", () => {
    const back = readWav(writeWav({ rate: 48000, channels: [Float64Array.of(2, -2, 0.5, Number.NaN, 1e-6)] }, 16));
    expect(Array.from(back.channels[0])).toEqual([32767 / 32768, -1, 0.5, 0, 0]);
  });

  it("reads mono 32-bit float", () => {
    const back = readWav(
      riff([
        ["fmt ", fmt(3, 1, 48000, 32)],
        ["data", floats([[0.25, -0.5, 1.5]])],
      ]),
    );
    expect(back.rate).toBe(48000);
    expect(Array.from(back.channels[0])).toEqual([0.25, -0.5, 1.5]);
  });

  it("reads WAVE_FORMAT_EXTENSIBLE (24-bit PCM and float), skipping unknown odd-sized chunks", () => {
    const pcm = new Uint8Array([0x00, 0x00, 0x40, 0xff, 0xff, 0xff, 0x00, 0x00, 0x80, 0xff, 0xff, 0x7f]);
    const a = readWav(
      riff([
        ["fmt ", fmt(1, 2, 48000, 24, 1)],
        ["LIST", new Uint8Array([1, 2, 3])],
        ["data", pcm],
      ]),
    );
    expect(a.channels.map((c) => Array.from(c))).toEqual([
      [0.5, -1],
      [-1 / 8388608, 8388607 / 8388608],
    ]);
    const b = readWav(
      riff([
        ["fmt ", fmt(3, 2, 44100, 32, 3)],
        ["data", floats([[0.125], [-0.75]])],
      ]),
    );
    expect(b.channels.map((c) => Array.from(c))).toEqual([[0.125], [-0.75]]);
  });

  it("reads a data chunk of unknown or oversized length to the end of the file (ffmpeg on a pipe)", () => {
    const x = exact(16, 101, 3);
    const body = writeWav({ rate: 48000, channels: [x] }, 16).subarray(44);
    for (const size of [0xffffffff, body.length + 1000]) {
      const back = readWav(
        riff([
          ["fmt ", fmt(1, 1, 48000, 16)],
          ["data", body, size],
        ]),
      );
      expect(back.channels[0]).toEqual(x);
    }
    const stray = readWav(
      riff([
        ["fmt ", fmt(1, 2, 48000, 16)],
        ["data", body.subarray(0, 6), 0xffffffff],
      ]),
    );
    expect(stray.channels.map((c) => c.length)).toEqual([1, 1]);
  });

  it("reads RF64 with its ds64 data size", () => {
    const x = exact(16, 10, 5);
    const body = writeWav({ rate: 48000, channels: [x] }, 16).subarray(44);
    const ds64 = new Uint8Array(28);
    new DataView(ds64.buffer).setUint32(8, 12, true);
    const back = readWav(
      riff(
        [
          ["ds64", ds64],
          ["fmt ", fmt(1, 1, 48000, 16)],
          ["data", Uint8Array.from([...body, 0, 0, 0, 0]), 0xffffffff],
        ],
        "RF64",
      ),
    );
    expect(back.channels[0]).toEqual(x.subarray(0, 6));
  });

  it("explains what is wrong with a bad file", () => {
    expect(() => readWav(new Uint8Array(40))).toThrow(/Not a WAV file/);
    expect(() => readWav(riff([["data", new Uint8Array(4)]]))).toThrow(/before its fmt/);
    expect(() => readWav(riff([["fmt ", fmt(1, 1, 48000, 16)]]))).toThrow(/no data chunk/);
    expect(() =>
      readWav(
        riff([
          ["fmt ", fmt(2, 1, 48000, 16)],
          ["data", new Uint8Array(4)],
        ]),
      ),
    ).toThrow(/Unsupported WAV encoding: format 0x2/);
    expect(() => writeWav({ rate: 48000, channels: [new Float64Array(2), new Float64Array(3)] }, 16)).toThrow(
      /same length/,
    );
  });
});

describe("resample", () => {
  it("is an exact copy at the same rate", () => {
    const x = exact(24, 500, 9);
    const y = resample(x, 44100, 44100);
    expect(y).toEqual(x);
    expect(y).not.toBe(x);
  });

  it.each([
    [48000, 44100],
    [44100, 48000],
    [48000, 44100.5],
  ])("keeps a 1 kHz sine's frequency, phase and amplitude (%i → %i)", (from, to) => {
    const x = sine(1000, from, from);
    const y = resample(x, from, to);
    expect(y.length).toBe(Math.ceil((x.length * to) / from));
    const ideal = sine(1000, to, y.length);
    const a = Math.round(to * 0.1);
    const b = y.length - a;
    expect(Math.abs(20 * Math.log10(rmsOf(y, a, b) / rmsOf(ideal, a, b)))).toBeLessThan(0.05);
    const err = Float64Array.from(y.subarray(a, b), (v, i) => v - ideal[a + i]);
    expect(20 * Math.log10(rmsOf(err, 0, err.length) / rmsOf(ideal, a, b))).toBeLessThan(-60);
  });

  it("rejects what would alias: a 23.1 kHz tone at 48 kHz (folding onto 21 kHz at 44.1 kHz) drops below −60 dB", () => {
    const y = resample(sine(23100, 48000, 48000), 48000, 44100);
    const a = 4410;
    expect(20 * Math.log10(rmsOf(y, a, y.length - a) / Math.SQRT1_2)).toBeLessThan(-60);
  });

  it("passes a 20 kHz tone within 0.5 dB at 48 → 44.1 kHz", () => {
    const y = resample(sine(20000, 48000, 48000), 48000, 44100);
    const a = 4410;
    expect(Math.abs(20 * Math.log10(rmsOf(y, a, y.length - a) / Math.SQRT1_2))).toBeLessThan(0.5);
  });
});
