/**
 * Genome engines (dev/docs/engines.md § Genome engines): an engine whose sound grows from 32 bytes the install writes
 * into its `.engine`, a hash of the OP-Z's serial number, so each unit plays its own. The engine carries them in one
 * block (dev/sdk/include/opz_genome.h): the marker "ZDNA", a format byte, three zero bytes, then the 32 bytes, its
 * own reference genome as built. The OS loader checks only the LDR headers, so the payload is rewritten in place.
 */

import { toHex } from "../bytes.ts";
import { LDR_FLAG, type LoadBlock, parseLdr } from "./ldr.ts";

export const GENOME_BYTES = 32;
/** "ZDNA". */
export const GENOME_MARKER: readonly number[] = [0x5a, 0x44, 0x4e, 0x41];
/** The block's layout version (opz_genome.h OPZ_GENOME_FORMAT). */
export const GENOME_FORMAT = 1;
/** Bytes from the marker to the genome. */
export const GENOME_OFFSET = 8;
/**
 * What a serial number is hashed with. Never change it: every unit's genome, so its sound, comes from it. A new
 * mapping is a new engine design, not a new salt.
 */
const SALT = "zoon-dna-v1:";

/** Where an engine's genome sits in its `.engine` file. */
export interface GenomeSite {
  /** Byte offset of the 32 genome bytes in the file. */
  offset: number;
  format: number;
  /** The genome as built (the engine's reference). */
  genome: Uint8Array;
}

/** The unit's genome: SHA-256 of the salt and its serial number (Web Crypto). The serial itself never leaves. */
export async function genomeFromSerial(serial: string): Promise<Uint8Array> {
  const data = new TextEncoder().encode(SALT + serial.trim());
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", data));
}

/** A random genome (a specimen for the player or the lab). */
export function randomGenome(): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(GENOME_BYTES));
}

/** A genome from 64 hex digits, or null. */
export function parseGenome(hex: string): Uint8Array | null {
  const h = hex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(h)) return null;
  return Uint8Array.from({ length: GENOME_BYTES }, (_, i) => Number.parseInt(h.slice(i * 2, i * 2 + 2), 16));
}

export function genomeHex(genome: Uint8Array): string {
  return toHex(genome);
}

function markersAt(payload: Uint8Array): number[] {
  const at: number[] = [];
  for (let i = 0; i + GENOME_MARKER.length <= payload.length; i++) {
    if (GENOME_MARKER.every((b, k) => payload[i + k] === b)) at.push(i);
  }
  return at;
}

/** The genome in one of `payloads` (the loaded data): which payload, where its 32 bytes start, or why there are none. */
function locate(payloads: readonly Uint8Array[]): { index: number; start: number; format: number } | string {
  const sites: Array<{ index: number; at: number }> = [];
  payloads.forEach((p, index) => {
    for (const at of markersAt(p)) sites.push({ index, at });
  });
  if (sites.length === 0) return "no genome block (opz_genome.h)";
  if (sites.length > 1) return `${sites.length} genome markers: there must be one`;
  const { index, at } = sites[0]!;
  const payload = payloads[index]!;
  if (at + GENOME_OFFSET + GENOME_BYTES > payload.length) return "the genome block is cut short";
  const format = payload[at + 4]!;
  if (format !== GENOME_FORMAT) return `genome block format ${format}, not ${GENOME_FORMAT}`;
  return { index, start: at + GENOME_OFFSET, format };
}

/**
 * The genome block of an `.engine`: its marker exactly once, in a loaded data block whose payload holds the whole
 * block. A string when there is none or it is not usable (why).
 */
export function findGenome(engine: Uint8Array): GenomeSite | string {
  const { blocks, errors } = parseLdr(engine);
  if (errors.length) return `not a valid .engine file: ${errors.join("; ")}`;
  const data = blocks.filter((b) => !(b.flags & (LDR_FLAG.fill | LDR_FLAG.ignore)) && b.payload.length > 0);
  const site = locate(data.map((b) => b.payload));
  if (typeof site === "string") return site;
  const b = data[site.index]!;
  return {
    offset: b.offset + 16 + site.start,
    format: site.format,
    genome: b.payload.slice(site.start, site.start + GENOME_BYTES),
  };
}

/** Load blocks (an ELF's, before packing) with `genome` in their genome block: the simulators' slot image. */
export function blocksWithGenome(blocks: readonly LoadBlock[], genome: Uint8Array): LoadBlock[] {
  if (genome.length !== GENOME_BYTES) throw new Error(`a genome is ${GENOME_BYTES} bytes, not ${genome.length}`);
  const data = blocks.flatMap((b) => (b.kind === "data" ? [b] : []));
  const site = locate(data.map((b) => b.payload));
  if (typeof site === "string") throw new Error(site);
  const target = data[site.index]!;
  return blocks.map((b) => {
    if (b !== target) return b;
    const payload = b.payload.slice();
    payload.set(genome, site.start);
    return { ...b, payload };
  });
}

/** A copy of `engine` with `genome` in its genome block. Throws when it has none (findGenome's reason). */
export function withGenome(engine: Uint8Array, genome: Uint8Array): Uint8Array {
  if (genome.length !== GENOME_BYTES) throw new Error(`a genome is ${GENOME_BYTES} bytes, not ${genome.length}`);
  const site = findGenome(engine);
  if (typeof site === "string") throw new Error(site);
  const out = engine.slice();
  out.set(genome, site.offset);
  return out;
}

/** Why a bundle's engine and its manifest's `genome` flag disagree (null: they agree). */
export function genomeProblem(engine: Uint8Array, genome: boolean | undefined): string | null {
  const site = findGenome(engine);
  if (genome) return typeof site === "string" ? site : null;
  return typeof site === "string" ? null : 'a genome block, but plug.json has no "genome": true';
}
