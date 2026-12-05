/**
 * Packs nioh's cymbal samples (TR-909 closed hat, open hat, crash, ride) into `samples.h`.
 *
 *   node engines/nioh/tools/pack-samples.ts <folder> [--check]
 *
 * <folder> holds 909_CH.wav, 909_OH.wav, 909_Crash.wav and 909_Ride.wav (any rate, PCM or float). `--check` only
 * prints what would be written.
 *
 * Each sample is normalised, resampled (band-limited) to its own rate, kept up to its stored length and coded in blocks
 * of 32 samples (its level kept as a gain): one byte picks the block's scale on a 0.75 dB grid, then 32 4-bit codes pick
 * levels shaped for noise-like signals (closer together near zero). 4.25 bits a sample, about 22 dB SNR on these
 * cymbals: the 909's own 6-bit ROMs give about as much at full level and less in their tails. The engine decodes with
 * one table lookup and one 16 x 16 multiply a sample (nioh.c, sample voice); this file's decode() is the same integer
 * maths.
 *
 * The open hat, crash and ride keep their attack and body; their tails are loops: the voice jumps (a crossfade) from
 * the stored part's end back to a restart point in [r0, r1] and plays on, scaled to the source's envelope at the time
 * it stands for (s_smp_env: the smoothed envelope of the whole source, -dB x 2 every 256 samples). The closed hat is
 * stored whole (its end faded over 10 ms) and only loops when held in the loop play mode.
 *
 * A loop replays its region's level bumps at the loop's rate, a tremolo the source doesn't have. So the open hat, crash
 * and ride lose their DC and their loop regions are flattened band by band, and their envelope tables are measured as
 * the engine plays them (flattenLoop); the ride keeps its own slow shimmer. The open hat's stored part from 0.1 s is
 * stationary noise with the colour of its real tail (resynthTail): its body, replayed as the tail, sounded like a
 * reverb. The output is deterministic (a seeded noise).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readWav, resample } from "../../../packages/cli/src/ab/wav.ts";

interface Resynth {
  splice: number;
  from: number;
  to: number;
  seed: number;
}

interface Sound {
  id: string;
  file: string;
  /** target rate, Hz */
  rate: number;
  /** stored length, seconds (the source's if shorter: then its end is faded) */
  seconds: number;
  /** the loop's restart range, seconds */
  r0: number;
  r1: number;
  /** the loop's crossfade, seconds (XFADE_S if not given) */
  xfade?: number;
  /** the loop region flattened (see flattenLoop): band splits (Hz), its trend's span (ms), and the slow beats kept */
  flatten?: { splits: number[]; trendMs: number; keepBelowHz?: number };
  /** the stored part from `splice` (s) rebuilt from the colour of the source's [from, to] (s), with the noise of
   * `seed` (see resynthTail) */
  resynth?: Resynth;
}

const SOUNDS: Sound[] = [
  { id: "CH", file: "909_CH.wav", rate: 29400, seconds: 0.2, r0: 0.07, r1: 0.12 },
  {
    id: "OH",
    file: "909_OH.wav",
    rate: 29400,
    seconds: 0.26,
    r0: 0.13,
    r1: 0.18,
    xfade: 0.03,
    flatten: { splits: [2000, 5000, 8000], trendMs: 160 },
    resynth: { splice: 0.1, from: 0.24, to: 0.48, seed: 8 },
  },
  {
    id: "CRASH",
    file: "909_Crash.wav",
    rate: 25200,
    seconds: 0.76,
    r0: 0.45,
    r1: 0.58,
    xfade: 0.04,
    flatten: { splits: [2000, 5000, 8000], trendMs: 170 },
  },
  {
    id: "RIDE",
    file: "909_Ride.wav",
    rate: 25200,
    seconds: 0.62,
    r0: 0.38,
    r1: 0.48,
    flatten: { splits: [2000, 4800, 8200], trendMs: 200, keepBelowHz: 5.5 },
  },
];

