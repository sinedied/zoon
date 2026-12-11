/** The installed OS read off a unit: os.crc32 and os.ldr checked against each other and the known versions. */

import { crc32 } from "../crc32.ts";
import { sha256Hex } from "../hash.ts";
import type { KnownOs } from "./known.ts";

export interface OsVerdict {
  /** The known version, or null (unknown, or not determined). */
  version: string | null;
  /** Why the files cannot be trusted (a damaged read, or files that contradict each other); null when fine. */
  problem: string | null;
  lines: string[];
}

/**
 * Checks os.crc32 and os.ldr against each other and the known versions. Both read: a known version must match on
 * both; an unknown one must at least agree with itself (os.ldr's CRC-32 equals os.crc32). One read: known or not.
 */
export async function judgeOs(
  crcFile: Uint8Array | null,
  ldr: Uint8Array | null,
  known: readonly KnownOs[],
): Promise<OsVerdict> {
  const lines: string[] = [];
  let crcValue: number | null = null;
  let byCrc: KnownOs | undefined;
  if (crcFile) {
    const text = String.fromCharCode(...crcFile).trim();
    if (!/^\d{1,10}$/.test(text) || Number(text) > 0xffffffff) {
      return { version: null, problem: "os.crc32 does not hold a decimal CRC-32", lines };
    }
    crcValue = Number(text);
    byCrc = known.find((k) => k.crc32 === crcValue);
    lines.push(`os.crc32 says ${text}: ${byCrc ? `${byCrc.version} -> MATCH` : "no known version"}`);
  }
  let bySha: KnownOs | undefined;
  let ldrCrc = 0;
  if (ldr) {
    const sha = await sha256Hex(ldr);
    ldrCrc = crc32(ldr);
    bySha = known.find((k) => k.sha256 === sha && k.size === ldr.length && k.crc32 === ldrCrc);
    lines.push(`os.ldr: ${bySha ? `${bySha.version} (size, CRC-32 and SHA-256) -> MATCH` : "no known version"}`);
  }
  if (crcFile && ldr) {
    if (bySha && byCrc === bySha) return { version: bySha.version, problem: null, lines };
    if (bySha) return { version: null, problem: `os.ldr is ${bySha.version}'s but os.crc32 says ${crcValue}`, lines };
    if (byCrc) {
      return {
        version: null,
        problem:
          `os.crc32 says ${byCrc.version} but os.ldr is DIFFERENT (size ${ldr.length}, CRC-32 ${ldrCrc}; ` +
          `${byCrc.version}: ${byCrc.size}, ${byCrc.crc32})`,
        lines,
      };
    }
    if (ldrCrc !== crcValue) {
      return {
        version: null,
        problem: `os.ldr's CRC-32 is ${ldrCrc} but os.crc32 says ${crcValue}: a damaged read, or damaged files`,
        lines,
      };
    }
    lines.push("os.ldr's CRC-32 matches os.crc32");
    return { version: null, problem: null, lines };
  }
  if (ldr && !bySha) lines.push("os.ldr is not cross-checked with os.crc32 (read both to check them together)");
  return { version: (ldr ? bySha?.version : byCrc?.version) ?? null, problem: null, lines };
}
