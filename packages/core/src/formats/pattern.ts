/**
 * One pattern (21,392 bytes) and a project's global block (568 bytes) as the OP-Z keeps them: in RAM, in project
 * files and in StateSync's bank. Readers only. The layout is TE's `PatternData` [code app]:
 *
 * - 16 track records of 12 bytes: `u32` active plug id, step count, timing, step length, quantize, note style, note
 *   length, 2 bytes padding.
 * - 880 notes of 8 bytes, 16 steps × 55 slots, each track its slots of a step (`NOTE_SLOTS`): `i32` duration, note
 *   (0xFF: none), velocity, `i8` start tick, age.
 * - 256 step records of 54 bytes, track-major: `u16` step component flags, 16 component settings, 18 locked
 *   parameter bytes, 18 lock enables (0x00 or 0xFF).
 * - The 16 tracks' 18 parameter bytes (their sound), 10 mute words (2 bits a track, one per mute group), the tape
 *   and master send masks (`u16`, bit n = track n) and the mute group.
 */

import { readU16le, readU32le } from "../bytes.ts";

export const PATTERN_SIZE = 21_392;
export const GLOBAL_SIZE = 568;
export const PATTERN_TRACKS = 16;
export const PATTERN_STEPS = 16;
export const SOUND_BYTES = 18;

/** Byte offsets inside a pattern. */
export const PATTERN_LAYOUT = {
  tracks: 0,
  trackRecord: 12,
  notes: 192,
  noteRecord: 8,
  steps: 7_232,
  stepRecord: 54,
  sounds: 21_056,
  mutes: 21_344,
  tapeSend: 21_384,
  masterSend: 21_386,
  muteGroup: 21_388,
} as const;

/** Note slots per step (55) and each track's: how many it has and where they start. */
export const SLOTS_PER_STEP = 55;
export const NOTES_PER_STEP: readonly number[] = [2, 2, 2, 2, 4, 4, 8, 4, 1, 1, 1, 4, 6, 6, 4, 4];
export const NOTE_OFFSETS: readonly number[] = [0, 2, 4, 6, 8, 12, 16, 24, 28, 29, 30, 31, 35, 41, 47, 51];

/** Byte offsets inside the global block: 16 chains of 32 (0xFF ends one), the mixer, tempo, swing, metronome. */
export const GLOBAL_LAYOUT = {
  chains: 0,
  chainRecord: 32,
  groups: 512,
  tempo: 516,
  swing: 561,
  metronomeLevel: 562,
  metronomeType: 563,
  selectedChain: 564,
} as const;

export interface PatternTrackRecord {
  /** The plug the track plays in this pattern (0: none). */
  plugId: number;
  stepCount: number;
  /** FX timing on FX1/FX2 (FX_TIMING's index), the step timing elsewhere. */
  timing: number;
  stepLength: number;
  quantize: number;
  /** Byte +8: 0 in every project seen, OS 1.2.45 never reads it (dev/docs/content.md). The note style is sound byte 17. */
  reserved8: number;
  noteLength: number;
}

export interface PatternStep {
  /** Which of the 14 step components are set (bit n = component n). */
  components: number;
  /** Each component's setting, by its bit (`play/components.ts` names them). */
  settings: number[];
  /** The 18 locked parameter bytes and, per byte, whether the lock is on. */
  locks: number[];
  locked: boolean[];
}

export interface GlobalBlock {
  /** BPM. */
  tempo: number;
  /** 0–255, 127 none. */
  swing: number;
  metronomeLevel: number;
  metronomeType: number;
  /** The mixer's group levels: drum, synth, punch, master. */
  groups: [number, number, number, number];
  /** The chain the OP-Z plays (selected chain), 0-based patterns, empty when none. */
  chain: number[];
}

function checkSize(pattern: Uint8Array): void {
  if (pattern.length < PATTERN_SIZE) throw new RangeError(`a pattern has ${PATTERN_SIZE} bytes, not ${pattern.length}`);
}

function checkTrack(track: number): void {
  if (!Number.isInteger(track) || track < 0 || track >= PATTERN_TRACKS) throw new RangeError("tracks are 0..15");
}

/** Pattern `index` (0–15) of a bank of 16 (a view, not a copy). */
export function bankPattern(bank: Uint8Array, index: number): Uint8Array {
  if (!Number.isInteger(index) || index < 0 || index >= 16) throw new RangeError("patterns are 0..15");
  return bank.subarray(index * PATTERN_SIZE, (index + 1) * PATTERN_SIZE);
}

export function patternTrack(pattern: Uint8Array, track: number): PatternTrackRecord {
  checkSize(pattern);
  checkTrack(track);
  const at = PATTERN_LAYOUT.tracks + track * PATTERN_LAYOUT.trackRecord;
  return {
    plugId: readU32le(pattern, at),
    stepCount: pattern[at + 4]!,
    timing: pattern[at + 5]!,
    stepLength: pattern[at + 6]!,
    quantize: pattern[at + 7]!,
    reserved8: pattern[at + 8]!,
    noteLength: pattern[at + 9]!,
  };
}

/** The track's 18 parameter bytes in this pattern (a copy). */
export function patternSound(pattern: Uint8Array, track: number): number[] {
  checkSize(pattern);
  checkTrack(track);
  const at = PATTERN_LAYOUT.sounds + track * SOUND_BYTES;
  return Array.from(pattern.subarray(at, at + SOUND_BYTES));
}

