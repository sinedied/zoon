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
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readWav, resample } from "../../../packages/cli/src/ab/wav.ts";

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
  /** the envelope's smoothing: a local quadratic fit over this many steps (odd); if not given, a mean over three */
  smooth?: number;
}

const SOUNDS: Sound[] = [
  { id: "CH", file: "909_CH.wav", rate: 29400, seconds: 0.2, r0: 0.07, r1: 0.12 },
  { id: "OH", file: "909_OH.wav", rate: 29400, seconds: 0.26, r0: 0.08, r1: 0.14, xfade: 0.03, smooth: 13 },
  { id: "CRASH", file: "909_Crash.wav", rate: 25200, seconds: 0.76, r0: 0.45, r1: 0.58, xfade: 0.04, smooth: 13 },
  { id: "RIDE", file: "909_Ride.wav", rate: 25200, seconds: 0.62, r0: 0.38, r1: 0.48 },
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
 * The source's envelope, -dB x 2 (0 .. 255) every ENV_STEP samples from `from`: RMS over each step, in dB, smoothed
 * (the loop's gain is a ratio of two of these). A mean over three steps follows the source's beats; `smooth` steps of a
 * local quadratic fit (13: ~130 ms) don't stamp the beats of one time onto the material of another, a tremolo the
 * source doesn't have (the crash's and the open hat's tails), and keep the steep end of the decay. The ride's beats
 * are its own: it keeps the mean.
 */
function envelope(full: Float64Array, from: number, smooth?: number): number[] {
  const db: number[] = [];
  for (let i = from; i < full.length; i += ENV_STEP) {
    let e = 0;
    const n = Math.min(ENV_STEP, full.length - i);
    for (let j = 0; j < n; j++) e += full[i + j] ** 2;
    db.push(10 * Math.log10(e / n + 1e-12));
  }
  if (!smooth) {
    return db.map((_, i) => {
      const w = db.slice(Math.max(0, i - 1), i + 2);
      return Math.max(0, Math.min(255, Math.round((-2 * w.reduce((a, b) => a + b, 0)) / w.length)));
    });
  }
  const h = (smooth - 1) / 2;
  return db.map((_, i) => {
    // sums of x^k and x^k y over the window (x = step - i), then the fit's value at x = 0
    const lo = Math.max(0, i - h);
    const hi = Math.min(db.length - 1, i + h);
    const sx = [0, 0, 0, 0, 0];
    const sy = [0, 0, 0];
    for (let k = lo; k <= hi; k++) {
      const x = k - i;
      for (let n = 0; n < 5; n++) sx[n] += x ** n;
      for (let n = 0; n < 3; n++) sy[n] += x ** n * db[k];
    }
    const det =
      sx[0] * (sx[2] * sx[4] - sx[3] ** 2) -
      sx[1] * (sx[1] * sx[4] - sx[3] * sx[2]) +
      sx[2] * (sx[1] * sx[3] - sx[2] ** 2);
    const a0 = det
      ? (sy[0] * (sx[2] * sx[4] - sx[3] ** 2) -
          sx[1] * (sy[1] * sx[4] - sx[3] * sy[2]) +
          sx[2] * (sy[1] * sx[3] - sx[2] * sy[2])) /
        det
      : db[i];
    return Math.max(0, Math.min(255, Math.round(-2 * a0)));
  });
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
    const { pcm: x, peak, full } = prepare(s, raw);
    const { bytes, err, sig } = encode(x);
    const gain = Math.min(32767, Math.round((peak / PEAK) * 16384));
    const blocks = x.length / BLOCK;
    const r0 = Math.round(s.r0 * s.rate);
    const r1 = Math.round(s.r1 * s.rate);
    const env0 = Math.floor(r0 / ENV_STEP) * ENV_STEP;
    const table = envelope(full, env0, s.smooth);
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
