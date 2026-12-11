/**
 * Sound processing for the samples page, kept as settings (`ProcessSettings`) on a drum key or a synth sample and
 * rendered when it is played or packed: the original sound is never changed. The chain, in order: the stretch,
 * normalize, compress, the bit reducer, the rate reducer, the loop crossfade (synth samples), the fades, lo-fi (an
 * anti-alias low-pass, then 2×, 4× or 8× decimation, played back slower by the OP-Z: the pitch or root compensates).
 * Then the analysis the editor offers: trim silence, the key (pitch detection) and transients for slicing. Pure.
 */

import { OPZ_SAMPLE_RATE } from "./aiff.ts";

/** Lo-fi: stored at 2×, 4× or 8× speed, so that many times as long in the same memory. */
export type LoFi = "off" | "x2" | "x4" | "x8";

export interface ProcessSettings {
  /** Frames of the fade at the stretch's start and end (each at most half of it). */
  fadeIn: number;
  fadeOut: number;
  /** The stretch's peak to full scale. */
  normalize: boolean;
  /** 0..1: threshold 0 → −30 dB under the stretch's peak, ratio 1 → 6, made up to the input's peak. */
  compress: number;
  /** 2..16: the bit reducer's levels, 2^bits across the stretch's peak. */
  bits: number;
  /** Hz, 1,000..44,100: the rate reducer, sample and hold, no filter. */
  rate: number;
  lofi: LoFi;
  /** Synth samples: 0..1 of the loop, mixed in equal power at its seam. */
  crossfade: number;
  /** The crossfade mixes the audio after loop out into the loop's start, else the audio before loop in into its end. */
  crossfadeAfter: boolean;
}

export const DEFAULT_PROCESS: ProcessSettings = {
  fadeIn: 0,
  fadeOut: 0,
  normalize: false,
  compress: 0,
  bits: 16,
  rate: OPZ_SAMPLE_RATE,
  lofi: "off",
  crossfade: 0,
  crossfadeAfter: false,
};

export const BITS_MIN = 2;
export const RATE_MIN = 1000;
export const CROSSFADE_MAX = 1;

const LOFI: readonly LoFi[] = ["off", "x2", "x4", "x8"];

/** A saved lo-fi mode: the first ones saved, "lo" and "xl", are X2 and X4. */
function lofiOf(v: unknown): LoFi {
  if (v === "lo") return "x2";
  if (v === "xl") return "x4";
  return LOFI.includes(v as LoFi) ? (v as LoFi) : "off";
}

/** A key's or sample's settings, the defaults where it has none (older saves). */
export function processOf(x: { proc?: Partial<ProcessSettings> }): ProcessSettings {
  return x.proc ? { ...DEFAULT_PROCESS, ...x.proc, lofi: lofiOf(x.proc.lofi ?? "off") } : DEFAULT_PROCESS;
}

/** Settings kept in their ranges. */
export function clampProcess(p: ProcessSettings): ProcessSettings {
  const num = (v: number, lo: number, hi: number, d: number) =>
    Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d;
  return {
    fadeIn: Math.round(num(p.fadeIn, 0, Number.MAX_SAFE_INTEGER, 0)),
    fadeOut: Math.round(num(p.fadeOut, 0, Number.MAX_SAFE_INTEGER, 0)),
    normalize: !!p.normalize,
    compress: num(p.compress, 0, 1, 0),
    bits: Math.round(num(p.bits, BITS_MIN, 16, 16)),
    rate: Math.round(num(p.rate, RATE_MIN, OPZ_SAMPLE_RATE, OPZ_SAMPLE_RATE)),
    lofi: lofiOf(p.lofi),
    crossfade: num(p.crossfade, 0, CROSSFADE_MAX, 0),
    crossfadeAfter: !!p.crossfadeAfter,
  };
}

/** How much slower the OP-Z plays it back: 1, 2, 4 or 8. */
export function lofiFactor(lofi: LoFi): 1 | 2 | 4 | 8 {
  return lofi === "x2" ? 2 : lofi === "x4" ? 4 : lofi === "x8" ? 8 : 1;
}

/** Semitones the OP-Z must shift it down (drums) or its root up (synths): 0, 12, 24 or 36. */
export function lofiSemitones(lofi: LoFi): number {
  return 12 * Math.log2(lofiFactor(lofi));
}

/** Whether a key or sample changes when rendered, so it needs its own stretch in a pack. */
export function isProcessed(p: ProcessSettings, loops = false): boolean {
  return (
    p.fadeIn > 0 ||
    p.fadeOut > 0 ||
    p.normalize ||
    p.compress > 0 ||
    p.bits < 16 ||
    p.rate < OPZ_SAMPLE_RATE ||
    p.lofi !== "off" ||
    (loops && p.crossfade > 0)
  );
}