const BLOCK = 32;
const BLOCK_BYTES = 1 + BLOCK / 2;
const PEAK = 0.9;
const FADE_S = 0.01;
/** The loop's crossfade, seconds. */
const XFADE_S = 0.02;
/** The envelope table's step, samples (at the stored rate). */
const ENV_STEP = 256;
/** Levels for a unit-variance Gaussian (Lloyd-Max, 16 levels), scaled so the outermost is 32767. */
const GAUSS = [
  -2.733, -2.069, -1.618, -1.256, -0.942, -0.657, -0.388, -0.128, 0.128, 0.388, 0.657, 0.942, 1.256, 1.618, 2.069,
  2.733,
];
const LEVELS = GAUSS.map((g) => Math.round((g / 2.733) * 32767));
/** 8 mantissas 0.75 dB apart, Q15: scale index s (127: 1.0, down to -95 dB at 0) is MANT[e & 7] >> (e >> 3), e = 127 - s. */
const MANT = Array.from({ length: 8 }, (_, k) => Math.round(32767 * 2 ** (-k / 8)));
const SCALES = Array.from({ length: 128 }, (_, s) => MANT[(127 - s) & 7] >> ((127 - s) >> 3));

/** One decoded sample, Q15: the same integer maths as the engine. */
function decode(code: number, scale: number): number {
  return (LEVELS[code] * SCALES[scale]) >> 15;
}

function readSource(path: string): Map<string, { rate: number; data: Float64Array }> {
  const out = new Map<string, { rate: number; data: Float64Array }>();
  for (const s of SOUNDS) {
    const a = readWav(readFileSync(join(path, s.file)));
    out.set(s.file, { rate: a.rate, data: a.channels[0] });
  }
  return out;
}

interface Prepared {
  /** the stored part, normalised to PEAK, padded to whole blocks */
  pcm: Int16Array;
  /** the source's peak (the 909's level for this sound) */
  peak: number;
  /** the whole source at the stored rate, normalised as pcm */
  full: Float64Array;
}

/** The source resampled and normalised to PEAK; its first `seconds` kept (faded if that is the whole source). */
function prepare(s: Sound, src: { rate: number; data: Float64Array }): Prepared {
  const x = src.data.slice();
  const keepSrc = Math.round(s.seconds * src.rate);
  if (keepSrc >= x.length) {
    const fade = Math.round(FADE_S * src.rate);
    for (let i = 0; i < fade && i < x.length; i++) x[x.length - 1 - i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / fade);
  }
  let srcPeak = 0;
  for (const v of x) srcPeak = Math.max(srcPeak, Math.abs(v));
  const y = resample(x, src.rate, s.rate);
  let peak = 0;
  for (const v of y) peak = Math.max(peak, Math.abs(v));
  const full = y.map((v) => (v / peak) * PEAK);
  const keep = Math.min(full.length, Math.round(s.seconds * s.rate));
  const out = new Int16Array(Math.ceil(keep / BLOCK) * BLOCK);
  for (let i = 0; i < keep; i++) out[i] = Math.round(full[i] * 32767);
  return { pcm: out, peak: srcPeak, full };
}

/**
 * The source's envelope, -dB x 2 (0 .. 255) every ENV_STEP samples from `from`: RMS over each step, in dB, a mean over
 * three steps (the closed hat's; the looped sounds' come from flattenLoop).
 */
function envelope(full: Float64Array, from: number): number[] {
  const db: number[] = [];
  for (let i = from; i < full.length; i += ENV_STEP) {
    let e = 0;
    const n = Math.min(ENV_STEP, full.length - i);
    for (let j = 0; j < n; j++) e += full[i + j] ** 2;
    db.push(10 * Math.log10(e / n + 1e-12));
  }
  return db.map((_, i) => {
    const w = db.slice(Math.max(0, i - 1), i + 2);
    return Math.max(0, Math.min(255, Math.round((-2 * w.reduce((a, b) => a + b, 0)) / w.length)));
  });
}

