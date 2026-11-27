/**
 * `config/userPresets.dat` on the content-mode disk: the OP-Z's store of presets saved by hand (initial notes from
 * op-free `core/src/userpresets.ts` and `research/presets.md`). A u16 version (1), then exactly 200 records of 0x6dc bytes; a
 * record's plug id is the u32 at +0x6d8 (0 = free); slot s index i is 31 bytes at s·434 + i·31 (name 12 bytes,
 * NUL-terminated, 18 values, defaultOctave i8); preset masks u16[4] at 1736, user masks u16[4] at 1744. At boot the
 * OS loads the user-mask presets of installed plugs. Checked strictly; zoon only ever adds a record for a zoon
 * plug that has none (`bakeUserPresets`), never changes an existing one.
 */

import { readU16le, readU32le, writeU32le } from "../bytes.ts";
import type { Preset } from "../engine/index.ts";
import { OpzFormatError, OpzRefusedError } from "../errors.ts";
import { type DevicePreset, devicePresets, PRESET_NAME_MAX, presetProblems } from "./patch.ts";
import { isZoonPlugId } from "./settings.ts";

export const USER_PRESETS = "config/userPresets.dat";
export const USER_PRESETS_VERSION = 1;
export const USER_PRESETS_RECORDS = 200;
export const USER_PRESETS_RECORD = 0x6dc;
export const USER_PRESETS_SIZE = 2 + USER_PRESETS_RECORDS * USER_PRESETS_RECORD;
const ID_AT = 0x6d8;
const MASK_AT = 1736;
const USER_AT = 1744;
const SLOTS = 4;
const INDEXES = 14;
const PRESET = 31;
const SLOT_STRIDE = INDEXES * PRESET;
const NAME = PRESET_NAME_MAX + 1;
const VALUES = 18;
const ALL_BITS = (1 << INDEXES) - 1;
const NOTHING_WRITTEN = "Nothing was written.";

export interface UserPresetsInfo {
  /** Plug ids with a record. */
  plugIds: number[];
  /** Presets marked as stored by the user (loaded at every start). */
  userPresets: number;
}

/**
 * The checks the OS makes (size, version) and stricter ones (no plug id twice, no mask bit past index 13). Throws
 * OpzFormatError.
 */
export function parseUserPresets(data: Uint8Array): UserPresetsInfo {
  if (data.length !== USER_PRESETS_SIZE) {
    throw new OpzFormatError(`userPresets.dat must be ${USER_PRESETS_SIZE} bytes, this one is ${data.length}.`);
  }
  const version = readU16le(data, 0);
  if (version !== USER_PRESETS_VERSION) {
    throw new OpzFormatError(`userPresets.dat version is ${version}, expected ${USER_PRESETS_VERSION}.`);
  }
  const seen = new Map<number, number>();
  let userPresets = 0;
  for (let n = 0; n < USER_PRESETS_RECORDS; n++) {
    const at = 2 + n * USER_PRESETS_RECORD;
    const pid = readU32le(data, at + ID_AT);
    if (pid === 0) continue;
    if (seen.has(pid))
      throw new OpzFormatError(`userPresets.dat: plug ${pid} has two records (${seen.get(pid)} and ${n}).`);
    seen.set(pid, n);
    for (let s = 0; s < 4; s++) {
      for (const maskAt of [MASK_AT, USER_AT]) {
        const m = readU16le(data, at + maskAt + 2 * s);
        if (m & ~ALL_BITS) {
          throw new OpzFormatError(
            `userPresets.dat: plug ${pid} slot ${s}: mask bits past index 13 (0x${m.toString(16).padStart(4, "0")}).`,
          );
        }
        if (maskAt === USER_AT) for (let i = 0; i < 14; i++) userPresets += (m >> i) & 1;
      }
    }
  }
  return { plugIds: [...seen.keys()], userPresets };
}

/** Why this file must not go back on a disk (empty: fine). */
export function userPresetsProblems(data: Uint8Array): string[] {
  try {
    parseUserPresets(data);
    return [];
  } catch (e) {
    if (e instanceof OpzFormatError) return [e.message];
    throw e;
  }
}

