/**
 * The output's levels over time, for the meters' details: the peak since reset, the RMS since reset (its sounding
 * part: 100 ms blocks below −70 dBFS left out), and the loudness as ITU-R BS.1770-4 / EBU R128 measure it:
 * K-weighted, short-term (3 s) and integrated since reset (400 ms blocks every 100 ms, gated at
 * −70 LUFS, then 10 LU under their mean). Fed one stereo frame at a time on the audio thread; pure, no DOM, no audio
 * API.
 */

/** BS.1770's offset: a 997 Hz sine at −23 dBFS in both channels reads −23 LUFS. */
const OFFSET = -0.691;
/** −70 LUFS (and −70 dBFS for the RMS) as a mean square. */
const GATE = 10 ** ((-70 - OFFSET) / 10);
const SILENT = 1e-7;
/** Sub-blocks of 100 ms: a gating block (400 ms) is 4 of them, the short-term window 30. */
const GATING_BLOCK = 4;
const SHORT_TERM = 30;

/** A biquad's coefficients, a0 = 1. */
type Biquad = [b0: number, b1: number, b2: number, a1: number, a2: number];

/** BS.1770's K-weighting at any rate (its two stages from their analog prototypes, as libebur128 derives them). */
export function kWeighting(rate: number): [Biquad, Biquad] {
  let f0 = 1681.974450955533;
  const g = 3.999843853973347;
  let q = 0.7071752369554196;
  let k = Math.tan((Math.PI * f0) / rate);
  const vh = 10 ** (g / 20);
  const vb = vh ** 0.4996667741545416;
  let a0 = 1 + k / q + k * k;
  const shelf: Biquad = [
    (vh + (vb * k) / q + k * k) / a0,
    (2 * (k * k - vh)) / a0,
    (vh - (vb * k) / q + k * k) / a0,
    (2 * (k * k - 1)) / a0,
    (1 - k / q + k * k) / a0,
  ];
  f0 = 38.13547087602444;
  q = 0.5003270373238773;
  k = Math.tan((Math.PI * f0) / rate);
  a0 = 1 + k / q + k * k;
  const highpass: Biquad = [1, -2, 1, (2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0];
  return [shelf, highpass];
}

/**
 * A mean square (both channels summed, BS.1770's channel weights 1) as LUFS; null for silence: at or under −70 LUFS
 * (R128's gate; the K-weighting's tail never quite reaches 0).
 */
const lufs = (z: number): number | null => (z > GATE ? OFFSET + 10 * Math.log10(z) : null);

/** What the meters show: linear peaks and RMS (0..1), loudness in LUFS (null: nothing to measure yet). */
export interface LevelsView {
  /** The highest sample since reset, left and right. */
  peakMax: [number, number];
  /** The RMS since reset of both channels, silence left out (0: nothing sounded). */
  rms: number;
  shortTerm: number | null;
  integrated: number | null;
}

export class Levels {
  #filters: [Biquad, Biquad];
  #sub: number;
  /** Each channel's two filter stages' state (transposed direct form II). */
  #state = new Float64Array(8);
  #peak: [number, number] = [0, 0];
  /** The 100 ms sub-block being filled: K-weighted and plain sums of squares, both channels, and its frames. */
  #k = 0;
  #plain = 0;
  #frames = 0;
  /** The last 30 sub-blocks' K-weighted mean squares (zeros before reset), and where the next goes. */
  #ring = new Float64Array(SHORT_TERM);
  #at = 0;
  #subBlocks = 0;
  /** The RMS's sounding part: its sum of squares and samples. */
  #rmsSum = 0;
  #rmsCount = 0;
  /** The gating blocks above −70 LUFS since reset (their mean squares), and the integrated loudness they give. */
  #blocks: number[] = [];
  #integrated: number | null = null;

  constructor(rate = 44100) {
    this.#filters = kWeighting(rate);
    this.#sub = Math.round(rate / 10);
  }

  reset(): void {
    this.#state.fill(0);
    this.#peak = [0, 0];
    this.#k = this.#plain = this.#frames = 0;
    this.#ring.fill(0);
    this.#at = this.#subBlocks = 0;
    this.#rmsSum = this.#rmsCount = 0;
    this.#blocks = [];
    this.#integrated = null;
  }

  /** One stereo frame (−1..1). */
  add(l: number, r: number): void {
    const al = Math.abs(l);
    const ar = Math.abs(r);
    if (al > this.#peak[0]) this.#peak[0] = al;
    if (ar > this.#peak[1]) this.#peak[1] = ar;
    const kl = this.#weigh(l, 0);
    const kr = this.#weigh(r, 4);
    this.#k += kl * kl + kr * kr;
    this.#plain += l * l + r * r;
    if (++this.#frames === this.#sub) this.#endSubBlock();
  }

  /** Both K-weighting stages on one channel's sample (`s`: its state's offset). */
  #weigh(x: number, s: number): number {
    const st = this.#state;
    let y = x;
    for (let f = 0; f < 2; f++) {
      const [b0, b1, b2, a1, a2] = this.#filters[f]!;
      const i = s + 2 * f;
      const out = b0 * y + st[i]!;
      st[i] = b1 * y - a1 * out + st[i + 1]!;
      st[i + 1] = b2 * y - a2 * out;
      y = out;
    }
    return y;
  }

  #endSubBlock(): void {
    const n = this.#frames;
    this.#ring[this.#at] = this.#k / n;
    this.#at = (this.#at + 1) % SHORT_TERM;
    this.#subBlocks++;
    if (this.#plain / (2 * n) >= SILENT) {
      this.#rmsSum += this.#plain;
      this.#rmsCount += 2 * n;
    }
    this.#k = this.#plain = this.#frames = 0;
    if (this.#subBlocks < GATING_BLOCK) return;
    const block = this.#mean(GATING_BLOCK);
    if (block <= GATE) return;
    this.#blocks.push(block);
    this.#integrated = this.#gate();
  }

  /** The mean of the last `count` sub-blocks' mean squares. */
  #mean(count: number): number {
    let sum = 0;
    for (let i = 1; i <= count; i++) sum += this.#ring[(this.#at - i + SHORT_TERM) % SHORT_TERM]!;
    return sum / count;
  }

  /** The integrated loudness: the blocks above −70 LUFS, then those above their mean − 10 LU. */
  #gate(): number | null {
    const blocks = this.#blocks;
    let sum = 0;
    for (const z of blocks) sum += z;
    const relative = (sum / blocks.length) * 0.1;
    let kept = 0;
    let n = 0;
    for (const z of blocks) {
      if (z > relative) {
        kept += z;
        n++;
      }
    }
    return n ? lufs(kept / n) : null;
  }

  get view(): LevelsView {
    return {
      peakMax: [this.#peak[0], this.#peak[1]],
      rms: this.#rmsCount ? Math.sqrt(this.#rmsSum / this.#rmsCount) : 0,
      shortTerm: lufs(this.#mean(SHORT_TERM)),
      integrated: this.#integrated,
    };
  }
}