/** Each point's local quadratic fit over [i - h, i + h] (clipped at the ends), its value at i. */
function localQuad(y: ArrayLike<number>, h: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < y.length; i++) {
    // sums of x^k and x^k y over the window (x = step - i), then the fit's value at x = 0
    const lo = Math.max(0, i - h);
    const hi = Math.min(y.length - 1, i + h);
    const sx = [0, 0, 0, 0, 0];
    const sy = [0, 0, 0];
    for (let k = lo; k <= hi; k++) {
      const x = k - i;
      for (let n = 0; n < 5; n++) sx[n] += x ** n;
      for (let n = 0; n < 3; n++) sy[n] += x ** n * y[k];
    }
    const det =
      sx[0] * (sx[2] * sx[4] - sx[3] ** 2) -
      sx[1] * (sx[1] * sx[4] - sx[3] * sx[2]) +
      sx[2] * (sx[1] * sx[3] - sx[2] ** 2);
    out.push(
      det
        ? (sy[0] * (sx[2] * sx[4] - sx[3] ** 2) -
            sx[1] * (sy[1] * sx[4] - sx[3] * sy[2]) +
            sx[2] * (sy[1] * sx[3] - sx[2] * sy[2])) /
            det
        : y[i],
    );
  }
  return out;
}

/* ---- the looped region -------------------------------------------------------------------------------------------
 * A loop replays its region's own level bumps at the loop rate, and a crossfade sums the source's DC at +3 dB. So the
 * source loses its DC (a zero-phase high-pass at 80 Hz), and the region from 15 ms before r0 to the stored part's end
 * is flattened band by band: each band's level divided by its own smooth decay (the ride only above keepBelowHz: its
 * 3.6 Hz shimmer is the 909's). The envelope table is centred on its steps (it was half a step early) and measured on
 * the highs as the engine plays them (linear interpolation at 44.1 kHz); a last trim makes the region's level follow
 * it, so the loop's correction is exact. Zero-phase FFT filters throughout. */

const SR_OUT = 44100;

/** In-place radix-2 FFT (n a power of two); inverse scaled by 1 / n. */
function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    for (let k = 0; k < half; k++) {
      const a = ((inverse ? 2 : -2) * Math.PI * k) / len;
      const cr = Math.cos(a);
      const ci = Math.sin(a);
      for (let i = k; i < n; i += len) {
        const vr = re[i + half] * cr - im[i + half] * ci;
        const vi = re[i + half] * ci + im[i + half] * cr;
        re[i + half] = re[i] - vr;
        im[i + half] = im[i] - vi;
        re[i] += vr;
        im[i] += vi;
      }
    }
  }
  if (inverse)
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
}

interface Spectrum {
  re: Float64Array;
  im: Float64Array;
  rate: number;
}

function spectrum(x: ArrayLike<number>, rate: number): Spectrum {
  let n = 1;
  while (n < x.length) n <<= 1;
  const re = new Float64Array(n);
  for (let i = 0; i < x.length; i++) re[i] = x[i];
  const im = new Float64Array(n);
  fft(re, im, false);
  return { re, im, rate };
}

/** The signal through a zero-phase filter (a gain by frequency), its first len samples. */
function masked(sp: Spectrum, mask: (hz: number) => number, len: number): Float64Array {
  const n = sp.re.length;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const g = mask((Math.min(k, n - k) * sp.rate) / n);
    re[k] = sp.re[k] * g;
    im[k] = sp.im[k] * g;
  }
  fft(re, im, true);
  return re.slice(0, len);
}