/** An empty store as the OP-Z writes it: version 1, 200 free records. */
export function emptyUserPresets(): Uint8Array {
  const out = new Uint8Array(USER_PRESETS_SIZE);
  out[0] = USER_PRESETS_VERSION;
  return out;
}

const lenient = new TextDecoder();

function recordAt(n: number): number {
  return 2 + n * USER_PRESETS_RECORD;
}

/** The first record holding `plugId` (0: the first free one), or -1. */
function findRecord(data: Uint8Array, plugId: number): number {
  for (let n = 0; n < USER_PRESETS_RECORDS; n++) if (readU32le(data, recordAt(n) + ID_AT) === plugId) return n;
  return -1;
}

function mask(data: Uint8Array, n: number, at: number, slot: number): number {
  return readU16le(data, recordAt(n) + at + 2 * slot);
}

/**
 * The presets the OS loads at boot from this file, by plug id: each record's user-mask presets (records without
 * any are left out). Throws OpzFormatError like parseUserPresets.
 */
export function storedUserPresets(data: Uint8Array): Map<number, DevicePreset[]> {
  parseUserPresets(data);
  const out = new Map<number, DevicePreset[]>();
  for (let n = 0; n < USER_PRESETS_RECORDS; n++) {
    const pid = readU32le(data, recordAt(n) + ID_AT);
    if (pid === 0) continue;
    const presets: DevicePreset[] = [];
    for (let slot = 0; slot < SLOTS; slot++) {
      const user = mask(data, n, USER_AT, slot);
      for (let index = 0; index < INDEXES; index++) {
        if (!((user >> index) & 1)) continue;
        const at = recordAt(n) + slot * SLOT_STRIDE + index * PRESET;
        const name = data.subarray(at, at + NAME);
        const end = name.indexOf(0);
        presets.push({
          slot,
          index,
          name: lenient.decode(end < 0 ? name : name.subarray(0, end)),
          defaultOctave: (data[at + NAME + VALUES] << 24) >> 24,
          values: [...data.subarray(at + NAME, at + NAME + VALUES)],
        });
      }
    }
    if (presets.length) out.set(pid, presets);
  }
  return out;
}

/** A name as the device keeps it: whole UTF-8 characters up to 11 bytes, NUL-padded to 12. */
function nameBytes(name: string): Uint8Array {
  const out = new Uint8Array(NAME);
  const encoder = new TextEncoder();
  let at = 0;
  for (const ch of name) {
    const b = encoder.encode(ch);
    if (at + b.length > PRESET_NAME_MAX) break;
    out.set(b, at);
    at += b.length;
  }
  return out;
}

/** Split into records and join again: the bytes must come out the same. */
function roundTrips(data: Uint8Array): boolean {
  const out = new Uint8Array(USER_PRESETS_SIZE);
  out[0] = USER_PRESETS_VERSION & 0xff;
  out[1] = USER_PRESETS_VERSION >> 8;
  for (let n = 0; n < USER_PRESETS_RECORDS; n++) {
    out.set(data.subarray(recordAt(n), recordAt(n) + USER_PRESETS_RECORD), recordAt(n));
  }
  return out.every((b, i) => b === data[i]);
}

/** A new record for `plugId` at record n (zeroed first): each preset at its slot/index, both mask bits set. */
function writeRecord(data: Uint8Array, n: number, plugId: number, presets: readonly DevicePreset[]): void {
  const record = recordAt(n);
  data.fill(0, record, record + USER_PRESETS_RECORD);
  for (const p of presets) {
    const at = record + p.slot * SLOT_STRIDE + p.index * PRESET;
    data.set(nameBytes(p.name), at);
    data.set(p.values, at + NAME);
    data[at + NAME + VALUES] = Math.max(-4, Math.min(4, p.defaultOctave)) & 0xff;
    for (const maskAt of [MASK_AT, USER_AT]) {
      const m = record + maskAt + 2 * p.slot;
      const bits = readU16le(data, m) | (1 << p.index);
      data[m] = bits & 0xff;
      data[m + 1] = bits >> 8;
    }
  }
  writeU32le(data, record + ID_AT, plugId);
}

