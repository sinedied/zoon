/**
 * Measurements for `opz ab` (device recording vs opzsim render): levels, spectra, bands, pitch, timing, decay and
 * modulation. Pure functions on Float64Array samples where full scale is ±1; nothing here does I/O.
 */

/** Floor of the dB values returned by spectra, bands and decay curves. */
export const DB_FLOOR = -200;

/** A level in one frequency band: nominal centre frequency (Hz) and level (dB). */
export interface Band {
  hz: number;
  db: number;
}

/** One analysis frame of {@link pitchTrack}: time (s), frequency (Hz, NaN when unvoiced) and clarity (0..1). */
export interface PitchFrame {
  t: number;
  hz: number;
  clarity: number;
}

/** RMS of each block of `block` samples (the last block may be shorter). */
export function blockRms(x: Float64Array, block = 64): Float64Array {
  if (!(block >= 1)) throw new Error(`Invalid block size ${block}`);
  const out = new Float64Array(Math.ceil(x.length / block));
  for (let b = 0; b < out.length; b++) {
    const start = b * block;
    const end = Math.min(x.length, start + block);
    let sum = 0;
    for (let i = start; i < end; i++) sum += x[i] * x[i];
    out[b] = Math.sqrt(sum / (end - start));
  }
  return out;
}

/** 20·log10(x), never below `floor` (0 and negative values give `floor`). */
export function toDb(x: number, floor = -120): number {
  return x > 0 ? Math.max(floor, 20 * Math.log10(x)) : floor;
}

/** RMS of x[from..to). */
export function rms(x: Float64Array, from = 0, to = x.length): number {
  const [a, b] = span(x.length, from, to);
  let sum = 0;
  for (let i = a; i < b; i++) sum += x[i] * x[i];
  return b > a ? Math.sqrt(sum / (b - a)) : 0;
}

/** Largest absolute sample of x[from..to). */
export function peak(x: Float64Array, from = 0, to = x.length): number {
  const [a, b] = span(x.length, from, to);
  let max = 0;
  for (let i = a; i < b; i++) max = Math.max(max, Math.abs(x[i]));
  return max;
}

function span(length: number, from: number, to: number): [number, number] {
  const a = Math.max(0, Math.min(length, Math.floor(from)));
  return [a, Math.max(a, Math.min(length, Math.floor(to)))];
}

interface FftPlan {
  cos: Float64Array;
  sin: Float64Array;
  rev: Uint32Array;
}

const plans = new Map<number, FftPlan>();

function fftPlan(n: number): FftPlan {
  let plan = plans.get(n);
  if (plan) return plan;
  const cos = new Float64Array(n >> 1);
  const sin = new Float64Array(n >> 1);
  for (let k = 0; k < n >> 1; k++) {
    cos[k] = Math.cos((2 * Math.PI * k) / n);
    sin[k] = Math.sin((2 * Math.PI * k) / n);
  }
  const bits = Math.log2(n);
  const rev = new Uint32Array(n);
  for (let i = 1; i < n; i++) rev[i] = (rev[i >> 1] >> 1) | ((i & 1) << (bits - 1));
  if (plans.size >= 16) plans.clear();
  plan = { cos, sin, rev };
  plans.set(n, plan);
  return plan;
}

function isPow2(n: number): boolean {
  return Number.isInteger(n) && n >= 1 && (n & (n - 1)) === 0;
}

function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

/** In-place forward DFT (X[k] = Σ x[n]·e^(−2πikn/N)), radix-2: the length must be a power of two. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  if (im.length !== n || !isPow2(n)) throw new Error(`FFT size must be a power of two (got ${re.length}/${im.length})`);
  if (n < 2) return;
  const { cos, sin, rev } = fftPlan(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) {
      const r = re[i];
      re[i] = re[j];
      re[j] = r;
      const m = im[i];
      im[i] = im[j];
      im[j] = m;
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const half = size >> 1;
    const stride = n / size;
    for (let start = 0; start < n; start += size) {
      for (let j = 0, k = 0; j < half; j++, k += stride) {
        const a = start + j;
        const b = a + half;
        const c = cos[k];
        const s = sin[k];
        const tr = re[b] * c + im[b] * s;
        const ti = im[b] * c - re[b] * s;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

/** In-place inverse of {@link fft} (scaled by 1/N). */
export function ifft(re: Float64Array, im: Float64Array): void {
  for (let i = 0; i < im.length; i++) im[i] = -im[i];
  fft(re, im);
  const n = re.length;
  for (let i = 0; i < n; i++) {
    re[i] /= n;
    im[i] = -im[i] / n;
  }
}