const raisedCos = (u: number) => 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, u)));
/** A high-pass from fc / 2 (0) to 1.5 fc (1). */
const highPass = (fc: number) => (hz: number) => raisedCos((hz - fc / 2) / fc);
/** Band masks summing to 1: a crossover (raised cosine, 15 % of fc wide, 200 Hz at most) at each split. */
function bandMasks(splits: number[]): ((hz: number) => number)[] {
  const lows = splits.map((fc) => {
    const tw = Math.min(200, fc * 0.15);
    return (hz: number) => 1 - raisedCos((hz - (fc - tw)) / (2 * tw));
  });
  return [
    ...lows.map((lo, i) => (hz: number) => lo(hz) - (i ? lows[i - 1](hz) : 0)),
    (hz: number) => 1 - lows[lows.length - 1](hz),
  ];
}

const maxAbs = (x: ArrayLike<number>) => {
  let m = 0;
  for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i]));
  return m;
};

/** numpy.interp: fp at x over the increasing points xp, held at the ends. */
function interp(x: number, xp: ArrayLike<number>, fp: ArrayLike<number>): number {
  if (x <= xp[0]) return fp[0];
  const n = xp.length;
  if (x >= xp[n - 1]) return fp[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (xp[m] <= x) lo = m;
    else hi = m;
  }
  return fp[lo] + ((fp[hi] - fp[lo]) * (x - xp[lo])) / (xp[hi] - xp[lo]);
}

/** A Hann-weighted RMS (dB) every hop samples, over +-hwMs (the signal mirrored at its ends). */
function hannRmsDb(x: ArrayLike<number>, rate: number, hwMs: number, hop: number): { at: number[]; db: number[] } {
  const hw = Math.max(hop, Math.round(hwMs * 0.001 * rate));
  const w: number[] = [];
  for (let k = 0; k <= 2 * hw; k++) w.push(0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (2 * hw)));
  const sum = w.reduce((a, b) => a + b, 0);
  const n = x.length;
  const at: number[] = [];
  const db: number[] = [];
  for (let c = 0; c < n; c += hop) {
    let p = 0;
    for (let k = 0; k <= 2 * hw; k++) {
      let j = c - hw + k;
      if (j < 0) j = -j;
      if (j >= n) j = 2 * (n - 1) - j;
      p += w[k] * x[j] * x[j];
    }
    at.push(c);
    db.push(10 * Math.log10(p / sum + 1e-18));
  }
  return { at, db };
}

/** x played as the engine plays it at the OP-Z's rate (linear interpolation); idx: where each sample reads x. */
function at44(x: ArrayLike<number>, rate: number, n44: number): { y: Float64Array; idx: Float64Array } {
  const inc = Math.floor((rate * 97391) / 65536);
  const y = new Float64Array(n44);
  const idx = new Float64Array(n44);
  for (let k = 0; k < n44; k++) {
    const p = (k * inc) / 65536;
    const i = Math.max(0, Math.min(x.length - 2, Math.floor(p)));
    const f = p - i;
    y[k] = x[i] * (1 - f) + x[i + 1] * f;
    idx[k] = p;
  }
  return { y, idx };
}

/** The table's level (dB) at each step from env0, centred on it, measured on the highs (> 2 kHz) as played. */
function centredEnvDb(x: ArrayLike<number>, env0: number, rate: number): number[] {
  const { y } = at44(x, rate, Math.floor((x.length * SR_OUT) / rate) - 2);
  const hi = masked(spectrum(y, SR_OUT), highPass(2000), y.length);
  const hw = Math.floor((128 * SR_OUT) / rate);
  const db: number[] = [];
  for (let i = env0; i < x.length; i += ENV_STEP) {
    const c = Math.floor((i * SR_OUT) / rate);
    let e = 0;
    let n = 0;
    for (let j = Math.max(0, c - hw); j < Math.min(hi.length, c + hw); j++, n++) e += hi[j] * hi[j];
    db.push(10 * Math.log10(e / Math.max(1, n) + 1e-12));
  }
  return db;
}

/** The table's curve: a local quadratic fit over 13 steps; with beats, its residual kept under ~7 Hz (a 9-tap
 * binomial), not on the last 6 steps (the steep end). */