/** Frames a stretch of `frames` takes once rendered: lo-fi keeps one frame in 2, 4 or 8. */
export function renderedFrames(frames: number, p: ProcessSettings): number {
  return Math.ceil(frames / lofiFactor(p.lofi));
}

/** The loop's crossfade in frames: its share of the loop, clamped to the audio there is on its side. */
export function crossfadeFrames(p: ProcessSettings, loop: { loopIn: number; loopOut: number }, length: number): number {
  const span = loop.loopOut - loop.loopIn;
  if (p.crossfade <= 0 || span <= 1) return 0;
  const room = p.crossfadeAfter ? length - loop.loopOut : loop.loopIn;
  return Math.max(0, Math.min(Math.round(span * p.crossfade), room, span));
}

export interface RenderInput {
  /** The whole sound, 16-bit. */
  pcm: Int16Array;
  start: number;
  end: number;
  /** A synth sample's loop, in the sound's frames (only when it loops). */
  loop?: { loopIn: number; loopOut: number } | null;
}

export interface Rendered {
  /** The stretch rendered, `renderedFrames(end − start)` long. */
  pcm: Int16Array<ArrayBuffer>;
  /** 1, 2, 4 or 8: a rendered frame is this many of the sound's. */
  scale: 1 | 2 | 4 | 8;
}

const to16 = (v: number) => Math.max(-32768, Math.min(32767, Math.round(v * 32768)));

/** Render a stretch with its settings. Positions in it map to the sound's as `start + frame × scale`. */
export function renderStretch(input: RenderInput, settings: ProcessSettings): Rendered {
  const p = clampProcess(settings);
  const { pcm, start, end } = input;
  const scale = lofiFactor(p.lofi);
  const loop = input.loop && input.loop.loopIn < input.loop.loopOut ? input.loop : null;
  const xf = loop ? crossfadeFrames(p, loop, pcm.length) : 0;
  // the window holds the stretch and what the crossfade reads beyond it
  const w0 = loop && xf && !p.crossfadeAfter ? Math.min(start, loop.loopIn - xf) : start;
  const w1 = loop && xf && p.crossfadeAfter ? Math.max(end, loop.loopOut + xf) : end;
  const x = new Float32Array(w1 - w0);
  for (let i = 0; i < x.length; i++) x[i] = (pcm[w0 + i] ?? 0) / 32768;
  const s = start - w0;
  const e = end - w0;

  const peakOf = () => {
    let m = 0;
    for (let i = s; i < e; i++) m = Math.max(m, Math.abs(x[i]!));
    return m;
  };
  if (p.normalize) {
    const m = peakOf();
    if (m > 0) for (let i = 0; i < x.length; i++) x[i]! /= m;
  }
  if (p.compress > 0) compress(x, p.compress, peakOf());
  if (p.bits < 16) {
    // steps across the stretch's own peak, so a quiet sound is reduced as a loud one is
    const peak = peakOf();
    if (peak > 0) {
      const step = (2 * peak) / 2 ** p.bits;
      for (let i = 0; i < x.length; i++) x[i] = Math.max(-1, Math.min(1, Math.round(x[i]! / step) * step));
    }
  }
  if (p.rate < OPZ_SAMPLE_RATE) {
    const every = OPZ_SAMPLE_RATE / p.rate;
    let held = 0;
    let next = 0;
    for (let i = 0; i < x.length; i++) {
      if (i >= next) {
        held = x[i]!;
        next += every;
      }
      x[i] = held;
    }
  }
  if (loop && xf) {
    const li = loop.loopIn - w0;
    const lo = loop.loopOut - w0;
    const src = x.slice();
    for (let i = 0; i < xf; i++) {
      const t = ((i + 0.5) / xf) * (Math.PI / 2);
      if (p.crossfadeAfter) {
        // the loop's start fades in from what played on after loop out
        x[li + i] = src[lo + i]! * Math.cos(t) + src[li + i]! * Math.sin(t);
      } else {
        // the loop's end fades out into what led into loop in
        x[lo - xf + i] = src[lo - xf + i]! * Math.cos(t) + src[li - xf + i]! * Math.sin(t);
      }
    }
  }
  const n = e - s;
  const fi = Math.min(p.fadeIn, Math.floor(n / 2));
  const fo = Math.min(p.fadeOut, Math.floor(n / 2));
  // linear, as the editor draws them
  for (let i = 0; i < fi; i++) x[s + i]! *= (i + 0.5) / fi;
  for (let i = 0; i < fo; i++) x[e - 1 - i]! *= (i + 0.5) / fo;

  const stretch = x.subarray(s, e);
  const out = new Int16Array(Math.ceil(n / scale));
  if (scale === 1) {
    for (let i = 0; i < n; i++) out[i] = to16(stretch[i]!);
  } else {
    const taps = lowpass(0.5 / scale, 31 * scale + 1);
    const half = (taps.length - 1) / 2;
    for (let o = 0; o < out.length; o++) {
      const c = o * scale;
      let acc = 0;
      for (let k = 0; k < taps.length; k++) {
        const j = c + k - half;
        if (j >= 0 && j < n) acc += stretch[j]! * taps[k]!;
      }
      out[o] = to16(acc);
    }
  }
  return { pcm: out, scale };
}

