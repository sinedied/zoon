/**
 * Project files `projects/project01.opz` … `project10.opz`: `u32 major`, a 568-byte global block, 16 patterns of
 * 21,392 bytes, `u32 minor` (73.7: 342,848 bytes; 71 and 72 have no minor word: 342,844).
 * Little-endian. A pattern starts with 16 track records of 12 bytes (`+0` active plug id u32, `+4` step count, `+5`
 * timing, `+6` step length, …), then 880 note records of 8 bytes (16 steps × 55 slots), 256 step records, sounds,
 * mute groups and the tape/master routing masks. Functions take bytes and return new bytes; nothing is mutated.
 */

import { readU32le, writeU32le } from "../bytes.ts";
import { OpzFormatError } from "../errors.ts";
import { PATTERNS_PER_PROJECT, PROJECT_COUNT } from "../tracks.ts";
import {
  GLOBAL_LAYOUT,
  GLOBAL_SIZE,
  NOTE_OFFSETS,
  NOTES_PER_STEP,
  PATTERN_LAYOUT,
  PATTERN_SIZE,
  PATTERN_STEPS,
  PATTERN_TRACKS,
  SLOTS_PER_STEP,
} from "./pattern.ts";

export { GLOBAL_SIZE, PATTERN_SIZE } from "./pattern.ts";
export const PROJECT_MAJOR = 73;
export const PROJECT_MINOR = 7;
export const KNOWN_MAJORS: readonly number[] = [70, 71, 72, 73];
export const BANK_SIZE = PATTERN_SIZE * PATTERNS_PER_PROJECT;
/** A 73.x project. */
export const PROJECT_SIZE = 4 + GLOBAL_SIZE + BANK_SIZE + 4;
/** A 71.x or 72.x project (no minor word). */
export const OLD_PROJECT_SIZE = PROJECT_SIZE - 4;

const STEPS = PATTERN_STEPS;
const TRACK_RECORD = PATTERN_LAYOUT.trackRecord;
const NOTE_SLOTS = STEPS * SLOTS_PER_STEP;
const COMPONENT_DEFAULTS = [4, 2, 4, 5, 4, 4, 4, 4, 2, 2, 4, 4, 2, 2];
const BANK_AT = 4 + GLOBAL_SIZE;
const NOTES_AT = PATTERN_LAYOUT.notes;
const STEPS_AT = PATTERN_LAYOUT.steps;
const STEP_RECORD = PATTERN_LAYOUT.stepRecord;
const SOUND_AT = PATTERN_LAYOUT.sounds;
const TAPE_AT = PATTERN_LAYOUT.tapeSend;
const MUTE_GROUP_AT = PATTERN_LAYOUT.muteGroup;
const CHAINS = 16;
const CHAIN_RECORD = GLOBAL_LAYOUT.chainRecord;
const CHAIN_MAX = 31;
const TEMPO_AT = GLOBAL_LAYOUT.tempo;
const SWING_AT = GLOBAL_LAYOUT.swing;
const METRONOME_LEVEL_AT = GLOBAL_LAYOUT.metronomeLevel;
const SELECTED_CHAIN_AT = GLOBAL_LAYOUT.selectedChain;
const STEP_LENGTH_MAX = 10;
/** One step in note-duration units. */
export const STEP_UNITS = 6200;
/** A neutral sound per track: P1, P2 centred, sustain full, filter open, pan centre. */
export const DEFAULT_SOUND: readonly number[] = [128, 128, 0, 64, 255, 64, 0, 0, 255, 0, 128, 200, 0, 0, 128, 0, 0, 0];

export interface PatternTrack {
  /** The active plug id (track record `+0`). */
  plugId: number;
  stepCount: number;
}

export interface PatternInfo {
  /** 1–16. */
  n: number;
  /** 16 track records (0 kick … 15 motion). */
  tracks: PatternTrack[];
  noteCount: number;
  /** Has any note. The OP-Z ignores written changes to patterns it has never used. */
  used: boolean;
}

export interface ProjectInfo {
  /** "73.7", "72.0". */
  version: string;
  major: number;
  minor: number | null;
  tempo: number;
  patterns: PatternInfo[];
}

export function projectPath(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > PROJECT_COUNT)
    throw new RangeError(`projects are numbered 1..${PROJECT_COUNT}`);
  return `projects/project${String(n).padStart(2, "0")}.opz`;
}

