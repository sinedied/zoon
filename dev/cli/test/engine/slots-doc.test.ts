import { readFileSync } from "node:fs";
import { OP_FREE_SLOTS, OP_ZOO_SLOTS, TE_SLOTS } from "@op-zoo/core";
import { describe, expect, it } from "vitest";
import { ALLOCATION_HEADER } from "../../src/engine/allocations.ts";
import { paths } from "../../src/engine/util.ts";

const doc = readFileSync(paths().slotsTable, "utf8");

/** "2, 3, 5; 28–57; 63" -> numbers */
function expand(text: string): number[] {
  return [...text.matchAll(/(\d+)(?:–(\d+))?/g)].flatMap((m) => {
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    return Array.from({ length: b - a + 1 }, (_, i) => a + i);
  });
}

describe("dev/sdk/memory-slots.md", () => {
  it("lists teenage engineering's slots as slots.ts does", () => {
    const row = doc.split("\n").find((l) => l.startsWith("| teenage engineering |"))!;
    const pairs = [...row.matchAll(/(\d+) `(\w+)`/g)].map((m) => [Number(m[1]), m[2]]);
    expect(Object.fromEntries(pairs)).toEqual(TE_SLOTS);
  });

  it("lists op-free's slots as slots.ts does", () => {
    const row = doc.split("\n").find((l) => l.startsWith("| op-free"))!;
    expect(expand(row.split("|")[2]!)).toEqual([...OP_FREE_SLOTS]);
  });

  it("gives op-zoo's range in allocation order as slots.ts does", () => {
    for (const kb of [5, 10, 50] as const) {
      const row = doc.split("\n").find((l) => l.startsWith(`| ${kb} KB |`))!;
      expect(expand(row.split("|")[2]!)).toEqual([...OP_ZOO_SLOTS[kb]]);
    }
  });

  it("has the allocation table opz new appends to", () => {
    expect(doc).toContain(`${ALLOCATION_HEADER}\n|---|---|---|---|---|---|\n`);
  });
});
