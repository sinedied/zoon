/**
 * Genomes for the dev tools (dev/sdk/include/opz_genome.h): a `--genome` value, seeded specimens for sweeps, the
 * renders' labels.
 */

import { createHash } from "node:crypto";
import { genomeFromSerial, genomeHex, parseGenome, randomGenome } from "@zoon/core";
import { UsageError } from "./util.ts";

export interface Specimen {
  /** The first 8 hex digits (render names, reports). */
  label: string;
  hex: string;
  bytes: Uint8Array;
}

function specimen(bytes: Uint8Array): Specimen {
  const hex = genomeHex(bytes);
  return { label: hex.slice(0, 8), hex, bytes };
}

/** A `--genome` value: 64 hex digits, `serial:TEXT` (that serial's genome, as an install writes it) or `random`. */
export async function genomeArg(value: string): Promise<Specimen> {
  if (value === "random") return specimen(randomGenome());
  if (value.startsWith("serial:")) return specimen(await genomeFromSerial(value.slice("serial:".length)));
  const bytes = parseGenome(value);
  if (!bytes) throw new UsageError(`--genome ${value}: 64 hex digits, serial:TEXT or random`);
  return specimen(bytes);
}

/** `n` specimens from `seed`, the same on every run: SHA-256 of "zoon-specimen:<seed>:<i>". */
export function specimens(n: number, seed: number): Specimen[] {
  return Array.from({ length: n }, (_, i) =>
    specimen(new Uint8Array(createHash("sha256").update(`zoon-specimen:${seed}:${i}`).digest())),
  );
}

/** The options a command offers for genome engines (parse()'s spec). */
export const GENOME_OPTIONS = {
  genome: { type: "string" },
  genomes: { type: "string" },
  "genome-seed": { type: "string" },
} as const;

/** The usage lines of GENOME_OPTIONS. */
export const GENOME_USAGE = `  --genome G       a genome engine (plug.json "genome": true) plays this genome: 64 hex digits, serial:TEXT (the
                   genome an install writes for that serial) or random
  --genomes N      the same with each of N specimens, the same ones for a --genome-seed (default 1)`;

/** `--genome G` or `--genomes N [--genome-seed S]` (null: the engine's own reference genome). Refused on an engine
 * without a genome block (`genome` false). */
export async function genomeOptions(
  values: { genome?: string; genomes?: string; "genome-seed"?: string },
  genome?: boolean,
): Promise<Specimen[] | null> {
  const seedArg = values["genome-seed"];
  if (values.genome !== undefined && values.genomes !== undefined)
    throw new UsageError("--genome or --genomes, not both");
  if (values.genome === undefined && values.genomes === undefined) {
    if (seedArg !== undefined) throw new UsageError("--genome-seed goes with --genomes");
    return null;
  }
  if (!genome) throw new UsageError('--genome and --genomes are for genome engines (plug.json "genome": true)');
  if (values.genome !== undefined) return [await genomeArg(values.genome)];
  const n = Number(values.genomes);
  const seed = seedArg === undefined ? 1 : Number(seedArg);
  if (!Number.isInteger(n) || n < 1 || n > 1000) throw new UsageError("--genomes is 1..1000");
  if (!Number.isInteger(seed) || seed < 0) throw new UsageError("--genome-seed is a whole number");
  return specimens(n, seed);
}