/** File-service download id of project 1–10: 3–12. */
export function projectDownloadId(n: number): number {
  projectPath(n);
  return n + 2;
}

/** 1–10 for a project path, else null. */
export function projectNumber(path: string): number | null {
  const m = /^projects\/project(0[1-9]|10)\.opz$/.exec(path);
  return m ? Number(m[1]) : null;
}

/** GlobalData::GlobalData: chains FF, levels 80 80 00 00, 120 BPM, swing 7F, metronome 100, no chain selected. */
export function defaultGlobal(): Uint8Array {
  const g = new Uint8Array(GLOBAL_SIZE);
  g.fill(0xff, 0, CHAINS * CHAIN_RECORD);
  g.set([0x80, 0x80, 0, 0], 512);
  g[TEMPO_AT] = 120;
  g[SWING_AT] = 0x7f;
  g[METRONOME_LEVEL_AT] = 100;
  g[SELECTED_CHAIN_AT] = 0xff;
  return g;
}

/** PatternData::PatternData: no plug, 16 steps, unused notes, no locks or components, tape 00FF, master 00F0. */
export function defaultPattern(): Uint8Array {
  const p = new Uint8Array(PATTERN_SIZE);
  const v = new DataView(p.buffer);
  for (let t = 0; t < PATTERN_TRACKS; t++) p.set([0, 0, 0, 0, 16, 5, 1, 0, 0, 0x40, 60, 0], t * TRACK_RECORD);
  for (let n = 0; n < NOTE_SLOTS; n++) {
    v.setInt32(NOTES_AT + n * 8, 2560, true);
    p.set([0xff, 100, 0, 0], NOTES_AT + n * 8 + 4);
  }
  for (let r = 0; r < PATTERN_TRACKS * STEPS; r++) p.set(COMPONENT_DEFAULTS, STEPS_AT + r * STEP_RECORD + 2);
  p.fill(0, 19_330, 19_346);
  v.setUint16(TAPE_AT, 0x00ff, true);
  v.setUint16(TAPE_AT + 2, 0x00f0, true);
  return p;
}

interface Layout {
  major: number;
  minor: number | null;
  view: DataView;
}