function tableCurve(db: number[], beats: boolean): number[] {
  const tr = localQuad(db, 6);
  if (!beats) return tr;
  const k = [1, 8, 28, 56, 70, 56, 28, 8, 1];
  const res = db.map((v, i) => v - tr[i]);
  return tr.map((t, i) => {
    let lp = 0;
    for (let j = 0; j < 9; j++) lp += k[j] * res[Math.max(0, Math.min(res.length - 1, i + j - 4))];
    const taper = i < db.length - 6 ? 1 : (db.length - 1 - i) / 5;
    return t + (lp / 256) * taper;
  });
}

/** The engine's smp_env: the table's level (-dB x 2, Q8) at sample x, linear between its steps. */
function smpEnv(table: number[], env0: number, x: number): number {
  const n = table.length;
  const d = x > env0 ? x - env0 : 0;
  const i = Math.floor(d / ENV_STEP);
  if (i + 1 >= n) return table[n - 1] * 256;
  return table[i] * 256 + (table[i + 1] - table[i]) * (d % ENV_STEP);
}

/** Each band's level over [from, n) divided by its own smooth decay (only above keepBelowHz if given), from 15 ms
 * before `from` in. */
function flattenBands(
  x: ArrayLike<number>,
  n: number,
  rate: number,
  from: number,
  f: { splits: number[]; trendMs: number; keepBelowHz?: number },
): Float64Array {
  const len = Math.min(x.length, n + Math.round(0.06 * rate));
  const sp = spectrum(Array.prototype.slice.call(x, 0, len), rate);
  const w = weight(n, from, rate);
  const hop = 32;
  const hTr = Math.max(3, Math.round((f.trendMs * 0.001 * rate) / hop / 2));
  const out = new Float64Array(n);
  for (const mask of bandMasks(f.splits)) {
    const xb = masked(sp, mask, len);
    const { at, db } = hannRmsDb(xb, rate, 6, hop);
    const tr = localQuad(db, hTr);
    let dev = db.map((v, i) => v - tr[i]);
    if (f.keepBelowHz) {
      const wk = Math.max(3, Math.round((0.95 * rate) / f.keepBelowHz / hop) | 1);
      const kw: number[] = [];
      for (let j = 1; j <= wk; j++) kw.push(0.5 - 0.5 * Math.cos((2 * Math.PI * j) / (wk + 1)));
      const ks = kw.reduce((a, b) => a + b, 0);
      const h = wk >> 1;
      dev = dev.map((v, i) => {
        let slow = 0;
        for (let j = 0; j < wk; j++) slow += kw[j] * dev[Math.max(0, Math.min(dev.length - 1, i + j - h))];
        return v - slow / ks;
      });
    }
    for (let i = 0; i < n; i++) {
      const c = Math.max(-6, Math.min(6, -w[i] * interp(i, at, dev)));
      out[i] += xb[i] * 10 ** (c / 20);
    }
  }
  return out;
}

/** 0 before `from` - 15 ms, a raised-cosine ramp to 1 at `from`. */
function weight(n: number, from: number, rate: number): Float64Array {
  const ramp = Math.floor(0.015 * rate);
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++)
    w[i] =
      i >= from ? 1 : from > ramp && i >= from - ramp ? 0.5 - 0.5 * Math.cos((Math.PI * (i - from + ramp)) / ramp) : 0;
  return w;
}