/** One zoon plug whose presets should stay after a restart. */
export interface UserPresetsEntry {
  plugId: number;
  /** What to call it in the plan (default "plug <id>"). */
  name?: string;
  presets: readonly Preset[];
}

export interface UserPresetsBakePlug {
  plugId: number;
  name: string;
  /** Presets written as user presets (0 when skipped). */
  baked: number;
  /** Why nothing was written for it, or null. */
  skipped: string | null;
}

export interface UserPresetsBake {
  plugs: UserPresetsBakePlug[];
  /** Whether `data` differs from the file the bake started from (or from an empty store when there was none). */
  changed: boolean;
  /** The whole new file. */
  data: Uint8Array;
}

/**
 * Bake zoon presets into userPresets.dat as user presets, so the OP-Z loads them at every start (content.md,
 * "Bake rules"). `current` is the file on the content-mode disk (null: none there yet, start from an empty store).
 * Only a plug without a record gets one (a free id-0 record, zeroed): its presets at their slot/index, both mask bits
 * set, its plug id. A plug that already has a record is skipped and its record left byte for byte (presets the user
 * stored win), as is a plug without presets, or every plug once no record is free. No other byte changes.
 * Refused (OpzRefusedError) for a file the OP-Z could not have written (size, version, a plug twice, mask bits past
 * 13, no clean round trip), a plug id outside zoon's range, a plug listed twice, or presets with problems.
 */
export function bakeUserPresets(current: Uint8Array | null, entries: readonly UserPresetsEntry[]): UserPresetsBake {
  const before = current ?? emptyUserPresets();
  const problems = userPresetsProblems(before);
  if (!problems.length && !roundTrips(before)) problems.push("userPresets.dat does not read back as the same bytes.");
  if (problems.length) {
    throw new OpzRefusedError(
      `The OP-Z's preset store can't be changed safely: ${problems.join(" ")} ${NOTHING_WRITTEN}`,
      { details: problems },
    );
  }
  const refusals: string[] = [];
  const seen = new Set<number>();
  for (const e of entries) {
    const label = e.name ?? `plug ${e.plugId}`;
    if (!Number.isInteger(e.plugId) || !isZoonPlugId(e.plugId)) {
      refusals.push(`${label}: plug ${e.plugId} is not a zoon plug, its presets are not ours to store`);
    } else if (seen.has(e.plugId)) refusals.push(`plug ${e.plugId} is listed twice`);
    seen.add(e.plugId);
    refusals.push(...presetProblems(e.presets).map((p) => `${label}: ${p}`));
  }
  if (refusals.length) {
    throw new OpzRefusedError(`The presets can't be stored: ${refusals.join("; ")}. ${NOTHING_WRITTEN}`, {
      details: refusals,
    });
  }
  const data = before.slice();
  const plugs: UserPresetsBakePlug[] = [];
  for (const e of entries) {
    const name = e.name ?? `plug ${e.plugId}`;
    const skip = (why: string) => plugs.push({ plugId: e.plugId, name, baked: 0, skipped: why });
    if (!e.presets.length) {
      skip("it has no presets");
      continue;
    }
    const existing = findRecord(data, e.plugId);
    if (existing >= 0) {
      const stored = [0, 1, 2, 3].some((s) => mask(data, existing, USER_AT, s) !== 0);
      skip(
        stored
          ? "presets you stored for it on the OP-Z stay as they are"
          : "the OP-Z's preset store already lists it, it stays as it is",
      );
      continue;
    }
    const free = findRecord(data, 0);
    if (free < 0) {
      skip(`the OP-Z's preset store is full (${USER_PRESETS_RECORDS} presets)`);
      continue;
    }
    writeRecord(data, free, e.plugId, devicePresets(e.presets));
    plugs.push({ plugId: e.plugId, name, baked: e.presets.length, skipped: null });
  }
  parseUserPresets(data);
  return { plugs, changed: data.some((b, i) => b !== before[i]), data };
}
