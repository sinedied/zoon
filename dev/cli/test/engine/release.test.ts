import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import {
  pickReleasedPlugId,
  readAllocations,
  recordAllocation,
  updateAllocation,
} from "../../src/engine/allocations.ts";
import { readEngineStatus, writeEngineStatus } from "../../src/engine/engine-status.ts";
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

  it("rewrites the engine's own row, never an earlier one whose note names it", () => {
    recordAllocation({ slot: 24, engine: "old", plugId: 62902, kind: "fx", status: "retired: renamed `pad`" }, root);
    recordAllocation({ slot: 23, engine: "pad", plugId: 62903, kind: "synth", status: "scaffolded" }, root);
    expect(updateAllocation("pad", { plugId: 62001, status: "released" }, root)).toBe(true);
    const table = readFileSync(paths(root).slotsTable, "utf8");
    expect(table).toContain("| 24 | 10 KB | `old` | 62902 | fx | retired: renamed `pad` |");
    expect(table).toContain("| 23 | 10 KB | `pad` | 62001 | synth | released |");
  });

  it("marks the status table row released and keeps its CPU", () => {
    expect(writeEngineStatus({ engine: "fuzz", kind: "fx" }, root)).toBe(true);
    expect(writeEngineStatus({ engine: "fuzz", cpu: "180" }, root)).toBe(true);
    expect(writeEngineStatus({ engine: "fuzz", status: "released" }, root)).toBe(true);
    expect(readEngineStatus(root)).toEqual([{ engine: "fuzz", kind: "fx", status: "released", cpu: "180" }]);
    expect(writeEngineStatus({ engine: "fuzz" }, `${root}/nowhere`)).toBe(false);
  });
});
