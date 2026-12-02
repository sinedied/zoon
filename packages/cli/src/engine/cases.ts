/**
 * Cases for the device bench: what `opz cycles` measures and what `opz crashcheck` throws at an engine (its presets,
 * extreme parameter and pitch streams, note storms, double note-offs).
 */

import type { EngineKind, Preset } from "@zoon/core";

export const MAX_VOICES = 24;
/** Most voices the OS renders at once (2 + 2 + 2 + 2 + 2 + 3 + 2 + 4 over the instrument tracks). */
export const DEVICE_VOICES = 19;
const DRUM_PITCH = 1024;
/** The master track: an effect there runs in place on the main mix. */
const MASTER_TRACK = 11;

export interface BenchCase {
  name: string;
  /** Cases of a group are summarised together; "stress" is left out of the cycle verdict's mean. */
  group: string;
  params: number[];
  track: number;
  velocity: number;
  notes: number[];
  pitch: number[];
  blocks: number;
  warmup: number;
  releaseAt: number;
  knobs: number;
  retrigger: number;
  raw?: [number, number];
  /** Rows of 20 words: 18 parameter words, then pitch at the block's start and end (instruments) or the bend (FX). */
  stream?: number[][];
  doubleOff?: boolean;
  /** Effects: the FX track's timing (sequencer key 2, 0..23) the case starts on; default 5, the OS's. */
  fxKey?: number;
  /** Effects: from warmup, the last `[1]` of every `[0]` blocks get a silent input (sleeping and waking). */
  quiet?: [number, number];
  /** Effects: a full-scale input (peaks at -0.9 dBFS) instead of the -12 dBFS one: master's whole mix at its loudest. */
  loud?: boolean;
  /** Effects: from block `[0]`, the OS zeroes the pool without init, front to back over `[1]` blocks, the zeroed part
   * doubling each block (1: all at once): its memset of every FX pool on a third STOP press (dev/docs/host.md). */
  wipe?: [number, number];
  /** Effects: from warmup, every `reinit` blocks the plug is selected again while it plays: its state and pool keep
   * another plug's leftovers (random words), then init and onNoteOn(255), as the OS's FX plug switch. */
  reinit?: number;
  /** A soak case (opz crashcheck --soak): `blocks` blocks of random events drawn from `seed` in the driver, the voices
   * playing on `tracks` (one per voice; effects: one). */
  soak?: { seed: number; tracks: number[] };
}

//                         P1   P2  att dec sus rel fx1 fx2 flt res pan lvl por ldp lsp ltg lsh sty
export const DEFAULT_PARAMS = [128, 128, 0, 64, 200, 64, 0, 0, 128, 0, 128, 200, 0, 0, 64, 0, 0, 0];
const CHORD = [48, 55, 60, 64];
const DRUM_NOTES = [53, 60, 67, 76];
const STRESS = Array.from({ length: DEVICE_VOICES }, (_, i) => 36 + 2 * i);

export function notePitch(note: number): number {
  return Math.round(((440 * 2 ** ((note - 69) / 12)) / 44100) * 2 ** 32) >>> 0;
}

export const paramWord = (b: number) => (b * 0x808080 + (b >> 1)) >>> 0;
const MAX_WORD = 0x7fffffff;

function params(
  over: Partial<Record<"p1" | "p2" | "attack" | "decay" | "sustain" | "release" | "pan" | "level", number>>,
) {
  const p = [...DEFAULT_PARAMS];
  const idx = { p1: 0, p2: 1, attack: 2, decay: 3, sustain: 4, release: 5, pan: 10, level: 11 };
  for (const [k, v] of Object.entries(over)) p[idx[k as keyof typeof idx]] = v!;
  return p;
}

interface Setup {
  isFx: boolean;
  drum: boolean;
  notes: number[];
  track: number;
  warmup: number;
}

/** Effects run on FX1 (8), or on tape (10) when that is the only track they are offered on. */
function setup(kind: EngineKind, fxTrack = 8): Setup {
  if (kind === "fx") return { isFx: true, drum: false, notes: [], track: fxTrack, warmup: 8 };
  if (kind === "drum") return { isFx: false, drum: true, notes: DRUM_NOTES, track: 0, warmup: 0 };
  return { isFx: false, drum: false, notes: CHORD, track: 4, warmup: 0 };
}