/**
 * A windowed-sinc (Blackman) low-pass of `n` taps (odd), its cutoff at 90 % of `nyquist` (a fraction of the sample
 * rate): the lower the cutoff, the more taps its slope takes.
 */
function lowpass(nyquist: number, n: number): Float32Array {
  const fc = nyquist * 0.9;
  const taps = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const m = i - (n - 1) / 2;
    const sinc = m === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * m) / (Math.PI * m);
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (n - 1));
    taps[i] = sinc * w;
    sum += taps[i]!;
  }
  for (let i = 0; i < n; i++) taps[i]! /= sum;
  return taps;
}

/** Sliding maximum of |x| over `[i, i + w)`: the level coming in the next `w` frames, in O(n). */
function levelAhead(x: Float32Array, w: number): Float32Array {
  const out = new Float32Array(x.length);
  // indexes of a decreasing run of levels, the largest first
  const run = new Int32Array(x.length);
  let head = 0;
  let tail = 0;
  for (let i = x.length - 1; i >= 0; i--) {
    const a = Math.abs(x[i]!);
    while (tail > head && Math.abs(x[run[tail - 1]!]!) <= a) tail--;
    run[tail++] = i;
    while (run[head]! >= i + w) head++;
    out[i] = Math.abs(x[run[head]!]!);
  }
  return out;
}

/**
 * A feed-forward compressor on `x` in place: one amount drives threshold and ratio, made up to `peak`. It reads the
 * level 10 ms ahead (wide enough for a low note's half cycle) and eases its gain in dB, 5 ms down and 80 ms back up,
 * starting where the first frames need it: a hit is turned down as it arrives, even at the stretch's very start, so
 * the make-up gain lifts the body and the tail rather than leaving the hit alone on top of them.
 */
function compress(x: Float32Array, amount: number, peak: number): void {
  if (peak <= 0 || !x.length) return;
  const threshold = -30 * amount;
  const ratio = 1 + 5 * amount;
  const attack = Math.exp(-1 / (0.005 * OPZ_SAMPLE_RATE));
  const release = Math.exp(-1 / (0.08 * OPZ_SAMPLE_RATE));
  const level = levelAhead(x, Math.round(0.01 * OPZ_SAMPLE_RATE));
  // the threshold is relative to the stretch's peak, so a quiet sound is compressed as a loud one
  const ref = 20 * Math.log10(peak);
  const target = (i: number) => {
    const over = 20 * Math.log10(Math.max(level[i]!, 1e-9)) - ref - threshold;
    return over > 0 ? -over * (1 - 1 / ratio) : 0;
  };
  let gain = target(0);
  let outPeak = 0;
  for (let i = 0; i < x.length; i++) {
    const t = target(i);
    gain = t < gain ? attack * gain + (1 - attack) * t : release * gain + (1 - release) * t;
    x[i]! *= 10 ** (gain / 20);
    outPeak = Math.max(outPeak, Math.abs(x[i]!));
  }
  if (outPeak > 0) {
    const makeup = peak / outPeak;
    for (let i = 0; i < x.length; i++) x[i]! *= makeup;
  }
}

/** Frames of 2 ms: what trim silence keeps before the attack and after the tail. */
const MARGIN = Math.round(0.002 * OPZ_SAMPLE_RATE);

/**
 * Where the sound is above `floorDb` (−48 dB) of its peak in `[start, end)`, with 2 ms kept either side. Null when it
 * is silent throughout.
 */
export function trimSilence(
  pcm: Int16Array,
  start: number,
  end: number,
  floorDb = -48,
): { start: number; end: number } | null {
  let peak = 0;
  for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(pcm[i]!));
  if (peak === 0) return null;
  const floor = peak * 10 ** (floorDb / 20);
  let a = start;
  while (a < end && Math.abs(pcm[a]!) < floor) a++;
  let b = end - 1;
  while (b > a && Math.abs(pcm[b]!) < floor) b--;
  return { start: Math.max(start, a - MARGIN), end: Math.min(end, b + 1 + MARGIN) };
}