/**
 * Cross-spectrum conj(A)·B of two real signals packed as re = a, im = b and transformed with one {@link fft}, written
 * to (cr, ci). Uses A[k] = (Z[k] + conj(Z[N−k]))/2 and B[k] = (Z[k] − conj(Z[N−k]))/2i.
 */
function crossSpectrum(re: Float64Array, im: Float64Array, cr: Float64Array, ci: Float64Array): void {
  const n = re.length;
  for (let k = 0; k < n; k++) {
    const m = (n - k) & (n - 1);
    const ar = (re[k] + re[m]) / 2;
    const ai = (im[k] - im[m]) / 2;
    const br = (im[k] + im[m]) / 2;
    const bi = (re[m] - re[k]) / 2;
    cr[k] = ar * br + ai * bi;
    ci[k] = ar * bi - ai * br;
  }
}

function hann(n: number): Float64Array {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

interface Welch {
  /** Mean |X[k]|² over the frames, k = 0..size/2. */
  power: Float64Array;
  sumW: number;
  sumW2: number;
}

/**
 * Welch average of Hann-windowed frames (50 % overlap), two real frames per complex FFT. A signal shorter than `size`
 * is one frame, windowed over its own length and zero-padded.
 */
function welch(x: Float64Array, size: number): Welch {
  const power = new Float64Array(size / 2 + 1);
  const len = Math.min(size, x.length);
  if (len < 2) return { power, sumW: 1, sumW2: 1 };
  const w = hann(len);
  let sumW = 0;
  let sumW2 = 0;
  for (let i = 0; i < len; i++) {
    sumW += w[i];
    sumW2 += w[i] * w[i];
  }
  const starts: number[] = [];
  if (x.length <= size) starts.push(0);
  else for (let s = 0; s + size <= x.length; s += size / 2) starts.push(s);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let f = 0; f < starts.length; f += 2) {
    re.fill(0);
    im.fill(0);
    const a = starts[f];
    for (let i = 0; i < len; i++) re[i] = x[a + i] * w[i];
    if (f + 1 < starts.length) {
      const b = starts[f + 1];
      for (let i = 0; i < len; i++) im[i] = x[b + i] * w[i];
    }
    fft(re, im);
    for (let k = 0; k <= size / 2; k++) {
      const m = (size - k) & (size - 1);
      power[k] += (re[k] * re[k] + im[k] * im[k] + re[m] * re[m] + im[m] * im[m]) / 2;
    }
  }
  for (let k = 0; k < power.length; k++) power[k] /= starts.length;
  return { power, sumW, sumW2 };
}

function powerDb(p: number): number {
  return p > 0 ? Math.max(DB_FLOOR, 10 * Math.log10(p)) : DB_FLOOR;
}

/**
 * Welch spectrum (Hann windows of `size` samples, 50 % overlap, averaged power), as amplitude in dBFS: bins are
 * normalised by the window's coherent gain, so a full-scale sine centred on a bin reads 0 dB (up to 1.4 dB less
 * between bins), and a DC offset d reads 20·log10|d|. Broadband noise reads per bin, i.e. well below its RMS level.
 * `hz` holds the bin frequencies 0..rate/2 (size/2 + 1 values).
 */
export function spectrumDb(x: Float64Array, rate: number, size = 8192): { hz: Float64Array; db: Float64Array } {
  if (!isPow2(size) || size < 2) throw new Error(`Spectrum size must be a power of two (got ${size})`);
  const { power, sumW } = welch(x, size);
  const hz = new Float64Array(power.length);
  const db = new Float64Array(power.length);
  for (let k = 0; k < power.length; k++) {
    hz[k] = (k * rate) / size;
    const edge = k === 0 || k === size / 2;
    db[k] = powerDb((power[k] * (edge ? 1 : 4)) / (sumW * sumW));
  }
  return { hz, db };
}

const OCTAVES = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const THIRD_OCTAVES = [
  25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000,
  5000, 6300, 8000, 10000, 12500, 16000, 20000,
];

