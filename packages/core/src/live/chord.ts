/**
 * The master track's chord: the key the OP-Z's sequencer finds in the tracks marked on master, and the key and note its
 * master notes move them to ([host.md § Master](../../../../dev/docs/host.md#master)). The OP-Z doesn't send it: TE's app
 * computes it from the synced pattern, and so does zoon. Pure, from a pattern's bytes.
 */

import { patternNotes, patternSends, patternTrack } from "../formats/pattern.ts";

/** A major key (`alt` 0) or the harmonic minor of its relative minor (`alt` 1), written from the major tonic. */
export interface Tonality {
  /** 0–11, −1: none fits. */
  key: number;
  alt: number;
}

/** TE's six fields: the base (the pattern's key and root) and the target (the master chord's, else the base). */
export interface ChordFields {
  baseNote: number;
  baseKey: number;
  baseAlt: number;
  targetNote: number;
  targetKey: number;
  targetAlt: number;
  /** Semitones the marked tracks move by (0 without a chord). */
  offset: number;
}

const SCALES = [
  [0, 2, 4, 5, 7, 9, 11],
  [0, 2, 4, 5, 8, 9, 11],
];
/** A note on step 1 counts 5, on step 9 4, on 5 and 13 3, on the other odd steps 2, else 1. */
const STEP_WEIGHTS = [5, 1, 2, 1, 3, 1, 2, 1, 4, 1, 2, 1, 3, 1, 2, 1];
/** The analysed tracks and their weights: bass 4, lead, arp and chord 1. */
const ANALYSED: readonly [number, number][] = [
  [4, 4],
  [5, 1],
  [6, 1],
  [7, 1],
];
const MASTER = 11;
/** The master's style byte: latch below, free from it. */
export const FREE_STYLE = 86;
const NOTE_LENGTHS = [3, 6, 10, 24, 48, 96, 192, 384];
const TICKS = 24;

const pc = (n: number) => ((n % 12) + 12) % 12;

function pcOf(t: Tonality, degree: number): number {
  return pc(t.key + SCALES[t.alt]![degree]!);
}

/** A pitch class's degree (0–6) in a tonality, −1 outside it. */
export function degreeOf(t: Tonality, p: number): number {
  if (t.key < 0) return -1;
  for (let d = 0; d < 7; d++) if (pcOf(t, d) === p) return d;
  return -1;
}

function contains(t: Tonality, pcs: readonly number[]): boolean {
  return pcs.every((p) => degreeOf(t, p) >= 0);
}

/**
 * The nearest tonality to `start` around the circle of fifths that holds every pitch class: its major, a fifth down,
 * its harmonic, a fifth down harmonic, a fifth up, two down, and so on.
 */
export function closestTonality(start: Tonality, pcs: readonly number[]): Tonality {
  if (start.key < 0) return { key: -1, alt: start.alt };
  for (let i = 0; i < 6; i++) {
    const a = pc(start.key + 7 * i);
    const b = pc(start.key - 7 * (i + 1));
    if (pcs.length === 0) return { key: a, alt: 0 };
    for (const t of [
      { key: a, alt: 0 },
      { key: b, alt: 0 },
      { key: a, alt: 1 },
      { key: b, alt: 1 },
    ]) {
      if (contains(t, pcs)) return t;
    }
  }
  return { key: -1, alt: 1 };
}

/** Fifths from `a` to `b`, −6 (the tritone) to +5. */
export function fifths(a: number, b: number): number {
  for (let i = 0; i < 6; i++) {
    if (pc(a + 7 * i) === b) return i;
    if (pc(a - 7 * (i + 1)) === b) return -(i + 1);
  }
  return 0;
}

export interface Base {
  tonality: Tonality;
  root: number;
}

/** The pattern's key: the heaviest pitch class of the marked bass, lead, arp and chord tracks, the first key that holds them all. */
export function analyseBase(pattern: Uint8Array): Base {
  const mask = patternSends(pattern).master;
  const weights = new Array<number>(12).fill(0);
  let marked = false;
  for (const [track, weight] of ANALYSED) {
    if (((mask >> track) & 1) === 0) continue;
    marked = true;
    for (let s = 0; s < 16; s++)
      for (const n of patternNotes(pattern, track, s)) weights[pc(n.note)]! += STEP_WEIGHTS[s]! * weight;
  }
  if (!marked) return { tonality: { key: -1, alt: 0 }, root: 0 };
  const root = weights.indexOf(Math.max(...weights));
  // the master's first step reinforces the root: it adds its pitch classes, never moves the root
  const first = patternNotes(pattern, MASTER, 0).map((n) => n.note);
  if (first.length && Math.min(...first) < 127 && pc(Math.min(...first)) === root) {
    for (const n of first) weights[pc(n)]! += 5;
  }
  const pcs = weights.flatMap((w, p) => (w > 0 ? [p] : []));
  return { tonality: closestTonality({ key: pc(root - 7), alt: 0 }, pcs), root };
}

