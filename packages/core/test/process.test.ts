import { describe, expect, it } from "vitest";
import { decodeAiff } from "../src/samples/aiff.ts";
import {
  assignKey,
  keyName,
  layoutKit,
  newKit,
  newSource,
  packKit,
  sliceOntoKeys,
  unpackKit,
  updateKey,
} from "../src/samples/kit.ts";
import { PITCH_PER_SEMITONE } from "../src/samples/op1.ts";
import {
  DEFAULT_PROCESS,
  detectPitch,
  detectTransients,
  equalSlices,
  type LoFi,
  type ProcessSettings,
  processOf,
  renderStretch,
  trimSilence,
} from "../src/samples/process.ts";
import {
  lofiFitsRoot,
  newSynthSample,
  packSynth,
  setSynthLoop,
  synthFrames,
  updateSynth,
} from "../src/samples/synth.ts";

const RATE = 44_100;
const sine = (hz: number, frames: number, amp = 0.5) =>
  Int16Array.from({ length: frames }, (_, i) => Math.round(Math.sin((2 * Math.PI * hz * i) / RATE) * amp * 32767));
const render = (pcm: Int16Array, p: Partial<ProcessSettings>, loop?: { loopIn: number; loopOut: number }) =>
  renderStretch({ pcm, start: 0, end: pcm.length, loop }, { ...DEFAULT_PROCESS, ...p }).pcm;
const peak = (x: Int16Array, a = 0, b = x.length) => {
  let m = 0;
  for (let i = a; i < b; i++) m = Math.max(m, Math.abs(x[i]!));
  return m;
};