export interface PatternNote {
  note: number;
  velocity: number;
  /** In ticks × 256 (about 6,200 a step: TE's app shows `(duration >> 8) / 24` steps). */
  duration: number;
  /** The note's start from the step, −96…+95 eighths of a tick (half a step either way). */
  micro: number;
}

/** The notes on one step of a track (its slots that hold one). */
export function patternNotes(pattern: Uint8Array, track: number, step: number): PatternNote[] {
  checkSize(pattern);
  checkTrack(track);
  if (!Number.isInteger(step) || step < 0 || step >= PATTERN_STEPS) throw new RangeError("steps are 0..15");
  const view = new DataView(pattern.buffer, pattern.byteOffset, pattern.byteLength);
  const out: PatternNote[] = [];
  for (let slot = 0; slot < NOTES_PER_STEP[track]!; slot++) {
    const at = PATTERN_LAYOUT.notes + (step * SLOTS_PER_STEP + NOTE_OFFSETS[track]! + slot) * PATTERN_LAYOUT.noteRecord;
    if (pattern[at + 4] === 0xff) continue;
    out.push({
      duration: view.getInt32(at, true),
      note: pattern[at + 4]!,
      velocity: pattern[at + 5]!,
      micro: view.getInt8(at + 6),
    });
  }
  return out;
}

/** Which of the 16 steps hold a note on this track. */
export function patternTrigs(pattern: Uint8Array, track: number): boolean[] {
  checkSize(pattern);
  checkTrack(track);
  const out: boolean[] = [];
  for (let s = 0; s < PATTERN_STEPS; s++) {
    let on = false;
    for (let slot = 0; slot < NOTES_PER_STEP[track]! && !on; slot++) {
      const at = PATTERN_LAYOUT.notes + (s * SLOTS_PER_STEP + NOTE_OFFSETS[track]! + slot) * PATTERN_LAYOUT.noteRecord;
      on = pattern[at + 4] !== 0xff;
    }
    out.push(on);
  }
  return out;
}

export function patternStep(pattern: Uint8Array, track: number, step: number): PatternStep {
  checkSize(pattern);
  checkTrack(track);
  if (!Number.isInteger(step) || step < 0 || step >= PATTERN_STEPS) throw new RangeError("steps are 0..15");
  const at = PATTERN_LAYOUT.steps + (track * PATTERN_STEPS + step) * PATTERN_LAYOUT.stepRecord;
  return {
    components: readU16le(pattern, at),
    settings: Array.from(pattern.subarray(at + 2, at + 18)),
    locks: Array.from(pattern.subarray(at + 18, at + 18 + SOUND_BYTES)),
    locked: Array.from(pattern.subarray(at + 36, at + 36 + SOUND_BYTES), (b) => b !== 0),
  };
}

/** Each track's mute state in the pattern's mute group (2 bits a track: 0 plays). */
export function patternMutes(pattern: Uint8Array): number[] {
  checkSize(pattern);
  const group = Math.min(9, pattern[PATTERN_LAYOUT.muteGroup]!);
  const word = readU32le(pattern, PATTERN_LAYOUT.mutes + group * 4);
  return Array.from({ length: PATTERN_TRACKS }, (_, t) => (word >>> (2 * t)) & 3);
}

/** The tape and master send masks: bit n = track n. */
export function patternSends(pattern: Uint8Array): { tape: number; master: number } {
  checkSize(pattern);
  return { tape: readU16le(pattern, PATTERN_LAYOUT.tapeSend), master: readU16le(pattern, PATTERN_LAYOUT.masterSend) };
}

/** Which byte ranges of a pattern a write of `length` bytes at `offset` touches. */
export function patternRegion(
  offset: number,
  length: number,
): {
  tracks: number[];
  sounds: number[];
  notes: boolean;
  steps: boolean;
  mix: boolean;
} {
  const end = offset + Math.max(1, length);
  const span = (from: number, size: number, count: number): number[] => {
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      const a = from + i * size;
      if (offset < a + size && end > a) out.push(i);
    }
    return out;
  };
  return {
    tracks: span(PATTERN_LAYOUT.tracks, PATTERN_LAYOUT.trackRecord, PATTERN_TRACKS),
    sounds: span(PATTERN_LAYOUT.sounds, SOUND_BYTES, PATTERN_TRACKS),
    notes: offset < PATTERN_LAYOUT.steps && end > PATTERN_LAYOUT.notes,
    steps: offset < PATTERN_LAYOUT.sounds && end > PATTERN_LAYOUT.steps,
    mix: end > PATTERN_LAYOUT.mutes,
  };
}

export function parseGlobal(global: Uint8Array): GlobalBlock {
  if (global.length < GLOBAL_SIZE)
    throw new RangeError(`a global block has ${GLOBAL_SIZE} bytes, not ${global.length}`);
  const selected = global[GLOBAL_LAYOUT.selectedChain]!;
  const chain: number[] = [];
  if (selected < 16) {
    const at = GLOBAL_LAYOUT.chains + selected * GLOBAL_LAYOUT.chainRecord;
    for (let i = 0; i < GLOBAL_LAYOUT.chainRecord && global[at + i] !== 0xff; i++) chain.push(global[at + i]!);
  }
  const g = GLOBAL_LAYOUT.groups;
  return {
    tempo: readU16le(global, GLOBAL_LAYOUT.tempo),
    swing: global[GLOBAL_LAYOUT.swing]!,
    metronomeLevel: global[GLOBAL_LAYOUT.metronomeLevel]!,
    metronomeType: global[GLOBAL_LAYOUT.metronomeType]!,
    groups: [global[g]!, global[g + 1]!, global[g + 2]!, global[g + 3]!],
    chain,
  };
}