/** The stored part flattened from r0 and trimmed to its envelope table, and the table (-dB x 2 from env0). */
function flattenLoop(
  full: Float64Array,
  n: number,
  rate: number,
  r0: number,
  env0: number,
  f: { splits: number[]; trendMs: number; keepBelowHz?: number },
): { out: Float64Array; table: number[] } {
  const out = flattenBands(full, n, rate, r0, f);
  const all = new Float64Array(full.length);
  all.set(out);
  all.set(full.subarray(n), n);
  const table = tableCurve(centredEnvDb(all, env0, rate), f.keepBelowHz !== undefined).map((v) =>
    Math.max(0, Math.min(255, Math.round(-2 * v))),
  );
  // the region's level, as played, trimmed onto the table's curve
  const { y, idx } = at44(out, rate, Math.floor(((n - 2) * 65536) / Math.floor((rate * 97391) / 65536)));
  const { at, db } = hannRmsDb(masked(spectrum(y, SR_OUT), highPass(2000), y.length), SR_OUT, 5, 32);
  const where = at.map((c) => idx[c]);
  const eAt = Array.from({ length: n }, (_, i) => interp(i, where, db));
  const eTab = Array.from({ length: n }, (_, i) => -smpEnv(table, env0, i) / 512);
  const d = eAt
    .slice(r0)
    .map((v, i) => v - eTab[r0 + i])
    .sort((a, b) => a - b);
  const off = d[d.length >> 1];
  const w = weight(n, r0, rate);
  for (let i = 0; i < n; i++) out[i] *= 10 ** ((-w[i] * Math.max(-3, Math.min(3, eAt[i] - eTab[i] - off))) / 20);
  return { out, table };
}

/** The stored part from `splice` rebuilt: stationary noise with the colour of the source's [from, to] (its average
 * spectrum, random phases), flattened, following the source's smooth decay on the highs, spliced in over 30 ms (equal
 * power). The open hat's tail replays this instead of its denser, brighter body: the real tail's colour. */
function resynthTail(full: Float64Array, n: number, rate: number, r: Resynth): Float64Array {
  const seg = full.subarray(Math.floor(r.from * rate), Math.floor(r.to * rate));
  const fl = 1024;
  const win = Array.from({ length: fl }, (_, k) => 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (fl - 1)));
  const psd = new Float64Array(fl / 2 + 1);
  let frames = 0;
  for (let st = 0; st < seg.length - fl; st += 256, frames++) {
    let e = 0;
    for (let k = 0; k < fl; k++) e += seg[st + k] ** 2;
    const rms = Math.sqrt(e / fl + 1e-20);
    const re = new Float64Array(fl);
    const im = new Float64Array(fl);
    for (let k = 0; k < fl; k++) re[k] = (seg[st + k] / rms) * win[k];
    fft(re, im, false);
    for (let k = 0; k <= fl / 2; k++) psd[k] += re[k] ** 2 + im[k] ** 2;
  }
  const mag = Array.from(psd, (p) => Math.sqrt(p / Math.max(1, frames)));
  const fOrig = mag.map((_, k) => (k * rate) / fl);
  let ns = 1;
  while (ns < 2 * n) ns <<= 1;
  const re = new Float64Array(ns);
  const im = new Float64Array(ns);
  let seed = r.seed;
  const rnd = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  for (let k = 0; k <= ns / 2; k++) {
    const m = interp((k * rate) / ns, fOrig, mag);
    const ph = k === 0 || k === ns / 2 ? 0 : 2 * Math.PI * rnd();
    re[k] = m * Math.cos(ph);
    im[k] = m * Math.sin(ph);
    if (k && k < ns / 2) {
      re[ns - k] = re[k];
      im[ns - k] = -im[k];
    }
  }
  fft(re, im, true);
  const norm = (x: Float64Array) => {
    let e = 0;
    for (const v of x) e += v * v;
    const g = 1 / Math.sqrt(e / x.length + 1e-20);
    return x.map((v) => v * g);
  };
  const syn = norm(flattenBands(norm(re.slice(0, n)), n, rate, 0, { splits: [2000, 5000, 8000], trendMs: 250 }));
  // the source's smooth decay on the highs, then the level of its highs over [splice, n)
  const hiSrc = masked(spectrum(full, rate), highPass(2000), full.length);
  const { at, db } = hannRmsDb(hiSrc, rate, 6, 32);
  const tr = localQuad(db, Math.max(2, (Math.floor((0.16 * rate) / 32) | 1) >> 1));
  for (let i = 0; i < n; i++) syn[i] *= 10 ** (interp(i, at, tr) / 20);
  const s0 = Math.floor(r.splice * rate);
  const hiSyn = masked(spectrum(syn, rate), highPass(2000), n);
  let es = 0;
  let ey = 0;
  for (let i = s0; i < n; i++) {
    es += hiSrc[i] ** 2;
    ey += hiSyn[i] ** 2;
  }
  const g = Math.sqrt(es / (ey + 1e-20));
  const out = full.slice(0, n);
  const xf = Math.floor(0.03 * rate);
  for (let i = s0; i < n; i++) {
    const a = i - s0 < xf ? (0.5 * Math.PI * (i - s0)) / xf : 0.5 * Math.PI;
    out[i] = out[i] * Math.cos(a) + syn[i] * g * Math.sin(a);
  }
  return out;
}

