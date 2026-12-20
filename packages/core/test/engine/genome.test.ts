import { describe, expect, it } from "vitest";
import {
  blocksWithGenome,
  findGenome,
  GENOME_BYTES,
  GENOME_FORMAT,
  GENOME_MARKER,
  genomeFromSerial,
  genomeHex,
  genomeProblem,
  type LoadBlock,
  packBlocks,
  parseGenome,
  parseLdr,
  withGenome,
} from "../../src/engine/index.ts";

const REFERENCE = Uint8Array.from({ length: GENOME_BYTES }, (_, i) => 0xa0 + i);

/** The genome block as opz_genome.h lays it out: marker, format, 3 pad bytes, 32 genome bytes. */
function block(genome = REFERENCE, format = GENOME_FORMAT): Uint8Array {
  return Uint8Array.from([...GENOME_MARKER, format, 0, 0, 0, ...genome]);
}

function engine(rodata: Uint8Array[]): Uint8Array {
  const blocks: LoadBlock[] = [
    { kind: "data", target: 0x81be1000, payload: new Uint8Array(64).fill(0x10) },
    ...rodata.map((payload, i) => ({ kind: "data" as const, target: 0x81be1100 + i * 0x100, payload })),
    { kind: "fill", target: 0x81be1800, count: 32 },
  ];
  return packBlocks(blocks);
}

const pad = (b: Uint8Array, before: number, after = 0) =>
  Uint8Array.from([...new Uint8Array(before).fill(7), ...b, ...new Uint8Array(after).fill(9)]);

describe("genomes", () => {
  it("hashes a serial into the same 32 bytes every time, a different serial into others", async () => {
    const a = await genomeFromSerial("F0000001");
    expect(a.length).toBe(GENOME_BYTES);
    expect(genomeHex(await genomeFromSerial(" F0000001 "))).toBe(genomeHex(a));
    expect(genomeHex(await genomeFromSerial("F0000002"))).not.toBe(genomeHex(a));
    // the mapping is frozen: every released unit's sound depends on it
    expect(genomeHex(a)).toBe("d204a7241552d5b81cf28c10195784ca3db2ce769d6955ca45950d81d10fa8de");
  });

  it("parses 64 hex digits", () => {
    expect(parseGenome(genomeHex(REFERENCE))).toEqual(REFERENCE);
    expect(parseGenome("12")).toBeNull();
    expect(parseGenome("zz".repeat(32))).toBeNull();
  });

  it("finds the block and rewrites only its 32 bytes", () => {
    const e = engine([pad(block(), 12, 20)]);
    const site = findGenome(e);
    if (typeof site === "string") throw new Error(site);
    expect(site.genome).toEqual(REFERENCE);
    const g = Uint8Array.from({ length: GENOME_BYTES }, (_, i) => i * 7);
    const out = withGenome(e, g);
    expect(out.length).toBe(e.length);
    expect(e).toEqual(engine([pad(block(), 12, 20)]));
    const changed = [...out.keys()].filter((i) => out[i] !== e[i]);
    expect(Math.min(...changed)).toBeGreaterThanOrEqual(site.offset);
    expect(Math.max(...changed)).toBeLessThan(site.offset + GENOME_BYTES);
    expect((findGenome(out) as { genome: Uint8Array }).genome).toEqual(g);
    expect(parseLdr(out).errors).toEqual([]);
    expect(parseLdr(out).blocks.every((b) => b.xor === 0)).toBe(true);
  });

  it("refuses an engine without one block, a cut block or another format", () => {
    expect(findGenome(engine([new Uint8Array(40)]))).toMatch(/no genome block/);
    expect(findGenome(engine([block(), block()]))).toMatch(/2 genome markers/);
    expect(findGenome(engine([block().subarray(0, 30)]))).toMatch(/cut short/);
    expect(findGenome(engine([block(REFERENCE, 2)]))).toMatch(/format 2/);
    expect(() => withGenome(engine([new Uint8Array(40)]), REFERENCE)).toThrow(/no genome block/);
    expect(() => withGenome(engine([block()]), new Uint8Array(4))).toThrow(/32 bytes/);
  });

  it("rewrites the genome in an ELF's load blocks (the simulators' slot image)", () => {
    const g = Uint8Array.from({ length: GENOME_BYTES }, (_, i) => 255 - i);
    const blocks: LoadBlock[] = [
      { kind: "data", target: 0, payload: new Uint8Array(16) },
      { kind: "data", target: 16, payload: pad(block(), 4, 4) },
      { kind: "fill", target: 64, count: 8 },
    ];
    const out = blocksWithGenome(blocks, g);
    expect(out[0]).toBe(blocks[0]);
    expect(out[2]).toBe(blocks[2]);
    const payload = (out[1] as { payload: Uint8Array }).payload;
    expect(payload.subarray(4 + 8, 4 + 8 + GENOME_BYTES)).toEqual(g);
    expect((blocks[1] as { payload: Uint8Array }).payload).toEqual(pad(block(), 4, 4));
    expect(() => blocksWithGenome([blocks[0]!], g)).toThrow(/no genome block/);
  });

  it("checks the manifest's flag against the engine", () => {
    expect(genomeProblem(engine([block()]), true)).toBeNull();
    expect(genomeProblem(engine([new Uint8Array(40)]), true)).toMatch(/no genome block/);
    expect(genomeProblem(engine([block()]), undefined)).toMatch(/"genome": true/);
    expect(genomeProblem(engine([new Uint8Array(40)]), false)).toBeNull();
  });
});