/** Band levels from a Welch power spectrum: bins with lo ≤ f < hi, scaled so the powers sum to the mean square. */
function bandLevels(x: Float64Array, rate: number, nominal: number[], perOctave: number, size: number): Band[] {
  const { power, sumW2 } = welch(x, size);
  const binHz = rate / size;
  const ref = nominal.indexOf(1000);
  return nominal.map((hz, i) => {
    const centre = 1000 * 2 ** ((i - ref) / perOctave);
    const lo = centre * 2 ** (-1 / (2 * perOctave));
    const hi = centre * 2 ** (1 / (2 * perOctave));
    if (lo >= rate / 2) return { hz, db: Number.NaN };
    let p = 0;
    const last = Math.min(size / 2, Math.ceil(hi / binHz) - 1);
    for (let k = Math.ceil(lo / binHz); k <= last; k++) p += power[k] * (k === 0 || k === size / 2 ? 1 : 2);
    return { hz, db: powerDb(p / (size * sumW2)) };
  });
}

/**
 * Octave band levels centred 31.5 Hz … 16 kHz. Each level is 10·log10 of the signal's mean-square power within the
 * band, i.e. the RMS in dBFS of the band-passed signal: a full-scale sine reads −3.01 dB in its band, and the bands'
 * powers add up to the signal's. Bands use exact base-2 centres (1000·2ⁿ, edges centre/√2 … centre·√2, contiguous)
 * and are reported with their nominal centres. A band entirely above rate/2 reads NaN. Measured with a Welch
 * spectrum of about 0.7 s Hann windows (shorter signals use one window over their whole length).
 */
export function octaveBands(x: Float64Array, rate: number): Band[] {
  return bandLevels(x, rate, OCTAVES, 1, nextPow2(rate * 0.68));
}

/**
 * ISO third-octave band levels centred 25 Hz … 20 kHz, measured like {@link octaveBands} (exact centres 1000·2^(n/3),
 * edges centre·2^(±1/6), about 1.4 s windows).
 */
export function thirdOctaveBands(x: Float64Array, rate: number): Band[] {
  return bandLevels(x, rate, THIRD_OCTAVES, 3, nextPow2(rate * 1.36));
}

/** Per-band difference a − b (dB) of two band lists with the same centres. */
export function bandDiffDb(a: readonly Band[], b: readonly Band[]): Band[] {
  if (a.length !== b.length || a.some((band, i) => band.hz !== b[i].hz)) {
    throw new Error("Band lists have different centres");
  }
  return a.map((band, i) => ({ hz: band.hz, db: band.db - b[i].db }));
}

/** YIN threshold on the cumulative mean normalised difference: frames whose minimum stays above it are unvoiced. */
const YIN_THRESHOLD = 0.15;

/**
 * YIN pitch track: difference function (via FFT), cumulative mean normalised difference d′, first dip below 0.15
 * refined to its local minimum, then parabolic interpolation. One frame every `hop` samples, integrating over
 * rate/fmin samples; `t` is the centre of that window. `clarity` is 1 − d′ at the chosen lag (1 for a perfectly
 * periodic frame); `hz` is NaN when the frame is unvoiced or silent.
 */
export function pitchTrack(x: Float64Array, rate: number, hop = 512, fmin = 30, fmax = 2000): PitchFrame[] {
  if (!(fmin > 0 && fmax > fmin && hop >= 1)) throw new Error(`Invalid pitch track settings ${fmin}..${fmax} Hz`);
  const tauMax = Math.ceil(rate / fmin);
  const tauMin = Math.max(2, Math.floor(rate / fmax));
  const width = tauMax;
  const frame = width + tauMax;
  const n = nextPow2(frame + 1);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const cr = new Float64Array(n);
  const ci = new Float64Array(n);
  const d = new Float64Array(tauMax + 1);
  const dn = new Float64Array(tauMax + 1);
  const frames: PitchFrame[] = [];
  for (let s = 0; s + frame <= x.length; s += hop) {
    const t = (s + width / 2) / rate;
    re.fill(0);
    im.fill(0);
    let e1 = 0;
    for (let j = 0; j < width; j++) {
      re[j] = x[s + j];
      e1 += x[s + j] * x[s + j];
    }
    for (let j = 0; j < frame; j++) im[j] = x[s + j];
    if (e1 < width * 1e-10) {
      frames.push({ t, hz: Number.NaN, clarity: 0 });
      continue;
    }
    fft(re, im);
    crossSpectrum(re, im, cr, ci);
    ifft(cr, ci);
    let e2 = e1;
    let running = 0;
    dn[0] = 1;
    for (let tau = 1; tau <= tauMax; tau++) {
      const out = x[s + tau - 1];
      const inn = x[s + tau - 1 + width];
      e2 += inn * inn - out * out;
      d[tau] = Math.max(0, e1 + e2 - 2 * cr[tau]);
      running += d[tau];
      dn[tau] = running > 0 ? (d[tau] * tau) / running : 1;
    }
    let best = -1;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (dn[tau] < YIN_THRESHOLD) {
        while (tau < tauMax && dn[tau + 1] < dn[tau]) tau++;
        best = tau;
        break;
      }
    }
    if (best < 0) {
      let min = 1;
      for (let tau = tauMin; tau <= tauMax; tau++) min = Math.min(min, dn[tau]);
      frames.push({ t, hz: Number.NaN, clarity: Math.max(0, 1 - min) });
      continue;
    }
    const lag = parabolicMin(d, best);
    // The dip k periods away pins the period k times more precisely: use the furthest one that is still clearly
    // periodic and agrees with the first.
    let period = lag;
    for (let k = Math.floor((tauMax - 1) / lag); k >= 2; k--) {
      let tau = Math.min(tauMax - 1, Math.round(k * lag));
      while (tau > tauMin && d[tau - 1] < d[tau]) tau--;
      while (tau < tauMax - 1 && d[tau + 1] < d[tau]) tau++;
      const far = parabolicMin(d, tau) / k;
      if (dn[tau] < YIN_THRESHOLD && Math.abs(far - lag) < 0.5) {
        period = far;
        break;
      }
    }
    frames.push({ t, hz: rate / period, clarity: Math.max(0, Math.min(1, 1 - dn[best])) });
  }
  return frames;
}

