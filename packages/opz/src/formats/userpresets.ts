/**
 * `config/userPresets.dat` on the content-mode disk: the OP-Z's store of presets saved by hand (op-free
 * core/src/userpresets.ts, research/presets.md). A u16 version (1), then exactly 200 records of 0x6dc bytes; a
 * record's plug id is the u32 at +0x6d8 (0 = free); preset masks u16[4] at 1736, user masks u16[4] at 1744. Read
 * and checked only (full backups); op-zoo never edits it.
 */

import { readU16le, readU32le } from "../bytes.ts";
import { OpzFormatError } from "../errors.ts";

export const USER_PRESETS = "config/userPresets.dat";
export const USER_PRESETS_VERSION = 1;
export const USER_PRESETS_RECORDS = 200;
export const USER_PRESETS_RECORD = 0x6dc;
export const USER_PRESETS_SIZE = 2 + USER_PRESETS_RECORDS * USER_PRESETS_RECORD;
const ID_AT = 0x6d8;
const MASK_AT = 1736;
const USER_AT = 1744;
const ALL_BITS = (1 << 14) - 1;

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
