import { readFileSync } from "node:fs";
import { COMMUNITY_SLOTS, TE_SLOTS, TE_UNRELEASED_SLOTS, ZOON_SLOTS } from "@zoon/core";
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

  it("lists TE's unreleased registered engines as slots.ts does", () => {
    const lines = doc.split("\n");
    const start = lines.indexOf("## TE's unreleased engines");
    const end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
    const pairs = lines
      .slice(start, end)
      .map((l) => /^\| (\d+) \| [^|]+ \| `(\w+)` \| (\d+) \|/.exec(l))
      .filter((m) => m !== null)
      .map((m) => [Number(m[1]), m[2]]);
    expect(Object.fromEntries(pairs)).toEqual(TE_UNRELEASED_SLOTS);
  });

  /** The `| <kb> KB | slots | count |` rows of a section. */
  function classRows(heading: string, kb: number): number[] {
    const lines = doc.split("\n");
    const start = lines.indexOf(heading);
    const row = lines.slice(start).find((l) => l.startsWith(`| ${kb} KB |`))!;
    return row.includes("| none |") ? [] : expand(row.split("|")[2]!);
  }

  it("gives zoon's and the community's ranges in allocation order as slots.ts does", () => {
    for (const kb of [5, 10, 50] as const) {
      expect(classRows("## zoon's range", kb)).toEqual([...ZOON_SLOTS[kb]]);
      expect(classRows("## Community range", kb)).toEqual([...COMMUNITY_SLOTS[kb]]);
    }
  });

  it("has the allocation table opz new appends to", () => {
    expect(doc).toContain(`${ALLOCATION_HEADER}\n|---|---|---|---|---|---|\n`);
  });
});