function layout(data: Uint8Array): Layout {
  if (data.length !== PROJECT_SIZE && data.length !== OLD_PROJECT_SIZE) {
    throw new OpzFormatError(
      `This is not an OP-Z project file: it has ${data.length} bytes, a project has ${PROJECT_SIZE} ` +
        `(${OLD_PROJECT_SIZE} before version 73).`,
    );
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const major = view.getUint32(0, true);
  if (!KNOWN_MAJORS.includes(major)) throw new OpzFormatError(`Unknown OP-Z project version ${major}.`);
  const minor = data.length === PROJECT_SIZE ? view.getUint32(BANK_AT + BANK_SIZE, true) : null;
  if (major === PROJECT_MAJOR && minor === null) {
    throw new OpzFormatError("This version 73 project file is missing its last 4 bytes.");
  }
  return { major, minor, view };
}

function checkPattern(pattern: number): number {
  if (!Number.isInteger(pattern) || pattern < 1 || pattern > PATTERNS_PER_PROJECT) {
    throw new RangeError("patterns are numbered 1..16");
  }
  return pattern - 1;
}

function checkTrack(track: number): void {
  if (!Number.isInteger(track) || track < 0 || track >= PATTERN_TRACKS) throw new RangeError("tracks are 0..15");
}

function patternBase(p: number): number {
  return BANK_AT + p * PATTERN_SIZE;
}

function noteCount(data: Uint8Array, p: number): number {
  const base = patternBase(p) + NOTES_AT + 4;
  let n = 0;
  for (let i = 0; i < NOTE_SLOTS; i++) if (data[base + i * 8] !== 0xff) n++;
  return n;
}

export function parseProject(data: Uint8Array): ProjectInfo {
  const { major, minor, view } = layout(data);
  const patterns: PatternInfo[] = [];
  for (let p = 0; p < PATTERNS_PER_PROJECT; p++) {
    const base = patternBase(p);
    const tracks: PatternTrack[] = [];
    for (let t = 0; t < PATTERN_TRACKS; t++) {
      const at = base + t * TRACK_RECORD;
      tracks.push({ plugId: view.getUint32(at, true), stepCount: data[at + 4] });
    }
    const notes = noteCount(data, p);
    patterns.push({ n: p + 1, tracks, noteCount: notes, used: notes > 0 });
  }
  return {
    version: `${major}.${minor ?? 0}`,
    major,
    minor,
    tempo: view.getUint16(4 + TEMPO_AT, true),
    patterns,
  };
}

/** Pattern numbers (1–16) with any note: the patterns the device has used. */
export function usedPatterns(data: Uint8Array): number[] {
  layout(data);
  const out: number[] = [];
  for (let p = 0; p < PATTERNS_PER_PROJECT; p++) if (noteCount(data, p) > 0) out.push(p + 1);
  return out;
}

export interface ProjectCheckOptions {
  /** Accept versions 70–72 and 73.x other than 73.7 (files the OS wrote with older firmware). Default false. */
  allowOlderVersions?: boolean;
}

/**
 * What would make this file unsafe to hand to the OP-Z (empty: safe): anything outside what the OS writes itself.
 * The OS checks almost nothing when it loads a project, so this is the only guard.
 */
export function projectProblems(data: Uint8Array, options: ProjectCheckOptions = {}): string[] {
  let l: Layout;
  try {
    l = layout(data);
  } catch (e) {
    return [(e as Error).message];
  }
  const out: string[] = [];
  const { major, minor, view } = l;
  if (!options.allowOlderVersions && (major !== PROJECT_MAJOR || minor !== PROJECT_MINOR)) {
    out.push(`version ${major}.${minor ?? 0}: only ${PROJECT_MAJOR}.${PROJECT_MINOR} files are written`);
  }
  for (let p = 0; p < PATTERNS_PER_PROJECT; p++) {
    const base = patternBase(p);
    for (let t = 0; t < PATTERN_TRACKS; t++) {
      const at = base + t * TRACK_RECORD;
      const where = `pattern ${p + 1} track ${t + 1}`;
      const stepCount = data[at + 4];
      const stepLength = data[at + 6];
      if (stepCount < 1 || stepCount > STEPS) out.push(`${where}: step count ${stepCount}`);
      if (stepLength < 1 || stepLength > STEP_LENGTH_MAX) out.push(`${where}: step length ${stepLength}`);
      for (let s = 0; s < STEPS; s++) {
        for (let slot = 0; slot < NOTES_PER_STEP[t]; slot++) {
          const n = base + NOTES_AT + (s * SLOTS_PER_STEP + NOTE_OFFSETS[t] + slot) * 8;
          const note = data[n + 4];
          if (note === 0xff) continue;
          const velocity = data[n + 5];
          const micro = view.getInt8(n + 6);
          if (note > 127 || velocity > 127 || micro < -96 || micro > 95) {
            out.push(`${where} step ${s + 1}: note ${note} velocity ${velocity} micro ${micro}`);
          }
        }
        const st = base + STEPS_AT + (t * STEPS + s) * STEP_RECORD;
        if (view.getUint16(st, true) & 0xc000) out.push(`${where} step ${s + 1}: reserved component bits`);
        for (let i = st + 36; i < st + 54; i++) {
          if (data[i] !== 0 && data[i] !== 0xff) {
            out.push(`${where} step ${s + 1}: lock enable not 00/FF`);
            break;
          }
        }
      }
    }
    const group = data[base + MUTE_GROUP_AT];
    if (group > 9) out.push(`pattern ${p + 1}: mute group ${group}`);
  }
  for (let c = 0; c < CHAINS; c++) {
    const rec = data.subarray(4 + c * CHAIN_RECORD, 4 + (c + 1) * CHAIN_RECORD);
    const end = rec.indexOf(0xff);
    const chain = end < 0 ? rec : rec.subarray(0, end);
    if (chain.length > CHAIN_MAX || chain.some((v) => v >= PATTERNS_PER_PROJECT))
      out.push(`chain ${c + 1} is malformed`);
  }
  const tempo = view.getUint16(4 + TEMPO_AT, true);
  if (tempo < 40 || tempo > 200) out.push(`tempo ${tempo}`);
  const selected = data[4 + SELECTED_CHAIN_AT];
  if (selected !== 0xff && selected >= CHAINS - 1) out.push(`selected chain ${selected}`);
  return out;
}

/** The active plug id of a track in a pattern (pattern 1–16, track 0–15). */
export function getTrackPlug(data: Uint8Array, pattern: number, track: number): number {
  layout(data);
  checkTrack(track);
  return readU32le(data, patternBase(checkPattern(pattern)) + track * TRACK_RECORD);
}

/** A copy with the track's active plug set to `plugId` in `patterns` (1–16; default all 16). */
export function setTrackPlug(
  data: Uint8Array,
  track: number,
  plugId: number,
  patterns?: readonly number[],
): Uint8Array {
  layout(data);
  checkTrack(track);
  if (!Number.isInteger(plugId) || plugId <= 0 || plugId > 0xffffffff)
    throw new RangeError("plug id must be a u32 > 0");
  const out = data.slice();
  const list = patterns ?? Array.from({ length: PATTERNS_PER_PROJECT }, (_, i) => i + 1);
  for (const pattern of list) writeU32le(out, patternBase(checkPattern(pattern)) + track * TRACK_RECORD, plugId);
  return out;
}

/** An empty 73.7 project as the OS makes it; with a template, the template's version and size. */
export function emptyProjectLike(template?: Uint8Array): Uint8Array {
  const major = template ? layout(template).major : PROJECT_MAJOR;
  const minor = template ? layout(template).minor : PROJECT_MINOR;
  const out = new Uint8Array(minor === null ? OLD_PROJECT_SIZE : PROJECT_SIZE);
  const view = new DataView(out.buffer);
  view.setUint32(0, major, true);
  out.set(defaultGlobal(), 4);
  const pattern = defaultPattern();
  for (let p = 0; p < PATTERNS_PER_PROJECT; p++) out.set(pattern, patternBase(p));
  if (minor !== null) view.setUint32(BANK_AT + BANK_SIZE, minor, true);
  return out;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface DemoProjectOptions {
  /** How many patterns (from pattern 1) get notes; default 1–4 from the seed. */
  usedPatterns?: number;
  /** Active plug id per track (0–11) in the used patterns. */
  trackPlugs?: readonly number[];
}

/**
 * A plausible device-written project for the fake OP-Z: used patterns have the plugs of `trackPlugs`, timing 5 on
 * every track, neutral sounds and a few notes (kick, snare, perc, bass, lead); the other patterns are as the OS's
 * constructor leaves them. Deterministic for a seed; passes projectProblems.
 */
export function makeDemoProject(seed: number, options: DemoProjectOptions = {}): Uint8Array {
  const rnd = mulberry32(seed);
  const out = emptyProjectLike();
  const view = new DataView(out.buffer);
  const used = options.usedPatterns ?? 1 + Math.floor(rnd() * 4);
  view.setUint16(4 + TEMPO_AT, 80 + Math.floor(rnd() * 80), true);
  if (used > 0) out[4 + 15 * CHAIN_RECORD] = 0; // the live chain: pattern 1
  const note = (p: number, t: number, s: number, slot: number, pitch: number, velocity: number, steps = 1) => {
    const at = patternBase(p) + NOTES_AT + (s * SLOTS_PER_STEP + NOTE_OFFSETS[t] + slot) * 8;
    view.setInt32(at, Math.round(steps * STEP_UNITS), true);
    out[at + 4] = pitch;
    out[at + 5] = velocity;
    out[at + 6] = 0;
    out[at + 7] = 0;
  };
  for (let p = 0; p < Math.min(used, PATTERNS_PER_PROJECT); p++) {
    const base = patternBase(p);
    for (let t = 0; t < PATTERN_TRACKS; t++) {
      const plug = options.trackPlugs?.[t];
      if (plug !== undefined && plug > 0) writeU32le(out, base + t * TRACK_RECORD, plug);
      out[base + t * TRACK_RECORD + 5] = 5;
      out.set(DEFAULT_SOUND, base + SOUND_AT + t * DEFAULT_SOUND.length);
    }
    for (const s of [0, 4, 8, 12]) note(p, 0, s, 0, 53, 100 + Math.floor(rnd() * 27));
    for (const s of [4, 12]) note(p, 1, s, 0, 55, 90 + Math.floor(rnd() * 37));
    for (let s = 0; s < STEPS; s++)
      if (rnd() < 0.3) note(p, 2, s, 0, 53 + Math.floor(rnd() * 24), 60 + Math.floor(rnd() * 60));
    for (let s = 0; s < STEPS; s += 2) if (rnd() < 0.6) note(p, 4, s, 0, 36 + Math.floor(rnd() * 12), 100, 1.5);
    if (rnd() < 0.7) note(p, 5, Math.floor(rnd() * 8), 0, 60 + Math.floor(rnd() * 12), 96, 4);
  }
  return out;
}