function mk(
  s: Setup,
  name: string,
  group: string,
  p: number[],
  blocks: number,
  extra: Partial<BenchCase> = {},
): BenchCase {
  const { notes: given, ...rest } = extra;
  const notes = given ?? (s.isFx ? [] : s.notes);
  return {
    name,
    group,
    params: p,
    track: extra.track ?? s.track,
    velocity: extra.velocity ?? 100,
    notes,
    pitch: notes.map((n) => (s.isFx ? 0 : s.drum ? DRUM_PITCH : notePitch(n))),
    blocks,
    warmup: extra.warmup ?? s.warmup,
    releaseAt: 0,
    knobs: 0,
    retrigger: 0,
    ...rest,
  };
}

/** Synths only: the cost of a band-limited oscillator grows with pitch (more wraps per block), so the high notes, the
 * pitch at and past Nyquist, the LFO on pitch and every device voice up high, all at full P1/P2. */
function pitchCases(s: Setup, b: number): BenchCase[] {
  const p = params({ p1: 255, p2: 255 });
  const chord = (shift: number) => CHORD.map((n) => Math.min(127, n + shift));
  const words = p.map(paramWord);
  const centre = notePitch(96);
  const vibrato = (x: number) => Math.min(0xffffffff, Math.round(centre * 2 ** (2 * triangle(x % 1) - 1))) >>> 0;
  const rows = 8 * 3;
  const high = Array.from({ length: DEVICE_VOICES }, (_, i) => Math.min(127, 84 + 2 * i));
  return [
    mk(s, "chord two octaves up (C5-E6), P1 255, P2 255", "pitch", p, b, { notes: chord(24), velocity: 127 }),
    mk(s, "chord four octaves up (C7-E8), P1 255, P2 255", "pitch", p, b, { notes: chord(48), velocity: 127 }),
    mk(s, "top notes (C8, G8, C9, G9), P1 255, P2 255", "pitch", p, b, { notes: [108, 115, 120, 127], velocity: 127 }),
    mk(s, "pitch at and past Nyquist (0x7FFFFFFF .. 0xFFFFFFFF), P1 255, P2 255", "pitch", p, b, {
      notes: [124, 125, 126, 127],
      pitch: [0x7fffffff, 0x80000000, 0xb66e2be5, 0xffffffff],
      velocity: 127,
    }),
    mk(s, "LFO on pitch, +-1 octave around C7, fastest rate, P1 255, P2 255", "pitch", p, rows * 4, {
      notes: [96, 96, 96, 96],
      velocity: 127,
      stream: Array.from({ length: rows }, (_, r) => [...words, vibrato(r / 8), vibrato((r + 1) / 8)]),
    }),
    mk(s, `${DEVICE_VOICES} voices at once, notes 84-120, P1 255, P2 255`, "stress", p, b > 24 ? 40 : 12, {
      notes: high,
      velocity: 127,
    }),
  ];
}

/** Blocks per corner case: an effect's slow features (a pool cleared over several blocks, a grain filled, ramps)
 * must settle well inside it. */
const FX_BLOCKS = 192;

/** The cycle benchmark: P1/P2 corners, a release, the knobs moving, every device voice at once and, on synths, the
 * high notes and the pitch past Nyquist; effects also every FX key, the OS's streams, a long random walk and
 * sleeping and waking; master effects a full-scale input, then every effect its pool zeroed (last: the input noise
 * runs on across cases). */
export function cycleCases(kind: EngineKind, quick = false, fxTrack = 8): BenchCase[] {
  const s = setup(kind, fxTrack);
  const core = coreCases(s, quick);
  if (!s.isFx) return core;
  return [
    ...core,
    ...effectCases(s, quick),
    ...streamCases(kind, quick, fxTrack),
    ...loudCases(s, quick),
    ...wipeCases(s, quick),
    ...switchCases(s, quick),
  ];
}

/** Master only: the input at full scale, the whole mix at its loudest, where a dynamics effect takes its costliest
 * paths (a limiter, a soft clip). */
function loudCases(s: Setup, quick: boolean): BenchCase[] {
  if (s.track !== MASTER_TRACK) return [];
  const b = quick ? 48 : 160;
  return [
    mk(s, "full-scale input, P1 255", "loud", params({ p1: 255 }), b, { loud: true }),
    mk(s, "full-scale input, knobs moving every block", "loud", DEFAULT_PARAMS, b, { loud: true, knobs: 8 }),
  ];
}

