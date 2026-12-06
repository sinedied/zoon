import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readAllocations, recordAllocation, updateAllocation } from "../../src/engine/allocations.ts";
import {
  badgeMismatch,
  readEngineStatus,
  readReadmeStatus,
  writeEngineStatus,
  writeReadmeStatus,
} from "../../src/engine/engine-status.ts";
import { paths } from "../../src/engine/util.ts";
import { fakeRoot, removeScratch } from "./helpers.ts";

const root = fakeRoot("release");
afterAll(() => removeScratch(root));

describe("release", () => {
  it("marks an engine's row released and keeps its plug id", () => {
    recordAllocation({ slot: 58, engine: "fuzz", plugId: 62900, kind: "fx", status: "scaffolded" }, root);
    recordAllocation({ slot: 26, engine: "bass", plugId: 62901, kind: "synth", status: "scaffolded" }, root);
    expect(updateAllocation("fuzz", { status: "released" }, root)).toBe(true);
    expect(readAllocations(root)).toEqual([
      { slot: 58, engine: "fuzz", plugId: 62900, kind: "fx", status: "released" },
      { slot: 26, engine: "bass", plugId: 62901, kind: "synth", status: "scaffolded" },
    ]);
    expect(readFileSync(paths(root).slotsTable, "utf8")).toContain("| 58 | 5 KB | `fuzz` | 62900 | fx | released |");
    expect(updateAllocation("nobody", { status: "released" }, root)).toBe(false);
  });

  it("rewrites the engine's own row, never an earlier one whose note names it", () => {
    recordAllocation({ slot: 24, engine: "old", plugId: 62902, kind: "fx", status: "retired: renamed `pad`" }, root);
    recordAllocation({ slot: 23, engine: "pad", plugId: 62903, kind: "synth", status: "scaffolded" }, root);
    expect(updateAllocation("pad", { status: "released" }, root)).toBe(true);
    const table = readFileSync(paths(root).slotsTable, "utf8");
    expect(table).toContain("| 24 | 10 KB | `old` | 62902 | fx | retired: renamed `pad` |");
    expect(table).toContain("| 23 | 10 KB | `pad` | 62903 | synth | released |");
  });

  it("marks the status table row released and keeps its CPU", () => {
    expect(writeEngineStatus({ engine: "fuzz", kind: "fx" }, root)).toBe(true);
    expect(writeEngineStatus({ engine: "fuzz", cpu: "180" }, root)).toBe(true);
    expect(writeEngineStatus({ engine: "fuzz", status: "released" }, root)).toBe(true);
    expect(readEngineStatus(root)).toEqual([{ engine: "fuzz", kind: "fx", status: "released", cpu: "180" }]);
    expect(writeEngineStatus({ engine: "fuzz" }, `${root}/nowhere`)).toBe(false);
  });

  it("sets the README's status badge and tells when it and the status row disagree", () => {
    const dir = join(root, "engines/fuzz");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "README.md"), "# fuzz\n\nA fuzz.\n");
    expect(writeEngineStatus({ engine: "fuzz", kind: "fx", status: "experimental" }, root)).toBe(true);
    expect(badgeMismatch(dir, "fuzz", root)).toBeUndefined(); // no badge yet
    expect(writeReadmeStatus(dir, "released")).toBe(true);
    expect(readReadmeStatus(dir)).toBe("released");
    expect(badgeMismatch(dir, "fuzz", root)).toMatch(/badge says "released", .* "experimental"/);
    expect(writeEngineStatus({ engine: "fuzz", status: "released" }, root)).toBe(true);
    expect(badgeMismatch(dir, "fuzz", root)).toBeUndefined();
    expect(writeReadmeStatus(join(root, "engines/none"), "released")).toBe(false);
  });
});