describe("processing a sound", () => {
  it("fades its ends linearly, each fade at most half the stretch", () => {
    const dc = new Int16Array(1000).fill(16_000);
    const out = render(dc, { fadeIn: 100, fadeOut: 4000 });
    expect(out[0]!).toBeLessThan(300);
    expect(out[100]!).toBe(16_000);
    expect(out[50]!).toBeCloseTo(16_000 * (50.5 / 100), -1);
    // the fade out was capped at 500 frames: the middle is the fades' meeting point
    expect(out[499]!).toBeGreaterThan(15_900);
    expect(out[999]!).toBeLessThan(100);
  });

  it("normalizes, compresses to its own peak, crushes bits and holds the rate", () => {
    expect(peak(render(sine(440, 2000, 0.25), { normalize: true }))).toBeGreaterThan(32_700);
    const loudSoft = new Int16Array([...sine(200, RATE / 2, 0.9), ...sine(200, RATE, 0.1)]);
    const squeezed = render(loudSoft, { compress: 1 });
    expect(peak(squeezed)).toBeCloseTo(peak(loudSoft), -2);
    // past the attack and the release, the soft part stands much closer to the loud one
    const ratio = (x: Int16Array) => peak(x, RATE) / peak(x, RATE / 4, RATE / 2);
    expect(ratio(squeezed)).toBeGreaterThan(ratio(loudSoft) * 2);
    // a hit from its first frame is turned down too, so the make-up lifts its body and its tail
    const kick = Int16Array.from({ length: RATE }, (_, i) =>
      Math.round(30_000 * Math.sin((2 * Math.PI * 60 * i) / RATE) * Math.exp(-i / (0.12 * RATE))),
    );
    const punched = render(kick, { compress: 1 });
    const db = (x: Int16Array, from: number, to: number) => 20 * Math.log10(peak(x, from, to));
    expect(peak(punched)).toBeCloseTo(peak(kick), -2);
    expect(db(punched, 4410, 5292)).toBeGreaterThan(db(kick, 4410, 5292) + 2);
    expect(db(punched, 13_230, 14_112)).toBeGreaterThan(db(kick, 13_230, 14_112) + 10);
    expect(new Set(render(sine(100, 2000, 0.9), { bits: 2 })).size).toBeLessThanOrEqual(5);
    // the bit reducer's levels span the sound's own peak: a quiet sound keeps them all, and doesn't fall silent
    const quiet = render(sine(100, 2000, 1 / 16), { bits: 6 });
    expect(new Set(quiet).size).toBeGreaterThan(40);
    expect(peak(quiet)).toBeCloseTo(peak(sine(100, 2000, 1 / 16)), -2);
    const held = render(sine(100, 400), { rate: 11_025 });
    for (let i = 0; i < 400; i += 4)
      expect([held[i + 1], held[i + 2], held[i + 3]]).toEqual([held[i], held[i], held[i]]);
  });

  it("crossfades a loop's seam from before loop in or after loop out, clamped to the audio there", () => {
    const noise = Int16Array.from({ length: 20_000 }, (_, i) => ((i * 7919) % 20_001) - 10_000);
    const loop = { loopIn: 6000, loopOut: 16_000 };
    const before = render(noise, { crossfade: 0.3 }, loop);
    // the loop's last frame now leads into loop in as the audio before it did
    expect(Math.abs(before[15_999]! - noise[5999]!)).toBeLessThan(50);
    expect(before[12_000]).toBe(noise[12_000]);
    const after = render(noise, { crossfade: 0.3, crossfadeAfter: true }, loop);
    expect(Math.abs(after[6000]! - noise[16_000]!)).toBeLessThan(50);
    // only 2000 frames before loop in: the fade takes those and leaves the rest of the loop alone
    const short = render(noise, { crossfade: 0.5 }, { loopIn: 2000, loopOut: 16_000 });
    expect(short[13_999]).toBe(noise[13_999]);
    expect(short[14_000]).not.toBe(noise[14_000]);
    // up to the whole loop, where there is that much before it
    const full = render(noise, { crossfade: 1 }, { loopIn: 12_000, loopOut: 18_000 });
    expect(full[11_999]).toBe(noise[11_999]);
    expect(full[15_000]).not.toBe(noise[15_000]);
    expect(Math.abs(full[17_999]! - noise[11_999]!)).toBeLessThan(50);
  });

  it("keeps one frame in 2, 4 or 8 for lo-fi, its highs filtered out first", () => {
    const low = render(sine(500, 8820), { lofi: "x2" });
    expect(low).toHaveLength(4410);
    expect(peak(low, 100, 4300)).toBeGreaterThan(15_000);
    expect(peak(render(sine(15_000, 8820), { lofi: "x2" }), 100, 4300)).toBeLessThan(1000);
    expect(render(sine(500, 8821), { lofi: "x4" })).toHaveLength(2206);
    const x8 = render(sine(500, 8821), { lofi: "x8" });
    expect(x8).toHaveLength(1103);
    expect(peak(x8, 100, 1000)).toBeGreaterThan(15_000);
    // past X8's 2.76 kHz: gone, not folded back down
    expect(peak(render(sine(4000, 8820), { lofi: "x8" }), 100, 1000)).toBeLessThan(1000);
  });

  it("reads the first saved lo-fi modes, LO and XL, as X2 and X4", () => {
    expect([
      processOf({ proc: { lofi: "lo" as LoFi } }).lofi,
      processOf({ proc: { lofi: "xl" as LoFi } }).lofi,
    ]).toEqual(["x2", "x4"]);
  });
});