/** Position of the minimum of the parabola through v[i − 1], v[i], v[i + 1] (i itself at the edges). */
function parabolicMin(v: Float64Array, i: number): number {
  if (i < 1 || i >= v.length - 1) return i;
  const a = v[i - 1];
  const b = v[i];
  const c = v[i + 1];
  const curve = a - 2 * b + c;
  return curve > 0 ? i + Math.max(-1, Math.min(1, (a - c) / (2 * curve))) : i;
}

/** Interval from `ref` to `hz` in cents. */
export function cents(hz: number, ref: number): number {
  return 1200 * Math.log2(hz / ref);
}

/** Left/right balance: 20·log10(rms(l)/rms(r)) over [from, to) (positive when the left channel is louder). */
export function balanceDb(l: Float64Array, r: Float64Array, from = 0, to = Math.min(l.length, r.length)): number {
  return 20 * Math.log10(rms(l, from, to) / rms(r, from, to));
}

/**
 * Index of the first sample of the first block whose RMS exceeds `thresholdDb` relative to the loudest block,
 * or −1 for silence.
 */
export function onset(x: Float64Array, thresholdDb = -40, block = 64): number {
  const env = blockRms(x, block);
  let max = 0;
  for (let i = 0; i < env.length; i++) max = Math.max(max, env[i]);
  if (!(max > 0)) return -1;
  const threshold = max * 10 ** (thresholdDb / 20);
  for (let i = 0; i < env.length; i++) if (env[i] > threshold) return i * block;
  return -1;
}

/**
 * Delay (samples, |lag| ≤ maxLag) to apply to `b` so it best matches `a`: maximises Σ a[n]·b[n − lag], so
 * b[n − lag] ≈ a[n]. When b is a copy of a delayed by d samples, lag = −d. Computed with block FFT cross-correlation
 * (memory and time grow with maxLag, not with the signal length). `corr` is the normalised correlation coefficient
 * Σ a·b / √(Σ a² · Σ b²) over the overlapping samples at that lag.
 */
export function alignLag(a: Float64Array, b: Float64Array, maxLag: number): { lag: number; corr: number } {
  const m = Math.max(0, Math.floor(maxLag));
  if (!a.length || !b.length) return { lag: 0, corr: 0 };
  let n = Math.min(nextPow2(Math.max(16384, 4 * (2 * m + 1))), nextPow2(a.length + 2 * m + 1));
  n = Math.max(n, nextPow2(2 * m + 2));
  const block = n - 2 * m;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const cr = new Float64Array(n);
  const ci = new Float64Array(n);
  const acc = new Float64Array(2 * m + 1);
  for (let s = 0; s < a.length; s += block) {
    re.fill(0);
    im.fill(0);
    const aEnd = Math.min(block, a.length - s);
    for (let j = 0; j < aEnd; j++) re[j] = a[s + j];
    const bStart = Math.max(0, m - s);
    const bEnd = Math.min(block + 2 * m, b.length - s + m);
    for (let k = bStart; k < bEnd; k++) im[k] = b[s - m + k];
    fft(re, im);
    crossSpectrum(re, im, cr, ci);
    ifft(cr, ci);
    for (let u = 0; u <= 2 * m; u++) acc[u] += cr[u];
  }
  let best = 0;
  for (let u = 1; u <= 2 * m; u++) if (acc[u] > acc[best]) best = u;
  const lag = m - best;
  const lo = Math.max(0, lag);
  const hi = Math.min(a.length, b.length + lag);
  let ea = 0;
  let eb = 0;
  for (let i = lo; i < hi; i++) {
    ea += a[i] * a[i];
    eb += b[i - lag] * b[i - lag];
  }
  const corr = ea > 0 && eb > 0 ? acc[best] / Math.sqrt(ea * eb) : 0;
  return { lag, corr: Math.max(-1, Math.min(1, corr)) };
}