/**
 * The frequency a sound plays (YIN, 30–2,000 Hz) over its first second past the attack, or null when nothing pitched
 * is found: the median of three windows.
 */
export function detectPitch(pcm: Int16Array, start: number, end: number): number | null {
  const W = 2048;
  const tauMax = Math.floor(OPZ_SAMPLE_RATE / 30);
  const tauMin = Math.floor(OPZ_SAMPLE_RATE / 2000);
  const attack = Math.round(0.02 * OPZ_SAMPLE_RATE);
  const span = Math.min(end, start + OPZ_SAMPLE_RATE) - start - attack;
  if (span < W + tauMax) return null;
  const found: number[] = [];
  for (const at of [0.2, 0.45, 0.7]) {
    const o = start + attack + Math.floor((span - W - tauMax) * at);
    const d = new Float64Array(tauMax + 1);
    for (let tau = 1; tau <= tauMax; tau++) {
      let sum = 0;
      for (let i = 0; i < W; i++) {
        const diff = pcm[o + i]! - pcm[o + i + tau]!;
        sum += diff * diff;
      }
      d[tau] = sum;
    }
    // cumulative mean normalised difference, then the first dip under the threshold
    let running = 0;
    let tau = -1;
    const cmnd = new Float64Array(tauMax + 1);
    cmnd[0] = 1;
    for (let t = 1; t <= tauMax; t++) {
      running += d[t]!;
      cmnd[t] = running > 0 ? (d[t]! * t) / running : 1;
    }
    for (let t = tauMin; t < tauMax; t++) {
      if (cmnd[t]! < 0.15) {
        while (t + 1 < tauMax && cmnd[t + 1]! < cmnd[t]!) t++;
        tau = t;
        break;
      }
    }
    if (tau < 0) continue;
    // parabolic interpolation between the neighbours
    const a = cmnd[tau - 1]!;
    const b = cmnd[tau]!;
    const c = cmnd[tau + 1]!;
    const shift = (a - c) / (2 * (a - 2 * b + c) || 1);
    found.push(OPZ_SAMPLE_RATE / (tau + (Number.isFinite(shift) ? shift : 0)));
  }
  if (found.length < 2) return null;
  found.sort((p, q) => p - q);
  const mid = found[Math.floor(found.length / 2)]!;
  // the windows must agree within a semitone, else it isn't a steady pitch
  return found.every((f) => Math.abs(12 * Math.log2(f / mid)) < 1) ? mid : null;
}

/** Hops of the transient detector (5.8 ms). */
const HOP = 256;

/**
 * Where hits start in `[start, end)`: a rise of the level in 5.8 ms hops above a threshold that `sensitivity` (0..1)
 * lowers from 21 to 3 dB, at least 50 ms apart, ignoring what stays 40 dB under the peak. The stretch's start is
 * always the first.
 */
export function detectTransients(pcm: Int16Array, start: number, end: number, sensitivity: number): number[] {
  const hops = Math.floor((end - start) / HOP);
  const db = new Float32Array(hops);
  let peakDb = -120;
  for (let h = 0; h < hops; h++) {
    let sum = 0;
    for (let i = 0; i < HOP; i++) {
      const v = pcm[start + h * HOP + i]! / 32768;
      sum += v * v;
    }
    db[h] = 10 * Math.log10(sum / HOP + 1e-12);
    peakDb = Math.max(peakDb, db[h]!);
  }
  const rise = 3 + (1 - Math.max(0, Math.min(1, sensitivity))) * 18;
  const gap = Math.ceil((0.05 * OPZ_SAMPLE_RATE) / HOP);
  const points = [start];
  let last = 0;
  for (let h = 2; h < hops; h++) {
    const before = Math.max(db[h - 1]!, db[h - 2]!);
    if (db[h]! - before < rise || db[h]! < peakDb - 40 || h - last < gap) continue;
    // the hit starts in the hop before the jump: its first sample over the hop's floor
    let at = start + (h - 1) * HOP;
    const floor = 10 ** (before / 20) * 32768;
    const limit = start + (h + 1) * HOP;
    while (at < limit && Math.abs(pcm[at]!) <= floor) at++;
    if (at - points.at(-1)! < gap * HOP) continue;
    points.push(at);
    last = h;
  }
  return points;
}

/** `n` slices of `[start, end)` of equal length: where each starts. */
export function equalSlices(start: number, end: number, n: number): number[] {
  const count = Math.max(1, Math.round(n));
  return Array.from({ length: count }, (_, i) => start + Math.floor(((end - start) * i) / count));
}