function coreCases(s: Setup, quick: boolean): BenchCase[] {
  const b = quick ? 24 : s.isFx ? FX_BLOCKS : 100;
  const out: BenchCase[] = [];
  const p1s = s.isFx ? [0, 255] : [0, 128, 255];
  const ring = s.drum ? { sustain: 255, release: 255 } : {};
  for (const p1 of p1s) {
    for (const p2 of [0, 128, 255]) {
      out.push(mk(s, `P1 ${p1}, P2 ${p2}`, "grid", params({ p1, p2, ...ring }), b, { velocity: 127 }));
    }
  }
  for (const period of [8, 40]) {
    out.push(
      mk(s, `knobs moving every block, period ${period}`, "knobs", params(ring), Math.max(b, 3 * period), {
        knobs: period,
      }),
    );
  }
  if (!s.isFx && !s.drum) out.push(...pitchCases(s, b));
  if (!s.isFx) {
    out.push(
      mk(s, "P1 255, P2 255, released at block 20", "release", params({ p1: 255, p2: 255 }), b, {
        releaseAt: quick ? 8 : 20,
      }),
    );
    out.push(
      mk(
        s,
        `${DEVICE_VOICES} voices at once, P1 255, P2 255`,
        "stress",
        params({ p1: 255, p2: 255, ...ring }),
        quick ? 12 : 40,
        {
          notes: s.drum ? Array.from({ length: DEVICE_VOICES }, (_, i) => 53 + i) : STRESS,
        },
      ),
    );
  } else {
    out.push(
      mk(s, "notes on the FX track, re-sent with params = NULL", "notes", params({}), b, {
        notes: [60, 64, 67],
        retrigger: 4,
      }),
    );
  }
  return out;
}

