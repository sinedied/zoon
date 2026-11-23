import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  pickPlugId,
  pickSlot,
  plugIdRefusal,
  readAllocations,
  recordAllocation,
  slotRefusal,
  usedResources,
} from "../../src/engine/allocations.ts";
import { paths } from "../../src/engine/util.ts";
import { fakeRoot, removeScratch } from "./helpers.ts";

const root = fakeRoot("alloc");
afterAll(() => removeScratch(root));

describe("allocation table", () => {
  it("starts empty and records rows", () => {
    expect(readAllocations(root)).toEqual([]);
    recordAllocation({ slot: 58, engine: "fuzz", plugId: 62900, kind: "fx", status: "scaffolded" }, root);
    recordAllocation({ slot: 26, engine: "bass", plugId: 62901, kind: "synth", status: "scaffolded" }, root);
    expect(readAllocations(root)).toEqual([
      { slot: 58, engine: "fuzz", plugId: 62900, kind: "fx", status: "scaffolded" },
      { slot: 26, engine: "bass", plugId: 62901, kind: "synth", status: "scaffolded" },
    ]);
    const text = readFileSync(paths(root).slotsTable, "utf8");
    expect(text).toContain("| 58 | 5 KB | `fuzz` | 62900 | fx | scaffolded |");
    expect(text.endsWith("\n")).toBe(true);
  });

  it("counts table rows and engines/*/plug.json as used", () => {
    writeFileSync(join(root, "engines", "x.txt"), "");
    const used = usedResources(root);
    expect([...used.slots.keys()].sort()).toEqual([26, 58]);
    expect(used.ids.get(62901)).toBe("bass");
  });
});

describe("picking", () => {
  it("takes zoon's slots top down and skips used ones", () => {
    const used = new Map<number, string>();
    expect(pickSlot(used, 5)).toBe(58);
    used.set(58, "a");
    expect(pickSlot(used, 5)).toBeNull();
    expect(pickSlot(used, 10)).toBe(26);
    used.set(26, "b");
    expect(pickSlot(used, 10)).toBe(25);
    expect(pickSlot(used, 50)).toBe(2);
    used.set(2, "c");
    expect(pickSlot(used, 50)).toBe(1);
  });

  it("refuses TE, op-free, used and unproven slots", () => {
    const used = new Map([[58, "fuzz"]]);
    expect(slotRefusal(58, used)).toMatch(/taken by fuzz/);
    expect(slotRefusal(61, used)).toMatch(/teenage engineering/);
    expect(slotRefusal(84, used)).toMatch(/op-free/);
    expect(slotRefusal(95, used)).toMatch(/not proven safe/);
    expect(slotRefusal(0, used)).toMatch(/never use it/);
    expect(slotRefusal(25, used)).toBeNull();
  });

  it("picks plug ids in order from 62900, then from 62000", () => {
    const used = new Map([[62900, "a"]]);
    expect(pickPlugId(used)).toBe(62901);
    const full = new Map(Array.from({ length: 100 }, (_, i) => [62900 + i, "x"] as const));
    expect(pickPlugId(full)).toBe(62000);
    expect(plugIdRefusal(62900, used)).toMatch(/taken by a/);
    expect(plugIdRefusal(61000, used)).toMatch(/outside zoon's range 62000–62999/);
    expect(plugIdRefusal(62005, used)).toBeNull();
  });
});