export interface Chord {
  tonality: Tonality;
  note: number;
  offset: number;
}

/** A master chord from up to three notes: the nearest key to the base's that holds them, its lowest note. */
export function chordFrom(notes: readonly number[], base: Base): Chord {
  const lowest = Math.min(...notes);
  return {
    tonality: closestTonality(base.tonality, notes.map(pc)),
    note: pc(lowest),
    offset: lowest - base.root - 60,
  };
}

function stepMultiplier(length: number): number {
  return length === 0 || length === 10 ? 1 : length === 9 ? 16 : length;
}

/**
 * The chord the master's notes make at its step `step` (null: stopped): in latch style the last step up to it with notes,
 * in free style the notes sounding there (`tick` ticks into the step), oldest first. Three notes at most.
 */
function masterChord(pattern: Uint8Array, step: number, tick: number, style: number): number[] | null {
  if (style < FREE_STYLE) {
    for (let s = step; s >= 0; s--) {
      const notes = patternNotes(pattern, MASTER, s).slice(0, 3);
      if (notes.length) return notes.map((n) => n.note);
    }
    return null;
  }
  const rec = patternTrack(pattern, MASTER);
  const m = stepMultiplier(rec.stepLength);
  const count = rec.stepCount > 0 ? rec.stepCount : 16;
  const loop = count * TICKS * m;
  const now = step * TICKS * m + tick;
  const sounding: { note: number; age: number }[] = [];
  for (let s = 0; s < count; s++) {
    for (const n of patternNotes(pattern, MASTER, s)) {
      const length =
        n.duration === 2560
          ? rec.noteLength > 250
            ? Number.POSITIVE_INFINITY
            : NOTE_LENGTHS[rec.noteLength >> 5]!
          : n.duration === 0x7fffffff
            ? Number.POSITIVE_INFINITY
            : Math.max(1, (m * n.duration) >> 8);
      const age = (((now - s * TICKS * m) % loop) + loop) % loop;
      if (age < length) sounding.push({ note: n.note, age });
    }
  }
  if (!sounding.length) return null;
  return sounding
    .sort((a, b) => b.age - a.age)
    .slice(0, 3)
    .map((n) => n.note);
}

export interface ChordAt {
  /** The master track's step (null: stopped) and the ticks into it. */
  step: number | null;
  tick?: number;
  /** The master's style byte (17). */
  style: number;
  muted?: boolean;
}

/** The six fields for a pattern, as TE's app shows them at the master track's step. */
export function chordFields(pattern: Uint8Array, at: ChordAt): ChordFields {
  const base = analyseBase(pattern);
  const notes = at.step === null || at.muted ? null : masterChord(pattern, at.step, at.tick ?? 0, at.style);
  const chord = notes ? chordFrom(notes, base) : null;
  return {
    baseNote: base.root,
    baseKey: base.tonality.key,
    baseAlt: base.tonality.alt,
    targetNote: chord ? chord.note : base.root,
    targetKey: chord ? chord.tonality.key : base.tonality.key,
    targetAlt: chord ? chord.tonality.alt : base.tonality.alt,
    offset: chord?.offset ?? 0,
  };
}

const FLAT = ["c", "d♭", "d", "e♭", "e", "f", "g♭", "g", "a♭", "a", "b♭", "b"];
const SHARP = ["c", "c♯", "d", "d♯", "e", "f", "f♯", "g", "g♯", "a", "a♯", "b"];
const MODES = [
  ["major", "dorian", "phrygian", "lydian", "mixo", "minor", "loco"],
  ["major *", "dorian *", "phryg *", "lydian *", "dim", "minor *", "loco *"],
];

/** TE's name of a key: its major tonic, or its relative minor's ("−" for none). */
export function chordKeyName(key: number, alt: number): string {
  if (key < 0) return "-";
  if (alt === 0) return FLAT[key]!;
  const minor = pc(key + 9);
  return fifths(0, minor) > 2 ? SHARP[minor]! : FLAT[minor]!;
}

/** TE's name of a note in a key: sharp in the sharp keys and on the harmonic's raised degree, else flat. */
export function chordNoteName(key: number, alt: number, note: number): string {
  const sharp = fifths(0, key) > 0 || (alt > 0 && degreeOf({ key, alt }, note) === 4);
  return (sharp ? SHARP : FLAT)[note]!;
}

/** The mode a note starts in a key: its degree's (major, dorian … loco, a `*` for the harmonic's). */
export function chordModeName(key: number, alt: number, note: number): string {
  const d = degreeOf({ key, alt }, note);
  return d < 0 ? "-" : MODES[alt > 0 ? 1 : 0]![d]!;
}
