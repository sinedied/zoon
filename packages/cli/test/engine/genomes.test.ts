import { genomeFromSerial, genomeHex } from "@zoon/core";
import { describe, expect, it } from "vitest";
import { genomeArg, genomeOptions, specimens } from "../../src/engine/genomes.ts";
import { UsageError } from "../../src/engine/util.ts";

describe("genomes for the dev tools", () => {
  it("draws the same specimens for a seed, others for another", () => {
    const a = specimens(3, 1);
    expect(a.map((s) => s.hex)).toEqual(specimens(3, 1).map((s) => s.hex));
    expect(a[0]!.hex).not.toBe(specimens(1, 2)[0]!.hex);
    expect(new Set(a.map((s) => s.hex)).size).toBe(3);
    expect(a[0]!.label).toBe(a[0]!.hex.slice(0, 8));
  });

  it("reads --genome as hex, an OP-Z's serial number or random", async () => {
    const hex = "ab".repeat(32);
    expect((await genomeArg(hex)).hex).toBe(hex);
    expect((await genomeArg("serial:F0000001")).hex).toBe(genomeHex(await genomeFromSerial("F0000001")));
    expect((await genomeArg("random")).bytes).toHaveLength(32);
    await expect(genomeArg("12")).rejects.toThrow(UsageError);
  });

  it("takes --genome or --genomes on a genome engine only", async () => {
    expect(await genomeOptions({}, true)).toBeNull();
    expect(await genomeOptions({ genomes: "2", "genome-seed": "1" }, true)).toHaveLength(2);
    await expect(genomeOptions({ genome: "random" }, false)).rejects.toThrow(/genome engines/);
    await expect(genomeOptions({ genome: "random", genomes: "2" }, true)).rejects.toThrow(/not both/);
    await expect(genomeOptions({ "genome-seed": "1" }, true)).rejects.toThrow(/goes with --genomes/);
    await expect(genomeOptions({ genomes: "0" }, true)).rejects.toThrow(/1..1000/);
  });
});