describe("a processed key or synth sample", () => {
  it("packs on its own stretch, rendered, lo-fi played back down to pitch", () => {
    const src = newSource("pad", sine(300, 20_000));
    let kit = assignKey(assignKey(newKit("k"), 0, src), 1, src);
    kit = updateKey(kit, 1, { name: "pad lofi", proc: { lofi: "x2" }, pitch: 2 * PITCH_PER_SEMITONE });
    const layout = layoutKit(kit);
    expect(layout.segments.map((g) => [g.key ?? null, g.at, g.frames])).toEqual([
      [null, 0, 20_000],
      [1, 20_000, 10_000],
    ]);
    expect(layout.regions[1]).toMatchObject({ start: 20_000, end: 30_000, pitch: -10 * PITCH_PER_SEMITONE });
    const back = unpackKit(decodeAiff(packKit(kit)), "x");
    // it reopens as a sound of its own, rendered, its compensation in its pitch
    expect(back.sources.map((s) => [s.name, s.pcm.length])).toEqual([
      ["pad", 20_000],
      ["pad lofi", 10_000],
    ]);
    expect([keyName(back, back.keys[1]!), back.keys[1]!.pitch]).toEqual(["pad lofi", -10 * PITCH_PER_SEMITONE]);
  });

  it("keeps a lo-fi key's pitch where the OP-Z can still compensate it", () => {
    let kit = assignKey(newKit(), 0, newSource("a", sine(300, 5000)));
    kit = updateKey(kit, 0, { pitch: -40 * PITCH_PER_SEMITONE });
    kit = updateKey(kit, 0, { proc: { lofi: "x4" } });
    expect(kit.keys[0]!.pitch).toBe(-24 * PITCH_PER_SEMITONE);
    expect(updateKey(kit, 0, { proc: { lofi: "x8" } }).keys[0]!.pitch).toBe(-12 * PITCH_PER_SEMITONE);
    // back to defaults: no settings kept
    expect(updateKey(kit, 0, { proc: { lofi: "off" } }).keys[0]!.proc).toBeUndefined();
  });

  it("raises a lo-fi synth sample's root, refused where it would pass C8", () => {
    let s = newSynthSample("pad", sine(262, 30_000));
    s = updateSynth(s, { proc: { lofi: "x4" } });
    expect(synthFrames(s)).toBe(7500);
    const json = JSON.parse(decodeAiff(packSynth(s)).op1!);
    expect(json.base_freq).toBeCloseTo(261.63 * 4, 0);
    const high = updateSynth(newSynthSample("hi", sine(3000, 9000)), { baseFreq: 2093 });
    expect([lofiFitsRoot(2093, "x2"), lofiFitsRoot(2093, "x4")]).toEqual([true, false]);
    expect([lofiFitsRoot(523.25, "x8"), lofiFitsRoot(600, "x8")]).toEqual([true, false]);
    expect(updateSynth(high, { proc: { lofi: "x4" } }).proc).toBeUndefined();
    // a crossfade only counts on a sample that loops
    expect(updateSynth(newSynthSample("a", sine(200, 9000)), { proc: { crossfade: 0.2 } }).proc).toBeUndefined();
    expect(
      updateSynth(setSynthLoop(newSynthSample("a", sine(200, 9000)), true), { proc: { crossfade: 0.2 } }).proc,
    ).toMatchObject({ crossfade: 0.2 });
  });
});

describe("analysing a sound", () => {
  it("trims the silence around it, 2 ms kept either side", () => {
    const pcm = new Int16Array(10_000).fill(9000, 3000, 5000);
    pcm.fill(20, 5000, 6000);
    // the tail under −48 dB of the peak goes too
    expect(trimSilence(pcm, 0, 10_000)).toEqual({ start: 3000 - 88, end: 5000 + 88 });
    expect(trimSilence(new Int16Array(500), 0, 500)).toBeNull();
  });

  it("finds a tone's pitch, and none in noise", () => {
    for (const hz of [55, 220, 880]) expect(detectPitch(sine(hz, RATE), 0, RATE)! / hz).toBeCloseTo(1, 2);
    let x = 1;
    const noise = Int16Array.from({ length: RATE }, () => {
      x = (x * 1_103_515_245 + 12_345) & 0x7fffffff;
      return (x >> 15) - 32_768;
    });
    expect(detectPitch(noise, 0, RATE)).toBeNull();
  });

  it("finds the hits of a loop, fewer as the sensitivity drops, and cuts equal slices", () => {
    const pcm = new Int16Array(RATE * 2);
    const hits = [0, 11_025, 22_050, 33_075, 55_125];
    for (const [i, at] of hits.entries()) pcm.set(sine(150, 6000, i === 4 ? 0.08 : 0.8), at);
    const found = detectTransients(pcm, 0, pcm.length, 0.9);
    expect(found).toHaveLength(5);
    for (const [i, f] of found.entries()) expect(Math.abs(f - hits[i]!)).toBeLessThan(300);
    expect(detectTransients(pcm, 0, pcm.length, 0.9).length).toBeGreaterThanOrEqual(
      detectTransients(pcm, 0, pcm.length, 0).length,
    );
    expect(equalSlices(0, 1000, 4)).toEqual([0, 250, 500, 750]);
  });

  it("puts slices on keys, as far as they go", () => {
    const src = newSource("amen", sine(100, 8000));
    const kit = sliceOntoKeys(newKit(), 21, src, [0, 2000, 4000, 6000, 7000]);
    expect(kit.keys.slice(21).map((k) => [k!.start, k!.end, k!.name])).toEqual([
      [0, 2000, "amen 1"],
      [2000, 4000, "amen 2"],
      [4000, 6000, "amen 3"],
    ]);
    expect(kit.sources).toHaveLength(1);
  });
});