/** A deterministic random source for the long cases (the same cases every run). */
function lcg(seed: number) {
  let v = seed >>> 0;
  return () => (v = (Math.imul(v, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

/** A stream row: the default words with P1 and P2 as bytes, no bend. */
const knobRow = (p1: number, p2: number): number[] => {
  const r = DEFAULT_PARAMS.map(paramWord);
  r[0] = paramWord(Math.round(Math.min(255, Math.max(0, p1))));
  r[1] = paramWord(Math.round(Math.min(255, Math.max(0, p2))));
  return [...r, 0, 0];
};

/** The FX track's keys as notes (MIDI 53-76), in a scrambled order. */
const KEY_NOTES = Array.from({ length: MAX_VOICES }, (_, i) => 53 + ((i * 7) % 24));

/**
 * Effects only: each FX key with the knobs moving (an engine's modes or banks behind its keys, timed after they
 * settle); a long random walk of P1 and P2 with jumps while notes change the key; the input going silent long enough
 * for an effect to sleep, then sound, a key and the knobs all coming back at once.
 */
function effectCases(s: Setup, quick: boolean): BenchCase[] {
  const out: BenchCase[] = [];
  const keyBlocks = quick ? 48 : 160;
  for (let k = 0; k < 24; k++) {
    out.push(mk(s, `FX key ${k}, knobs moving`, "keys", DEFAULT_PARAMS, keyBlocks, { fxKey: k, knobs: 40 }));
  }
  const rnd = lcg(0x5eed);
  const walk: number[][] = [];
  let p1 = 192;
  let p2 = 128;
  for (let i = 0; i < (quick ? 160 : 600); i++) {
    if (rnd() < 0.05) {
      p1 = rnd() * 255;
      p2 = rnd() * 255;
    } else {
      p1 += (rnd() - 0.5) * 24;
      p2 += (rnd() - 0.5) * 32;
    }
    p1 = Math.min(255, Math.max(0, p1));
    p2 = Math.min(255, Math.max(0, p2));
    walk.push(knobRow(p1, p2));
  }
  out.push(
    mk(
      s,
      `random walk of P1 and P2 with jumps, a new key every 37 blocks, ${walk.length} blocks`,
      "random",
      DEFAULT_PARAMS,
      walk.length + s.warmup,
      {
        stream: walk,
        notes: KEY_NOTES,
        retrigger: 37,
      },
    ),
  );
  /* sound for 120 blocks (P1 high and moving), then silence for 1,080 at P1 0: long enough for a reverb's tail to die
   * and the effect to sleep (space needs 560 to 830), so the next sound times the wake */
  const period = 1200;
  const loud = 120;
  const wake: number[][] = [];
  for (let i = 0; i < (quick ? 2 : 3) * period; i++) {
    const t = i % period;
    wake.push(t < loud ? knobRow(255 - (t % 40), 64 + ((t * 5) % 192)) : knobRow(0, 128));
  }
  out.push(
    mk(
      s,
      `silent input for ${period - loud} of every ${period} blocks, then sound, a new key and the knobs at once`,
      "wake",
      DEFAULT_PARAMS,
      wake.length + s.warmup,
      {
        stream: wake,
        notes: KEY_NOTES,
        retrigger: period,
        quiet: [period, period - loud],
      },
    ),
  );
  return out;
}

/**
 * Effects only: the pool zeroed under the effect without init, rendering on, as the OS does on a third STOP press
 * (dev/docs/host.md): from its start over 13 blocks (1/4096 of it first, then doubling: the cut lands inside the first
 * bytes, where an effect may keep its control data), then at once; on FX key 8 (space's costliest), the knobs moving.
 * Last of every list: the bench's input noise runs on across cases, so the cases before keep their inputs.
 */
function wipeCases(s: Setup, quick: boolean): BenchCase[] {
  if (!s.isFx) return [];
  return [13, 1].map((steps) =>
    mk(
      s,
      `the OS zeroes the pool, no init (a third STOP press), ${steps > 1 ? `front to back over ${steps} blocks` : "at once"}`,
      "wipe",
      DEFAULT_PARAMS,
      quick ? 64 : FX_BLOCKS,
      { fxKey: 8, knobs: 40, wipe: [s.warmup + 24, steps] },
    ),
  );
}

/**
 * Effects only: the plug selected again while it plays, every 24 blocks: what switching plugs on a playing track does
 * (the OS keeps the FX record's state and pool as the plug before left them, then calls init and onNoteOn(255)). At
 * full P1, then with the knobs moving; on master at full scale. Last, after the wipe cases: the cases before keep
 * their input noise.
 */
function switchCases(s: Setup, quick: boolean): BenchCase[] {
  if (!s.isFx) return [];
  const loud = s.track === MASTER_TRACK;
  const b = quick ? 88 : FX_BLOCKS;
  return [
    mk(s, "the plug selected again while playing, another plug's leftovers, P1 255", "switch", params({ p1: 255 }), b, {
      reinit: 24,
      loud,
    }),
    mk(s, "the plug selected again while playing, the knobs moving", "switch", DEFAULT_PARAMS, b, {
      reinit: 24,
      knobs: 8,
      loud,
    }),
  ];
}

const triangle = (x: number) => (x < 0.5 ? 2 * x : 2 - 2 * x);

function lfoWord(shape: string, phase: number, seed: { v: number }): number {
  const x = phase % 1;
  const v =
    shape === "triangle"
      ? triangle(x)
      : shape === "square"
        ? x < 0.5
          ? 1
          : 0
        : shape === "saw up"
          ? x
          : shape === "saw down"
            ? 1 - x
            : ((seed.v = (Math.imul(seed.v, 1664525) + 1013904223) >>> 0) >>> 1) / MAX_WORD;
  return Math.min(MAX_WORD, Math.round(v * MAX_WORD));
}

/** The OS's worst streams: the LFO at full depth and its fastest rate (8 blocks a cycle), every word at its extremes,
 * jumps across the whole range with notes, pitch past Nyquist and across it in one block, FX pitch bend extremes. */
export function streamCases(kind: EngineKind, quick = false, fxTrack = 8): BenchCase[] {
  const s = setup(kind, fxTrack);
  const rows = quick ? 32 : 96;
  const base = DEFAULT_PARAMS.map(paramWord);
  const pitchLow = s.drum ? 408 : 0x4d8c7;
  const pitchHigh = s.drum ? 2565 : 0xb66e2be5;
  const tail = (b: number): [number, number] => {
    if (s.isFx) return [[0x80000000, 0x7fffffff, 0][b % 3]!, 0];
    return [0, 0];
  };
  const out: BenchCase[] = [];
  const seed = { v: 1 };
  for (const target of [0, 1]) {
    const stream: number[][] = [];
    for (const shape of ["triangle", "square", "saw up", "saw down", "random"]) {
      for (let b = 0; b < 8 * (quick ? 1 : 3); b++) {
        const r = [...base];
        r[target] = lfoWord(shape, b / 8, seed);
        stream.push([...r, ...tail(b)]);
      }
    }
    out.push(
      mk(
        s,
        `OS stream: LFO on P${target + 1}, full depth, fastest rate, each shape`,
        "streams",
        DEFAULT_PARAMS,
        stream.length + s.warmup,
        { stream },
      ),
    );
  }
  out.push(
    mk(
      s,
      "OS stream: every word at 0 or 0x7FFFFFFF, changing every block",
      "streams",
      DEFAULT_PARAMS,
      rows + s.warmup,
      {
        stream: Array.from({ length: rows }, (_, b) => [
          ...base.map((_, i) => (((b >> (i % 3)) + i) & 1 ? MAX_WORD : 0)),
          ...(s.isFx ? tail(b) : [b & 1 ? pitchHigh : pitchLow, b & 1 ? pitchLow : pitchHigh]),
        ]),
      },
    ),
  );
  out.push(
    mk(
      s,
      "OS stream: P1/P2 jump 0 <-> 0x7FFFFFFF every block, a new note every 2 blocks",
      "streams",
      DEFAULT_PARAMS,
      rows + s.warmup,
      {
        retrigger: 2,
        notes: s.isFx ? [60, 62, 64] : undefined,
        stream: Array.from({ length: rows }, (_, b) => [
          b & 1 ? MAX_WORD : 0,
          b & 1 ? 0 : MAX_WORD,
          ...base.slice(2),
          ...tail(b),
        ]),
      },
    ),
  );
  if (!s.isFx) {
    out.push(
      mk(
        s,
        `OS stream: pitch jumps ${s.drum ? "408 <-> 2565" : "0x4D8C7 <-> 0xB66E2BE5 (past Nyquist)"} within a block`,
        "streams",
        DEFAULT_PARAMS,
        rows,
        {
          stream: Array.from({ length: rows }, (_, b) => [
            ...base,
            b & 1 ? pitchHigh : pitchLow,
            b & 1 ? pitchLow : pitchHigh,
          ]),
        },
      ),
    );
  } else {
    out.push(
      mk(
        s,
        "OS stream: pitch bend 0x80000000 / 0x7FFFFFFF / 0 every block",
        "streams",
        DEFAULT_PARAMS,
        rows + s.warmup,
        {
          stream: Array.from({ length: rows }, (_, b) => [...base, ...tail(b)]),
        },
      ),
    );
  }
  return out;
}

/** What crashcheck adds to the cycle cases: presets, raw words, note storms, double note-offs, streams, the pool zeroed. */
export function crashCases(kind: EngineKind, presets: readonly Preset[], quick = true, fxTrack = 8): BenchCase[] {
  const s = setup(kind, fxTrack);
  const b = quick ? 24 : 64;
  const out: BenchCase[] = [...coreCases(s, true), ...(s.isFx ? effectCases(s, quick) : [])];
  for (const pr of presets) {
    const values = pr.values.slice(0, 18);
    if (values.length !== 18) continue;
    const shift = 12 * (pr.default_octave ?? 0);
    const notes = s.isFx ? [] : s.drum ? s.notes : CHORD.map((n) => Math.min(127, Math.max(0, n + shift)));
    const track = s.isFx ? s.track : s.drum ? 0 : 4 + (pr.slot % 4);
    const label = `preset ${pr.slot}/${pr.index} "${pr.name}"`;
    out.push(mk(s, label, "presets", values, b, { notes, track }));
    out.push(mk(s, `${label}, knobs moving`, "presets", values, Math.max(b, 24), { notes, track, knobs: 8 }));
  }
  for (const raw of [
    [0x80000000, 0x80000000],
    [0xffffffff, 0xffffffff],
    [0x80000000, 0x7fffffff],
  ] as Array<[number, number]>) {
    out.push(
      mk(
        s,
        `P1/P2 words 0x${raw[0].toString(16)}/0x${raw[1].toString(16)} (outside the knob range)`,
        "raw",
        DEFAULT_PARAMS,
        16,
        { raw },
      ),
    );
  }
  if (!s.isFx) {
    out.push(
      mk(s, "note storm: a voice struck again every block", "notes", params({ attack: 0, release: 0 }), b * 2, {
        retrigger: 1,
      }),
    );
    out.push(
      mk(s, "note-off twice (CPU overload), then released", "notes", DEFAULT_PARAMS, b, {
        releaseAt: 4,
        doubleOff: true,
      }),
    );
    out.push(
      mk(s, `${DEVICE_VOICES} voices, extreme notes and velocity 127`, "stress", params({ p1: 255, p2: 255 }), 12, {
        notes: s.drum
          ? Array.from({ length: DEVICE_VOICES }, (_, i) => (i * 13) % 128)
          : Array.from({ length: DEVICE_VOICES }, (_, i) => (i * 7) % 128),
        velocity: 127,
      }),
    );
  } else {
    out.push(
      mk(s, "note storm on the FX track, re-sent notes with params = NULL", "notes", DEFAULT_PARAMS, b, {
        notes: [0, 127, 60, 255 - 128],
        retrigger: 2,
      }),
    );
    out.push(
      mk(s, "every key of the FX track (MIDI 53-76), one per block", "notes", DEFAULT_PARAMS, b * 2, {
        notes: Array.from({ length: MAX_VOICES }, (_, i) => 53 + i),
        retrigger: 1,
      }),
    );
  }
  return [...out, ...streamCases(kind, quick, fxTrack), ...wipeCases(s, quick), ...switchCases(s, quick)];
}

/** Voices the OS gives each instrument track (dev/docs/host.md), the chord track's with room to spare. */
const TRACK_VOICES = [2, 2, 2, 2, 2, 3, 2, 6];
/** Blocks in one soak case: the driver's block counter is 16 bits. */
export const SOAK_CASE_BLOCKS = 20_000;

/** A small PRNG (mulberry32) for the soak's per-seed choices. */
function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/**
 * The soak: `blocks` blocks split into cases of `caseBlocks`, case i on seed `seed + i`. Everything a case does comes
 * from its seed (the driver draws the events; here its tracks and its starting parameters), so `--seed S` with as
 * many blocks replays a case of an earlier run. Instruments play on one of `tracks` with that track's voices, or (one
 * case in two) on all of them at once, their voices sharing the engine's statics as on the OP-Z; effects on one.
 */
export function soakCases(
  kind: EngineKind,
  tracks: readonly number[],
  blocks: number,
  seed: number,
  presets: readonly Preset[] = [],
  caseBlocks = SOAK_CASE_BLOCKS,
): BenchCase[] {
  if (!tracks.length) throw new Error("no track to soak on");
  const isFx = kind === "fx";
  const usable = presets.filter((p) => p.values.length >= 18);
  const out: BenchCase[] = [];
  for (let i = 0, left = blocks; left > 0; i++, left -= caseBlocks) {
    const s = (seed + i) >>> 0;
    const rnd = mulberry(s);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
    const all = !isFx && tracks.length > 1 && rnd() < 0.5;
    const on = all ? [...tracks] : [pick(tracks)];
    const voiceTracks = isFx ? [on[0]!] : on.flatMap((t) => new Array(TRACK_VOICES[t] ?? 2).fill(t));
    const preset = usable.length && rnd() < 0.75 ? pick(usable) : null;
    const p = preset ? preset.values.slice(0, 18) : [...DEFAULT_PARAMS];
    const label = preset ? `preset ${preset.slot}/${preset.index} "${preset.name}"` : "default params";
    const n = Math.min(left, caseBlocks);
    out.push({
      name: `soak seed ${s}: ${isFx ? `track ${on[0]}` : `tracks ${on.join(",")}, ${voiceTracks.length} voices`}, ${label}, ${n} blocks`,
      group: "soak",
      params: p,
      track: on[0]!,
      velocity: 100,
      notes: new Array(voiceTracks.length).fill(255),
      pitch: new Array(voiceTracks.length).fill(isFx ? 0 : kind === "drum" ? DRUM_PITCH : notePitch(60)),
      blocks: n,
      warmup: 0,
      releaseAt: 0,
      knobs: 0,
      retrigger: 0,
      soak: { seed: s, tracks: voiceTracks },
    });
  }
  return out;
}
