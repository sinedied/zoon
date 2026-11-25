/**
 * Packs nioh's cymbal samples (TR-909 closed hat, open hat, crash, ride) into `samples.h`.
 *
 *   node engines/nioh/tools/pack-samples.ts <folder> [--check]
 *
 * <folder> holds 909_CH.wav, 909_OH.wav, 909_Crash.wav and 909_Ride.wav (any rate, PCM or float). `--check` only
 * prints what would be written.
 *
 * Each sample is trimmed (a 10 ms fade at its new end), normalised, resampled (band-limited) to its own rate and coded
 * in blocks of 32 samples (its level kept as a gain): one byte picks the block's scale on a 0.75 dB grid, then 32 4-bit codes pick levels
 * shaped for noise-like signals (closer together near zero). 4.25 bits a sample, about 22 dB SNR on these cymbals: the
 * 909's own 6-bit ROMs give about as much at full level and less in their tails. The engine decodes with one table
 * lookup and one 16 x 16 multiply a sample (nioh.c, sample voice); this file's decode() is the same integer maths.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readWav, resample } from "../../../dev/cli/src/ab/wav.ts";

interface Sound {
  id: string;
  file: string;
  /** target rate, Hz */
  rate: number;
  /** kept length, seconds (the source's if shorter) */
  seconds: number;
}

const SOUNDS: Sound[] = [
  { id: "CH", file: "909_CH.wav", rate: 29400, seconds: 0.2 },
  { id: "OH", file: "909_OH.wav", rate: 29400, seconds: 0.5 },
  { id: "CRASH", file: "909_Crash.wav", rate: 25200, seconds: 0.8 },
  { id: "RIDE", file: "909_Ride.wav", rate: 25200, seconds: 0.82 },
];

const BLOCK = 32;
const BLOCK_BYTES = 1 + BLOCK / 2;
const PEAK = 0.9;
const FADE_S = 0.01;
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

/** The source's peak (the 909's level for this sound), then the sound normalised to PEAK and resampled. */
function prepare(s: Sound, src: { rate: number; data: Float64Array }): { pcm: Int16Array; peak: number } {
  const keep = Math.min(src.data.length, Math.round(s.seconds * src.rate));
  const x = src.data.slice(0, keep);
  const fade = Math.round(FADE_S * src.rate);
  for (let i = 0; i < fade && i < keep; i++) x[keep - 1 - i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / fade);
  let srcPeak = 0;
  for (const v of x) srcPeak = Math.max(srcPeak, Math.abs(v));
  const y = resample(x, src.rate, s.rate);
  let peak = 0;
  for (const v of y) peak = Math.max(peak, Math.abs(v));
  const out = new Int16Array(Math.ceil(y.length / BLOCK) * BLOCK);
  for (let i = 0; i < y.length; i++) out[i] = Math.round((y[i] / peak) * PEAK * 32767);
  return { pcm: out, peak: srcPeak };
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
  const index: string[] = [];
  for (const s of SOUNDS) {
    const raw = src.get(s.file);
    if (!raw) throw new Error(`${source}: no ${s.file}`);
    const { pcm: x, peak } = prepare(s, raw);
    const { bytes, err, sig } = encode(x);
    const gain = Math.min(32767, Math.round((peak / PEAK) * 32768));
    const blocks = x.length / BLOCK;
    index.push(
      `    { ${data.length / BLOCK_BYTES}, ${blocks}, ${s.rate}, ${gain} },   /* ${s.id}: ${(x.length / s.rate).toFixed(3)} s, peak ${peak.toFixed(3)} */`,
    );
    data.push(...bytes);
    console.log(
      `${s.id.padEnd(6)} ${raw.rate} Hz ${(raw.data.length / raw.rate).toFixed(3)} s -> ${s.rate} Hz ${x.length} samples, ` +
        `${bytes.length} bytes, SNR ${(10 * Math.log10(sig / err)).toFixed(1)} dB`,
    );
  }
  console.log(`total ${data.length} bytes`);
  if (args.includes("--check")) return;
  const header = `/*
 * nioh's cymbal samples: TR-909 closed hat, open hat, crash and ride. Generated by tools/pack-samples.ts: do not
 * edit. Blocks of ${BLOCK} samples in ${BLOCK_BYTES} bytes: a scale index s (0.75 dB apart: e = 127 - s, the scale is
 * s_smp_mant[e & 7] >> (e >> 3)), then ${BLOCK} 4-bit codes, low nibble first, into s_smp_level. A sample =
 * s_smp_level[code] x scale >> 15 (Q15).
 */
#ifndef NIOH_SAMPLES_H
#define NIOH_SAMPLES_H

#include <stdint.h>

enum { ${SOUNDS.map((s) => `SMP_${s.id}`).join(", ")}, SMP_COUNT };
#define SMP_BLOCK ${BLOCK}
#define SMP_BLOCK_BYTES ${BLOCK_BYTES}

typedef struct SmpInfo {
    uint16_t first;    /* the sound's first block */
    uint16_t blocks;   /* its length, in blocks */
    uint16_t rate;     /* Hz */
    int16_t gain;      /* back to the source's level (its peak / ${PEAK}), Q15 */
} SmpInfo;

static const SmpInfo s_smp_info[SMP_COUNT] = {
${index.join("\n")}
};

static const int16_t s_smp_level[16] = {
${rows(LEVELS, 8, (v) => String(v))}
};

static const int16_t s_smp_mant[8] = {
${rows(MANT, 8, (v) => String(v))}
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