/** RMS envelope in dBFS (floored at −120): one value per block, `t` is each block's start time (s). */
export function envelopeDb(x: Float64Array, rate: number, block = 64): { t: Float64Array; db: Float64Array } {
  const env = blockRms(x, block);
  const t = new Float64Array(env.length);
  const db = new Float64Array(env.length);
  for (let i = 0; i < env.length; i++) {
    t[i] = (i * block) / rate;
    db[i] = toDb(env[i]);
  }
  return { t, db };
}

/**
 * Seconds from `startIndex` until the envelope (dB, one value per `blockSeconds`) first reaches its maximum from
 * `startIndex` on plus `offsetDb`, interpolated linearly between blocks. NaN if the envelope ends first. For tones,
 * use blocks spanning several periods so the envelope does not ripple.
 */
export function attackTime(envDb: Float64Array, blockSeconds: number, startIndex: number, offsetDb = -0.1): number {
  const start = Math.max(0, Math.floor(startIndex));
  let max = Number.NEGATIVE_INFINITY;
  for (let i = start; i < envDb.length; i++) max = Math.max(max, envDb[i]);
  const target = max + offsetDb;
  for (let i = start; i < envDb.length; i++) {
    if (envDb[i] < target) continue;
    if (i === start) return 0;
    const prev = envDb[i - 1];
    const frac = envDb[i] > prev ? (target - prev) / (envDb[i] - prev) : 1;
    return (i - 1 + frac - start) * blockSeconds;
  }
  return Number.NaN;
}

interface Decay {
  /** Noise-compensated energy decay curve (dB re its start), x[from..from + db.length). */
  db: Float64Array;
  /** Dynamic range above the noise floor: loudest 10 ms block vs the tail's mean square (dB). */
  rangeDb: number;
}

/**
 * Schroeder backward integration of x² over [from, to), noise-compensated: the noise floor is the mean square of
 * the last 10 % of the range; integration stops where the 10 ms envelope first falls within 3 dB of it, and the
 * noise's own share is subtracted (Chu's method).
 */
function schroeder(x: Float64Array, rate: number, from: number, to: number): Decay {
  const [a, b] = span(x.length, from, to);
  const n = b - a;
  if (n < 2) return { db: new Float64Array(0), rangeDb: 0 };
  const tail = Math.min(n, Math.max(1, Math.round(n * 0.1)));
  let noise = 0;
  for (let i = b - tail; i < b; i++) noise += x[i] * x[i];
  noise /= tail;
  const block = Math.max(1, Math.round(rate * 0.01));
  let peakMs = 0;
  let cut = n;
  let peaked = false;
  for (let s = 0; s < n; s += block) {
    const ms = rms(x, a + s, Math.min(b, a + s + block)) ** 2;
    if (ms > peakMs) {
      peakMs = ms;
      peaked = true;
    } else if (peaked && noise > 0 && ms <= 2 * noise) {
      cut = s;
      break;
    }
  }
  const energy = new Float64Array(cut);
  let sum = 0;
  for (let i = cut - 1; i >= 0; i--) {
    sum += x[a + i] * x[a + i];
    energy[i] = sum - noise * (cut - i);
  }
  const db = new Float64Array(cut);
  const ref = energy[0];
  for (let i = 0; i < cut; i++) db[i] = ref > 0 ? powerDb(energy[i] / ref) : DB_FLOOR;
  return { db, rangeDb: noise > 0 ? 10 * Math.log10(peakMs / noise) : Number.POSITIVE_INFINITY };
}

/**
 * Energy decay curve of x[from..to) in dB re its start (noise-compensated, see decayT60): value i is at sample
 * from + i. It ends where the decay meets the noise floor, so it can be shorter than the range.
 */