/** Codes one sound: per block the scale with the least squared error, each sample its nearest level. */
function encode(x: Int16Array): { bytes: number[]; err: number; sig: number } {
  const bytes: number[] = [];
  let err = 0;
  let sig = 0;
  for (let b = 0; b < x.length; b += BLOCK) {
    let peak = 0;
    for (let j = 0; j < BLOCK; j++) peak = Math.max(peak, Math.abs(x[b + j]));
    let best = { e: Number.POSITIVE_INFINITY, s: 0, codes: [] as number[] };
    for (let s = 0; s < 128; s++) {
      if ((LEVELS[15] * SCALES[s]) >> 15 < peak * 0.5 && s < 127) continue;
      let e = 0;
      const codes: number[] = [];
      for (let j = 0; j < BLOCK; j++) {
        let c = 0;
        let ce = Number.POSITIVE_INFINITY;
        for (let k = 0; k < 16; k++) {
          const d = decode(k, s) - x[b + j];
          if (d * d < ce) {
            ce = d * d;
            c = k;
          }
        }
        e += ce;
        codes.push(c);
        if (e >= best.e) break;
      }
      if (e < best.e) best = { e, s, codes };
    }
    bytes.push(best.s);
    for (let j = 0; j < BLOCK; j += 2) bytes.push(best.codes[j] | (best.codes[j + 1] << 4));
    err += best.e;
    for (let j = 0; j < BLOCK; j++) sig += x[b + j] * x[b + j];
  }
  return { bytes, err, sig };
}

function rows(values: number[], perRow: number, fmt: (v: number) => string): string {
  const out: string[] = [];
  for (let i = 0; i < values.length; i += perRow)
    out.push(
      `    ${values
        .slice(i, i + perRow)
        .map(fmt)
        .join(", ")},`,
    );
  return out.join("\n");
}

