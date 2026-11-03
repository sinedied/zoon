import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import {
  pickReleasedPlugId,
  readAllocations,
  recordAllocation,
  updateAllocation,
} from "../../src/engine/allocations.ts";
import { paths } from "../../src/engine/util.ts";
import { fakeRoot, removeScratch } from "./helpers.ts";

const root = fakeRoot("release");
afterAll(() => removeScratch(root));

describe("release", () => {
  it("picks the first free released plug id", () => {
    expect(pickReleasedPlugId(new Map())).toBe(62000);
    expect(
      pickReleasedPlugId(
        new Map([
          [62000, "a"],
          [62001, "b"],
        ]),
      ),
    ).toBe(62002);
  });

  it("rewrites an engine's row with its released id and status", () => {
    recordAllocation({ slot: 58, engine: "fuzz", plugId: 62900, kind: "fx", status: "scaffolded" }, root);
    recordAllocation({ slot: 26, engine: "bass", plugId: 62901, kind: "synth", status: "scaffolded" }, root);
    expect(updateAllocation("fuzz", { plugId: 62000, status: "released" }, root)).toBe(true);
    expect(readAllocations(root)).toEqual([
      { slot: 58, engine: "fuzz", plugId: 62000, kind: "fx", status: "released" },
      { slot: 26, engine: "bass", plugId: 62901, kind: "synth", status: "scaffolded" },
    ]);
    expect(readFileSync(paths(root).slotsTable, "utf8")).toContain("| 58 | 5 KB | `fuzz` | 62000 | fx | released |");
    expect(updateAllocation("nobody", { status: "released" }, root)).toBe(false);
  });
});