export function edcDb(x: Float64Array, rate: number, from = 0, to = x.length): Float64Array {
  return schroeder(x, rate, from, to).db;
}

/**
 * Reverberation-style decay time of x[from..to) (`to` should reach into the noise floor or silence): Schroeder
 * energy decay curve (noise-compensated), least-squares line between −5 and −25 dB, T60 = −60 / slope (s). When the
 * signal has less than 35 dB above its noise floor (or the curve stops before −25 dB) the fit uses −5..−15 dB;
 * `fit` reports the range used. T60 is NaN without 25 dB of range.
 */
export function decayT60(
  x: Float64Array,
  rate: number,
  from: number,
  to = x.length,
): { t60: number; fit: [number, number] } {
  const { db, rangeDb } = schroeder(x, rate, from, to);
  const firstBelow = (level: number) => db.findIndex((v) => v <= level);
  const i5 = firstBelow(-5);
  let fit: [number, number] = [-5, -25];
  let end = rangeDb >= 35 ? firstBelow(-25) : -1;
  if (end < 0) {
    fit = [-5, -15];
    end = rangeDb >= 25 ? firstBelow(-15) : -1;
  }
  if (i5 < 0 || end <= i5) return { t60: Number.NaN, fit };
  let st = 0;
  let sy = 0;
  let stt = 0;
  let sty = 0;
  const count = end - i5 + 1;
  for (let i = i5; i <= end; i++) {
    const t = i / rate;
    st += t;
    sy += db[i];
    stt += t * t;
    sty += t * db[i];
  }
  const slope = (count * sty - st * sy) / (count * stt - st * st);
  return { t60: slope < 0 ? -60 / slope : Number.NaN, fit };
}

/**
 * Dominant modulation frequency (Hz) of a slowly varying curve sampled at `framesPerSecond` (an RMS envelope, a
 * pitch track): linear trend removed, Hann window, zero-padded FFT, parabolic interpolation of the log-magnitude
 * peak. Only rates with at least 1.5 cycles in the curve are considered. Non-finite values (unvoiced pitch frames)
 * count as the trend. NaN when the curve is too short or flat.
 */
export function lfoRate(envOrPitch: Float64Array, framesPerSecond: number): number {
  const len = envOrPitch.length;
  if (len < 8) return Number.NaN;
  let count = 0;
  let si = 0;
  let sv = 0;
  let sii = 0;
  let siv = 0;
  for (let i = 0; i < len; i++) {
    const v = envOrPitch[i];
    if (!Number.isFinite(v)) continue;
    count++;
    si += i;
    sv += v;
    sii += i * i;
    siv += i * v;
  }
  if (count < 8) return Number.NaN;
  const den = count * sii - si * si;
  const slope = den > 0 ? (count * siv - si * sv) / den : 0;
  const offset = (sv - slope * si) / count;
  const n = Math.max(4096, nextPow2(len) * 8);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const w = hann(len);
  for (let i = 0; i < len; i++) {
    const v = envOrPitch[i];
    re[i] = Number.isFinite(v) ? (v - offset - slope * i) * w[i] : 0;
  }
  fft(re, im);
  const mag = (k: number) => Math.sqrt(re[k] * re[k] + im[k] * im[k]);
  let best = -1;
  let bestMag = 0;
  for (let k = Math.ceil((1.5 * n) / len); k < n / 2; k++) {
    const v = mag(k);
    if (v > bestMag) {
      bestMag = v;
      best = k;
    }
  }
  if (best < 0) return Number.NaN;
  let shift = 0;
  if (best > 0 && best < n / 2 - 1) {
    const a = Math.log(mag(best - 1) || Number.MIN_VALUE);
    const b = Math.log(bestMag);
    const c = Math.log(mag(best + 1) || Number.MIN_VALUE);
    const curve = a - 2 * b + c;
    if (curve < 0) shift = Math.max(-1, Math.min(1, (a - c) / (2 * curve)));
  }
  return ((best + shift) * framesPerSecond) / n;
}

/** Pearson correlation of the overlapping samples of a and b (1 = identical up to gain, NaN if one is constant). */
export function correlation(a: Float64Array, b: Float64Array): number {
  const n = Math.min(a.length, b.length);
  if (!n) return Number.NaN;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - ma;
    const db = b[i] - mb;
    sab += da * db;
    saa += da * da;
    sbb += db * db;
  }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : Number.NaN;
}