function main(): void {
  const args = process.argv.slice(2);
  const source = args.find((a) => !a.startsWith("--"));
  if (!source) {
    console.error("usage: node engines/nioh/tools/pack-samples.ts <folder> [--check]");
    process.exit(2);
  }
  const src = readSource(source);
  const data: number[] = [];
  const env: number[] = [];
  const index: string[] = [];
  for (const s of SOUNDS) {
    const raw = src.get(s.file);
    if (!raw) throw new Error(`${source}: no ${s.file}`);
    let { pcm: x, peak, full } = prepare(s, raw);
    const r0 = Math.round(s.r0 * s.rate);
    const r1 = Math.round(s.r1 * s.rate);
    const env0 = Math.floor(r0 / ENV_STEP) * ENV_STEP;
    let table: number[];
    if (s.flatten) {
      // no DC (renormalised: the gain follows), then the looped region flattened and its table
      const hp = masked(spectrum(full, s.rate), highPass(80), full.length);
      const g = maxAbs(hp);
      peak *= g / maxAbs(full);
      full = hp.map((v) => (v / g) * PEAK);
      const body = s.resynth ? resynthTail(full, x.length, s.rate, s.resynth) : full;
      const all = new Float64Array(full.length);
      all.set(full);
      all.set(body.subarray(0, x.length));
      const r = flattenLoop(all, x.length, s.rate, r0, env0, s.flatten);
      table = r.table;
      x = Int16Array.from(r.out, (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767))));
    } else {
      table = envelope(full, env0);
    }
    const { bytes, err, sig } = encode(x);
    const gain = Math.min(32767, Math.round((peak / PEAK) * 16384));
    const blocks = x.length / BLOCK;
    index.push(
      `    { ${data.length / BLOCK_BYTES}, ${blocks}, ${s.rate}, ${gain}, ${Math.round((s.xfade ?? XFADE_S) * s.rate)}, ${r0}, ${r1}, ` +
        `${full.length}, ${env0}, ${env.length} },   /* ${s.id}: ${(x.length / s.rate).toFixed(3)} of ` +
        `${(full.length / s.rate).toFixed(3)} s, peak ${peak.toFixed(3)} */`,
    );
    data.push(...bytes);
    env.push(...table);
    console.log(
      `${s.id.padEnd(6)} ${raw.rate} Hz ${(raw.data.length / raw.rate).toFixed(3)} s -> ${s.rate} Hz ${x.length} samples, ` +
        `${bytes.length} bytes, SNR ${(10 * Math.log10(sig / err)).toFixed(1)} dB, envelope ${table.length} steps`,
    );
  }
  console.log(`total ${data.length + env.length} bytes`);
  if (args.includes("--check")) return;
  const header = `/*
 * nioh's cymbal samples: TR-909 closed hat, open hat, crash and ride. Generated by tools/pack-samples.ts: do not
 * edit. Blocks of ${BLOCK} samples in ${BLOCK_BYTES} bytes: a scale index s (0.75 dB apart: e = 127 - s, the scale is
 * s_smp_mant[e & 7] >> (e >> 3)), then ${BLOCK} 4-bit codes, low nibble first, into s_smp_level. A sample =
 * s_smp_level[code] x scale >> 15 (Q15). The tails past the stored part are loops, at the levels of s_smp_env.
 */
#ifndef NIOH_SAMPLES_H
#define NIOH_SAMPLES_H

#include <stdint.h>

enum { ${SOUNDS.map((s) => `SMP_${s.id}`).join(", ")}, SMP_COUNT };
#define SMP_BLOCK ${BLOCK}
#define SMP_BLOCK_BYTES ${BLOCK_BYTES}

typedef struct SmpInfo {
    uint16_t first;    /* the sound's first block */
    uint16_t blocks;   /* its stored length, in blocks */
    uint16_t rate;     /* Hz */
    int16_t gain;      /* back to the source's level, halved (its peak / ${PEAK} / 2), Q15 */
    uint16_t xfade;    /* the loop's crossfade, samples */
    uint16_t r0, r1;   /* the loop's restart range, samples */
    uint16_t end;      /* the source's length, samples (at the stored rate) */
    uint16_t env0;     /* the sample s_smp_env's first step stands for */
    uint16_t envi;     /* the sound's first step in s_smp_env */
} SmpInfo;

#define SMP_ENV_STEP ${ENV_STEP}

static const SmpInfo s_smp_info[SMP_COUNT] = {
${index.join("\n")}
};

static const int16_t s_smp_level[16] = {
${rows(LEVELS, 8, (v) => String(v))}
};

static const int16_t s_smp_mant[8] = {
${rows(MANT, 8, (v) => String(v))}
};

/* the sources' envelopes, -dB x 2 every SMP_ENV_STEP samples from each sound's env0 */
static const uint8_t s_smp_env[${env.length}] = {
${rows(env, 24, (v) => String(v))}
};

static const uint8_t s_smp_data[${data.length}] = {
${rows(data, 24, (v) => `0x${v.toString(16).padStart(2, "0")}`)}
};

#endif
`;
  const out = join(dirname(fileURLToPath(import.meta.url)), "..", "samples.h");
  writeFileSync(out, header);
  console.log(`wrote ${out}`);
}

main();
